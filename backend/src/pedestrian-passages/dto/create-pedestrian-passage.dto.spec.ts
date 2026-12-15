import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import {
  CreatePedestrianPassageDto,
  isJpegBase64,
  isPlausibleCrossedAt,
} from './create-pedestrian-passage.dto';
import {
  MAX_CROSSED_AT_FUTURE_SKEW_MS,
  MAX_CROSSED_AT_PAST_AGE_MS,
  MAX_PASSAGE_FACE_B64_LENGTH,
  MAX_PASSAGE_SNAPSHOT_B64_LENGTH,
} from '../pedestrian-passage.types';

/**
 * Contrato compartido de la bitácora peatonal
 * (`contracts/pedestrian-passage.json`, sección `ingest`): el DTO lo prueba
 * contra ese archivo, igual que el worker.
 */
interface IngestContract {
  keys: string[];
  required: string[];
  directions: string[];
  example: Record<string, unknown>;
}

function findContractFile(): string {
  let dir = __dirname;
  for (;;) {
    const candidate = join(dir, 'contracts', 'pedestrian-passage.json');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error('No se encontró contracts/pedestrian-passage.json');
    }
    dir = parent;
  }
}

const ingest = (
  JSON.parse(readFileSync(findContractFile(), 'utf8')) as {
    ingest: IngestContract;
  }
).ingest;

/** El `example` del contrato es ingestable tal cual (su foto es base64 válido). */
const EXAMPLE: Record<string, unknown> = { ...ingest.example };

/** Mismo `ValidationPipe` que main.ts. */
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

function validate(body: unknown): Promise<CreatePedestrianPassageDto> {
  return pipe.transform(body, {
    type: 'body',
    metatype: CreatePedestrianPassageDto,
  }) as Promise<CreatePedestrianPassageDto>;
}

async function messagesFor(body: unknown): Promise<string> {
  try {
    await validate(body);
  } catch (error) {
    if (error instanceof BadRequestException) {
      const response = error.getResponse() as { message: string[] };
      return response.message.join(' | ');
    }
    throw error;
  }
  throw new Error('se esperaba un 400');
}

/** Un JPEG falso pero con base64 válido, de exactamente `chars` caracteres. */
function jpegOfLength(chars: number): string {
  return `/9j/${'A'.repeat(chars - 4)}`;
}

describe('CreatePedestrianPassageDto (contrato pedestrian-passage.json)', () => {
  const EXAMPLE_CROSSED_AT = EXAMPLE.crossedAt as number;
  let now: jest.SpyInstance<number, []>;

  beforeEach(() => {
    // El example lleva una hora fija: el reloj del servidor es esa hora.
    now = jest.spyOn(Date, 'now').mockReturnValue(EXAMPLE_CROSSED_AT + 1_000);
  });

  afterEach(() => {
    now.mockRestore();
  });

  it('el example trae exactamente las claves del contrato', () => {
    expect(Object.keys(EXAMPLE).sort()).toEqual([...ingest.keys].sort());
  });

  it('el example del contrato se acepta', async () => {
    const dto = await validate(EXAMPLE);

    expect(dto).toBeInstanceOf(CreatePedestrianPassageDto);
    expect(dto).toMatchObject({
      cameraId: 'cam-uuid',
      direction: 'entry',
      crossedAt: EXAMPLE_CROSSED_AT,
      trackId: 12,
      confidence: 0.87,
    });
  });

  it("una foto con elipsis ('/9j/4AAQ...') NO es base64 y se rechaza", async () => {
    expect(
      await messagesFor({ ...EXAMPLE, snapshot_jpeg_b64: '/9j/4AAQ...' }),
    ).toMatch(/snapshot_jpeg_b64/);
  });

  it('acepta solo las claves requeridas', async () => {
    const minimal = Object.fromEntries(
      ingest.required.map((key) => [key, EXAMPLE[key]]),
    );

    await expect(validate(minimal)).resolves.toBeDefined();
  });

  it.each(ingest.required)(
    'la clave requerida %s es obligatoria',
    async (key) => {
      const rest: Record<string, unknown> = { ...EXAMPLE };
      delete rest[key];

      expect(await messagesFor(rest)).toContain(key);
    },
  );

  it.each(['trackId', 'confidence', 'snapshot_jpeg_b64'])(
    '%s es opcional y acepta null (un worker que lo manda vacío)',
    async (key) => {
      await expect(
        validate({ ...EXAMPLE, [key]: null }),
      ).resolves.toBeDefined();
    },
  );

  it.each([
    ['meta', { duration_seconds: 3 }],
    ['snapshotJpegB64', 'AAAA'],
    ['organizationId', '11111111-1111-4111-8111-111111111111'],
    ['id', 'x'],
    ['timestamp', 1],
  ])(
    'rechaza la clave desconocida %s (forbidNonWhitelisted)',
    async (key, value) => {
      expect(await messagesFor({ ...EXAMPLE, [key]: value })).toContain(
        `property ${key} should not exist`,
      );
    },
  );

  describe('direction', () => {
    it.each(ingest.directions)('acepta %s', async (direction) => {
      await expect(validate({ ...EXAMPLE, direction })).resolves.toBeDefined();
    });

    it.each(['both', 'unknown', 'ENTRY', '', 1, null])(
      'rechaza %p',
      async (direction) => {
        await expect(validate({ ...EXAMPLE, direction })).rejects.toThrow(
          BadRequestException,
        );
      },
    );
  });

  describe('cameraId', () => {
    it.each([undefined, '', 42, null, ['a'], { a: 1 }, 'x'.repeat(256)])(
      'rechaza %p',
      async (cameraId) => {
        await expect(validate({ ...EXAMPLE, cameraId })).rejects.toThrow(
          BadRequestException,
        );
      },
    );

    it('acepta un UUID, un mountPath y el sufijo _guardia', async () => {
      for (const cameraId of [
        '0f8fad5b-d9cb-469f-a165-70867728950e',
        'acceso-hd',
        'acceso-hd_guardia',
      ]) {
        await expect(validate({ ...EXAMPLE, cameraId })).resolves.toBeDefined();
      }
    });
  });

  describe('crossedAt (ms epoch con tolerancia contra fechas absurdas)', () => {
    it('acepta hasta 5 min en el futuro y hasta 24 h en el pasado (inclusive)', async () => {
      const t = Date.now();
      for (const crossedAt of [
        t,
        t + MAX_CROSSED_AT_FUTURE_SKEW_MS,
        t - MAX_CROSSED_AT_PAST_AGE_MS,
      ]) {
        await expect(
          validate({ ...EXAMPLE, crossedAt }),
        ).resolves.toBeDefined();
      }
    });

    it.each([
      [
        '1 ms más allá de 5 min en el futuro',
        MAX_CROSSED_AT_FUTURE_SKEW_MS + 1,
      ],
      ['1 ms más allá de 24 h atrás', -MAX_CROSSED_AT_PAST_AGE_MS - 1],
      ['un año en el futuro', 365 * 24 * 3_600_000],
      ['10 años atrás', -10 * 365 * 24 * 3_600_000],
    ])('rechaza %s', async (_name, offset) => {
      expect(
        await messagesFor({ ...EXAMPLE, crossedAt: Date.now() + offset }),
      ).toMatch(/crossedAt/);
    });

    it.each([
      ['fraccionario', EXAMPLE_CROSSED_AT + 0.5],
      ['segundos (no ms)', Math.floor(EXAMPLE_CROSSED_AT / 1000)],
      ['texto numérico', String(EXAMPLE_CROSSED_AT)],
      ['ISO', new Date(EXAMPLE_CROSSED_AT).toISOString()],
      ['negativo', -1],
      ['cero', 0],
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ['1e300', 1e300],
      ['null', null],
      ['objeto', {}],
    ])('rechaza %s', async (_name, crossedAt) => {
      await expect(validate({ ...EXAMPLE, crossedAt })).rejects.toThrow(
        BadRequestException,
      );
    });

    it('isPlausibleCrossedAt usa el reloj recibido', () => {
      expect(isPlausibleCrossedAt(1_000, 1_000)).toBe(true);
      expect(
        isPlausibleCrossedAt(1_000 + MAX_CROSSED_AT_FUTURE_SKEW_MS + 1, 1_000),
      ).toBe(false);
    });
  });

  describe('trackId (entero 0..2147483647) y confidence (0..1)', () => {
    it.each([0, 1, 2_147_483_647])('trackId %p se acepta', async (trackId) => {
      await expect(validate({ ...EXAMPLE, trackId })).resolves.toBeDefined();
    });

    it.each([-1, 2_147_483_648, 1.5, '12', Number.NaN, {}])(
      'trackId %p se rechaza',
      async (trackId) => {
        await expect(validate({ ...EXAMPLE, trackId })).rejects.toThrow(
          BadRequestException,
        );
      },
    );

    it.each([0, 0.5, 1])('confidence %p se acepta', async (confidence) => {
      await expect(validate({ ...EXAMPLE, confidence })).resolves.toBeDefined();
    });

    it.each([-0.01, 1.01, 87, '0.9', Number.NaN, Number.POSITIVE_INFINITY])(
      'confidence %p se rechaza',
      async (confidence) => {
        await expect(validate({ ...EXAMPLE, confidence })).rejects.toThrow(
          BadRequestException,
        );
      },
    );
  });

  describe('snapshot_jpeg_b64 (JPEG en base64 sin prefijo data:, con tope)', () => {
    it('acepta un base64 de JPEG, con y sin relleno', async () => {
      for (const snapshot_jpeg_b64 of ['/9j/AAAA', '/9j/AAA=', '/9j/AA==']) {
        await expect(
          validate({ ...EXAMPLE, snapshot_jpeg_b64 }),
        ).resolves.toBeDefined();
      }
    });

    it('acepta exactamente el tope y rechaza uno más', async () => {
      await expect(
        validate({
          ...EXAMPLE,
          snapshot_jpeg_b64: jpegOfLength(MAX_PASSAGE_SNAPSHOT_B64_LENGTH),
        }),
      ).resolves.toBeDefined();
      expect(
        await messagesFor({
          ...EXAMPLE,
          snapshot_jpeg_b64: jpegOfLength(MAX_PASSAGE_SNAPSHOT_B64_LENGTH + 4),
        }),
      ).toMatch(/snapshot_jpeg_b64/);
    });

    it.each([
      ['con prefijo data:', 'data:image/jpeg;base64,/9j/AAAA'],
      ['no es JPEG (PNG)', 'iVBORw0KGgo='],
      ['vacío', ''],
      ['con saltos de línea', '/9j/AAAA\nAAAA'],
      ['con espacios', '/9j/AA AA'],
      ['alfabeto url-safe', '/9j/AA-_'],
      ['largo no múltiplo de 4', '/9j/AAA'],
      ['relleno en medio', '/9j/A=AA'],
      ['relleno de más', '/9j/A==='],
      ['no es texto', 12345],
      ['un arreglo', ['/9j/AAAA']],
    ])('rechaza %s', async (_name, snapshot_jpeg_b64) => {
      await expect(validate({ ...EXAMPLE, snapshot_jpeg_b64 })).rejects.toThrow(
        BadRequestException,
      );
    });

    it('un base64 casi del tope se valida rápido (sin retroceso de regex)', () => {
      const adversarial = `/9j/${'A'.repeat(MAX_PASSAGE_SNAPSHOT_B64_LENGTH - 8)}=!`;
      const started = process.hrtime.bigint();

      expect(isJpegBase64(adversarial)).toBe(false);
      expect(isJpegBase64(jpegOfLength(MAX_PASSAGE_SNAPSHOT_B64_LENGTH))).toBe(
        true,
      );

      const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
      expect(elapsedMs).toBeLessThan(200);
    });
  });
});

describe('CreatePedestrianPassageDto: rostro (face_jpeg_b64 / face_quality)', () => {
  const EXAMPLE_CROSSED_AT = EXAMPLE.crossedAt as number;
  let now: jest.SpyInstance<number, []>;

  beforeEach(() => {
    now = jest.spyOn(Date, 'now').mockReturnValue(EXAMPLE_CROSSED_AT + 1_000);
  });

  afterEach(() => {
    now.mockRestore();
  });

  it('el contrato declara las dos claves nuevas y el example las trae', () => {
    expect(ingest.keys).toEqual(
      expect.arrayContaining(['face_jpeg_b64', 'face_quality']),
    );
    expect(ingest.required).not.toContain('face_jpeg_b64');
    expect(ingest.required).not.toContain('face_quality');
  });

  it('son opcionales: un paso sin rostro (worker con el rostro apagado) se acepta', async () => {
    const rest: Record<string, unknown> = { ...EXAMPLE };
    delete rest.face_jpeg_b64;
    delete rest.face_quality;

    await expect(validate(rest)).resolves.toBeDefined();
  });

  it.each(['face_jpeg_b64', 'face_quality'])('%s acepta null', async (key) => {
    await expect(validate({ ...EXAMPLE, [key]: null })).resolves.toBeDefined();
  });

  it('acepta un rostro justo en su tope y rechaza uno de más', async () => {
    await expect(
      validate({
        ...EXAMPLE,
        face_jpeg_b64: jpegOfLength(MAX_PASSAGE_FACE_B64_LENGTH),
      }),
    ).resolves.toBeDefined();
    expect(
      await messagesFor({
        ...EXAMPLE,
        face_jpeg_b64: jpegOfLength(MAX_PASSAGE_FACE_B64_LENGTH + 4),
      }),
    ).toMatch(/face_jpeg_b64/);
  });

  it('el tope del rostro es menor que el de la foto del cuadro', () => {
    expect(MAX_PASSAGE_FACE_B64_LENGTH).toBeLessThan(
      MAX_PASSAGE_SNAPSHOT_B64_LENGTH,
    );
  });

  it.each([
    ['con elipsis', '/9j/4AAQ...'],
    ['con prefijo data:', 'data:image/jpeg;base64,/9j/AAAA'],
    ['no JPEG (PNG en base64)', 'iVBORw0KGgo='],
    ['largo no múltiplo de 4', '/9j/AAA'],
    ['número', 5],
  ])('rechaza un rostro %s', async (_name, value) => {
    expect(await messagesFor({ ...EXAMPLE, face_jpeg_b64: value })).toMatch(
      /face_jpeg_b64/,
    );
  });

  it.each([-0.1, 1.01, 'alto', NaN, Infinity])(
    'rechaza face_quality %p',
    async (value) => {
      await expect(
        validate({ ...EXAMPLE, face_quality: value }),
      ).rejects.toThrow(BadRequestException);
    },
  );

  it.each([0, 0.25, 1])('acepta face_quality %p', async (value) => {
    await expect(
      validate({ ...EXAMPLE, face_quality: value }),
    ).resolves.toBeDefined();
  });
});
