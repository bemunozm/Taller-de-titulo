import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { unitEmbedding } from '../test-utils/face-fixtures';
import { BIOMETRIC_CONSENT_TEXT_VERSION } from './biometric-consent-version';
import {
  EMBEDDING_BYTES,
  MAX_CAMERA_CONFIRMED_PER_PERSON,
  MAX_DERIVED_PER_PERSON,
  MAX_ENROLLMENTS,
  MAX_VECTORS_PER_PERSON,
} from './biometrics.constants';
import { FACE_GALLERY_MAX_PEOPLE } from './face-identification.constants';
import type { BiometricsRepository } from './biometrics.repository';
import {
  FaceGalleryService,
  faceGalleryVersion,
  groupByPerson,
} from './face-gallery.service';

const ORG = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const U1 = 'a0000000-0000-4000-8000-000000000001';
const U2 = 'a0000000-0000-4000-8000-000000000002';
const T = new Date('2026-12-10T12:00:00Z');

function pose(id: string, userId: string, seed = 1, createdAt = T) {
  return {
    id,
    userId,
    createdAt,
    source: 'selfie' as const,
    embedding: unitEmbedding(seed),
  };
}

describe('faceGalleryVersion', () => {
  const base = [
    { id: 'p1', createdAt: T },
    { id: 'p2', createdAt: T },
  ];
  const version = faceGalleryVersion(ORG, 'm', '1.0', base);

  it('es sha256 hex (64 caracteres) y estable, sin importar el orden', () => {
    expect(version).toMatch(/^[0-9a-f]{64}$/);
    expect(faceGalleryVersion(ORG, 'm', '1.0', [...base].reverse())).toBe(
      version,
    );
  });

  it.each([
    ['un alta', [...base, { id: 'p3', createdAt: T }], 'm', '1.0', ORG],
    ['una baja o revocación', base.slice(0, 1), 'm', '1.0', ORG],
    [
      'una pose reemplazada (fecha distinta)',
      [base[0], { id: 'p2', createdAt: new Date(T.getTime() + 1) }],
      'm',
      '1.0',
      ORG,
    ],
    ['otro modelo', base, 'm2', '1.0', ORG],
    ['otra versión del texto', base, 'm', '2.0', ORG],
    ['otro condominio', base, 'm', '1.0', 'otro'],
  ])('cambia ante %s', (_name, poses, model, textVersion, org) => {
    expect(faceGalleryVersion(org, model, textVersion, poses)).not.toBe(
      version,
    );
  });
});

describe('groupByPerson', () => {
  it('agrupa por persona, en base64 de exactamente 2048 bytes, con tope por persona', () => {
    const rows = Array.from({ length: MAX_ENROLLMENTS + 3 }, (_, i) =>
      pose(`p${i}`, U1, i + 1),
    );
    rows.push(pose('q1', U2, 99));

    const people = groupByPerson(rows);

    expect(people.map((p) => p.userId)).toEqual([U1, U2]);
    expect(people[0].vectors).toHaveLength(MAX_ENROLLMENTS);
    for (const v of people[1].vectors) {
      expect(Buffer.from(v, 'base64')).toHaveLength(EMBEDDING_BYTES);
    }
  });
});

describe('groupByPerson: fuentes y topes', () => {
  const row = (
    id: string,
    userId: string,
    source: 'selfie' | 'camera_confirmed' | 'selfie_derived',
    seed: number,
    ageMs = 0,
  ) => ({
    id,
    userId,
    createdAt: new Date(T.getTime() + ageMs),
    source,
    embedding: unitEmbedding(seed),
  });

  it('las selfies salen primero, luego las de cámara (más recientes primero), luego los derivados', () => {
    const rows = [
      row('s1', U1, 'selfie', 1),
      row('c-old', U1, 'camera_confirmed', 2, 1),
      row('c-new', U1, 'camera_confirmed', 3, 9),
      row('d1', U1, 'selfie_derived', 4),
    ];

    const [person] = groupByPerson(rows);

    expect(person.vectors.map((v) => Buffer.from(v, 'base64'))).toEqual([
      unitEmbedding(1),
      unitEmbedding(3),
      unitEmbedding(2),
      unitEmbedding(4),
    ]);
  });

  it('tope por fuente y persona: 10 de cámara (los más recientes) y 20 derivados', () => {
    const rows = [
      ...Array.from({ length: 14 }, (_, i) =>
        row(`c${i}`, U1, 'camera_confirmed', i + 1, i),
      ),
      ...Array.from({ length: 30 }, (_, i) =>
        row(`d${String(i).padStart(2, '0')}`, U1, 'selfie_derived', 100 + i, i),
      ),
    ];

    const [person] = groupByPerson(rows);

    expect(person.vectors).toHaveLength(
      MAX_CAMERA_CONFIRMED_PER_PERSON + MAX_DERIVED_PER_PERSON,
    );
    // Se queda con los 10 más recientes de cámara (semillas 5..14).
    const camera = person.vectors.slice(0, MAX_CAMERA_CONFIRMED_PER_PERSON);
    expect(camera.map((v) => Buffer.from(v, 'base64'))).toEqual(
      Array.from({ length: 10 }, (_, i) => unitEmbedding(14 - i)),
    );
    expect(person.vectors.length).toBeLessThanOrEqual(MAX_VECTORS_PER_PERSON);
  });

  it('con el tope total de la galería se descartan primero los derivados y luego los de cámara; las selfies nunca', () => {
    const rows = [
      row('s1', U1, 'selfie', 1),
      row('s2', U2, 'selfie', 2),
      row('c1', U1, 'camera_confirmed', 3),
      row('c2', U2, 'camera_confirmed', 4),
      row('d1', U1, 'selfie_derived', 5),
      row('d2', U2, 'selfie_derived', 6),
    ];

    const people = groupByPerson(rows, 3);

    // 2 selfies + 1 de cámara (cabe una sola) y ningún derivado.
    expect(people.flatMap((p) => p.vectors)).toHaveLength(3);
    expect(
      people.flatMap((p) => p.vectors).map((v) => Buffer.from(v, 'base64')),
    ).toEqual(expect.arrayContaining([unitEmbedding(1), unitEmbedding(2)]));
    const none = groupByPerson(rows, 1);
    expect(none.flatMap((p) => p.vectors)).toHaveLength(2);
  });
});

describe('FaceGalleryService', () => {
  const execute = jest.fn();
  const repo = { execute } as unknown as BiometricsRepository;
  const config = (enabled: string | undefined) =>
    ({ get: () => enabled }) as unknown as ConfigService;

  /** Respuestas de las consultas de elegibilidad, en orden; la de cámaras shadow se resuelve aparte. */
  let eligibility: unknown[][] = [];
  let shadowCameras: Array<{ ok: number }> = [{ ok: 1 }];
  const eligibilityCalls = (): Array<[string, unknown[]]> =>
    (execute.mock.calls as Array<[string, unknown[]]>).filter(
      (call) => !call[0].includes('FROM "camera"'),
    );

  beforeEach(() => {
    execute.mockReset();
    eligibility = [];
    shadowCameras = [{ ok: 1 }];
    execute.mockImplementation((sql: string) =>
      Promise.resolve(
        sql.includes('FROM "camera"')
          ? shadowCameras
          : (eligibility.shift() ?? []),
      ),
    );
  });

  it('con la función apagada: galería vacía con su versión y sin consultar la base', async () => {
    const service = new FaceGalleryService(config('false'), repo);

    const result = await service.getGallery(ORG, 'm');

    expect(result).toEqual({
      version: faceGalleryVersion(ORG, 'm', BIOMETRIC_CONSENT_TEXT_VERSION, []),
      model: 'm',
      people: [],
    });
    expect(eligibilityCalls()).toHaveLength(0);
  });

  it('sin ninguna cámara del condominio en shadow: galería vacía con su versión y sin cargar vectores', async () => {
    shadowCameras = [];
    eligibility = [[{ id: 'p1', userId: U1, createdAt: T, source: 'selfie' }]];
    const service = new FaceGalleryService(config('true'), repo);

    const result = await service.getGallery(ORG, 'm');

    expect(result).toEqual({
      version: faceGalleryVersion(ORG, 'm', BIOMETRIC_CONSENT_TEXT_VERSION, []),
      model: 'm',
      people: [],
    });
    expect(eligibilityCalls()).toHaveLength(0);
    // La consulta de cámaras va acotada al condominio y al nivel shadow.
    const [sql, params] = execute.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("'shadow'");
    expect(params).toEqual([ORG]);
  });

  it('al encenderse la primera cámara shadow la versión cambia (el worker la baja)', async () => {
    shadowCameras = [];
    const service = new FaceGalleryService(config('true'), repo);
    const off = await service.getGallery(ORG, 'm');
    shadowCameras = [{ ok: 1 }];
    eligibility = [
      [{ id: 'p1', userId: U1, createdAt: T, source: 'selfie' }],
      [pose('p1', U1, 5)],
    ];

    const on = await service.getGallery(ORG, 'm', off.version);

    expect(on.version).not.toBe(off.version);
    expect(on).toMatchObject({ people: [{ userId: U1 }] });
  });

  it('con más de 2000 personas recorta al tope y registra UN warning sin datos personales', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const rows = Array.from(
      { length: FACE_GALLERY_MAX_PEOPLE + 1 },
      (_, i) => ({
        id: `p${i}`,
        userId: `u-${String(i).padStart(5, '0')}`,
        createdAt: T,
        source: 'selfie',
      }),
    );
    eligibility = [
      rows,
      rows.map((row) => ({ ...row, embedding: unitEmbedding(1) })),
    ];
    const service = new FaceGalleryService(config('true'), repo);

    const result = await service.getGallery(ORG, 'm', 'otra');

    expect('people' in result && result.people).toHaveLength(
      FACE_GALLERY_MAX_PEOPLE,
    );
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).not.toMatch(/u-0/);
    expect(message).not.toContain(ORG);
    warn.mockRestore();
  });

  it('con la versión vigente responde unchanged y NO carga los vectores', async () => {
    eligibility = [[{ id: 'p1', userId: U1, createdAt: T, source: 'selfie' }]];
    const service = new FaceGalleryService(config('true'), repo);
    const version = faceGalleryVersion(
      ORG,
      'm',
      BIOMETRIC_CONSENT_TEXT_VERSION,
      [{ id: 'p1', createdAt: T }],
    );

    const result = await service.getGallery(ORG, 'm', version);

    expect(result).toEqual({ version, model: 'm', unchanged: true });
    expect(eligibilityCalls()).toHaveLength(1);
    expect(eligibilityCalls()[0][0]).not.toContain('"embedding",');
  });

  it('con otra versión entrega personas y vectores, y la versión de lo entregado', async () => {
    eligibility = [
      [{ id: 'p1', userId: U1, createdAt: T, source: 'selfie' }],
      [pose('p1', U1, 5)],
    ];
    const service = new FaceGalleryService(config('true'), repo);

    const result = await service.getGallery(ORG, 'm', 'vieja');

    expect(result).toMatchObject({ model: 'm', people: [{ userId: U1 }] });
    expect('people' in result && result.people[0].vectors).toHaveLength(1);
    expect(result.version).toBe(
      faceGalleryVersion(ORG, 'm', BIOMETRIC_CONSENT_TEXT_VERSION, [
        { id: 'p1', createdAt: T },
      ]),
    );
  });

  describe('fuentes de vectores (selfie, cámara, derivados)', () => {
    const sourcesOf = (call: [string, unknown[]]) => call[1][6] as string[];

    it('sin el interruptor de derivados pide selfie y camera_confirmed (NO selfie_derived)', async () => {
      eligibility = [[]];
      const onlyEnrollment = {
        get: (name: string) =>
          name === 'FACE_ENROLLMENT_ENABLED' ? 'true' : undefined,
      } as unknown as ConfigService;
      const service = new FaceGalleryService(onlyEnrollment, repo);

      await service.getGallery(ORG, 'm', 'otra');

      expect(sourcesOf(eligibilityCalls()[0])).toEqual([
        'selfie',
        'camera_confirmed',
      ]);
    });

    it('con FACE_GALLERY_DERIVED_ENABLED encendido también pide selfie_derived', async () => {
      eligibility = [[]];
      const enabledBoth = {
        get: (name: string) =>
          name === 'FACE_GALLERY_DERIVED_ENABLED' ||
          name === 'FACE_ENROLLMENT_ENABLED'
            ? 'true'
            : undefined,
      } as unknown as ConfigService;
      const service = new FaceGalleryService(enabledBoth, repo);

      await service.getGallery(ORG, 'm', 'otra');

      expect(sourcesOf(eligibilityCalls()[0])).toEqual([
        'selfie',
        'camera_confirmed',
        'selfie_derived',
      ]);
    });

    it('la entrega junta selfies, vectores de cámara y derivados de una persona, por prioridad', async () => {
      const at = (n: number) => new Date(T.getTime() + n);
      const rows = [
        { ...pose('a', U1, 1, at(1)), source: 'selfie' as const },
        { ...pose('d', U1, 2, at(4)), source: 'selfie_derived' as const },
        { ...pose('c', U1, 3, at(3)), source: 'camera_confirmed' as const },
      ];
      eligibility = [
        rows.map(({ id, userId, createdAt, source }) => ({
          id,
          userId,
          createdAt,
          source,
        })),
        rows,
      ];
      const service = new FaceGalleryService(config('true'), repo);

      const result = await service.getGallery(ORG, 'm', 'otra');

      // (config('true') enciende todo, incluidos los derivados.)
      expect('people' in result && result.people[0].vectors).toEqual([
        unitEmbedding(1).toString('base64'),
        unitEmbedding(3).toString('base64'),
        unitEmbedding(2).toString('base64'),
      ]);
    });
  });

  it('sin personas elegibles: people vacío (aunque el cliente tenga otra versión)', async () => {
    eligibility = [[]];
    const service = new FaceGalleryService(config('true'), repo);

    const result = await service.getGallery(ORG, 'm', 'otra');

    expect(result).toMatchObject({ people: [] });
  });
});
