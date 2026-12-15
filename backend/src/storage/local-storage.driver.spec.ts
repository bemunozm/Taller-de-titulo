import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalStorageDriver } from './local-storage.driver';
import { StorageService } from './storage.service';

const KEY =
  'org/0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01/plates/2026/12/04/11111111-2222-4333-8444-555555555555-crop.jpg';

describe('LocalStorageDriver', () => {
  let dir: string;
  let driver: LocalStorageDriver;
  let service: StorageService;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'vigilia-local-driver-'));
    driver = new LocalStorageDriver(dir);
    service = new StorageService(driver);
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('put + get devuelve los mismos bytes y el content-type por extensión', async () => {
    const body = Buffer.from([0xff, 0xd8, 0xff, 0x01]);
    await service.put(KEY, body, 'image/jpeg');

    const stored = await service.get(KEY);

    expect(stored?.body).toEqual(body);
    expect(stored?.contentType).toBe('image/jpeg');
    await expect(service.exists(KEY)).resolves.toBe(true);
  });

  it('listKeys: solo lo que cuelga del prefijo; prefijo inexistente = lista vacía', async () => {
    const mine =
      'users/0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01/face/11111111-2222-4333-8444-555555555555.jpg';
    const other =
      'users/9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d/face/11111111-2222-4333-8444-555555555555.jpg';
    await service.put(mine, Buffer.from('a'), 'image/jpeg');
    await service.put(other, Buffer.from('b'), 'image/jpeg');

    await expect(
      service.listKeys('users/0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01/face/'),
    ).resolves.toEqual([mine]);
    await expect(
      service.listKeys('users/00000000-0000-4000-8000-000000000000/face/'),
    ).resolves.toEqual([]);
  });

  it('una clave inexistente es null / false, no un error', async () => {
    await expect(service.get(KEY)).resolves.toBeNull();
    await expect(service.exists(KEY)).resolves.toBe(false);
  });

  it('delete es idempotente y deleteMany informa lo borrado', async () => {
    await service.put(KEY, Buffer.from('a'), 'image/jpeg');
    await service.delete(KEY);
    await service.delete(KEY);
    await expect(service.exists(KEY)).resolves.toBe(false);

    await service.put(KEY, Buffer.from('a'), 'image/jpeg');
    await expect(service.deleteMany([KEY, 'otra/clave.jpg'])).resolves.toEqual({
      deleted: [KEY, 'otra/clave.jpg'],
      failed: [],
    });
  });

  it('rechaza claves que salen del directorio base', async () => {
    await expect(
      service.put('../escape.jpg', Buffer.from('x'), 'image/jpeg'),
    ).rejects.toThrow('fuera del directorio');
    await expect(driver.getStream('../../etc/passwd')).rejects.toThrow();
  });
});
