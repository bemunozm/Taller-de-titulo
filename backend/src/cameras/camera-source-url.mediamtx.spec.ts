import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateCameraDto } from './dto/create-camera.dto';
import {
  CAMERA_SOURCE_POINTS_AT_MEDIAMTX_MESSAGE,
  isAllowedCameraSourceUrl,
  pointsAtOwnMediamtx,
} from './camera-source-url';

const ENV_KEYS = [
  'WORKERS_READ_FROM_MEDIAMTX',
  'MEDIAMTX_RTSP_URL',
  'MEDIAMTX_AUTH_ALLOWED_IPS',
] as const;

describe('origen de cámara que apunta al propio MediaMTX', () => {
  const previous: Record<string, string | undefined> = {};

  beforeAll(() => {
    for (const key of ENV_KEYS) previous[key] = process.env[key];
  });
  afterAll(() => {
    for (const key of ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  beforeEach(() => {
    process.env.WORKERS_READ_FROM_MEDIAMTX = 'true';
    process.env.MEDIAMTX_RTSP_URL = 'rtsp://mediamtx:8554';
    process.env.MEDIAMTX_AUTH_ALLOWED_IPS = '172.30.0.10';
  });

  it.each([
    'rtsp://vigilia-vision:abc@mediamtx:8554/otro-mount',
    'rtsp://vigilia-vision@100.83.23.95:8554/porton-hd',
    'rtsp://VIGILIA-VISION:abc@relay:8554/x',
    'rtsp://vigilia%2Dvision:abc@relay:8554/x',
    'rtsp://mediamtx:8554/porton',
    'rtsp://MediaMTX:8554/porton',
    'rtsp://relay-reader:x@mediamtx:8554/porton',
    'rtsp://127.0.0.1:8554/porton',
    'rtsp://localhost:8554/porton',
    'rtsp://[::1]:8554/porton',
    'rtsps://u:p@LOCALHOST:8554/porton',
  ])('rechaza %s', (url) => {
    expect(pointsAtOwnMediamtx(url)).toBe(true);
    expect(isAllowedCameraSourceUrl(url)).toBe(false);
  });

  it.each([
    'rtsp://relay-reader:x@100.83.23.95:8554/porton-hd',
    'rtsp://admin:clave@192.168.1.64:554/Streaming/Channels/101',
    'rtsp://admin:clave@10.0.0.7/stream',
    'rtsp://u:p@172.30.0.99:8554/x',
    'rtsp://mediamtx:9000/porton',
    'rtsp://127.0.0.1:9000/porton',
    'rtsp://otro-host:8554/porton',
    'rtsps://u:p@relay:322/porton',
  ])('acepta %s (redes privadas y Tailscale no se bloquean)', (url) => {
    expect(pointsAtOwnMediamtx(url)).toBe(false);
    expect(isAllowedCameraSourceUrl(url)).toBe(true);
  });

  it.each([
    ['punto final del FQDN', 'rtsp://mediamtx.:8554/x'],
    ['punto final y mayúsculas', 'rtsp://MediaMTX.:8554/x'],
    ['IP del contenedor de MediaMTX', 'rtsp://172.30.0.10:8554/x'],
    ['loopback 127.0.0.2', 'rtsp://127.0.0.2:8554/x'],
    ['loopback 127.255.255.254', 'rtsp://127.255.255.254:8554/x'],
    ['0.0.0.0', 'rtsp://0.0.0.0:8554/x'],
    ['::', 'rtsp://[::]:8554/x'],
    ['::1 extendido', 'rtsp://[0:0:0:0:0:0:0:1]:8554/x'],
    ['IPv4 mapeada a loopback', 'rtsp://[::ffff:127.0.0.1]:8554/x'],
    ['IPv4 mapeada a loopback (hex)', 'rtsp://[::ffff:7f00:1]:8554/x'],
    ['IPv4 mapeada a la IP de MediaMTX', 'rtsp://[::ffff:172.30.0.10]:8554/x'],
    ['localhost con punto final', 'rtsp://localhost.:8554/x'],
    ['rtsps con el puerto del MediaMTX', 'rtsps://172.30.0.10:8554/x'],
  ])('rechaza otra forma del mismo destino: %s', (_case, url) => {
    expect(pointsAtOwnMediamtx(url)).toBe(true);
    expect(isAllowedCameraSourceUrl(url)).toBe(false);
  });

  it.each([
    'rtsp://relay-reader:x@100.83.23.95:8554/porton-hd',
    'rtsp://192.168.1.50:554/x',
    'rtsp://172.30.0.11:8554/x',
    'rtsp://172.30.0.10:554/x',
    'rtsp://[::ffff:10.0.0.5]:8554/x',
    'rtsp://relay.example.com.:8554/x',
  ])('sigue aceptando %s', (url) => {
    expect(pointsAtOwnMediamtx(url)).toBe(false);
    expect(isAllowedCameraSourceUrl(url)).toBe(true);
  });

  it('el puerto por defecto de rtsp (554) no se confunde con el 8554', () => {
    expect(pointsAtOwnMediamtx('rtsp://mediamtx/porton')).toBe(false);
  });

  it('con MEDIAMTX_RTSP_URL por defecto (127.0.0.1:8554) rechaza localhost:8554', () => {
    delete process.env.MEDIAMTX_RTSP_URL;
    expect(pointsAtOwnMediamtx('rtsp://localhost:8554/x')).toBe(true);
    expect(pointsAtOwnMediamtx('rtsp://127.0.0.1:8554/x')).toBe(true);
  });

  it('sin el interruptor solo se rechaza el usuario interno (no hay lectores internos que abusar)', () => {
    process.env.WORKERS_READ_FROM_MEDIAMTX = 'false';
    expect(pointsAtOwnMediamtx('rtsp://mediamtx:8554/porton')).toBe(false);
    expect(pointsAtOwnMediamtx('rtsp://127.0.0.1:8554/porton')).toBe(false);
    expect(
      pointsAtOwnMediamtx('rtsp://vigilia-vision:x@relay:8554/porton'),
    ).toBe(true);
  });

  it('el DTO de creación devuelve un mensaje claro que no cita la URL', async () => {
    const url = 'rtsp://vigilia-vision:Sup3rSecreta@mediamtx:8554/otro';
    const dto = plainToInstance(CreateCameraDto, {
      name: 'Cam',
      sourceUrl: url,
      roleIds: [],
    });

    const errors = await validate(dto);
    const message = JSON.stringify(
      errors
        .filter((e) => e.property === 'sourceUrl')
        .map((e) => e.constraints),
    );

    expect(message).toContain('no puede apuntar al servidor de video');
    expect(message).not.toContain('Sup3rSecreta');
    expect(CAMERA_SOURCE_POINTS_AT_MEDIAMTX_MESSAGE).not.toContain('rtsp://');
  });
});
