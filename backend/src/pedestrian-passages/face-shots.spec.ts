import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { headerJpeg } from '../test-utils/face-fixtures';
import { CreatePedestrianPassageDto } from './dto/create-pedestrian-passage.dto';
import {
  sanitizeAggregation,
  sanitizeCrops,
  sanitizeFaceShots,
} from './face-shots';

const b64 = (bytes: Buffer) => bytes.toString('base64');
const shot = (overrides: Record<string, unknown> = {}) => ({
  jpeg_b64: b64(headerJpeg()),
  quality: 0.7,
  det_score: 0.9,
  norm: 21,
  dt: -0.3,
  ...overrides,
});
const U1 = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

describe('sanitizeFaceShots', () => {
  let discards: string[];
  const onDiscard = (reason: string) => discards.push(reason);
  beforeEach(() => {
    discards = [];
  });

  it('sin recortes devuelve vacío sin avisos', () => {
    for (const raw of [undefined, null, []]) {
      expect(sanitizeFaceShots(raw, onDiscard)).toEqual({
        shots: [],
        keptIndexes: [],
        receivedCount: 0,
      });
    }
    expect(discards).toEqual([]);
  });

  it('decodifica en orden, con su posición y metadatos (norm ausente = null)', () => {
    const out = sanitizeFaceShots(
      [shot(), shot({ norm: undefined, dt: 1.5 })],
      onDiscard,
    );
    expect(out.shots.map((s) => s.position)).toEqual([0, 1]);
    expect(out.keptIndexes).toEqual([0, 1]);
    expect(out.shots[0].bytes).toEqual(headerJpeg());
    expect(out.shots[1]).toMatchObject({
      norm: null,
      dt: 1.5,
      quality: 0.7,
      detScore: 0.9,
    });
    expect(discards).toEqual([]);
  });

  it.each([
    ['no es base64 de JPEG', shot({ jpeg_b64: 'Zm9vYmFy' })],
    [
      'con prefijo data:',
      shot({ jpeg_b64: 'data:image/jpeg;base64,' + b64(headerJpeg()) }),
    ],
    ['de otro tamaño', shot({ jpeg_b64: b64(headerJpeg(111, 112)) })],
    [
      'con cabeceras rotas',
      shot({
        jpeg_b64: b64(
          Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(40, 1)]),
        ),
      }),
    ],
    [
      'sobre el tope de bytes',
      shot({
        jpeg_b64: b64(Buffer.concat([headerJpeg(), Buffer.alloc(70_000)])),
      }),
    ],
    ['quality fuera de rango', shot({ quality: 1.5 })],
    ['dt fuera de rango', shot({ dt: 9999 })],
    ['norm no numérica', shot({ norm: 'x' })],
    ['no es objeto', 'basura'],
  ])(
    'descarta SOLO el recorte que %s (sin lanzar) y conserva los demás',
    (_n, bad) => {
      const out = sanitizeFaceShots([shot(), bad, shot()], onDiscard);

      expect(out.shots).toHaveLength(2);
      expect(out.keptIndexes).toEqual([0, 2]);
      // Las posiciones se renumeran entre los conservados.
      expect(out.shots.map((s) => s.position)).toEqual([0, 1]);
      expect(out.receivedCount).toBe(3);
      expect(discards).toHaveLength(1);
    },
  );

  it('más de 5: conserva los 5 primeros y descarta el resto', () => {
    const out = sanitizeFaceShots(
      Array.from({ length: 7 }, () => shot()),
      onDiscard,
    );

    expect(out.shots).toHaveLength(5);
    expect(discards).toEqual(['face_shot_over_limit', 'face_shot_over_limit']);
  });

  it('face_shots que no es arreglo: se descarta entero', () => {
    expect(sanitizeFaceShots('x', onDiscard).shots).toEqual([]);
    expect(discards).toEqual(['face_shots_not_an_array']);
  });

  it('el aviso es un motivo fijo: nunca repite el contenido recibido', () => {
    const bad = b64(headerJpeg(10, 10));
    sanitizeFaceShots([shot({ jpeg_b64: bad })], onDiscard);

    expect(discards).toHaveLength(1);
    expect(discards[0]).not.toContain(bad);
  });
});

describe('sanitizeAggregation', () => {
  it('acepta vote, mean y topk; lo demás es null con aviso', () => {
    const discards: string[] = [];
    const report = (r: string) => discards.push(r);
    for (const value of ['vote', 'mean', 'topk']) {
      expect(sanitizeAggregation(value, report)).toBe(value);
    }
    expect(sanitizeAggregation(null, report)).toBeNull();
    expect(sanitizeAggregation(undefined, report)).toBeNull();
    expect(discards).toEqual([]);
    expect(sanitizeAggregation('max', report)).toBeNull();
    expect(sanitizeAggregation(5, report)).toBeNull();
    expect(discards).toHaveLength(2);
  });
});

describe('sanitizeCrops', () => {
  const shotsOf = (received: number, kept: number[]) => ({
    shots: [],
    keptIndexes: kept,
    receivedCount: received,
  });
  const discards: string[] = [];
  const report = (r: string) => discards.push(r);
  beforeEach(() => {
    discards.length = 0;
  });

  it('alinea con los recortes conservados (quita el crop del recorte descartado)', () => {
    const out = sanitizeCrops(
      [
        { top1_user_id: U1, top1: 0.2, top2: 0.1 },
        { top1: 0.9 },
        { top1: 0.3 },
      ],
      shotsOf(3, [0, 2]),
      report,
    );

    expect(out).toEqual([
      { top1_user_id: U1, top1: 0.2, top2: 0.1 },
      { top1_user_id: null, top1: 0.3, top2: null },
    ]);
  });

  it('largo distinto al de los recortes recibidos: se descartan los crops (sin lanzar)', () => {
    expect(
      sanitizeCrops([{ top1: 0.1 }], shotsOf(2, [0, 1]), report),
    ).toBeNull();
    expect(discards).toEqual(['crops_length_mismatch']);
  });

  it('sin recortes en el paso, se aceptan tal cual', () => {
    expect(
      sanitizeCrops([{ top1: 0.1 }, { top1: 0.2 }], shotsOf(0, []), report),
    ).toHaveLength(2);
  });

  it('todos los recortes descartados: no quedan crops', () => {
    expect(sanitizeCrops([{ top1: 0.1 }], shotsOf(1, []), report)).toBeNull();
  });

  it('no es arreglo o pasa de 16: se descartan', () => {
    expect(sanitizeCrops('x', shotsOf(0, []), report)).toBeNull();
    expect(
      sanitizeCrops(
        Array.from({ length: 17 }, () => ({})),
        shotsOf(0, []),
        report,
      ),
    ).toBeNull();
  });

  it('un elemento defectuoso queda como "sin dato" sin tirar a los demás', () => {
    const out = sanitizeCrops(
      [{ top1: 2, top1_user_id: 'no-uuid', otro: 1 }, 'x', { top1: 0.4 }],
      shotsOf(0, []),
      report,
    );

    expect(out).toEqual([
      { top1_user_id: null, top1: null, top2: null },
      { top1_user_id: null, top1: null, top2: null },
      { top1_user_id: null, top1: 0.4, top2: null },
    ]);
  });
});

describe('CreatePedestrianPassageDto: face_shots, aggregation y crops no rechazan el paso', () => {
  const base = { cameraId: 'cam', direction: 'entry', crossedAt: Date.now() };
  const errorsOf = async (extra: Record<string, unknown>) =>
    validate(
      plainToInstance(CreatePedestrianPassageDto, { ...base, ...extra }),
      { whitelist: true, forbidNonWhitelisted: true },
    );
  const identity = (extra: Record<string, unknown> = {}) => ({
    votes: 1,
    frames: 1,
    reason: 'low_score',
    model: 'm',
    galleryVersion: 'v',
    threshold: 0.4,
    minMargin: 0.05,
    ...extra,
  });

  it.each([
    ['6 recortes', { face_shots: Array.from({ length: 6 }, () => shot()) }],
    ['clave desconocida', { face_shots: [{ ...shot(), extra: 1 }] }],
    ['quality fuera de rango', { face_shots: [shot({ quality: 1.5 })] }],
    ['jpeg inválido', { face_shots: [shot({ jpeg_b64: 'xx' })] }],
    ['face_shots no es arreglo', { face_shots: 'x' }],
    ['aggregation desconocida', { identity: identity({ aggregation: 'max' }) }],
    [
      'crops de más',
      { identity: identity({ crops: Array.from({ length: 17 }, () => ({})) }) },
    ],
    [
      'crops con claves desconocidas',
      { identity: identity({ crops: [{ otro: 1 }] }) },
    ],
  ])('el DTO acepta %s (la limpieza es del servicio)', async (_name, extra) => {
    expect(await errorsOf(extra)).toEqual([]);
  });

  it('los campos núcleo de la identidad siguen validándose (400)', async () => {
    expect(
      (await errorsOf({ identity: identity({ threshold: 5 }) })).length,
    ).toBeGreaterThan(0);
    expect(
      (await errorsOf({ identity: identity({ reason: 'nope' }) })).length,
    ).toBeGreaterThan(0);
  });
});
