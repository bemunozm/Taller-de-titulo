import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';
import {
  R2_MAX_ATTEMPTS,
  R2StorageDriver,
  createR2Client,
} from './r2-storage.driver';
import { StorageUnavailableError } from './storage.types';

const KEY = 'org/o/plates/2026/12/04/u-crop.jpg';

function httpError(name: string, status: number): Error {
  return Object.assign(new Error('boom con datos sensibles'), {
    name,
    $metadata: { httpStatusCode: status },
  });
}

describe('R2StorageDriver (cliente S3 simulado)', () => {
  let send: jest.Mock;
  /** Argumentos de la n-ésima llamada a `client.send`. */
  const callArgs = (n: number): unknown[] => send.mock.calls[n] as unknown[];
  let driver: R2StorageDriver;

  beforeEach(() => {
    send = jest.fn();
    driver = new R2StorageDriver('bucket-privado', {
      send,
    } as unknown as S3Client);
  });

  it('put: bucket, clave, content-type y largo correctos', async () => {
    send.mockResolvedValue({});
    const body = Buffer.from([1, 2, 3]);

    await driver.put(KEY, body, 'image/jpeg');

    const [command] = send.mock.calls[0] as [PutObjectCommand];
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toMatchObject({
      Bucket: 'bucket-privado',
      Key: KEY,
      Body: body,
      ContentType: 'image/jpeg',
      ContentLength: 3,
    });
  });

  it('put con timeoutMs manda una señal de aborto; sin él, no', async () => {
    send.mockResolvedValue({});
    await driver.put(KEY, Buffer.from('a'), 'image/jpeg', { timeoutMs: 50 });
    await driver.put(KEY, Buffer.from('a'), 'image/jpeg');

    expect(
      (callArgs(0)[1] as { abortSignal: AbortSignal }).abortSignal,
    ).toBeInstanceOf(AbortSignal);
    expect(callArgs(1)[1]).toBeUndefined();
  });

  it('put: un fallo (red, 5xx, timeout) sale como StorageUnavailableError SIN el mensaje crudo ni la clave', async () => {
    send.mockRejectedValue(httpError('TimeoutError', 0));

    const error = await driver
      .put(KEY, Buffer.from('a'), 'image/jpeg')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(StorageUnavailableError);
    expect((error as Error).message).toContain('TimeoutError');
    expect((error as Error).message).not.toContain('sensibles');
    expect((error as Error).message).not.toContain(KEY);
  });

  it('getStream: devuelve el stream, el content-type y el largo', async () => {
    send.mockResolvedValue({
      Body: Readable.from([Buffer.from('abc')]),
      ContentType: 'image/png',
      ContentLength: 3,
    });

    const object = await driver.getStream(KEY);

    expect(callArgs(0)[0]).toBeInstanceOf(GetObjectCommand);
    expect(object).toMatchObject({
      contentType: 'image/png',
      contentLength: 3,
    });
  });

  it('getStream: NoSuchKey / 404 = null; otros errores NO se confunden con "no existe"', async () => {
    send.mockRejectedValueOnce(httpError('NoSuchKey', 404));
    await expect(driver.getStream(KEY)).resolves.toBeNull();

    send.mockRejectedValueOnce(httpError('InternalError', 500));
    await expect(driver.getStream(KEY)).rejects.toBeInstanceOf(
      StorageUnavailableError,
    );
  });

  it('delete: DeleteObject; una clave ya inexistente no es un error; un 500 sí', async () => {
    send.mockResolvedValueOnce({});
    await driver.delete(KEY);
    expect(callArgs(0)[0]).toBeInstanceOf(DeleteObjectCommand);

    send.mockRejectedValueOnce(httpError('NoSuchKey', 404));
    await expect(driver.delete(KEY)).resolves.toBeUndefined();

    send.mockRejectedValueOnce(httpError('InternalError', 500));
    await expect(driver.delete(KEY)).rejects.toBeInstanceOf(
      StorageUnavailableError,
    );
  });

  it('deleteMany: informa por separado lo borrado y lo que falló (para reintentar)', async () => {
    send.mockImplementation((command: DeleteObjectCommand) =>
      command.input.Key === 'k2'
        ? Promise.reject(httpError('InternalError', 500))
        : Promise.resolve({}),
    );

    const result = await driver.deleteMany(['k1', 'k2', 'k3']);

    expect(result.deleted.sort()).toEqual(['k1', 'k3']);
    expect(result.failed).toEqual(['k2']);
  });

  it('listKeys: ListObjectsV2 con el prefijo, sigue la paginación y falla como StorageUnavailableError', async () => {
    send
      .mockResolvedValueOnce({
        Contents: [{ Key: 'users/u/face/a.jpg' }],
        IsTruncated: true,
        NextContinuationToken: 'tok',
      })
      .mockResolvedValueOnce({ Contents: [{ Key: 'users/u/face/b.jpg' }] });

    await expect(driver.listKeys('users/u/face/')).resolves.toEqual([
      'users/u/face/a.jpg',
      'users/u/face/b.jpg',
    ]);
    const first = callArgs(0)[0] as ListObjectsV2Command;
    expect(first).toBeInstanceOf(ListObjectsV2Command);
    expect(first.input).toMatchObject({
      Bucket: 'bucket-privado',
      Prefix: 'users/u/face/',
    });
    expect((callArgs(1)[0] as ListObjectsV2Command).input).toMatchObject({
      ContinuationToken: 'tok',
    });

    send.mockRejectedValue(httpError('InternalError', 500));
    await expect(driver.listKeys('users/u/face/')).rejects.toBeInstanceOf(
      StorageUnavailableError,
    );
  });

  it('exists: Head; 404 = false', async () => {
    send.mockResolvedValueOnce({});
    await expect(driver.exists(KEY)).resolves.toBe(true);
    expect(callArgs(0)[0]).toBeInstanceOf(HeadObjectCommand);

    send.mockRejectedValueOnce(httpError('NotFound', 404));
    await expect(driver.exists(KEY)).resolves.toBe(false);
  });
});

describe('createR2Client', () => {
  it('usa region auto, path-style, reintentos acotados y checksums solo si hacen falta', async () => {
    const client = createR2Client({
      endpoint: 'https://acct.r2.cloudflarestorage.com',
      bucket: 'b',
      accessKeyId: 'akid',
      secretAccessKey: 'secret',
    });

    await expect(client.config.region()).resolves.toBe('auto');
    expect(client.config.forcePathStyle).toBe(true);
    await expect(client.config.maxAttempts()).resolves.toBe(R2_MAX_ATTEMPTS);
    await expect(client.config.requestChecksumCalculation()).resolves.toBe(
      'WHEN_REQUIRED',
    );
    client.destroy();
  });
});
