import { MemoryStorageDriver } from './memory-storage.driver';
import { StorageService } from './storage.service';
import { StorageUnavailableError } from './storage.types';

describe('StorageService', () => {
  it('delega en el driver y expone su nombre', async () => {
    const driver = new MemoryStorageDriver();
    const service = new StorageService(driver);

    await service.put('k', Buffer.from('abc'), 'image/jpeg');

    expect(service.driverName).toBe('memory');
    await expect(service.exists('k')).resolves.toBe(true);
    await expect(service.get('k')).resolves.toEqual({
      body: Buffer.from('abc'),
      contentType: 'image/jpeg',
    });
    await expect(service.get('otra')).resolves.toBeNull();
    await expect(service.deleteMany(['k', 'x'])).resolves.toEqual({
      deleted: ['k', 'x'],
      failed: [],
    });
    await expect(service.exists('k')).resolves.toBe(false);
  });

  it('un almacenamiento caído lanza StorageUnavailableError (no devuelve null)', async () => {
    const driver = new MemoryStorageDriver();
    const service = new StorageService(driver);
    driver.failing = true;

    await expect(service.get('k')).rejects.toBeInstanceOf(
      StorageUnavailableError,
    );
    await expect(
      service.put('k', Buffer.from('a'), 'image/jpeg'),
    ).rejects.toBeInstanceOf(StorageUnavailableError);
  });
});
