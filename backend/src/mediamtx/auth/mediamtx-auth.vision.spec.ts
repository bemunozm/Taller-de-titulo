import { type INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { DirectCallRegistry } from '../../digital-concierge/direct-call/direct-call.registry';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import type { App } from 'supertest/types';
import { FindOperator } from 'typeorm';
import { Camera } from '../../cameras/entities/camera.entity';
import { THROTTLER_MODULE_OPTIONS } from '../../common/rate-limit/rate-limit.policies';
import {
  MEDIAMTX_AUTH_USER,
  MEDIAMTX_VISION_USER,
  visionPathPassword,
} from '../mediamtx-credentials';
import { MediamtxAuthController } from './mediamtx-auth.controller';
import { MediamtxAuthService } from './mediamtx-auth.service';

const AUTH_SECRET = 'Hq4Vt8Zm2Lc7Rx1Nw5Kp9Bd3Fs6Gy0JaTe';
const VISION_SECRET = 'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7Gy4JaTeUo';
const CAM_NO_MOUNT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

type Where = Record<string, unknown>;

type FakeCamera = Pick<Camera, 'id' | 'mountPath' | 'active' | 'enableLpr'>;

/** LPR activa; LPR activa sin sub-stream no importa (el hook no mira la fuente); sin LPR; inactiva; sin mount. */
const CAMERAS: FakeCamera[] = [
  {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    mountPath: 'porton-a',
    active: true,
    enableLpr: true,
  },
  {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    mountPath: 'porton-b',
    active: false,
    enableLpr: true,
  },
  {
    id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    mountPath: 'solo-guardian',
    active: true,
    enableLpr: false,
  },
  {
    id: CAM_NO_MOUNT,
    mountPath: null as unknown as string,
    active: true,
    enableLpr: true,
  },
];

function matches(camera: Where, where: Where): boolean {
  return Object.entries(where).every(([key, expected]) =>
    expected instanceof FindOperator
      ? expected.type === 'isNull' && camera[key] == null
      : camera[key] === expected,
  );
}

function findOneCamera(options: {
  where: Where | Where[];
}): Promise<Pick<Camera, 'id'> | null> {
  const conditions = Array.isArray(options.where)
    ? options.where
    : [options.where];
  const found = CAMERAS.find((camera) =>
    conditions.some((where) => matches(camera, where)),
  );
  return Promise.resolve(found ? { id: found.id } : null);
}

/** Contraseña correcta del lector para `path`: HMAC(secreto maestro, path). */
/** Id de la cámara dueña de `path` (el mount o su `__sub`), o uno ficticio si no hay. */
function ownerId(path: string): string {
  const base = path.endsWith('__sub') ? path.slice(0, -'__sub'.length) : path;
  return (
    CAMERAS.find((c) => c.mountPath === base || c.id === base)?.id ??
    'ffffffff-ffff-4fff-8fff-ffffffffffff'
  );
}

function pw(path: string, cameraId: string = ownerId(path)): string {
  return visionPathPassword(VISION_SECRET, cameraId, path);
}

const READER_IP = '172.30.0.20';

function visionBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const path = typeof overrides.path === 'string' ? overrides.path : 'porton-a';
  return {
    ip: READER_IP,
    user: MEDIAMTX_VISION_USER,
    password: pw(path),
    token: '',
    action: 'read',
    path,
    protocol: 'rtsp',
    id: '9c32a201-1338-42f1-bca7-89d3cbda3fbe',
    query: '',
    ...overrides,
  };
}

const ENV_KEYS = [
  'MEDIAMTX_AUTH_SECRET',
  'MEDIAMTX_AUTH_ALLOWED_IPS',
  'WORKERS_READ_FROM_MEDIAMTX',
  'MEDIAMTX_VISION_SECRET',
  'MEDIAMTX_VISION_ALLOWED_IPS',
] as const;

/**
 * Lector de visión (lpr) por RTSP: `vigilia-vision:<MEDIAMTX_VISION_SECRET>`,
 * solo con `WORKERS_READ_FROM_MEDIAMTX=true`, solo `read` por `rtsp`, solo
 * cámaras activas (o su path sub `__sub` si tienen LPR).
 */
describe('POST /internal/mediamtx/auth — lector de visión (RTSP)', () => {
  const previous: Record<string, string | undefined> = {};
  let app: INestApplication<App>;
  let cameraRepository: { findOne: jest.Mock };

  async function createApp(options: {
    switchOn: boolean;
    visionSecret?: string;
    authSecret?: string;
  }): Promise<void> {
    process.env.MEDIAMTX_AUTH_SECRET = options.authSecret ?? AUTH_SECRET;
    delete process.env.MEDIAMTX_AUTH_ALLOWED_IPS;
    if (options.switchOn) {
      process.env.WORKERS_READ_FROM_MEDIAMTX = 'true';
    } else {
      delete process.env.WORKERS_READ_FROM_MEDIAMTX;
    }
    if (options.visionSecret === undefined) {
      delete process.env.MEDIAMTX_VISION_SECRET;
    } else {
      process.env.MEDIAMTX_VISION_SECRET = options.visionSecret;
    }
    process.env.MEDIAMTX_VISION_ALLOWED_IPS = READER_IP;
    cameraRepository = { findOne: jest.fn(findOneCamera) };
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS)],
      controllers: [MediamtxAuthController],
      providers: [
        MediamtxAuthService,
        DirectCallRegistry,
        { provide: getRepositoryToken(Camera), useValue: cameraRepository },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  }

  function authorize(body: unknown) {
    return request(app.getHttpServer())
      .post('/api/v1/internal/mediamtx/auth')
      .send(body as object);
  }

  beforeAll(() => {
    for (const key of ENV_KEYS) previous[key] = process.env[key];
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await app?.close();
    for (const key of ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });

  describe('interruptor encendido', () => {
    beforeEach(async () => {
      await createApp({ switchOn: true, visionSecret: VISION_SECRET });
    });

    it.each([
      ['mount de una cámara activa', 'porton-a'],
      ['mount de una cámara activa sin LPR (Guardián)', 'solo-guardian'],
      ['cámara sin mountPath: su id', CAM_NO_MOUNT],
      ['path sub compañero de una cámara activa con LPR', 'porton-a__sub'],
      ['path sub de una cámara sin mountPath con LPR', `${CAM_NO_MOUNT}__sub`],
    ])('lee por RTSP: %s -> 200 sin cuerpo', async (_case, path) => {
      const response = await authorize(visionBody({ path })).expect(200);

      expect(response.text).toBe('');
    });

    it.each([
      ['cámara inactiva', 'porton-b'],
      ['sub de una cámara inactiva', 'porton-b__sub'],
      ['sub de una cámara sin LPR', 'solo-guardian__sub'],
      ['path ajeno', 'no-existe'],
      ['sub de un path ajeno', 'no-existe__sub'],
      ['solo el sufijo', '__sub'],
      ['doble sufijo', 'porton-a__sub__sub'],
      ['path vacío', ''],
      [
        'id de una cámara con mountPath propio',
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      ],
    ])('path no autorizado (%s) -> 401', async (_case, path) => {
      await authorize(visionBody({ path })).expect(401);
    });

    it.each([
      ['action api', { action: 'api', path: '', protocol: '' }],
      ['action publish', { action: 'publish' }],
      ['action playback', { action: 'playback' }],
      ['action metrics', { action: 'metrics' }],
      ['protocolo webrtc', { protocol: 'webrtc' }],
      ['protocolo hls', { protocol: 'hls' }],
      ['protocolo rtmp', { protocol: 'rtmp' }],
      ['protocolo srt', { protocol: 'srt' }],
    ])(
      'acción/protocolo no permitido (%s) -> 401',
      async (_case, overrides) => {
        await authorize(visionBody(overrides)).expect(401);
      },
    );

    it.each([
      ['secreto incorrecto', { password: `${VISION_SECRET.slice(0, -1)}X` }],
      ['secreto con un carácter de más', { password: `${pw('porton-a')}X` }],
      ['el secreto maestro crudo como contraseña', { password: VISION_SECRET }],
      ['HMAC de OTRO path (cámara ajena)', { password: pw('solo-guardian') }],
      [
        'HMAC del mount usado en el __sub',
        { path: 'porton-a__sub', password: pw('porton-a') },
      ],
      ['HMAC del __sub usado en el mount', { password: pw('porton-a__sub') }],
      ['HMAC en mayúsculas', { password: pw('porton-a').toUpperCase() }],
      ['el secreto del backend', { password: AUTH_SECRET }],
    ])('credenciales malas (%s) -> 401', async (_case, overrides) => {
      await authorize(visionBody(overrides)).expect(401);
    });

    it('el Basic del backend NO lee por RTSP (aunque sea una cámara activa)', async () => {
      await authorize(
        visionBody({
          user: MEDIAMTX_AUTH_USER,
          password: AUTH_SECRET,
          protocol: 'rtsp',
        }),
      ).expect(401);
    });

    it('el secreto de visión NO sirve con el usuario del backend (ni WHEP ni Control API)', async () => {
      await authorize(
        visionBody({ user: MEDIAMTX_AUTH_USER, protocol: 'webrtc' }),
      ).expect(401);
      await authorize(
        visionBody({
          user: MEDIAMTX_AUTH_USER,
          action: 'api',
          path: '',
          protocol: '',
        }),
      ).expect(401);
    });

    it('el backend sigue leyendo por WebRTC y usando la Control API (sin cambios)', async () => {
      await authorize(
        visionBody({
          user: MEDIAMTX_AUTH_USER,
          password: AUTH_SECRET,
          protocol: 'webrtc',
        }),
      ).expect(200);
      await authorize(
        visionBody({
          user: MEDIAMTX_AUTH_USER,
          password: AUTH_SECRET,
          action: 'api',
          path: '',
          protocol: '',
        }),
      ).expect(200);
    });

    it('el intento SIN credenciales (desafío previo de MediaMTX) -> 401 sin ruido y sin BD', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');

      await authorize(visionBody({ user: '', password: '' })).expect(401);

      expect(warn).not.toHaveBeenCalled();
      expect(cameraRepository.findOne).not.toHaveBeenCalled();
    });

    it.each([
      [
        'api sin credenciales (huella CSRF / DNS rebinding)',
        { action: 'api', path: '', protocol: '' },
      ],
      ['read por webrtc sin credenciales', { protocol: 'webrtc' }],
      ['publish por rtsp sin credenciales', { action: 'publish' }],
    ])('sin credenciales y %s SÍ deja el warn', async (_case, overrides) => {
      const warn = jest.spyOn(Logger.prototype, 'warn');

      await authorize(
        visionBody({ user: '', password: '', ...overrides }),
      ).expect(401);

      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('una credencial mala SÍ se registra (motivo e IP del socket, nunca el secreto)', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');

      await authorize(visionBody({ password: 'incorrecta' })).expect(401);

      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0][0]);
      expect(line).toContain('bad-credentials');
      expect(line).not.toContain(VISION_SECRET);
      expect(line).not.toContain(pw('porton-a'));
      expect(line).not.toContain('incorrecta');
    });

    it('el __sub con su PROPIO HMAC -> 200', async () => {
      await authorize(
        visionBody({ path: 'porton-a__sub', password: pw('porton-a__sub') }),
      ).expect(200);
    });

    it.each([
      [
        'IP fuera de la lista (p. ej. el propio MediaMTX)',
        { ip: '172.30.0.10' },
      ],
      ['IP ausente', { ip: undefined }],
      ['IP vacía', { ip: '' }],
      ['IP inválida', { ip: 'no-es-una-ip' }],
      ['loopback', { ip: '127.0.0.1' }],
    ])('%s -> 401 aunque el HMAC sea correcto', async (_case, overrides) => {
      await authorize(visionBody(overrides)).expect(401);
      expect(cameraRepository.findOne).not.toHaveBeenCalled();
    });

    it('la IP IPv4 mapeada en IPv6 del lector también vale', async () => {
      await authorize(visionBody({ ip: `::ffff:${READER_IP}` })).expect(200);
    });

    it('un HMAC de un path no autoriza otro: cadena del ataque entre condominios', async () => {
      // El atacante solo conoce la URL de SU cámara (path "porton-a").
      const stolenPassword = pw('porton-a');
      await authorize(
        visionBody({ path: 'solo-guardian', password: stolenPassword }),
      ).expect(401);
      await authorize(
        visionBody({ path: 'porton-a__sub', password: stolenPassword }),
      ).expect(401);
      await authorize(
        visionBody({ path: CAM_NO_MOUNT, password: stolenPassword }),
      ).expect(401);
      await authorize(
        visionBody({ path: 'porton-a', password: stolenPassword }),
      ).expect(200);
    });

    it('acción, protocolo e IP se niegan SIN consultar la BD (la clave va después de buscar la cámara)', async () => {
      await authorize(visionBody({ action: 'publish' })).expect(401);
      await authorize(visionBody({ protocol: 'webrtc' })).expect(401);
      await authorize(visionBody({ ip: '10.9.9.9' })).expect(401);
      await authorize(visionBody({ user: '', password: '' })).expect(401);

      expect(cameraRepository.findOne).not.toHaveBeenCalled();
    });

    it('mount reciclado: el HMAC de la cámara anterior (otro id, MISMO mount) no sirve', async () => {
      const previousOwner = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
      const oldPassword = pw('porton-a', previousOwner);

      await authorize(
        visionBody({ path: 'porton-a', password: oldPassword }),
      ).expect(401);
      await authorize(visionBody({ path: 'porton-a' })).expect(200);
    });

    it('lo mismo para el __sub reciclado', async () => {
      const previousOwner = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

      await authorize(
        visionBody({
          path: 'porton-a__sub',
          password: pw('porton-a__sub', previousOwner),
        }),
      ).expect(401);
    });

    it('main y __sub de la MISMA cámara tienen HMAC distintos', () => {
      expect(pw('porton-a')).not.toBe(pw('porton-a__sub'));
      expect(pw('porton-a', 'x')).not.toBe(pw('porton-a', 'y'));
    });

    it('path sin cámara -> 401 igual que una clave mala (mismo cuerpo), consultando la BD', async () => {
      const unknown = await authorize(visionBody({ path: 'no-existe' })).expect(
        401,
      );
      const bad = await authorize(visionBody({ password: 'otra' })).expect(401);

      expect(unknown.text).toBe(bad.text);
      expect(unknown.status).toBe(bad.status);
      expect(cameraRepository.findOne).toHaveBeenCalled();
    });

    it('error de BD al verificar el path -> 401 (fail-closed)', async () => {
      cameraRepository.findOne.mockRejectedValueOnce(new Error('db caída'));

      await authorize(visionBody()).expect(401);
    });
  });

  describe('interruptor apagado', () => {
    it('el usuario de visión siempre recibe 401 (aun con el secreto configurado y correcto)', async () => {
      await createApp({ switchOn: false, visionSecret: VISION_SECRET });

      await authorize(visionBody()).expect(401);
      await authorize(visionBody({ path: 'porton-a__sub' })).expect(401);
      expect(cameraRepository.findOne).not.toHaveBeenCalled();
    });

    it('logs idénticos a main: el intento sin credenciales SÍ deja el warn (nada se silencia)', async () => {
      await createApp({ switchOn: false, visionSecret: VISION_SECRET });
      const warn = jest.spyOn(Logger.prototype, 'warn');

      await authorize(visionBody({ user: '', password: '' })).expect(401);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('bad-credentials');
    });

    it('el backend sigue funcionando igual', async () => {
      await createApp({ switchOn: false });

      await authorize(
        visionBody({
          user: MEDIAMTX_AUTH_USER,
          password: AUTH_SECRET,
          protocol: 'webrtc',
        }),
      ).expect(200);
    });
  });

  it('encendido pero sin MEDIAMTX_VISION_SECRET: niega al usuario de visión', async () => {
    await createApp({ switchOn: true });

    await authorize(visionBody({ password: '' })).expect(401);
    await authorize(visionBody()).expect(401);
    expect(cameraRepository.findOne).not.toHaveBeenCalled();
  });

  it('el lector de visión funciona aun sin MEDIAMTX_AUTH_SECRET del backend', async () => {
    await createApp({
      switchOn: true,
      visionSecret: VISION_SECRET,
      authSecret: '',
    });

    await authorize(visionBody()).expect(200);
  });
});
