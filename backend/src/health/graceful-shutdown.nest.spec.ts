import {
  type BeforeApplicationShutdown,
  Controller,
  Get,
  type INestApplication,
  Injectable,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { request, type Server } from 'http';
import type { AddressInfo } from 'net';
import {
  GracefulShutdownService,
  SHUTDOWN_DRAIN_TIMEOUT_TOKEN,
} from './graceful-shutdown.service';

/**
 * Cierre real de una aplicación Nest con una petición a medias: es lo que pasa
 * en un redespliegue: la petición termina y se responde, y si no termina en el
 * plazo se corta en vez de colgar el cierre.
 */
let release: (() => void) | null = null;
let markStarted: () => void = () => undefined;

@Controller('slow')
class SlowController {
  @Get()
  async slow(): Promise<{ saved: true }> {
    await new Promise<void>((resolve) => {
      release = resolve;
      markStarted();
    });
    return { saved: true };
  }
}

async function startApp(
  withGracefulShutdown: boolean,
  drainTimeoutMs?: number,
): Promise<{
  app: INestApplication;
  port: number;
}> {
  const moduleRef = await Test.createTestingModule({
    controllers: [SlowController],
    providers: withGracefulShutdown
      ? [
          GracefulShutdownService,
          ...(drainTimeoutMs === undefined
            ? []
            : [
                {
                  provide: SHUTDOWN_DRAIN_TIMEOUT_TOKEN,
                  useValue: drainTimeoutMs,
                },
              ]),
        ]
      : [],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  await app.listen(0, '127.0.0.1');
  const server = app.getHttpServer() as Server;
  return { app, port: (server.address() as AddressInfo).port };
}

function getSlow(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path: '/slow', agent: false },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => resolve(body));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/** Lo que ve el resto de la aplicación cuando le toca cerrarse. */
let shuttingDownWhenOthersClose: boolean | null = null;

@Injectable()
class OtherModuleProbe implements BeforeApplicationShutdown {
  constructor(private readonly shutdown: GracefulShutdownService) {}

  beforeApplicationShutdown(): void {
    shuttingDownWhenOthersClose = this.shutdown.isShuttingDown();
  }
}

describe('apagado de la aplicación con una petición en curso', () => {
  beforeEach(() => {
    release = null;
  });

  it('con GracefulShutdownService la petición termina y la persona recibe su respuesta', async () => {
    const { app, port } = await startApp(true);
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    const inFlight = getSlow(port);
    await started;

    const closing = app.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    release?.();

    await expect(inFlight).resolves.toBe('{"saved":true}');
    await closing;
  });

  it('al cerrar, el estado "cerrando" ya está marcado cuando corre el hook de cualquier otro proveedor (onModuleDestroy va antes)', async () => {
    shuttingDownWhenOthersClose = null;
    const moduleRef = await Test.createTestingModule({
      providers: [GracefulShutdownService, OtherModuleProbe],
    }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    await app.listen(0, '127.0.0.1');
    expect(app.get(GracefulShutdownService).isShuttingDown()).toBe(false);

    await app.close();

    expect(shuttingDownWhenOthersClose).toBe(true);
  });

  it('si la petición no termina en el plazo, se corta y el cierre no se cuelga', async () => {
    const { app, port } = await startApp(true, 100);
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    const inFlight = getSlow(port);
    await started;

    await app.close();

    await expect(inFlight).rejects.toMatchObject({ code: 'ECONNRESET' });
    release?.();
  });
});
