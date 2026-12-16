/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- los dobles de jest.fn() devuelven any en mock.calls */
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { createMediaServiceKit } from '../test-utils/media-service.fake';
import { MemoryStorageDriver } from '../storage/memory-storage.driver';
import type { DeleteManyResult } from '../storage/storage.types';
import type { TenantContextService } from '../common/tenant/tenant-context.service';
import { CamerasService } from './cameras.service';
import type { Camera } from './entities/camera.entity';
import type { Role } from '../roles/entities/role.entity';

const ORG = '11111111-1111-4111-8111-111111111111';
const CAM = '22222222-2222-4222-8222-222222222222';
const key = (n: number) =>
  `org/${ORG}/pedestrian-passages/2026/10/01/00000000-0000-4000-8000-00000000000${n}.jpg`;

/**
 * Cascada de la cámara: `pedestrian_passages.cameraId` es ON DELETE CASCADE,
 * así que los objetos de R2 de sus pasos se borran ANTES de la cámara; si R2
 * falla para alguno, la cámara NO se borra (503) y no quedan claves sin fila.
 */
describe('CamerasService.remove: fotos de pasos peatonales en R2', () => {
  let kit: ReturnType<typeof createMediaServiceKit>;
  let repo: {
    findOne: jest.Mock;
    delete: jest.Mock;
    query: jest.Mock;
  };
  let service: CamerasService;
  let keys: string[];

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    kit = createMediaServiceKit();
    keys = [key(1), key(2), key(3)];
    keys.forEach(kit.seed);
    repo = {
      findOne: jest.fn().mockResolvedValue({ id: CAM, organizationId: ORG }),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      query: jest.fn((sql: string) =>
        sql.startsWith('SELECT')
          ? Promise.resolve(keys.map((snapshotKey) => ({ snapshotKey })))
          : Promise.resolve(undefined),
      ),
    };
    const tenantContext = {
      getContext: jest
        .fn()
        .mockResolvedValue({ organizationId: ORG, isSuperAdmin: false }),
    };
    service = new CamerasService(
      repo as unknown as Repository<Camera>,
      {} as Repository<Role>,
      tenantContext as unknown as TenantContextService,
      undefined,
      undefined,
      undefined,
      kit.media,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('borra los objetos de R2 ANTES de borrar la cámara (sin huérfanos)', async () => {
    const order: string[] = [];
    const original = (keys: readonly string[]): Promise<DeleteManyResult> =>
      MemoryStorageDriver.prototype.deleteMany.call(
        kit.driver,
        keys,
      ) as Promise<DeleteManyResult>;
    jest.spyOn(kit.driver, 'deleteMany').mockImplementation((keys) => {
      order.push('r2');
      return original(keys);
    });
    repo.delete.mockImplementation(() => {
      order.push('camera');
      return Promise.resolve({ affected: 1 });
    });

    await expect(service.remove(CAM)).resolves.toEqual({
      message: 'Cámara eliminada',
    });

    expect(kit.driver.objects.size).toBe(0);
    expect(order).toEqual(['r2', 'camera']);
  });

  it('una cámara sin fotos no toca R2', async () => {
    keys = [];
    const deleteMany = jest.spyOn(kit.driver, 'deleteMany');

    await service.remove(CAM);

    expect(deleteMany).not.toHaveBeenCalled();
    expect(repo.delete).toHaveBeenCalledWith(CAM);
  });

  it('si R2 falla en alguna foto: 503, la cámara NO se borra y se vacían solo las claves ya borradas', async () => {
    kit.driver.failDeleteOf.add(key(2));

    await expect(service.remove(CAM)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(repo.delete).not.toHaveBeenCalled();
    // Las fotos que no se pudieron borrar siguen referenciadas y existen.
    expect(kit.driver.objects.has(key(2))).toBe(true);
    const update = repo.query.mock.calls.find(([sql]) =>
      String(sql).startsWith('UPDATE'),
    ) as [string, [string, string[]]];
    expect(update[1][1].sort()).toEqual([key(1), key(3)]);
  });

  it('borra también los recortes de rostro (faceKey) del paso, junto con las fotos', async () => {
    const faceKey = `org/${ORG}/pedestrian-passages/2026/10/01/00000000-0000-4000-8000-0000000000f1-face.jpg`;
    kit.seed(faceKey);
    repo.query.mockImplementation((sql: string) =>
      sql.startsWith('SELECT')
        ? Promise.resolve([
            { snapshotKey: key(1), faceKey },
            { snapshotKey: key(2), faceKey: null },
            { snapshotKey: null, faceKey: key(3) },
          ])
        : Promise.resolve(undefined),
    );

    await service.remove(CAM);

    expect(kit.driver.objects.size).toBe(0);
    expect(String(repo.query.mock.calls[0][0])).toContain('"faceKey"');
    expect(repo.delete).toHaveBeenCalledWith(CAM);
  });

  it('borra también los recortes de auditoría (face_shots) de los pasos de la cámara, antes que la cámara', async () => {
    const shotKey = `org/${ORG}/pedestrian-passages/2026/10/01/00000000-0000-4000-8000-0000000000a1-shot.jpg`;
    kit.seed(shotKey);
    repo.query.mockImplementation((sql: string) => {
      if (sql.includes('"pedestrian_passage_face_shots"')) {
        return Promise.resolve([{ key: shotKey }]);
      }
      return sql.startsWith('SELECT')
        ? Promise.resolve(keys.map((snapshotKey) => ({ snapshotKey })))
        : Promise.resolve(undefined);
    });

    await service.remove(CAM);

    expect(kit.driver.objects.has(shotKey)).toBe(false);
    expect(repo.delete).toHaveBeenCalledWith(CAM);
    const shotQuery = repo.query.mock.calls.find(([sql]) =>
      String(sql).includes('"pedestrian_passage_face_shots"'),
    );
    expect(String(shotQuery?.[0])).toContain('"cameraId" = $1');
  });

  it('si R2 falla en un recorte de auditoría: 503, la cámara NO se borra y la fila del recorte se conserva', async () => {
    const shotKey = `org/${ORG}/pedestrian-passages/2026/10/01/00000000-0000-4000-8000-0000000000a2-shot.jpg`;
    kit.seed(shotKey);
    kit.driver.failDeleteOf.add(shotKey);
    repo.query.mockImplementation((sql: string) =>
      sql.includes('"pedestrian_passage_face_shots"') &&
      sql.startsWith('SELECT')
        ? Promise.resolve([{ key: shotKey }])
        : sql.startsWith('SELECT')
          ? Promise.resolve(keys.map((snapshotKey) => ({ snapshotKey })))
          : Promise.resolve(undefined),
    );

    await expect(service.remove(CAM)).rejects.toMatchObject({ status: 503 });

    expect(repo.delete).not.toHaveBeenCalled();
    expect(kit.driver.objects.has(shotKey)).toBe(true);
    // Solo se borran las filas de los recortes YA borrados de R2 (no el que falló).
    const deletes = repo.query.mock.calls.filter(([sql]) =>
      String(sql).startsWith('DELETE FROM "pedestrian_passage_face_shots"'),
    );
    for (const [, params] of deletes) {
      expect((params as [string, string[]])[1]).not.toContain(shotKey);
    }
  });

  it('si R2 falla en un rostro: 503, la cámara NO se borra y se vacía la clave ya borrada de cada columna', async () => {
    const faceKey = `org/${ORG}/pedestrian-passages/2026/10/01/00000000-0000-4000-8000-0000000000f2-face.jpg`;
    kit.seed(faceKey);
    kit.driver.failDeleteOf.add(faceKey);
    repo.query.mockImplementation((sql: string) =>
      sql.startsWith('SELECT')
        ? Promise.resolve([{ snapshotKey: key(1), faceKey }])
        : Promise.resolve(undefined),
    );

    await expect(service.remove(CAM)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(repo.delete).not.toHaveBeenCalled();
    expect(kit.driver.objects.has(faceKey)).toBe(true);
    const update = repo.query.mock.calls.find(([sql]) =>
      String(sql).startsWith('UPDATE'),
    ) as [string, [string, string[]]];
    expect(update[0]).toContain('"faceKey" = CASE');
    expect(update[1][1]).toEqual([key(1)]);
  });

  it('el reintento tras el fallo completa el borrado', async () => {
    kit.driver.failDeleteOf.add(key(2));
    await expect(service.remove(CAM)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    kit.driver.failDeleteOf.clear();
    keys = [key(2)];

    await expect(service.remove(CAM)).resolves.toBeDefined();

    expect(kit.driver.objects.size).toBe(0);
    expect(repo.delete).toHaveBeenCalledWith(CAM);
  });
});
