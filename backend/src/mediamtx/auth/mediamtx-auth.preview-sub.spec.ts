import { Logger } from '@nestjs/common';
import { DirectCallRegistry } from '../../digital-concierge/direct-call/direct-call.registry';
import { FindOperator, type Repository } from 'typeorm';
import { Camera } from '../../cameras/entities/camera.entity';
import { encryptString } from '../../utils/crypto.util';
import {
  MEDIAMTX_AUTH_USER,
  MEDIAMTX_VISION_USER,
  visionPathPassword,
} from '../mediamtx-credentials';
import {
  type MediamtxAuthDecision,
  MediamtxAuthService,
} from './mediamtx-auth.service';

const AUTH_SECRET = 'Hq4Vt8Zm2Lc7Rx1Nw5Kp9Bd3Fs6Gy0JaTe';
const VISION_SECRET = 'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7Gy4JaTeUo';
const READER_IP = '172.30.0.20';
const CAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_NO_MOUNT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const SOURCE_HD = 'rtsp://admin:Sup3rSecreta@10.0.0.1/a-hd';
const SOURCE_PLAIN = 'rtsp://admin:Sup3rSecreta@10.0.0.1/a';

type Where = Record<string, unknown>;

interface FakeCamera {
  id: string;
  mountPath: string | null;
  active: boolean;
  enableLpr: boolean;
  encryptedSourceUrl: string | null;
}

const ENV_KEYS = [
  'CAMERAS_ENCRYPTION_KEY',
  'CAMERAS_REGISTER_IN_MEDIAMTX',
  'CAMERAS_PREVIEW_SUB_STREAM',
  'WORKERS_READ_FROM_MEDIAMTX',
  'MEDIAMTX_AUTH_SECRET',
  'MEDIAMTX_VISION_SECRET',
  'MEDIAMTX_VISION_ALLOWED_IPS',
] as const;

function matches(camera: FakeCamera, where: Where): boolean {
  return Object.entries(where).every(([key, expected]) => {
    const actual = (camera as unknown as Where)[key];
    return expected instanceof FindOperator
      ? expected.type === 'isNull' && actual == null
      : actual === expected;
  });
}

/**
 * Hook de auth de MediaMTX para la vista previa en sub-stream: el Basic del
 * backend puede leer por WebRTC `<mount>__sub` solo si la vista previa está
 * encendida y la cámara activa tiene un sub-stream derivable.
 */
describe('MediamtxAuthService — path sub de la vista previa', () => {
  const previousEnv: Record<string, string | undefined> = {};
  let cameras: FakeCamera[];
  let findOne: jest.Mock;

  beforeAll(() => {
    for (const key of ENV_KEYS) previousEnv[key] = process.env[key];
  });

  afterAll(() => {
    for (const key of ENV_KEYS) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  });

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    process.env.CAMERAS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
    process.env.CAMERAS_REGISTER_IN_MEDIAMTX = 'true';
    delete process.env.CAMERAS_PREVIEW_SUB_STREAM;
    delete process.env.WORKERS_READ_FROM_MEDIAMTX;
    process.env.MEDIAMTX_AUTH_SECRET = AUTH_SECRET;
    cameras = [
      {
        id: CAM_A,
        mountPath: 'porton-a',
        active: true,
        enableLpr: false,
        encryptedSourceUrl: encryptString(SOURCE_HD),
      },
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        mountPath: 'porton-b',
        active: false,
        enableLpr: false,
        encryptedSourceUrl: encryptString(SOURCE_HD),
      },
      {
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        mountPath: 'sin-sub',
        active: true,
        enableLpr: false,
        encryptedSourceUrl: encryptString(SOURCE_PLAIN),
      },
      {
        id: CAM_NO_MOUNT,
        mountPath: null,
        active: true,
        enableLpr: false,
        encryptedSourceUrl: encryptString(SOURCE_HD),
      },
      {
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        mountPath: 'corrupta',
        active: true,
        enableLpr: false,
        encryptedSourceUrl: 'no-es-un-cifrado-valido',
      },
    ];
    findOne = jest.fn((options: { where: Where | Where[] }) => {
      const conditions = Array.isArray(options.where)
        ? options.where
        : [options.where];
      return Promise.resolve(
        cameras.find((camera) =>
          conditions.some((where) => matches(camera, where)),
        ) ?? null,
      );
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function service(): MediamtxAuthService {
    return new MediamtxAuthService(
      {
        findOne,
      } as unknown as Repository<Camera>,
      new DirectCallRegistry(),
    );
  }

  function backendRead(
    path: string,
    overrides: Record<string, unknown> = {},
  ): Promise<MediamtxAuthDecision> {
    return service().authorize({
      ip: '127.0.0.1',
      user: MEDIAMTX_AUTH_USER,
      password: AUTH_SECRET,
      token: '',
      action: 'read',
      path,
      protocol: 'webrtc',
      id: '9c32a201-1338-42f1-bca7-89d3cbda3fbe',
      query: '',
      ...overrides,
    });
  }

  describe('matriz del Basic del backend', () => {
    it('webrtc sobre el mount -> 200 (sin cambios)', async () => {
      await expect(backendRead('porton-a')).resolves.toEqual({
        allowed: true,
      });
    });

    it.each([
      ['mount con mountPath', 'porton-a__sub'],
      ['cámara sin mountPath (el mount es el id)', `${CAM_NO_MOUNT}__sub`],
    ])(
      'webrtc sobre <mount>__sub con vista previa encendida y sub derivable -> 200 (%s)',
      async (_label, path) => {
        await expect(backendRead(path)).resolves.toEqual({ allowed: true });
      },
    );

    it.each([
      ['cámara inactiva', 'porton-b__sub'],
      ['origen sin sub derivable', 'sin-sub__sub'],
      ['origen que no se puede descifrar', 'corrupta__sub'],
      ['cámara inexistente', 'no-existe__sub'],
      ['solo el sufijo', '__sub'],
      ['doble sufijo', 'porton-a__sub__sub'],
    ])(
      'webrtc sobre un __sub que no corresponde -> 401 (%s)',
      async (_l, p) => {
        await expect(backendRead(p)).resolves.toEqual({
          allowed: false,
          reason: 'unknown-path',
        });
      },
    );

    describe('colisión: una cámara con mountPath real terminado en __sub', () => {
      beforeEach(() => {
        // La cámara B tiene como mount justo el compañero de A.
        cameras.push({
          id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
          mountPath: 'porton-a__sub',
          active: true,
          enableLpr: false,
          encryptedSourceUrl: encryptString(SOURCE_PLAIN),
        });
      });

      it('gana el mount real: se autoriza como principal de ESA cámara', async () => {
        await expect(backendRead('porton-a__sub')).resolves.toEqual({
          allowed: true,
        });
        // Sin la fila real, el mismo path se autorizaba como compañero de A.
        expect(findOne).toHaveBeenCalledWith(
          expect.objectContaining({ where: { mountPath: 'porton-a__sub' } }),
        );
      });

      it('si la cámara dueña del mount real está inactiva, el path se niega (no cae al compañero de A)', async () => {
        cameras[cameras.length - 1].active = false;

        await expect(backendRead('porton-a__sub')).resolves.toEqual({
          allowed: false,
          reason: 'unknown-path',
        });
      });

      it('vision: la lectura de ese path se resuelve contra la cámara real, no contra A', async () => {
        process.env.WORKERS_READ_FROM_MEDIAMTX = 'true';
        process.env.MEDIAMTX_VISION_SECRET = VISION_SECRET;
        process.env.MEDIAMTX_VISION_ALLOWED_IPS = READER_IP;
        cameras[0].enableLpr = true;
        const realId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
        const read = (cameraId: string) =>
          service().authorize({
            ip: READER_IP,
            user: MEDIAMTX_VISION_USER,
            password: visionPathPassword(
              VISION_SECRET,
              cameraId,
              'porton-a__sub',
            ),
            action: 'read',
            path: 'porton-a__sub',
            protocol: 'rtsp',
          });

        await expect(read(realId)).resolves.toEqual({ allowed: true });
        await expect(read(CAM_A)).resolves.toEqual({
          allowed: false,
          reason: 'bad-credentials',
        });
      });
    });

    it('vista previa apagada -> el __sub se niega aunque exista por el LPR', async () => {
      process.env.CAMERAS_PREVIEW_SUB_STREAM = 'false';
      process.env.WORKERS_READ_FROM_MEDIAMTX = 'true';
      cameras[0].enableLpr = true;

      await expect(backendRead('porton-a__sub')).resolves.toEqual({
        allowed: false,
        reason: 'unknown-path',
      });
      // El principal sigue permitido.
      await expect(backendRead('porton-a')).resolves.toEqual({ allowed: true });
    });

    it('sin registro automático en MediaMTX la función es inerte: __sub se niega', async () => {
      delete process.env.CAMERAS_REGISTER_IN_MEDIAMTX;

      await expect(backendRead('porton-a__sub')).resolves.toEqual({
        allowed: false,
        reason: 'unknown-path',
      });
    });

    it('rtsp sobre el __sub -> 401 (el backend no lee por RTSP)', async () => {
      await expect(
        backendRead('porton-a__sub', { protocol: 'rtsp' }),
      ).resolves.toEqual({ allowed: false, reason: 'protocol-not-allowed' });
    });

    it.each(['publish', 'playback'])(
      '%s sobre el __sub -> 401',
      async (action) => {
        await expect(backendRead('porton-a__sub', { action })).resolves.toEqual(
          { allowed: false, reason: 'action-not-allowed' },
        );
      },
    );

    it('contraseña equivocada -> 401 aunque el __sub corresponda', async () => {
      await expect(
        backendRead('porton-a__sub', { password: 'otra-cosa' }),
      ).resolves.toEqual({ allowed: false, reason: 'bad-credentials' });
    });

    it('un error de BD se niega (fail-closed)', async () => {
      findOne.mockRejectedValue(new Error('db down'));

      await expect(backendRead('porton-a__sub')).resolves.toEqual({
        allowed: false,
        reason: 'lookup-error',
      });
    });
  });

  describe('vigilia-vision no cambia', () => {
    function visionRead(path: string, cameraId: string, ip = READER_IP) {
      return service().authorize({
        ip,
        user: MEDIAMTX_VISION_USER,
        password: visionPathPassword(VISION_SECRET, cameraId, path),
        token: '',
        action: 'read',
        path,
        protocol: 'rtsp',
        id: '9c32a201-1338-42f1-bca7-89d3cbda3fbe',
        query: '',
      });
    }

    beforeEach(() => {
      process.env.WORKERS_READ_FROM_MEDIAMTX = 'true';
      process.env.MEDIAMTX_VISION_SECRET = VISION_SECRET;
      process.env.MEDIAMTX_VISION_ALLOWED_IPS = READER_IP;
    });

    it('con la vista previa encendida el __sub de una cámara SIN LPR sigue negado a vision', async () => {
      await expect(visionRead('porton-a__sub', CAM_A)).resolves.toEqual({
        allowed: false,
        reason: 'unknown-path',
      });
    });

    it('con LPR, el __sub sigue exigiendo su HMAC y la IP del lector', async () => {
      cameras[0].enableLpr = true;

      await expect(visionRead('porton-a__sub', CAM_A)).resolves.toEqual({
        allowed: true,
      });
      await expect(
        visionRead('porton-a__sub', CAM_A, '10.9.9.9'),
      ).resolves.toEqual({ allowed: false, reason: 'vision-ip-not-allowed' });
      await expect(
        visionRead('porton-a__sub', 'ffffffff-ffff-4fff-8fff-ffffffffffff'),
      ).resolves.toEqual({ allowed: false, reason: 'bad-credentials' });
    });

    it('vision no puede leer por WebRTC ni con el HMAC correcto', async () => {
      cameras[0].enableLpr = true;

      await expect(
        service().authorize({
          ip: READER_IP,
          user: MEDIAMTX_VISION_USER,
          password: visionPathPassword(VISION_SECRET, CAM_A, 'porton-a__sub'),
          action: 'read',
          path: 'porton-a__sub',
          protocol: 'webrtc',
        }),
      ).resolves.toEqual({ allowed: false, reason: 'protocol-not-allowed' });
    });
  });
});
