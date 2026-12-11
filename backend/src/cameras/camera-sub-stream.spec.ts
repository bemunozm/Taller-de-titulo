import {
  baseMountOfSub,
  companionSubSource,
  deriveSubstreamUrl,
  isPreviewSubStreamEnabled,
  previewSubSource,
  subMountOf,
  SUB_PATH_SUFFIX,
} from './camera-sub-stream';

describe('deriveSubstreamUrl (equivalente a lpr/tests/test_rest_mode.py)', () => {
  it.each([
    [
      'rtsp://u:p%40ss@relay:8554/porton-hd',
      'rtsp://u:p%40ss@relay:8554/porton',
    ],
    [
      'rtsp://relay:8554/live/estacionamiento-03-hd',
      'rtsp://relay:8554/live/estacionamiento-03',
    ],
    ['rtsp://relay:8554/porton-HD/', 'rtsp://relay:8554/porton/'],
    ['rtsp://relay:8554/porton-hd?x=1', 'rtsp://relay:8554/porton?x=1'],
  ])('%s -> %s', (url, expected) => {
    expect(deriveSubstreamUrl(url)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    '',
    'rtsp://relay:8554/porton',
    'rtsp://relay:8554/-hd',
    'rtsp://relay:8554/',
    'rtsp://relay:8554',
    'no-es-una-url-hd',
    'rtsp://relay:8554/hd-porton',
  ])('sin sub-stream derivable: %p', (url) => {
    expect(deriveSubstreamUrl(url)).toBeNull();
  });

  it('conserva credenciales y host byte a byte (sin reserializar)', () => {
    const url = 'rtsps://adm%2Fin:p%3Dw@Relay.Local:8322/Porton-hd#frag';
    expect(deriveSubstreamUrl(url)).toBe(
      'rtsps://adm%2Fin:p%3Dw@Relay.Local:8322/Porton#frag',
    );
  });

  it('solo toca el último segmento', () => {
    expect(deriveSubstreamUrl('rtsp://relay/a-hd/b-hd')).toBe(
      'rtsp://relay/a-hd/b',
    );
    expect(deriveSubstreamUrl('rtsp://relay/a-hd/b')).toBeNull();
  });
});

describe('path compañero', () => {
  it('usa el sufijo __sub', () => {
    expect(SUB_PATH_SUFFIX).toBe('__sub');
    expect(subMountOf('porton')).toBe('porton__sub');
  });

  it('baseMountOfSub invierte subMountOf', () => {
    expect(baseMountOfSub('porton__sub')).toBe('porton');
    expect(baseMountOfSub(subMountOf('a-b-1'))).toBe('a-b-1');
  });

  it('un path que no es compañero (o es solo el sufijo) devuelve null', () => {
    expect(baseMountOfSub('porton')).toBeNull();
    expect(baseMountOfSub('__sub')).toBeNull();
    expect(baseMountOfSub('')).toBeNull();
  });

  it('un mount generado por slugify jamás termina en __sub', () => {
    // slugify solo produce [a-z0-9-]: no hay `_` posible.
    const slug = (name: string): string =>
      name
        .toLowerCase()
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '');
    for (const name of ['Portón__sub', 'a__sub', '__sub', 'x_y__sub']) {
      expect(slug(name)).not.toContain('_');
      expect(baseMountOfSub(slug(name))).toBeNull();
    }
  });
});

describe('companionSubSource / previewSubSource (criterio único del path compañero)', () => {
  const SOURCE_HD = 'rtsp://admin:pw@10.0.0.1/a-hd';
  const SOURCE_SUB = 'rtsp://admin:pw@10.0.0.1/a';
  const BASE = { CAMERAS_REGISTER_IN_MEDIAMTX: 'true' };
  const active = { active: true, enableLpr: false };
  const activeLpr = { active: true, enableLpr: true };

  it('isPreviewSubStreamEnabled: default true, "false" apaga, requiere el registro automático', () => {
    expect(isPreviewSubStreamEnabled(BASE)).toBe(true);
    expect(
      isPreviewSubStreamEnabled({ ...BASE, CAMERAS_PREVIEW_SUB_STREAM: '' }),
    ).toBe(true);
    expect(
      isPreviewSubStreamEnabled({
        ...BASE,
        CAMERAS_PREVIEW_SUB_STREAM: 'true',
      }),
    ).toBe(true);
    expect(
      isPreviewSubStreamEnabled({
        ...BASE,
        CAMERAS_PREVIEW_SUB_STREAM: 'false',
      }),
    ).toBe(false);
    expect(isPreviewSubStreamEnabled({})).toBe(false);
    expect(
      isPreviewSubStreamEnabled({ CAMERAS_REGISTER_IN_MEDIAMTX: 'false' }),
    ).toBe(false);
  });

  it('vista previa encendida: toda cámara activa con sub derivable, con o sin LPR', () => {
    expect(companionSubSource(active, SOURCE_HD, BASE)).toBe(SOURCE_SUB);
    expect(companionSubSource(activeLpr, SOURCE_HD, BASE)).toBe(SOURCE_SUB);
    expect(previewSubSource(active, SOURCE_HD, BASE)).toBe(SOURCE_SUB);
  });

  it('cámara inactiva, origen sin sub o ausente: ninguno', () => {
    expect(
      companionSubSource({ active: false, enableLpr: true }, SOURCE_HD, BASE),
    ).toBeNull();
    expect(companionSubSource(active, SOURCE_SUB, BASE)).toBeNull();
    expect(companionSubSource(active, null, BASE)).toBeNull();
  });

  it('un sub que apunta al propio MediaMTX no se ofrece', () => {
    expect(
      companionSubSource(
        active,
        'rtsp://vigilia-vision:x@mediamtx:8554/cam-hd',
        BASE,
      ),
    ).toBeNull();
  });

  it('vista previa apagada: solo el LPR con visión central conserva el compañero', () => {
    const off = { ...BASE, CAMERAS_PREVIEW_SUB_STREAM: 'false' };
    const offVision = { ...off, WORKERS_READ_FROM_MEDIAMTX: 'true' };

    expect(companionSubSource(active, SOURCE_HD, off)).toBeNull();
    expect(companionSubSource(activeLpr, SOURCE_HD, off)).toBeNull();
    expect(companionSubSource(active, SOURCE_HD, offVision)).toBeNull();
    expect(companionSubSource(activeLpr, SOURCE_HD, offVision)).toBe(
      SOURCE_SUB,
    );
    // ...pero la app no lo ve: previewSubSource exige la vista previa.
    expect(previewSubSource(activeLpr, SOURCE_HD, offVision)).toBeNull();
  });

  it('sin registro automático nada se registra (función inerte)', () => {
    expect(companionSubSource(active, SOURCE_HD, {})).toBeNull();
    expect(
      companionSubSource(activeLpr, SOURCE_HD, {
        WORKERS_READ_FROM_MEDIAMTX: 'true',
      }),
    ).toBeNull();
    expect(previewSubSource(active, SOURCE_HD, {})).toBeNull();
  });
});
