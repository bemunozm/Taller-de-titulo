import {
  describeMediamtxErrorBody,
  redactUrlCredentials,
} from './mediamtx-redaction.util';

const SECRET_ENCODED = 'Vq8Zt3Lm6Rx1Nw5Kp9Bd2Fs7Gy4JaTe%2F%2B%3D';
const URL_MAIN = `rtsp://vigilia-vision:${SECRET_ENCODED}@mediamtx:8554/porton`;
const URL_SUB = `rtsp://vigilia-vision:${SECRET_ENCODED}@mediamtx:8554/porton__sub`;

describe('redacción de las URLs del lector de visión', () => {
  it.each([URL_MAIN, URL_SUB])(
    'una URL con el secreto codificado queda sin credenciales: %s',
    (url) => {
      const out = redactUrlCredentials(`fallo al abrir ${url} (timeout)`);

      expect(out).not.toContain(SECRET_ENCODED);
      expect(out).not.toContain('vigilia-vision');
      expect(out).not.toContain('porton');
    },
  );

  it('un error de MediaMTX que cita la fuente no filtra el secreto', () => {
    const body = { error: `invalid source: '${URL_SUB}'` };

    const summary = describeMediamtxErrorBody(body) ?? '';

    expect(summary).not.toContain(SECRET_ENCODED);
    expect(summary).not.toContain('vigilia-vision');
  });

  it('el secreto sin codificar (con / y +) tampoco se filtra', () => {
    const raw = 'rtsp://vigilia-vision:Vq8Zt3/Lm6+Rx1=@mediamtx:8554/porton';

    const out = redactUrlCredentials(`error ${raw}`);

    expect(out).not.toContain('Vq8Zt3');
    expect(out).not.toContain('Lm6+Rx1');
  });
});
