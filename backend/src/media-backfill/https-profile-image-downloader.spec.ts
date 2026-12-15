import {
  HttpsProfileImageDownloader,
  MAX_PROFILE_DOWNLOAD_BYTES,
} from './profile-image-downloader';

const URL_OK = 'https://res.cloudinary.com/demo/image/upload/v1/profile.jpg';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function fetchReturning(response: Response | Error): typeof fetch {
  return jest.fn(() =>
    response instanceof Error
      ? Promise.reject(response)
      : Promise.resolve(response),
  );
}

describe('HttpsProfileImageDownloader (sin red: fetch simulado)', () => {
  it('descarga y valida la firma', async () => {
    const downloader = new HttpsProfileImageDownloader(
      fetchReturning(new Response(JPEG, { status: 200 })),
    );
    expect(await downloader.download(URL_OK)).toMatchObject({
      kind: 'ok',
      extension: 'jpg',
    });
  });

  it('un host no permitido no llega a conectarse', async () => {
    const fetchFn = fetchReturning(new Response(JPEG));
    const result = await new HttpsProfileImageDownloader(fetchFn).download(
      'https://169.254.169.254/x.jpg',
    );
    expect(result.kind).toBe('permanent');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('404 es permanente; 500 y red caída son pasajeros', async () => {
    const dl = (r: Response | Error) =>
      new HttpsProfileImageDownloader(fetchReturning(r)).download(URL_OK);
    expect((await dl(new Response('', { status: 404 }))).kind).toBe(
      'permanent',
    );
    expect((await dl(new Response('', { status: 500 }))).kind).toBe(
      'transient',
    );
    expect((await dl(new Error('red'))).kind).toBe('transient');
  });

  it('lo que no es imagen o supera el tope es permanente', async () => {
    const dl = (r: Response) =>
      new HttpsProfileImageDownloader(fetchReturning(r)).download(URL_OK);
    expect((await dl(new Response('<html>', { status: 200 }))).kind).toBe(
      'permanent',
    );
    expect(
      (
        await dl(
          new Response(Buffer.alloc(MAX_PROFILE_DOWNLOAD_BYTES + 1, 0xff), {
            status: 200,
          }),
        )
      ).kind,
    ).toBe('permanent');
  });
});
