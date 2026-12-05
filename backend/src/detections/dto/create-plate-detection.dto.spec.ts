import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import {
  CreatePlateDetectionDto,
  META_TRACK_VEHICLE_IDS_MAX,
} from './create-plate-detection.dto';

/**
 * Contrato compartido de `meta.track` (`contracts/plate-track-meta.json`, en
 * la raíz del repo): el worker LPR prueba contra el mismo archivo que no emite
 * claves fuera de él. Una clave desconocida acá es un 400 que pierde la patente.
 */
interface TrackContract {
  keys: string[];
  vehicleIdsMax: number;
  example: Record<string, unknown>;
}

function findContractFile(): string {
  let dir = __dirname;
  for (;;) {
    const candidate = join(dir, 'contracts', 'plate-track-meta.json');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error('No se encontró contracts/plate-track-meta.json');
    }
    dir = parent;
  }
}

const trackContract = JSON.parse(
  readFileSync(findContractFile(), 'utf8'),
) as TrackContract;

const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

function validate(body: unknown): Promise<CreatePlateDetectionDto> {
  return pipe.transform(body, {
    type: 'body',
    metatype: CreatePlateDetectionDto,
  }) as Promise<CreatePlateDetectionDto>;
}

const BASE = { cameraId: 'cam-1', plate: 'ABCD12' };
const TRACK = { id: 3, reads: 5, votes: 4, winner_share: 0.8 };

describe('CreatePlateDetectionDto (meta.direction / meta.track)', () => {
  it('acepta direction y track válidos', async () => {
    const dto = await validate({
      ...BASE,
      meta: { direction: 'entry', track: TRACK },
    });

    expect(dto.meta?.direction).toBe('entry');
    expect(dto.meta?.track).toEqual(TRACK);
  });

  it.each([
    ['direction desconocida', { direction: 'left' }],
    ['track.id negativo', { track: { ...TRACK, id: -1 } }],
    ['track.id sobre 2^31-1', { track: { ...TRACK, id: 2147483648 } }],
    ['track.reads sobre 10000', { track: { ...TRACK, reads: 10001 } }],
    ['track.votes decimal', { track: { ...TRACK, votes: 1.5 } }],
    ['track.winner_share > 1', { track: { ...TRACK, winner_share: 1.1 } }],
    ['track con campo extra', { track: { ...TRACK, extra: 1 } }],
    ['track arreglo', { track: [TRACK] }],
    ['track texto', { track: 'x' }],
  ])('rechaza meta con %s', async (_name, meta) => {
    await expect(validate({ ...BASE, meta })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('rechaza meta que es un arreglo o un texto', async () => {
    await expect(validate({ ...BASE, meta: [] })).rejects.toThrow(
      BadRequestException,
    );
    await expect(validate({ ...BASE, meta: 'x' })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('plate_raw: 64 caracteres sí, 65 no (columna varchar(64))', async () => {
    await expect(
      validate({ ...BASE, plate_raw: 'A'.repeat(64) }),
    ).resolves.toBeDefined();
    await expect(
      validate({ ...BASE, plate_raw: 'A'.repeat(65) }),
    ).rejects.toThrow(BadRequestException);
  });

  it('plate: 16 caracteres sí, 17 no', async () => {
    await expect(
      validate({ ...BASE, plate: 'A'.repeat(16) }),
    ).resolves.toBeDefined();
    await expect(validate({ ...BASE, plate: 'A'.repeat(17) })).rejects.toThrow(
      BadRequestException,
    );
  });
});

describe('CreatePlateDetectionDto (meta.direction_source / track.vehicle_id)', () => {
  it.each(['camera', 'line', 'motion', 'width', 'none'])(
    'acepta direction_source=%s',
    async (source) => {
      const dto = await validate({
        ...BASE,
        meta: { direction: 'entry', direction_source: source },
      });

      expect(dto.meta?.direction_source).toBe(source);
    },
  );

  it('direction_source es opcional (workers anteriores)', async () => {
    await expect(
      validate({ ...BASE, meta: { direction: 'entry' } }),
    ).resolves.toBeDefined();
  });

  it.each([['gps'], [''], [1]])(
    'rechaza direction_source=%p',
    async (source) => {
      await expect(
        validate({ ...BASE, meta: { direction_source: source } }),
      ).rejects.toThrow(BadRequestException);
    },
  );

  it('acepta track.vehicle_id entero >= 0 y es opcional', async () => {
    const dto = await validate({
      ...BASE,
      meta: { track: { ...TRACK, vehicle_id: 7 } },
    });

    expect(dto.meta?.track?.vehicle_id).toBe(7);
    await expect(
      validate({ ...BASE, meta: { track: { ...TRACK, vehicle_id: 0 } } }),
    ).resolves.toBeDefined();
  });

  it.each([
    ['negativo', -1],
    ['decimal', 1.5],
    ['sobre 2^31-1', 2147483648],
    ['texto', '7'],
  ])('rechaza track.vehicle_id %s', async (_name, vehicleId) => {
    await expect(
      validate({
        ...BASE,
        meta: { track: { ...TRACK, vehicle_id: vehicleId } },
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('acepta el meta.track completo que emite el worker (contrato compartido)', async () => {
    const dto = await validate({
      ...BASE,
      meta: { track: trackContract.example },
    });

    expect(dto.meta?.track).toEqual(trackContract.example);
    expect(Object.keys(trackContract.example).sort()).toEqual(
      [...trackContract.keys].sort(),
    );
  });

  it('vehicle_ids: hasta el tope del contrato sí, uno más no', async () => {
    expect(META_TRACK_VEHICLE_IDS_MAX).toBe(trackContract.vehicleIdsMax);
    const ids = Array.from({ length: META_TRACK_VEHICLE_IDS_MAX }, (_, i) => i);
    await expect(
      validate({ ...BASE, meta: { track: { ...TRACK, vehicle_ids: ids } } }),
    ).resolves.toBeDefined();
    await expect(
      validate({
        ...BASE,
        meta: { track: { ...TRACK, vehicle_ids: [...ids, 1] } },
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it.each([
    ['settled texto', { settled: 'true' }],
    ['vehicle_uid negativo', { vehicle_uid: -1 }],
    ['vehicle_ids con decimal', { vehicle_ids: [1.5] }],
    ['vehicle_ids con negativo', { vehicle_ids: [-1] }],
    ['vehicle_ids que no es arreglo', { vehicle_ids: 7 }],
  ])('rechaza track con %s', async (_name, extra) => {
    await expect(
      validate({ ...BASE, meta: { track: { ...TRACK, ...extra } } }),
    ).rejects.toThrow(BadRequestException);
  });

  it('track sigue rechazando campos extra', async () => {
    await expect(
      validate({
        ...BASE,
        meta: { track: { ...TRACK, vehicle_id: 1, extra: 1 } },
      }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('CreatePlateDetectionDto (imágenes: contracts/media-storage.json)', () => {
  it('acepta meta.snapshot_jpeg_b64 y el NUEVO meta.full_frame_jpeg_b64', async () => {
    const dto = await validate({
      ...BASE,
      meta: { snapshot_jpeg_b64: '/9j/AAAA', full_frame_jpeg_b64: '/9j/BBBB' },
    });

    expect(dto.meta?.full_frame_jpeg_b64).toBe('/9j/BBBB');
  });

  it('un worker anterior que aún manda full_frame_path NO recibe 400 (se ignora en el servicio)', async () => {
    const dto = await validate({
      ...BASE,
      full_frame_path: '/data/lpr/detecciones/cam-frame.jpg',
    });

    expect(dto.plate).toBe('ABCD12');
  });

  it('las imágenes deben ser texto', async () => {
    await expect(
      validate({ ...BASE, meta: { full_frame_jpeg_b64: 123 } }),
    ).rejects.toThrow(BadRequestException);
  });
});
