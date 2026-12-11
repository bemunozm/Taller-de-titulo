import { visionPathPassword } from '../mediamtx/mediamtx-credentials';
import { resolveWorkerStreamUrls } from './worker-stream-url';

const CAM = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SECRET = 'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7Gy4JaTe-_Uo';
const ORIGIN_HD = 'rtsp://admin:secreto@100.83.23.95:8554/porton-hd';
const ORIGIN_PLAIN = 'rtsp://admin:secreto@100.83.23.95:8554/porton';

const ON: NodeJS.ProcessEnv = {
  WORKERS_READ_FROM_MEDIAMTX: 'true',
  MEDIAMTX_VISION_SECRET: SECRET,
  MEDIAMTX_RTSP_URL: 'rtsp://mediamtx:8554',
};

describe('resolveWorkerStreamUrls', () => {
  describe('interruptor apagado', () => {
    it.each([
      ['sin la variable', {}],
      ['false', { WORKERS_READ_FROM_MEDIAMTX: 'false' }],
      ['vacía', { WORKERS_READ_FROM_MEDIAMTX: '  ' }],
    ])('%s: URL de origen, sin sub-stream', (_case, env) => {
      expect(
        resolveWorkerStreamUrls(
          {
            cameraId: CAM,
            sourceUrl: ORIGIN_HD,
            mount: 'porton',
            withSubStream: true,
          },
          env,
        ),
      ).toEqual({ rtspUrl: ORIGIN_HD });
    });

    it('cámara sin fuente: URL vacía (como antes)', () => {
      expect(
        resolveWorkerStreamUrls(
          {
            cameraId: CAM,
            sourceUrl: null,
            mount: 'porton',
            withSubStream: true,
          },
          {},
        ),
      ).toEqual({ rtspUrl: '' });
    });

    it('ignora el secreto de visión aunque esté configurado', () => {
      const urls = resolveWorkerStreamUrls(
        {
          cameraId: CAM,
          sourceUrl: ORIGIN_HD,
          mount: 'porton',
          withSubStream: true,
        },
        { MEDIAMTX_VISION_SECRET: SECRET },
      );

      expect(JSON.stringify(urls)).not.toContain('vigilia-vision');
    });
  });

  describe('interruptor encendido', () => {
    it('LPR con sub derivable: URL central principal y sub, cada una con el HMAC de SU path', () => {
      const urls = resolveWorkerStreamUrls(
        {
          cameraId: CAM,
          sourceUrl: ORIGIN_HD,
          mount: 'porton',
          withSubStream: true,
        },
        ON,
      );

      const main = visionPathPassword(SECRET, CAM, 'porton');
      const sub = visionPathPassword(SECRET, CAM, 'porton__sub');
      expect(main).toMatch(/^[0-9a-f]{64}$/);
      expect(sub).not.toBe(main);
      expect(urls).toEqual({
        rtspUrl: `rtsp://vigilia-vision:${main}@mediamtx:8554/porton`,
        subRtspUrl: `rtsp://vigilia-vision:${sub}@mediamtx:8554/porton__sub`,
      });
    });

    it('NUNCA contiene el secreto maestro (ni crudo ni codificado) y el HMAC es de su path', () => {
      const urls = resolveWorkerStreamUrls(
        {
          cameraId: CAM,
          sourceUrl: ORIGIN_HD,
          mount: 'porton',
          withSubStream: true,
        },
        ON,
      );

      const serialized = JSON.stringify(urls);
      expect(serialized).not.toContain(SECRET);
      expect(serialized).not.toContain(encodeURIComponent(SECRET));
      const main = new URL(urls.rtspUrl);
      expect(main.username).toBe('vigilia-vision');
      expect(main.password).toBe(visionPathPassword(SECRET, CAM, 'porton'));
      expect(main.password).not.toBe(
        new URL(urls.subRtspUrl as string).password,
      );
      expect(main.host).toBe('mediamtx:8554');
      expect(main.pathname).toBe('/porton');
    });

    it('el mismo mount en OTRA cámara (mount reciclado) da otra contraseña', () => {
      const a = new URL(
        resolveWorkerStreamUrls(
          {
            cameraId: CAM,
            sourceUrl: ORIGIN_HD,
            mount: 'porton',
            withSubStream: false,
          },
          ON,
        ).rtspUrl,
      ).password;
      const b = new URL(
        resolveWorkerStreamUrls(
          {
            cameraId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            sourceUrl: ORIGIN_HD,
            mount: 'porton',
            withSubStream: false,
          },
          ON,
        ).rtspUrl,
      ).password;

      expect(a).not.toBe(b);
    });

    it('sin sub derivable en la fuente: solo el principal', () => {
      const urls = resolveWorkerStreamUrls(
        {
          cameraId: CAM,
          sourceUrl: ORIGIN_PLAIN,
          mount: 'porton',
          withSubStream: true,
        },
        ON,
      );

      expect(urls.subRtspUrl).toBeUndefined();
      expect(urls.rtspUrl).toContain('@mediamtx:8554/porton');
    });

    it('Guardián (withSubStream false): nunca sub-stream', () => {
      const urls = resolveWorkerStreamUrls(
        {
          cameraId: CAM,
          sourceUrl: ORIGIN_HD,
          mount: 'porton',
          withSubStream: false,
        },
        ON,
      );

      expect(urls.subRtspUrl).toBeUndefined();
    });

    it('nunca contiene la URL de origen (host, usuario ni clave de la cámara)', () => {
      const urls = resolveWorkerStreamUrls(
        {
          cameraId: CAM,
          sourceUrl: ORIGIN_HD,
          mount: 'porton',
          withSubStream: true,
        },
        ON,
      );

      const serialized = JSON.stringify(urls);
      expect(serialized).not.toContain('100.83.23.95');
      expect(serialized).not.toContain('secreto');
      expect(serialized).not.toContain('admin');
    });

    it('usa el host de MEDIAMTX_RTSP_URL (barra final tolerada) o el default loopback', () => {
      const withSlash = resolveWorkerStreamUrls(
        {
          cameraId: CAM,
          sourceUrl: ORIGIN_HD,
          mount: 'porton',
          withSubStream: false,
        },
        { ...ON, MEDIAMTX_RTSP_URL: 'rtsp://mediamtx:8554/' },
      );
      const defaulted = resolveWorkerStreamUrls(
        {
          cameraId: CAM,
          sourceUrl: ORIGIN_HD,
          mount: 'porton',
          withSubStream: false,
        },
        { ...ON, MEDIAMTX_RTSP_URL: undefined },
      );

      expect(withSlash.rtspUrl).toMatch(/@mediamtx:8554\/porton$/);
      expect(defaulted.rtspUrl).toMatch(/@127\.0\.0\.1:8554\/porton$/);
    });

    it('cámara sin fuente: URL vacía (no hay path registrado al que apuntar)', () => {
      expect(
        resolveWorkerStreamUrls(
          {
            cameraId: CAM,
            sourceUrl: null,
            mount: 'porton',
            withSubStream: true,
          },
          ON,
        ),
      ).toEqual({ rtspUrl: '' });
    });

    it('mount con id (cámara sin mountPath) también se arma', () => {
      const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
      const urls = resolveWorkerStreamUrls(
        { cameraId: CAM, sourceUrl: ORIGIN_HD, mount: id, withSubStream: true },
        ON,
      );

      expect(urls.rtspUrl).toMatch(new RegExp(`/${id}$`));
      expect(urls.subRtspUrl).toMatch(new RegExp(`/${id}__sub$`));
    });

    it.each([undefined, '', '   '])(
      'sin MEDIAMTX_VISION_SECRET (%p): lanza, jamás cae a la URL de origen',
      (secret) => {
        expect(() =>
          resolveWorkerStreamUrls(
            {
              cameraId: CAM,
              sourceUrl: ORIGIN_HD,
              mount: 'porton',
              withSubStream: true,
            },
            { ...ON, MEDIAMTX_VISION_SECRET: secret },
          ),
        ).toThrow('MEDIAMTX_VISION_SECRET');
      },
    );
  });
});
