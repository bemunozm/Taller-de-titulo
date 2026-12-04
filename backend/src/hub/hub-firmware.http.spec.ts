import {
  ConflictException,
  HttpException,
  Logger,
  NotFoundException,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { BrowserSessionGuard } from '../common/http/browser-session.guard';
import { AuthGuard } from '../auth/auth.guard';
import { PlatformSuperAdminGuard } from '../common/tenant/platform-super-admin.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { hashPassword } from '../auth/utils/auth.util';
import { classMetadata, handlerMetadata } from '../test-utils/handler-metadata';
import { Hub, HubType } from './entities/hub.entity';
import { HubAuthGuard } from './guards/hub-auth.guard';
import { HubAuthFailureLimiter } from './hub-auth-failure-limiter';
import { HubCredentialCache } from './hub-credential-cache';
import { HubFirmwareController } from './hub-firmware.controller';
import { HubFirmwareService } from './hub-firmware.service';
import { HubController } from './hub.controller';
import { HubsService } from './hub.service';

/**
 * OTA de los módulos ESP32: descarga del binario con credenciales de MÁQUINA
 * (`HubAuthGuard`) y `POST /hubs/:hubId/ota` con sesión humana + RBAC.
 */
describe('Hub firmware OTA (HTTP)', () => {
  const FRONTEND_URL = 'https://app.vigilia.test';
  const HUB_ID = 'gate-A';
  const SECRET = 'secret-del-modulo';
  const FILE = 'gate-module-1.2.0.bin';
  // Dentro de los límites de la descarga (100 KiB a 0x1E0000).
  const BINARY = Buffer.alloc(100 * 1024 + 5, 3);
  const SHA = createHash('sha256').update(BINARY).digest('hex');

  let app: INestApplication;
  let dir: string;
  let firmwareDirEnv: string | undefined;
  let hubsService: {
    pushOta: jest.Mock;
    pushConfig: jest.Mock;
    rotateSecret: jest.Mock;
    update: jest.Mock;
    pushReboot: jest.Mock;
  };
  let humanGuardsCalled: number;

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    dir = mkdtempSync(join(tmpdir(), 'hub-fw-'));
    writeFileSync(join(dir, FILE), BINARY);
    writeFileSync(join(dir, 'secret.txt'), 'no-servir');
    // La firma viaja solo por `hub:ota`: el .sig existe pero no se sirve.
    writeFileSync(join(dir, `${FILE}.sig`), 'MEUCIQ==');
    firmwareDirEnv = dir;
    const secretHash = await hashPassword(SECRET);
    hubsService = {
      pushOta: jest.fn(),
      pushConfig: jest.fn(),
      rotateSecret: jest.fn(),
      update: jest.fn(),
      pushReboot: jest.fn(),
    };
    humanGuardsCalled = 0;
    const humanGuard = {
      canActivate: (): boolean => {
        humanGuardsCalled += 1;
        return true;
      },
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [HubController, HubFirmwareController],
      providers: [
        HubFirmwareService,
        HubAuthGuard,
        HubAuthFailureLimiter,
        HubCredentialCache,
        { provide: HubsService, useValue: hubsService },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string): string | undefined => {
              if (key === 'FRONTEND_URL') {
                return FRONTEND_URL;
              }
              return key === 'HUB_FIRMWARE_DIR' ? firmwareDirEnv : undefined;
            },
          },
        },
        {
          provide: getRepositoryToken(Hub),
          useValue: {
            findOne: jest.fn(({ where }: { where: { hubId: string } }) =>
              Promise.resolve(
                where.hubId === HUB_ID || where.hubId === 'rpi-1'
                  ? ({
                      hubId: where.hubId,
                      type: HubType.PHYSICAL_HUB,
                      organizationId: 'org-A',
                      secretHash,
                      active: true,
                      // `rpi-1` es un citófono (`all`): no es módulo de acceso.
                      config: {
                        accessType:
                          where.hubId === HUB_ID ? 'vehicular' : 'all',
                      },
                    } as Hub)
                  : null,
              ),
            ),
          },
        },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue(humanGuard)
      .overrideGuard(AuthorizationGuard)
      .useValue(humanGuard)
      .overrideGuard(PlatformSuperAdminGuard)
      .useValue(humanGuard)
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    firmwareDirEnv = dir;
    humanGuardsCalled = 0;
    hubsService.pushOta.mockReset();
    hubsService.pushConfig.mockReset();
    hubsService.rotateSecret.mockReset();
    hubsService.update.mockReset();
    hubsService.pushReboot.mockReset();
  });

  const server = (): HttpServer => app.getHttpServer() as HttpServer;
  /** Cliente de navegador: manda el `Origin` del frontend (anti-CSRF). */
  const browser = () => request.agent(server()).set('Origin', FRONTEND_URL);

  const authed = (path: string) =>
    browser().get(path).set('X-Hub-Id', HUB_ID).set('X-Hub-Secret', SECRET);

  describe('GET /hubs/firmware/:file', () => {
    it('está protegido por HubAuthGuard (y no por la sesión humana)', () => {
      expect(classMetadata(HubFirmwareController, '__guards__')).toEqual([
        HubAuthGuard,
      ]);
      expect(
        handlerMetadata(HubFirmwareController, 'download', '__guards__'),
      ).toBeUndefined();
    });

    it('solo para módulos de acceso: un hub con accessType "all" (citófono) recibe 403', async () => {
      await browser()
        .get(`/hubs/firmware/${FILE}`)
        .set('X-Hub-Id', 'rpi-1')
        .set('X-Hub-Secret', SECRET)
        .expect(403);
    });

    it('binario fuera de los límites de tamaño (< 100 KiB): 404', async () => {
      writeFileSync(join(dir, 'gate-module-0.0.1.bin'), Buffer.alloc(1024));

      await authed('/hubs/firmware/gate-module-0.0.1.bin').expect(404);
    });

    it('sin credenciales -> 401', async () => {
      await browser().get(`/hubs/firmware/${FILE}`).expect(401);
    });

    it('secret incorrecto -> 401', async () => {
      await browser()
        .get(`/hubs/firmware/${FILE}`)
        .set('X-Hub-Id', HUB_ID)
        .set('X-Hub-Secret', 'otro')
        .expect(401);
    });

    it('camino feliz: binario con Content-Type, Content-Length y X-Firmware-Sha256; sin pasar por la sesión humana', async () => {
      const response = await authed(`/hubs/firmware/${FILE}`)
        .buffer(true)
        .parse((res, callback) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => callback(null, Buffer.concat(chunks)));
        })
        .expect(200);

      expect(response.headers['content-type']).toContain(
        'application/octet-stream',
      );
      expect(response.headers['content-length']).toBe(String(BINARY.length));
      expect(response.headers['x-firmware-sha256']).toBe(SHA);
      expect((response.body as Buffer).equals(BINARY)).toBe(true);
      expect(humanGuardsCalled).toBe(0);
    });

    it.each([
      'gate-module-1.2.bin',
      'gate-module-1.2.0.bin.bak',
      'gate-module-1.2.0.bin.sig',
      'gate-module-1.2.0.exe',
      'secret.txt',
      'other-1.2.0.bin',
      'gate-module-a.b.c.bin',
      '..%2Fsecret.txt',
      '..%2F..%2Fgate-module-1.2.0.bin',
      'gate-module-1.2.0.bin%00.txt',
    ])('nombre inválido %s -> 404', async (file) => {
      await authed(`/hubs/firmware/${file}`).expect(404);
    });

    it('nombre válido pero inexistente -> 404', async () => {
      await authed('/hubs/firmware/gate-module-9.9.9.bin').expect(404);
    });

    it('HUB_FIRMWARE_DIR sin definir -> 404', async () => {
      firmwareDirEnv = undefined;
      await authed(`/hubs/firmware/${FILE}`).expect(404);
    });

    it('HUB_FIRMWARE_DIR inexistente -> 404', async () => {
      firmwareDirEnv = join(dir, 'no-existe');
      await authed(`/hubs/firmware/${FILE}`).expect(404);
    });
  });

  describe('POST /hubs/:hubId/ota', () => {
    it('exige sesión humana + RBAC (platform.manage-hubs) a nivel de controller', () => {
      expect(classMetadata(HubController, '__guards__')).toEqual([
        BrowserSessionGuard,
        AuthGuard,
        AuthorizationGuard,
        PlatformSuperAdminGuard,
      ]);
      expect(
        handlerMetadata(HubController, 'pushOta', 'permissions'),
      ).toBeDefined();
    });

    it('hub no conectado -> 404 (propagado del servicio)', async () => {
      hubsService.pushOta.mockRejectedValue(
        new NotFoundException('El hub no está conectado'),
      );

      await browser()
        .post('/hubs/gate-A/ota')
        .send({ version: '1.2.0' })
        .expect(404);
      expect(hubsService.pushOta).toHaveBeenCalledWith('gate-A', '1.2.0');
    });

    it('camino feliz -> 200 con el payload', async () => {
      const payload = {
        version: '1.2.0',
        file: FILE,
        sha256: SHA,
        size: 26,
        signature: 'MEUCIQ==',
      };
      hubsService.pushOta.mockResolvedValue({
        payload,
        signatureVerified: true,
      });

      const response = await browser()
        .post('/hubs/gate-A/ota')
        .send({ version: '1.2.0' })
        .expect(200);
      expect(response.body).toEqual(payload);
    });

    it.each(['1.2', 'latest', '../1.2.0', '1.2.0-beta', '', '1.2.0\n'])(
      'version inválida %p -> 400',
      async (version) => {
        await browser().post('/hubs/gate-A/ota').send({ version }).expect(400);
        expect(hubsService.pushOta).not.toHaveBeenCalled();
      },
    );

    it('sin version -> 400', async () => {
      await browser().post('/hubs/gate-A/ota').send({}).expect(400);
    });
  });
  describe('POST /hubs/:hubId/config', () => {
    it('exige sesión humana + permiso platform.manage-hubs y queda auditado', () => {
      expect(
        handlerMetadata(HubController, 'pushConfig', 'permissions'),
      ).toBeDefined();
      expect(
        handlerMetadata(HubController, 'pushConfig', 'auditable'),
      ).toMatchObject({ entityType: 'HubConfig' });
    });

    it('camino feliz -> 200 con { pulseMs } y delega en el servicio', async () => {
      hubsService.pushConfig.mockResolvedValue({ pulseMs: 450 });

      const response = await browser()
        .post('/hubs/gate-A/config')
        .send({ pulseMs: 450 })
        .expect(200);

      expect(response.body).toEqual({ pulseMs: 450 });
      expect(hubsService.pushConfig).toHaveBeenCalledWith('gate-A', 450);
    });

    it.each([100, 1000])('acepta el borde %p', async (pulseMs) => {
      hubsService.pushConfig.mockResolvedValue({ pulseMs });

      await browser().post('/hubs/gate-A/config').send({ pulseMs }).expect(200);
    });

    it.each([99, 1001, 0, -5, 500.5, '500', null, 'abc'])(
      'pulseMs inválido %p -> 400 sin llegar al servicio',
      async (pulseMs) => {
        await browser()
          .post('/hubs/gate-A/config')
          .send({ pulseMs })
          .expect(400);
        expect(hubsService.pushConfig).not.toHaveBeenCalled();
      },
    );

    it('sin pulseMs o con propiedades extra -> 400', async () => {
      await browser().post('/hubs/gate-A/config').send({}).expect(400);
      await browser()
        .post('/hubs/gate-A/config')
        .send({ pulseMs: 300, relayPin: 4 })
        .expect(400);
    });

    it('el servicio rechaza (409 no es ESP32, 404 no conectado) y se propaga', async () => {
      hubsService.pushConfig.mockRejectedValueOnce(
        new ConflictException('no es un módulo ESP32'),
      );
      await browser()
        .post('/hubs/rpi-1/config')
        .send({ pulseMs: 300 })
        .expect(409);

      hubsService.pushConfig.mockRejectedValueOnce(
        new NotFoundException('no conectado'),
      );
      await browser()
        .post('/hubs/gate-A/config')
        .send({ pulseMs: 300 })
        .expect(404);
    });
  });
  describe('POST /hubs/:hubId/rotate-secret (módulos sellados)', () => {
    it('queda auditado', () => {
      expect(
        handlerMetadata(HubController, 'rotateSecret', 'auditable'),
      ).toMatchObject({ entityType: 'HubSecretRotation' });
    });

    it('sin Content-Type JSON (sin body): 415 y no rota (anti-CSRF)', async () => {
      await browser().post('/hubs/rpi-1/rotate-secret').expect(415);
      expect(hubsService.rotateSecret).not.toHaveBeenCalled();
    });

    it('sin Origin del frontend: 403 en todos los POST/PATCH de gestión de hubs', async () => {
      const bare = () => request(server());
      await bare().post('/hubs').send({}).expect(403);
      await bare().patch('/hubs/gate-A').send({ active: false }).expect(403);
      await bare()
        .post('/hubs/gate-A/ota')
        .send({ version: '1.2.0' })
        .expect(403);
      await bare()
        .post('/hubs/gate-A/config')
        .send({ pulseMs: 300 })
        .expect(403);
      await bare().post('/hubs/gate-A/rotate-secret').send({}).expect(403);
      expect(hubsService.pushOta).not.toHaveBeenCalled();
      expect(hubsService.pushConfig).not.toHaveBeenCalled();
      expect(hubsService.rotateSecret).not.toHaveBeenCalled();
    });

    it('Origin de otro sitio: 403; formulario urlencoded: 415', async () => {
      await request(server())
        .post('/hubs/gate-A/config')
        .set('Origin', 'https://evil.test')
        .send({ pulseMs: 300 })
        .expect(403);
      await browser()
        .post('/hubs/gate-A/config')
        .type('form')
        .send('pulseMs=300')
        .expect(415);
    });

    it('sin body: pide rotar SIN confirmación y la respuesta no trae forcedSealedModule', async () => {
      hubsService.rotateSecret.mockResolvedValue({
        hub: { hubId: 'rpi-1' },
        secret: 'nuevo',
        forcedSealedModule: false,
      });

      const response = await browser()
        .post('/hubs/rpi-1/rotate-secret')
        .send({})
        .expect(201);

      expect(hubsService.rotateSecret).toHaveBeenCalledWith('rpi-1', false);
      expect(response.body).toEqual({
        hub: { hubId: 'rpi-1' },
        secret: 'nuevo',
      });
    });

    it('con confirmSealedModule: true lo propaga', async () => {
      hubsService.rotateSecret.mockResolvedValue({
        hub: { hubId: 'gate-A' },
        secret: 'nuevo',
        forcedSealedModule: true,
      });

      await browser()
        .post('/hubs/gate-A/rotate-secret')
        .send({ confirmSealedModule: true })
        .expect(201);

      expect(hubsService.rotateSecret).toHaveBeenCalledWith('gate-A', true);
    });

    it('el 409 del servicio (módulo sellado sin confirmar) se propaga', async () => {
      hubsService.rotateSecret.mockRejectedValue(
        new ConflictException('módulo sellado'),
      );

      await browser().post('/hubs/gate-A/rotate-secret').send({}).expect(409);
    });

    it.each(['si', 1, 'true'])(
      'confirmSealedModule inválido %p -> 400 sin rotar',
      async (confirmSealedModule) => {
        await browser()
          .post('/hubs/gate-A/rotate-secret')
          .send({ confirmSealedModule })
          .expect(400);
        expect(hubsService.rotateSecret).not.toHaveBeenCalled();
      },
    );
  });

  describe('POST /hubs/:hubId/reboot', () => {
    it('permiso platform.manage-hubs y auditado como HubReboot', () => {
      expect(
        handlerMetadata(HubController, 'pushReboot', 'permissions'),
      ).toEqual(['platform.manage-hubs']);
      expect(
        handlerMetadata(HubController, 'pushReboot', 'auditable'),
      ).toMatchObject({ entityType: 'HubReboot' });
    });

    it('camino feliz -> 200 y delega en el servicio', async () => {
      hubsService.pushReboot.mockResolvedValue({ hubId: 'gate-A' });

      const response = await browser()
        .post('/hubs/gate-A/reboot')
        .send({})
        .expect(200);

      expect(response.body).toEqual({ hubId: 'gate-A' });
      expect(hubsService.pushReboot).toHaveBeenCalledWith('gate-A');
    });

    it('anti-CSRF: sin Origin 403, sin JSON 415', async () => {
      await request(server()).post('/hubs/gate-A/reboot').send({}).expect(403);
      await browser().post('/hubs/gate-A/reboot').expect(415);
      expect(hubsService.pushReboot).not.toHaveBeenCalled();
    });

    it.each([
      [409, new ConflictException('no ESP32')],
      [404, new NotFoundException('no conectado')],
      [429, new HttpException('límite', 429)],
    ])('propaga %i del servicio', async (status, error) => {
      hubsService.pushReboot.mockRejectedValue(error);

      await browser().post('/hubs/gate-A/reboot').send({}).expect(status);
    });
  });

  describe('PATCH /hubs/:hubId (auditado)', () => {
    it('queda auditado y deja los cambios enviados (sin secretos) en la auditoría', () => {
      expect(
        handlerMetadata(HubController, 'update', 'auditable'),
      ).toMatchObject({ entityType: 'Hub' });
    });

    it('un hubSecret en el PATCH se rechaza (400)', async () => {
      await browser()
        .patch('/hubs/gate-A')
        .send({
          hubSecret:
            'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
        })
        .expect(400);
      expect(hubsService.update).not.toHaveBeenCalled();
    });

    it('desactivar es reversible: no se bloquea', async () => {
      hubsService.update.mockResolvedValue({ hubId: 'gate-A', active: false });

      await browser().patch('/hubs/gate-A').send({ active: false }).expect(200);
    });
  });
});
