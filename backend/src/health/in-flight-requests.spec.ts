import { createServer, request, type Server } from 'http';
import type { AddressInfo } from 'net';
import { InFlightRequests } from './in-flight-requests';
import {
  markShutdownRequested,
  resetShutdownRequestedForTests,
} from './shutdown-state';

/** Servidor real en loopback: el comportamiento del cierre es de `http`, no de un doble. */
function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve((server.address() as AddressInfo).port),
    );
  });
}

function get(
  port: number,
  path: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, agent: false },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('InFlightRequests', () => {
  let server: Server;
  let tracker: InFlightRequests;
  let releaseSlow: (() => void) | null;
  let slowStarted: Promise<void>;
  let markSlowStarted: () => void;

  beforeEach(() => {
    tracker = new InFlightRequests();
    releaseSlow = null;
    slowStarted = new Promise((resolve) => (markSlowStarted = resolve));
    server = createServer((req, res) => {
      if (req.url === '/slow') {
        markSlowStarted();
        releaseSlow = () => res.end('done');
        return;
      }
      res.end('fast');
    });
    tracker.attach(server);
  });

  afterEach(async () => {
    releaseSlow?.();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('cuenta la petición desde que llega hasta que su respuesta termina', async () => {
    const port = await listen(server);

    const pending = get(port, '/slow');
    await slowStarted;
    expect(tracker.inFlight).toBe(1);

    releaseSlow?.();
    await expect(pending).resolves.toEqual({ status: 200, body: 'done' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(tracker.inFlight).toBe(0);
  });

  it('drain espera a que la petición en curso termine y esta recibe su respuesta completa', async () => {
    const port = await listen(server);
    const pending = get(port, '/slow');
    await slowStarted;

    const drained = tracker.drain(5_000);
    setTimeout(() => releaseSlow?.(), 50);

    await expect(drained).resolves.toBe(true);
    await expect(pending).resolves.toEqual({ status: 200, body: 'done' });
  });

  it('drain sin peticiones en curso termina de inmediato', async () => {
    await listen(server);

    await expect(tracker.drain(5_000)).resolves.toBe(true);
    expect(tracker.isClosing).toBe(true);
  });

  it('drain vence con false si una petición no termina a tiempo', async () => {
    const port = await listen(server);
    void get(port, '/slow').catch(() => undefined);
    await slowStarted;

    await expect(tracker.drain(60)).resolves.toBe(false);
    expect(tracker.inFlight).toBe(1);
  });

  it('server.close() no corta la petición en curso y no acepta conexiones nuevas', async () => {
    const port = await listen(server);
    const pending = get(port, '/slow');
    await slowStarted;

    server.close();
    server.closeIdleConnections();
    await expect(get(port, '/fast')).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });

    const drained = tracker.drain(5_000);
    releaseSlow?.();
    await expect(drained).resolves.toBe(true);
    await expect(pending).resolves.toEqual({ status: 200, body: 'done' });
  });

  it('las peticiones de socket.io (long-polling) no retrasan el cierre', async () => {
    const polling = createServer(() => undefined);
    const poller = new InFlightRequests();
    poller.attach(polling);
    const port = await listen(polling);
    const aborted = get(port, '/socket.io/?EIO=4&transport=polling').catch(
      () => undefined,
    );
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(poller.inFlight).toBe(0);
    await expect(poller.drain(1_000)).resolves.toBe(true);

    polling.closeAllConnections();
    await aborted;
    await new Promise((resolve) => polling.close(resolve));
  });

  it('tras la señal de apagado (estado compartido) las respuestas también piden cerrar la conexión', async () => {
    const port = await listen(server);
    expect(tracker.isClosing).toBe(false);
    markShutdownRequested();

    try {
      expect(tracker.isClosing).toBe(true);
      const connection = await new Promise<string | undefined>(
        (resolve, reject) => {
          const req = request(
            { host: '127.0.0.1', port, path: '/fast' },
            (res) => {
              res.resume();
              resolve(res.headers.connection);
            },
          );
          req.on('error', reject);
          req.end();
        },
      );
      expect(connection).toBe('close');
    } finally {
      resetShutdownRequestedForTests();
    }
  });

  it('beginClosing marca el cierre sin esperar', () => {
    tracker.beginClosing();

    expect(tracker.isClosing).toBe(true);
  });

  it('durante el cierre las respuestas piden cerrar la conexión', async () => {
    const port = await listen(server);
    void tracker.drain(1_000);

    const headers = await new Promise<string | undefined>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/fast' }, (res) => {
        res.resume();
        resolve(res.headers.connection);
      });
      req.on('error', reject);
      req.end();
    });

    expect(headers).toBe('close');
  });
});
