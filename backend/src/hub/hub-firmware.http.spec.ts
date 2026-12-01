import {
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
import { AuthGuard } from '../auth/auth.guard';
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
  const HUB_ID = 'gate-A';
  const SECRET = 'secret-del-modulo';
  const FILE = 'gate-module-1.2.0.bin';
  const BINARY = Buffer.from('firmware-binario-de-prueba');
  const SHA = createHash('sha256').update(BINARY).digest('hex');

  let app: INestApplication;
  let dir: string;
  let firmwareDirEnv: string | undefined;
  let hubsService: { pushOta: jest.Mock };
  let humanGuardsCalled: number;

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    dir = mkdtempSync(join(tmpdir(), 'hub-fw-'));
    writeFileSync(join(dir, FILE), BINARY);
    writeFileSync(join(dir, 'secret.txt'), 'no-servir');
    firmwareDirEnv = dir;
    const secretHash = await hashPassword(SECRET);
    hubsService = { pushOta: jest.fn() };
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
            get: (key: string): string | undefined =>
              key === 'HUB_FIRMWARE_DIR' ? firmwareDirEnv : undefined,
          },
        },
        {
          provide: getRepositoryToken(Hub),
          useValue: {
            findOne: jest.fn(({ where }: { where: { hubId: string } }) =>
              Promise.resolve(
                where.hubId === HUB_ID
                  ? ({
                      hubId: HUB_ID,
                      type: HubType.PHYSICAL_HUB,
                      organizationId: 'org-A',
                      secretHash,
                      active: true,
                      config: { accessType: 'vehicular' },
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
  });

  const server = (): HttpServer => app.getHttpServer() as HttpServer;

  const authed = (path: string) =>
    request(server())
      .get(path)
      .set('X-Hub-Id', HUB_ID)
      .set('X-Hub-Secret', SECRET);

  describe('GET /hubs/firmware/:file', () => {
    it('está protegido por HubAuthGuard (y no por la sesión humana)', () => {
      expect(classMetadata(HubFirmwareController, '__guards__')).toEqual([
        HubAuthGuard,
      ]);
      expect(
        handlerMetadata(HubFirmwareController, 'download', '__guards__'),
      ).toBeUndefined();
    });

    it('sin credenciales -> 401', async () => {
      await request(server()).get(`/hubs/firmware/${FILE}`).expect(401);
    });

    it('secret incorrecto -> 401', async () => {
      await request(server())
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
        AuthGuard,
        AuthorizationGuard,
      ]);
      expect(
        handlerMetadata(HubController, 'pushOta', 'permissions'),
      ).toBeDefined();
    });

    it('hub no conectado -> 404 (propagado del servicio)', async () => {
      hubsService.pushOta.mockRejectedValue(
        new NotFoundException('El hub no está conectado'),
      );

      await request(server())
        .post('/hubs/gate-A/ota')
        .send({ version: '1.2.0' })
        .expect(404);
      expect(hubsService.pushOta).toHaveBeenCalledWith('gate-A', '1.2.0');
    });

    it('camino feliz -> 200 con el payload', async () => {
      const payload = { version: '1.2.0', file: FILE, sha256: SHA, size: 26 };
      hubsService.pushOta.mockResolvedValue(payload);

      const response = await request(server())
        .post('/hubs/gate-A/ota')
        .send({ version: '1.2.0' })
        .expect(200);
      expect(response.body).toEqual(payload);
    });

    it.each(['1.2', 'latest', '../1.2.0', '1.2.0-beta', '', '1.2.0\n'])(
      'version inválida %p -> 400',
      async (version) => {
        await request(server())
          .post('/hubs/gate-A/ota')
          .send({ version })
          .expect(400);
        expect(hubsService.pushOta).not.toHaveBeenCalled();
      },
    );

    it('sin version -> 400', async () => {
      await request(server()).post('/hubs/gate-A/ota').send({}).expect(400);
    });
  });
});
