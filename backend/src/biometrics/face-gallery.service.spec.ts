import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { unitEmbedding } from '../test-utils/face-fixtures';
import { BIOMETRIC_CONSENT_TEXT_VERSION } from './biometric-consent-version';
import { EMBEDDING_BYTES, MAX_ENROLLMENTS } from './biometrics.constants';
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
  return { id, userId, createdAt, embedding: unitEmbedding(seed) };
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
    ['otra versión del texto', base, 'm', '1.1', ORG],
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

  it('FACE_ENROLLMENT_PILOT_ONLY NO toca la galería: depende solo del interruptor global', async () => {
    eligibility = [[{ id: 'p1', userId: U1, createdAt: T }]];
    const piloted = {
      get: (name: string) =>
        name === 'FACE_ENROLLMENT_ENABLED'
          ? 'true'
          : name === 'FACE_ENROLLMENT_PILOT_ONLY'
            ? 'true'
            : undefined,
    } as unknown as ConfigService;
    const service = new FaceGalleryService(piloted, repo);

    await service.getGallery(ORG, 'm');

    // Con el piloto restringido igual se consulta a los registrados.
    expect(eligibilityCalls().length).toBeGreaterThan(0);
  });

  it('sin ninguna cámara del condominio en shadow: galería vacía con su versión y sin cargar vectores', async () => {
    shadowCameras = [];
    eligibility = [[{ id: 'p1', userId: U1, createdAt: T }]];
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
      [{ id: 'p1', userId: U1, createdAt: T }],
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
    eligibility = [[{ id: 'p1', userId: U1, createdAt: T }]];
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
      [{ id: 'p1', userId: U1, createdAt: T }],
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

  it('sin personas elegibles: people vacío (aunque el cliente tenga otra versión)', async () => {
    eligibility = [[]];
    const service = new FaceGalleryService(config('true'), repo);

    const result = await service.getGallery(ORG, 'm', 'otra');

    expect(result).toMatchObject({ people: [] });
  });
});
