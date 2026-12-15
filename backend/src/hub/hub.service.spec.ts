import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { HubsService } from './hub.service';
import { Hub, HubType } from './entities/hub.entity';
import { CreateHubDto } from './dto/create-hub.dto';
import { UpdateHubDto } from './dto/update-hub.dto';
import { HubGateway } from './hub.gateway';
import { redactPersonalData } from '../common/privacy/pii-redaction';
import { checkPassword, hashPassword } from '../auth/utils/auth.util';
import { HubFirmwareService } from './hub-firmware.service';

/**
 * Tarea "kiosko web como device del condominio" (2026-07-12): cubre el
 * provisioning de un `Hub` de tipo `web-kiosk` (totem web de
 * `/digital-concierge`, sin control de relés GPIO) además del flujo
 * `physical-hub` ya existente — retrocompat: omitir `type` debe seguir
 * provisionando un `physical-hub`.
 */
describe('HubsService', () => {
  let service: HubsService;
  let hubRepository: jest.Mocked<Repository<Hub>>;
  let hubGateway: {
    disconnectHub: jest.Mock;
    sendOta: jest.Mock;
    sendConfig: jest.Mock;
    sendReboot: jest.Mock;
    isHubConnected: jest.Mock;
    getHubTelemetry: jest.Mock;
  };
  let firmware: { prepareOta: jest.Mock };

  const baseDto: CreateHubDto = {
    hubId: 'hub-001',
    location: 'Edificio A - Panel de Calle',
    organizationId: '11111111-1111-4111-8111-111111111111',
  };

  beforeEach(async () => {
    hubGateway = {
      disconnectHub: jest.fn().mockReturnValue(true),
      sendOta: jest.fn().mockReturnValue(true),
      sendConfig: jest.fn().mockReturnValue(true),
      sendReboot: jest.fn().mockReturnValue(true),
      isHubConnected: jest.fn().mockReturnValue(false),
      getHubTelemetry: jest.fn().mockReturnValue(undefined),
    };
    firmware = { prepareOta: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HubsService,
        {
          provide: getRepositoryToken(Hub),
          useValue: {
            findOne: jest.fn(),
            find: jest.fn().mockResolvedValue([]),
            create: jest.fn((input: Partial<Hub>) => input),
            save: jest.fn((input) =>
              Promise.resolve({ id: 'generated-id', ...input }),
            ),
          },
        },
        { provide: HubGateway, useValue: hubGateway },
        { provide: HubFirmwareService, useValue: firmware },
      ],
    }).compile();

    service = module.get(HubsService);
    hubRepository = module.get(getRepositoryToken(Hub));
  });

  describe('provision', () => {
    it('provisiona un physical-hub por defecto cuando no se envía "type" (retrocompat)', async () => {
      hubRepository.findOne.mockResolvedValue(null);

      const { hub, secret } = await service.provision({ ...baseDto });

      expect(hub.type).toBe(HubType.PHYSICAL_HUB);
      expect(secret).toEqual(expect.any(String));
      expect(secret?.length).toBeGreaterThan(0);
      expect(
        (hub as unknown as Hub & { secretHash?: string }).secretHash,
      ).toBeUndefined();
    });

    it('provisiona un web-kiosk cuando se envía type="web-kiosk"', async () => {
      hubRepository.findOne.mockResolvedValue(null);

      const { hub } = await service.provision({
        ...baseDto,
        hubId: 'kiosk-001',
        type: HubType.WEB_KIOSK,
      });

      expect(hub.type).toBe(HubType.WEB_KIOSK);
      expect(hub.hubId).toBe('kiosk-001');
      expect(hub.organizationId).toBe(baseDto.organizationId);
    });

    it('genera y devuelve el secret en claro una sola vez, sin persistirlo', async () => {
      hubRepository.findOne.mockResolvedValue(null);

      const { hub, secret } = await service.provision({
        ...baseDto,
        type: HubType.WEB_KIOSK,
      });

      expect(secret).toBeDefined();
      // eslint-disable-next-line @typescript-eslint/unbound-method -- jest.fn() mock, no `this` binding involved
      expect(hubRepository.save).toHaveBeenCalledWith(
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- jest asymmetric matcher
        expect.objectContaining({ secretHash: expect.any(String) }),
      );
      expect(
        (hub as unknown as Hub & { secretHash?: string }).secretHash,
      ).toBeUndefined();
    });

    it('rechaza un hubId duplicado sin importar el type', async () => {
      hubRepository.findOne.mockResolvedValue({ hubId: 'hub-001' } as Hub);

      await expect(
        service.provision({ ...baseDto, type: HubType.WEB_KIOSK }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('provision con accessType', () => {
    it('persiste accessType en config y lo expone en la vista pública', async () => {
      const { hub } = await service.provision({
        ...baseDto,
        accessType: 'pedestrian',
      });

      const created = hubRepository.create.mock.calls[0][0] as Partial<Hub>;
      expect(created.config).toEqual({ accessType: 'pedestrian' });
      expect(hub.accessType).toBe('pedestrian');
    });

    it('sin accessType: config null y accessType undefined (retrocompat)', async () => {
      const { hub } = await service.provision(baseDto);

      const created = hubRepository.create.mock.calls[0][0] as Partial<Hub>;
      expect(created.config).toBeNull();
      expect(hub.accessType).toBeUndefined();
    });
  });

  describe('provision con hubSecret conocido (migración de un módulo sellado)', () => {
    const KNOWN =
      'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

    it('guarda el hash del secret dado, NO lo devuelve y no lo escribe en el log', async () => {
      hubRepository.findOne.mockResolvedValue(null);
      const logs = [
        jest.spyOn(Logger.prototype, 'log').mockImplementation(),
        jest.spyOn(Logger.prototype, 'warn').mockImplementation(),
        jest.spyOn(Logger.prototype, 'error').mockImplementation(),
      ];

      const result = await service.provision({
        ...baseDto,
        accessType: 'vehicular',
        hubSecret: KNOWN,
      });

      expect(result.secret).toBeUndefined();
      expect(JSON.stringify(result)).not.toContain(KNOWN);
      const created = hubRepository.create.mock.calls[0][0] as Partial<Hub>;
      expect(created.secretHash).toEqual(expect.any(String));
      expect(created.secretHash).not.toBe(KNOWN);
      // El hash verifica contra el secret dado (el módulo se autentica igual).
      await expect(
        checkPassword(KNOWN, created.secretHash ?? ''),
      ).resolves.toBe(true);
      for (const spy of logs) {
        expect(JSON.stringify(spy.mock.calls)).not.toContain(KNOWN);
        spy.mockRestore();
      }
    });

    it('la auditoría redacta hubSecret aunque llegara en un body (AuditInterceptor usa redactPersonalData)', () => {
      const redacted = JSON.stringify(
        redactPersonalData({ hubId: 'gate-A', hubSecret: KNOWN }),
      );

      expect(redacted).not.toContain(KNOWN);
      expect(redacted).toContain('[REDACTED]');
    });

    it('sin hubSecret sigue generando uno y mostrándolo una vez', async () => {
      hubRepository.findOne.mockResolvedValue(null);

      const { secret } = await service.provision({ ...baseDto });

      expect(secret).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe('pushOta', () => {
    const hubRow = {
      hubId: 'hub-001',
      type: HubType.PHYSICAL_HUB,
      organizationId: baseDto.organizationId,
      config: { accessType: 'vehicular' },
    } as Hub;
    const info = {
      file: 'gate-module-1.2.0.bin',
      path: '/fw/gate-module-1.2.0.bin',
      size: 10,
      sha256: 'ab'.repeat(32),
    };
    const SIGNATURE = 'MEUCIQ==';
    const okPrepared = {
      status: 'ok',
      info,
      signature: SIGNATURE,
      verified: true,
    };

    it('emite hub:ota solo a ese hub con { version, file, sha256, size, signature }', async () => {
      hubRepository.findOne.mockResolvedValue(hubRow);
      firmware.prepareOta.mockResolvedValue(okPrepared);

      const { payload, signatureVerified } = await service.pushOta(
        'hub-001',
        '1.2.0',
      );
      expect(signatureVerified).toBe(true);

      expect(firmware.prepareOta).toHaveBeenCalledWith('1.2.0');
      expect(hubGateway.sendOta).toHaveBeenCalledWith(
        'hub-001',
        baseDto.organizationId,
        {
          version: '1.2.0',
          file: 'gate-module-1.2.0.bin',
          sha256: info.sha256,
          size: 10,
          signature: SIGNATURE,
        },
      );
      expect(payload.sha256).toBe(info.sha256);
      expect(payload.signature).toBe(SIGNATURE);
    });

    it.each([
      ['sin config', null],
      ['config vacía', {}],
      ['accessType inválido', { accessType: 'banana' }],
      [
        'accessType "all" (el firmware ESP32 no lo admite)',
        { accessType: 'all' },
      ],
    ])(
      '409 si el hub no es un módulo ESP32 (%s) y no prepara ni emite',
      async (_case, config) => {
        hubRepository.findOne.mockResolvedValue({ ...hubRow, config });

        await expect(service.pushOta('hub-001', '1.2.0')).rejects.toThrow(
          ConflictException,
        );
        expect(firmware.prepareOta).not.toHaveBeenCalled();
        expect(hubGateway.sendOta).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['size_invalid', /slot OTA/],
      ['signature_missing', /Falta la firma/],
      ['signature_malformed', /formato válido/],
      ['signature_rejected', /no verifica/],
    ])('409 (%s) y no emite nada', async (status, message) => {
      hubRepository.findOne.mockResolvedValue(hubRow);
      firmware.prepareOta.mockResolvedValue({ status });

      const error: unknown = await service
        .pushOta('hub-001', '1.2.0')
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).message).toMatch(message);
      expect(hubGateway.sendOta).not.toHaveBeenCalled();
    });

    it('404 si el hub no está conectado', async () => {
      hubRepository.findOne.mockResolvedValue(hubRow);
      firmware.prepareOta.mockResolvedValue(okPrepared);
      hubGateway.sendOta.mockReturnValue(false);

      await expect(service.pushOta('hub-001', '1.2.0')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('404 si el firmware no existe (y no emite nada)', async () => {
      hubRepository.findOne.mockResolvedValue(hubRow);
      firmware.prepareOta.mockResolvedValue({ status: 'not_found' });

      await expect(service.pushOta('hub-001', '9.9.9')).rejects.toThrow(
        NotFoundException,
      );
      expect(hubGateway.sendOta).not.toHaveBeenCalled();
    });

    it('404 si el hub no existe', async () => {
      hubRepository.findOne.mockResolvedValue(null);

      await expect(service.pushOta('nope', '1.2.0')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('estado conectado y telemetría en la vista pública', () => {
    it('findByHubId incluye connected y la última telemetría del gateway', async () => {
      hubRepository.findOne.mockResolvedValue({
        hubId: 'hub-001',
        config: { accessType: 'vehicular' },
        secretHash: 'x',
      } as Hub);
      hubGateway.isHubConnected.mockReturnValue(true);
      hubGateway.getHubTelemetry.mockReturnValue({
        firmwareVersion: '1.2.0',
        receivedAt: 1,
      });

      const hub = await service.findByHubId('hub-001');

      expect(hub.connected).toBe(true);
      expect(hub.telemetry).toEqual({
        firmwareVersion: '1.2.0',
        receivedAt: 1,
      });
      expect(hub).not.toHaveProperty('secretHash');
    });
  });

  describe('pushReboot', () => {
    const hubRow = {
      hubId: 'hub-001',
      type: HubType.PHYSICAL_HUB,
      organizationId: baseDto.organizationId,
      config: { accessType: 'vehicular' },
    } as Hub;
    beforeEach(() => {
      hubGateway.sendReboot = jest.fn().mockReturnValue(true);
    });

    it('emite solo a ese hub con su condominio', async () => {
      hubRepository.findOne.mockResolvedValue(hubRow);

      await expect(service.pushReboot('hub-001')).resolves.toEqual({
        hubId: 'hub-001',
      });

      expect(hubGateway.sendReboot).toHaveBeenCalledWith(
        'hub-001',
        baseDto.organizationId,
      );
    });

    it.each([
      ['no ESP32 (all)', { ...hubRow, config: { accessType: 'all' } }],
      ['web-kiosk', { ...hubRow, type: HubType.WEB_KIOSK }],
    ])('409 si es %s', async (_c, row) => {
      hubRepository.findOne.mockResolvedValue(row);

      await expect(service.pushReboot('hub-001')).rejects.toThrow(
        ConflictException,
      );
      expect(hubGateway.sendReboot).not.toHaveBeenCalled();
    });

    it('404 si no está conectado (y no cuenta para el límite)', async () => {
      hubRepository.findOne.mockResolvedValue(hubRow);
      hubGateway.sendReboot = jest.fn().mockReturnValue(false);

      for (let i = 0; i < 5; i++) {
        await expect(service.pushReboot('hub-001')).rejects.toThrow(
          NotFoundException,
        );
      }
    });

    it('límite de tasa: 3 por 10 minutos por hub (429 al cuarto); otro hub no se ve afectado; se libera pasada la ventana', async () => {
      jest.useFakeTimers({
        now: Date.now(),
        doNotFake: ['nextTick', 'setImmediate'],
      });
      try {
        hubRepository.findOne.mockImplementation(({ where }) =>
          Promise.resolve({
            ...hubRow,
            hubId: (where as { hubId: string }).hubId,
          }),
        );
        for (let i = 0; i < 3; i++) {
          await service.pushReboot('hub-001');
        }

        await expect(service.pushReboot('hub-001')).rejects.toMatchObject({
          status: 429,
        });
        await expect(service.pushReboot('hub-002')).resolves.toBeDefined();
        jest.advanceTimersByTime(10 * 60_000 + 1);
        await expect(service.pushReboot('hub-001')).resolves.toBeDefined();
      } finally {
        jest.useRealTimers();
      }
    });

    it('404 si el hub no existe', async () => {
      hubRepository.findOne.mockResolvedValue(null);

      await expect(service.pushReboot('nope')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('pushConfig', () => {
    const hubRow = {
      hubId: 'hub-001',
      type: HubType.PHYSICAL_HUB,
      organizationId: baseDto.organizationId,
      config: { accessType: 'pedestrian' },
    } as Hub;

    it('emite hub:config { pulseMs } solo a ese hub, con su condominio', async () => {
      hubRepository.findOne.mockResolvedValue(hubRow);

      await expect(service.pushConfig('hub-001', 450)).resolves.toEqual({
        pulseMs: 450,
      });

      expect(hubGateway.sendConfig).toHaveBeenCalledWith(
        'hub-001',
        baseDto.organizationId,
        { pulseMs: 450 },
      );
    });

    it.each([
      ['sin config', null],
      ['accessType "all"', { accessType: 'all' }],
      ['accessType inválido', { accessType: 'banana' }],
    ])('409 si el hub no es un módulo ESP32 (%s)', async (_case, config) => {
      hubRepository.findOne.mockResolvedValue({ ...hubRow, config });

      await expect(service.pushConfig('hub-001', 450)).rejects.toThrow(
        ConflictException,
      );
      expect(hubGateway.sendConfig).not.toHaveBeenCalled();
    });

    it('404 si el hub no está conectado', async () => {
      hubRepository.findOne.mockResolvedValue(hubRow);
      hubGateway.sendConfig.mockReturnValue(false);

      await expect(service.pushConfig('hub-001', 450)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('404 si el hub no existe', async () => {
      hubRepository.findOne.mockResolvedValue(null);

      await expect(service.pushConfig('nope', 450)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('kiosco virtual: solo se gestiona desde /concierge/virtual-access', () => {
    const virtualHub = {
      hubId: 'vk-001',
      type: HubType.VIRTUAL_KIOSK,
      organizationId: baseDto.organizationId,
      active: true,
      secretHash: null,
      publicAccessToken: 'AbCdEfGhIjKlMnOpQrStUv',
    } as Hub;

    it('provision con type=virtual-kiosk -> 400 sin guardar', async () => {
      hubRepository.findOne.mockResolvedValue(null);

      await expect(
        service.provision({ ...baseDto, type: HubType.VIRTUAL_KIOSK }),
      ).rejects.toThrow(BadRequestException);
      // eslint-disable-next-line @typescript-eslint/unbound-method -- jest.fn() mock
      expect(hubRepository.save).not.toHaveBeenCalled();
    });

    it('update de un kiosco virtual (o convertir un hub en virtual) -> 409 sin guardar', async () => {
      hubRepository.findOne.mockResolvedValue({ ...virtualHub });
      await expect(service.update('vk-001', { active: false })).rejects.toThrow(
        ConflictException,
      );

      hubRepository.findOne.mockResolvedValue({
        hubId: 'hub-001',
        type: HubType.PHYSICAL_HUB,
      } as Hub);
      await expect(
        service.update('hub-001', { type: HubType.VIRTUAL_KIOSK }),
      ).rejects.toThrow(ConflictException);
      // eslint-disable-next-line @typescript-eslint/unbound-method -- jest.fn() mock
      expect(hubRepository.save).not.toHaveBeenCalled();
    });

    it('rotateSecret -> 409: no tiene secret que rotar', async () => {
      hubRepository.findOne.mockResolvedValue({ ...virtualHub });

      await expect(service.rotateSecret('vk-001')).rejects.toThrow(
        ConflictException,
      );
      // eslint-disable-next-line @typescript-eslint/unbound-method -- jest.fn() mock
      expect(hubRepository.save).not.toHaveBeenCalled();
    });

    it('la vista pública nunca incluye publicAccessToken ni secretHash', async () => {
      hubRepository.findOne.mockResolvedValue({ ...virtualHub });

      const view = await service.findByHubId('vk-001');

      expect(view).not.toHaveProperty('publicAccessToken');
      expect(view).not.toHaveProperty('secretHash');
      expect(JSON.stringify(view)).not.toContain('AbCdEfGhIjKlMnOpQrStUv');
    });
  });

  describe('findByHubId', () => {
    it('lanza NotFoundException si el hub no existe', async () => {
      hubRepository.findOne.mockResolvedValue(null);
      await expect(service.findByHubId('inexistente')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('OTA: versión que el hub ya reporta (C6)', () => {
    const hubRow = {
      hubId: 'hub-001',
      type: HubType.PHYSICAL_HUB,
      organizationId: baseDto.organizationId,
      config: { accessType: 'vehicular' },
    } as Hub;

    it.each([
      ['igual', '1.2.0', '1.2.0'],
      ['mayor', '1.3.0', '1.2.0'],
      ['mayor por mayor', '2.0.0', '1.9.9'],
    ])(
      '409 si el hub reporta una versión %s que la pedida',
      async (_c, reported, requested) => {
        hubRepository.findOne.mockResolvedValue(hubRow);
        hubGateway.getHubTelemetry.mockReturnValue({
          firmwareVersion: reported,
          receivedAt: 1,
        });

        await expect(service.pushOta('hub-001', requested)).rejects.toThrow(
          /estrictamente mayor/,
        );
        expect(firmware.prepareOta).not.toHaveBeenCalled();
        expect(hubGateway.sendOta).not.toHaveBeenCalled();
      },
    );

    it('409 explicando el piso de versión (versionFloor) cuando la pedida no lo supera', async () => {
      hubRepository.findOne.mockResolvedValue(hubRow);
      hubGateway.getHubTelemetry.mockReturnValue({
        firmwareVersion: '1.0.0',
        versionFloor: '1.4.0',
        receivedAt: 1,
      });

      await expect(service.pushOta('hub-001', '1.4.0')).rejects.toThrow(
        /piso de versión 1\.4\.0/,
      );
      await expect(service.pushOta('hub-001', '1.3.0')).rejects.toThrow(
        /piso de versión/,
      );
      expect(hubGateway.sendOta).not.toHaveBeenCalled();
    });

    it('con una versión menor reportada (o sin telemetría) procede', async () => {
      hubRepository.findOne.mockResolvedValue(hubRow);
      firmware.prepareOta.mockResolvedValue({
        status: 'ok',
        info: {
          file: 'gate-module-1.3.0.bin',
          path: 'x',
          size: 10,
          sha256: 'ab'.repeat(32),
        },
        signature: 'MEUCIQ==',
        verified: false,
      });
      hubGateway.getHubTelemetry.mockReturnValue({
        firmwareVersion: '1.2.9',
        receivedAt: 1,
      });

      const result = await service.pushOta('hub-001', '1.3.0');

      expect(result.signatureVerified).toBe(false);
      hubGateway.getHubTelemetry.mockReturnValue(undefined);
      await expect(service.pushOta('hub-001', '1.3.0')).resolves.toBeDefined();
    });

    it('un web-kiosk con accessType NO admite OTA ni ajuste remoto (409)', async () => {
      hubRepository.findOne.mockResolvedValue({
        ...hubRow,
        type: HubType.WEB_KIOSK,
      });

      await expect(service.pushOta('hub-001', '9.9.9')).rejects.toThrow(
        ConflictException,
      );
      await expect(service.pushConfig('hub-001', 300)).rejects.toThrow(
        ConflictException,
      );
    });
  });

  describe('C1: PATCH sin active no desconecta el hub (ValidationPipe real + servicio)', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    const body = (value: unknown): Promise<UpdateHubDto> =>
      pipe.transform(value, {
        type: 'body',
        metatype: UpdateHubDto,
      }) as Promise<UpdateHubDto>;
    const row = (): Hub =>
      ({
        hubId: 'hub-001',
        type: HubType.PHYSICAL_HUB,
        organizationId: baseDto.organizationId,
        secretHash: 'h',
        active: true,
        location: 'Portón',
        config: { accessType: 'vehicular' },
      }) as Hub;

    it('cambiar solo la ubicación NO toca active ni desconecta', async () => {
      hubRepository.findOne.mockResolvedValue(row());

      const dto = await body({ location: 'Nueva ubicación' });
      // El DTO transformado trae las claves no enviadas como propiedad propia `undefined`.
      expect(Object.prototype.hasOwnProperty.call(dto, 'active')).toBe(true);
      const updated = await service.update('hub-001', dto);

      expect(updated.active).toBe(true);
      expect(updated.location).toBe('Nueva ubicación');
      expect(hubGateway.disconnectHub).not.toHaveBeenCalled();
    });

    it('active:false explícito sí desactiva y desconecta', async () => {
      hubRepository.findOne.mockResolvedValue(row());

      await service.update('hub-001', await body({ active: false }));

      expect(hubGateway.disconnectHub).toHaveBeenCalledWith(
        'hub-001',
        'hub desactivado',
      );
    });
  });

  describe('C2: null en los DTOs de hub -> 400', () => {
    const KNOWN =
      'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

    it.each(['hubSecret', 'type', 'accessType'])(
      'POST /hubs con %s: null -> 400 y no crea nada',
      async (field) => {
        hubRepository.findOne.mockResolvedValue(null);

        await expect(
          service.provision({
            ...baseDto,
            [field]: null,
          }),
        ).rejects.toThrow(BadRequestException);
        expect(hubRepository.save.mock.calls).toHaveLength(0);
      },
    );

    it.each(['organizationId', 'type', 'active', 'location', 'accessType'])(
      'PATCH con %s: null -> 400 y no guarda',
      async (field) => {
        hubRepository.findOne.mockResolvedValue({
          hubId: 'hub-001',
          active: true,
        } as Hub);

        await expect(
          service.update('hub-001', {
            [field]: null,
          }),
        ).rejects.toThrow(BadRequestException);
        expect(hubRepository.save.mock.calls).toHaveLength(0);
      },
    );

    it('PATCH con description: null sigue siendo válido (limpia la descripción)', async () => {
      hubRepository.findOne.mockResolvedValue({
        hubId: 'hub-001',
        active: true,
        type: HubType.PHYSICAL_HUB,
      } as Hub);

      await expect(
        service.update('hub-001', {
          description: null,
        } as unknown as UpdateHubDto),
      ).resolves.toBeDefined();
    });

    it('hubSecret ya usado por OTRO hub: 409 (comparación con bcrypt, sin guardar el secret)', async () => {
      hubRepository.findOne.mockResolvedValue(null);
      hubRepository.find.mockResolvedValue([
        { hubId: 'otro', secretHash: await hashPassword(KNOWN) } as Hub,
      ]);

      await expect(
        service.provision({ ...baseDto, hubSecret: KNOWN }),
      ).rejects.toThrow(/ya pertenece a otro hub/);
      expect(hubRepository.save.mock.calls).toHaveLength(0);
    });
  });

  describe('C5: avisos al arrancar', () => {
    it('warn por cada hub físico activo sin accessType (resumido) y cuenta', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        hubRepository.find.mockResolvedValue([
          { hubId: 'a', config: null },
          { hubId: 'b', config: { accessType: 'all' } },
          { hubId: 'c', config: { accessType: 'banana' } },
        ] as Hub[]);

        await expect(
          service.warnAboutPhysicalHubsWithoutAccessType(),
        ).resolves.toBe(2);

        const message = String(warn.mock.calls[0][0]);
        expect(message).toContain('a, c');
        expect(message).not.toContain('b,');
      } finally {
        warn.mockRestore();
      }
    });

    it('sin hubs sin accessType: no avisa', async () => {
      hubRepository.find.mockResolvedValue([
        { hubId: 'b', config: { accessType: 'vehicular' } },
      ] as Hub[]);

      await expect(
        service.warnAboutPhysicalHubsWithoutAccessType(),
      ).resolves.toBe(0);
    });
  });

  /**
   * Fase 4 · P4: un socket autenticado con una identidad que ya no vale
   * (secret rotado, hub desactivado, tipo o condominio cambiados) se corta.
   */
  describe('desconexión del socket conectado', () => {
    const existingHub = (): Hub =>
      ({
        id: 'hub-row-1',
        hubId: 'hub-001',
        type: HubType.PHYSICAL_HUB,
        organizationId: baseDto.organizationId,
        secretHash: 'hash-viejo',
        active: true,
        location: 'Portón',
      }) as Hub;

    it('rotate-secret desconecta el socket del hub, después de guardar el secret nuevo', async () => {
      hubRepository.findOne.mockResolvedValue(existingHub());

      const { secret } = await service.rotateSecret('hub-001');

      expect(secret).toEqual(expect.any(String));
      expect(hubGateway.disconnectHub).toHaveBeenCalledWith(
        'hub-001',
        'secret rotado',
      );
      expect(hubRepository.save.mock.invocationCallOrder[0]).toBeLessThan(
        hubGateway.disconnectHub.mock.invocationCallOrder[0],
      );
    });

    const sealedHub = (): Hub => ({
      ...existingHub(),
      config: { accessType: 'vehicular' },
    });

    it('módulo ESP32 sellado: rotate-secret responde 409 sin confirmación y no guarda ni desconecta', async () => {
      hubRepository.findOne.mockResolvedValue(sealedHub());

      const error: unknown = await service
        .rotateSecret('hub-001')
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).message).toMatch(/huérfano/);
      expect(hubRepository.save.mock.calls).toHaveLength(0);
      expect(hubGateway.disconnectHub).not.toHaveBeenCalled();
    });

    it('módulo ESP32 sellado: con confirmSealedModule rota y lo marca como forzado', async () => {
      hubRepository.findOne.mockResolvedValue(sealedHub());

      const result = await service.rotateSecret('hub-001', true);

      expect(result.forcedSealedModule).toBe(true);
      expect(result.secret).toEqual(expect.any(String));
      expect(hubGateway.disconnectHub).toHaveBeenCalledWith(
        'hub-001',
        'secret rotado',
      );
    });

    it.each([
      ['Raspberry (all)', { accessType: 'all' }],
      ['sin accessType', null],
    ])(
      'hub no ESP32 (%s): rota sin confirmación, como antes',
      async (_c, config) => {
        hubRepository.findOne.mockResolvedValue({
          ...existingHub(),
          config,
        });

        const result = await service.rotateSecret('hub-001');

        expect(result.forcedSealedModule).toBe(false);
      },
    );

    it('PATCH active:false desconecta el socket', async () => {
      hubRepository.findOne.mockResolvedValue(existingHub());

      await service.update('hub-001', { active: false });

      expect(hubGateway.disconnectHub).toHaveBeenCalledWith(
        'hub-001',
        'hub desactivado',
      );
    });

    it('PATCH que cambia el type (physical-hub -> web-kiosk) desconecta el socket', async () => {
      hubRepository.findOne.mockResolvedValue(existingHub());

      await service.update('hub-001', { type: HubType.WEB_KIOSK });

      expect(hubGateway.disconnectHub).toHaveBeenCalledWith(
        'hub-001',
        expect.stringContaining('tipo cambiado'),
      );
    });

    it('PATCH que cambia el condominio desconecta el socket', async () => {
      hubRepository.findOne.mockResolvedValue(existingHub());

      await service.update('hub-001', {
        organizationId: '22222222-2222-4222-8222-222222222222',
      });

      expect(hubGateway.disconnectHub).toHaveBeenCalledWith(
        'hub-001',
        'condominio cambiado',
      );
    });

    it('PATCH que cambia accessType (undefined -> vehicular) desconecta y lo guarda en config', async () => {
      hubRepository.findOne.mockResolvedValue(existingHub());

      const result = await service.update('hub-001', {
        accessType: 'vehicular',
      });

      expect(hubGateway.disconnectHub).toHaveBeenCalledWith(
        'hub-001',
        expect.stringContaining('accessType cambiado'),
      );
      const saved = hubRepository.save.mock.calls[0][0] as Hub;
      expect(saved.config).toEqual({ accessType: 'vehicular' });
      expect(result.accessType).toBe('vehicular');
    });

    it('PATCH accessType preserva el resto de config', async () => {
      hubRepository.findOne.mockResolvedValue({
        ...existingHub(),
        config: { relayPin: 26, accessType: 'vehicular' },
      });

      await service.update('hub-001', { accessType: 'pedestrian' });

      const saved = hubRepository.save.mock.calls[0][0] as Hub;
      expect(saved.config).toEqual({ relayPin: 26, accessType: 'pedestrian' });
      expect(hubGateway.disconnectHub).toHaveBeenCalled();
    });

    it('PATCH con el mismo accessType NO desconecta', async () => {
      hubRepository.findOne.mockResolvedValue({
        ...existingHub(),
        config: { accessType: 'vehicular' },
      });

      await service.update('hub-001', { accessType: 'vehicular' });

      expect(hubGateway.disconnectHub).not.toHaveBeenCalled();
    });

    it('PATCH que no toca la identidad (p. ej. location) NO desconecta', async () => {
      hubRepository.findOne.mockResolvedValue(existingHub());

      await service.update('hub-001', { location: 'Portón norte' });

      expect(hubGateway.disconnectHub).not.toHaveBeenCalled();
    });
  });
});

/**
 * Corrección P5 (QA A3): aviso al arrancar con el conteo de hubs ACTIVOS sin
 * condominio (no ven unidades ni residentes desde la P5.C).
 */
describe('HubsService — aviso de hubs sin condominio (corrección P5)', () => {
  let count: jest.Mock;
  let service: HubsService;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    count = jest.fn();
    service = new HubsService(
      { count } as unknown as Repository<Hub>,
      {} as HubGateway,
      {} as HubFirmwareService,
    );
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('con hubs activos sin condominio: avisa con el conteo', async () => {
    count.mockResolvedValue(2);

    await service.onApplicationBootstrap();

    const [[options]] = count.mock.calls as Array<
      [{ where: { active: boolean; organizationId: { type: string } } }]
    >;
    expect(options.where.active).toBe(true);
    expect(options.where.organizationId.type).toBe('isNull');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('2 hub(s)'));
  });

  it('sin hubs huérfanos: no avisa', async () => {
    count.mockResolvedValue(0);

    await expect(service.warnAboutHubsWithoutOrganization()).resolves.toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('si la consulta falla, no rompe el arranque', async () => {
    count.mockRejectedValue(new Error('db down'));

    await expect(
      service.warnAboutHubsWithoutOrganization(),
    ).resolves.toBeNull();
  });
});
