import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { CreatePlateDetectionDto } from './create-plate-detection.dto';
import { CreateVehicleCrossingDto } from './create-vehicle-crossing.dto';
import { ListVehicleCrossingsQueryDto } from './list-vehicle-crossings-query.dto';

/**
 * Contratos `contracts/vehicle-crossings.json` y `contracts/plate-track-meta.json`
 * (`timing`): el worker LPR prueba contra los mismos archivos que no emite claves
 * fuera de ellos. Una clave desconocida es un 400 que pierde el cruce o la patente.
 */
function readContract<T>(name: string): T {
  let dir = __dirname;
  for (;;) {
    const candidate = join(dir, 'contracts', name);
    if (existsSync(candidate))
      return JSON.parse(readFileSync(candidate, 'utf8')) as T;
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`No se encontró contracts/${name}`);
    dir = parent;
  }
}

const crossingsContract = readContract<{
  ingest: { body: Record<string, string>; example: Record<string, unknown> };
}>('vehicle-crossings.json');
const trackContract = readContract<{
  timing: {
    keys: string[];
    required: string[];
    example: Record<string, number>;
  };
}>('plate-track-meta.json');

const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

function validate<T>(body: unknown, metatype: new () => T): Promise<T> {
  return pipe.transform(body, { type: 'body', metatype }) as Promise<T>;
}

const crossing = (extra: Record<string, unknown> = {}) => ({
  ...crossingsContract.ingest.example,
  ...extra,
});

describe('CreateVehicleCrossingDto', () => {
  it('acepta el ejemplo del contrato y todas sus claves están declaradas', async () => {
    await expect(
      validate(crossing(), CreateVehicleCrossingDto),
    ).resolves.toMatchObject({ vehicleUid: 42, direction: 'entry' });
    const declared = Object.keys(crossingsContract.ingest.body);
    for (const key of Object.keys(crossingsContract.ingest.example)) {
      expect(declared).toContain(key);
    }
  });

  it('acepta todas las claves del contrato juntas', async () => {
    const full = {
      ...crossing(),
      plate: 'BBCD12',
      snapshot_jpeg_b64: '/9j/AAAA',
      full_frame_jpeg_b64: '/9j/AAAA',
    };
    expect(Object.keys(full).sort()).toEqual(
      Object.keys(crossingsContract.ingest.body).sort(),
    );
    await expect(
      validate(full, CreateVehicleCrossingDto),
    ).resolves.toBeDefined();
  });

  it.each([
    ['clave desconocida', { extra: 1 }],
    [
      'direction unknown (un cruce siempre tiene sentido)',
      { direction: 'unknown' },
    ],
    ['direction desconocida', { direction: 'left' }],
    ['vehicleUid negativo', { vehicleUid: -1 }],
    ['vehicleUid sobre 2^31-1', { vehicleUid: 2147483648 }],
    ['vehicleUid decimal', { vehicleUid: 1.5 }],
    [
      'crossedAt en segundos (sobre el año 2100 en ms no, bajo) como texto',
      { crossedAt: '1766000002500' },
    ],
    ['crossedAt decimal', { crossedAt: 1.5 }],
    ['crossedAt sobre el año 2100', { crossedAt: 4_102_444_800_001 }],
    ['firstSeenAt negativo', { firstSeenAt: -1 }],
    ['wokeAt NaN como texto', { wokeAt: 'x' }],
    ['plate de 17 caracteres', { plate: 'A'.repeat(17) }],
    ['cameraId sin texto', { cameraId: 5 }],
  ])('rechaza %s', async (_name, extra) => {
    await expect(
      validate(crossing(extra), CreateVehicleCrossingDto),
    ).rejects.toThrow(BadRequestException);
  });

  it('sin campos obligatorios se rechaza', async () => {
    for (const key of [
      'cameraId',
      'vehicleUid',
      'direction',
      'crossedAt',
      'firstSeenAt',
    ]) {
      const body: Record<string, unknown> = crossing();
      delete body[key];
      await expect(validate(body, CreateVehicleCrossingDto)).rejects.toThrow(
        BadRequestException,
      );
    }
  });

  it('las imágenes son tolerantes: una foto que no es texto no pierde el cruce', async () => {
    const dto = await validate(
      crossing({ snapshot_jpeg_b64: 123, full_frame_jpeg_b64: { x: 1 } }),
      CreateVehicleCrossingDto,
    );
    expect(dto.snapshot_jpeg_b64).toBeUndefined();
    expect(dto.full_frame_jpeg_b64).toBeUndefined();
  });

  it('un texto enorme o inválido pasa la validación del DTO (el servicio lo descarta)', async () => {
    const dto = await validate(
      crossing({ snapshot_jpeg_b64: 'x'.repeat(4_000_000) }),
      CreateVehicleCrossingDto,
    );
    expect(dto.snapshot_jpeg_b64).toHaveLength(4_000_000);
  });
});

describe('ListVehicleCrossingsQueryDto', () => {
  it('convierte limit/offset/counted y valida readBy y cameraId', async () => {
    const dto = await validate(
      {
        limit: '10',
        offset: '5',
        counted: 'true',
        readBy: 'none',
        cameraId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        from: '2026-12-01T00:00:00-03:00',
      },
      ListVehicleCrossingsQueryDto,
    );
    expect(dto).toMatchObject({
      limit: 10,
      offset: 5,
      counted: true,
      readBy: 'none',
    });
  });

  it.each([
    ['readBy desconocido', { readBy: 'x' }],
    ['limit 101', { limit: '101' }],
    ['counted texto raro', { counted: 'si' }],
    ['cameraId no UUID', { cameraId: 'gate' }],
    ['from sin zona', { from: '2026-12-01' }],
    ['clave desconocida', { plate: 'ABCD12' }],
  ])('rechaza %s', async (_name, query) => {
    await expect(validate(query, ListVehicleCrossingsQueryDto)).rejects.toThrow(
      BadRequestException,
    );
  });
});

describe('meta.timing de la patente (contracts/plate-track-meta.json)', () => {
  const plate = (timing: unknown) => ({
    cameraId: 'cam-1',
    plate: 'ABCD12',
    meta: { timing },
  });

  it('acepta el ejemplo del contrato y sus claves son exactamente las del contrato', async () => {
    const { example, keys, required } = trackContract.timing;
    expect(Object.keys(example).sort()).toEqual([...keys].sort());
    const dto = await validate(plate(example), CreatePlateDetectionDto);
    expect(dto.meta?.timing).toEqual(example);
    for (const key of required) {
      const copy: Record<string, number> = { ...example };
      delete copy[key];
      await expect(
        validate(plate(copy), CreatePlateDetectionDto),
      ).rejects.toThrow(BadRequestException);
    }
  });

  it('solo los obligatorios bastan', async () => {
    await expect(
      validate(
        plate({ firstSeenAt: 1, firstPlateReadAt: 2 }),
        CreatePlateDetectionDto,
      ),
    ).resolves.toBeDefined();
  });

  it.each([
    ['clave desconocida', { firstSeenAt: 1, firstPlateReadAt: 2, extra: 1 }],
    ['instante negativo', { firstSeenAt: -1, firstPlateReadAt: 2 }],
    ['instante decimal', { firstSeenAt: 1.5, firstPlateReadAt: 2 }],
    [
      'instante sobre el año 2100',
      { firstSeenAt: 1, firstPlateReadAt: 4_102_444_800_001 },
    ],
    ['instante como texto', { firstSeenAt: '1', firstPlateReadAt: 2 }],
    ['timing arreglo', [1, 2]],
  ])('rechaza %s', async (_name, timing) => {
    await expect(
      validate(plate(timing), CreatePlateDetectionDto),
    ).rejects.toThrow(BadRequestException);
  });
});
