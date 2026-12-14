import { createServer, request, type Server } from 'http';
import type { AddressInfo } from 'net';
import type { HttpAdapterHost } from '@nestjs/core';
import { GracefulShutdownService } from './graceful-shutdown.service';
import {
  markShutdownRequested,
  resetShutdownRequestedForTests,
} from './shutdown-state';

function adapterHostOf(server: Server): HttpAdapterHost {
  return {
    httpAdapter: { getHttpServer: () => server },
  } as unknown as HttpAdapterHost;
}

describe('GracefulShutdownService', () => {
  let server: Server;
  let service: GracefulShutdownService;
  let release: (() => void) | null;
  let started: Promise<void>;
  let markStarted: () => void;

  beforeEach(async () => {
    release = null;
    started = new Promise((resolve) => (markStarted = resolve));
    server = createServer((req, res) => {
      if (req.url === '/slow') {
        markStarted();
        release = () => res.end('guardada');
        return;
      }
      res.end('ok');
    });
    service = new GracefulShutdownService(adapterHostOf(server));
    service.onModuleInit();
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => {
        port = (server.address() as AddressInfo).port;
        resolve();
      }),
    );
  });

  afterEach(async () => {
    resetShutdownRequestedForTests();
    release?.();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  let port = 0;
  const portOf = (): number => port;

  function fetchText(path: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port: portOf(), path, agent: false },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (body += chunk));
          res.on('end', () => resolve(body));
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  it('el cierre espera la petición en curso: la persona recibe la respuesta, no un corte', async () => {
    const inFlight = fetchText('/slow');
    await started;
    expect(service.isShuttingDown()).toBe(false);

    const closing = service.beforeApplicationShutdown('SIGTERM');
    setTimeout(() => release?.(), 50);

    await closing;
    await expect(inFlight).resolves.toBe('guardada');
    expect(service.isShuttingDown()).toBe(true);
  });

  it('durante el cierre ya no acepta conexiones nuevas', async () => {
    const inFlight = fetchText('/slow');
    await started;

    const closing = service.beforeApplicationShutdown('SIGTERM');
    await expect(fetchText('/otra')).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });

    release?.();
    await closing;
    await inFlight;
  });

  it('onModuleDestroy (corre antes de beforeApplicationShutdown) ya marca el cierre y no acepta conexiones nuevas', async () => {
    const inFlight = fetchText('/slow');
    await started;
    expect(service.isShuttingDown()).toBe(false);

    service.onModuleDestroy();

    expect(service.isShuttingDown()).toBe(true);
    expect(server.listening).toBe(false);
    await expect(fetchText('/otra')).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });
    release?.();
    await expect(inFlight).resolves.toBe('guardada');
  });

  it('la señal (estado compartido) ya cuenta como cierre, aunque ningún hook de Nest haya corrido', () => {
    expect(service.isShuttingDown()).toBe(false);

    markShutdownRequested();

    expect(service.isShuttingDown()).toBe(true);
  });

  it('cerrar dos veces (señal + hooks) no falla', async () => {
    service.onModuleDestroy();

    await expect(
      service.beforeApplicationShutdown('SIGTERM'),
    ).resolves.toBeUndefined();
  });

  it('sin servidor HTTP (aplicación sin adaptador) no hace nada', async () => {
    const bare = new GracefulShutdownService({
      httpAdapter: undefined,
    } as unknown as HttpAdapterHost);

    expect(() => bare.onModuleInit()).not.toThrow();
    expect(() => bare.onModuleDestroy()).not.toThrow();
    await expect(bare.beforeApplicationShutdown()).resolves.toBeUndefined();
  });
});
