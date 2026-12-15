import type { IncomingMessage, Server, ServerResponse } from 'http';
import { isShutdownRequested } from './shutdown-state';

/**
 * Las peticiones de socket.io (long-polling) quedan abiertas por diseño hasta
 * ~25 s: contarlas haría esperar siempre el plazo completo. Las reconexiones
 * son parte del protocolo, no peticiones que haya que terminar.
 */
const LONG_LIVED_PATH_PREFIX = '/socket.io/';

/**
 * Cuenta las peticiones HTTP en curso para poder esperarlas al apagar el
 * servidor. Una petición cuenta desde que llega hasta que su respuesta termina
 * o su conexión se corta (`close` de la respuesta). Los WebSocket entran por
 * `upgrade`, no por `request`, así que no cuentan.
 */
export class InFlightRequests {
  private pending = 0;
  private closing = false;
  private idleWaiters: Array<() => void> = [];

  /**
   * Empieza a contar las peticiones de `server`. El listener va PRIMERO
   * (`prependListener`): corre antes que el de la aplicación, que puede
   * responder de forma síncrona y ya no dejaría fijar cabeceras.
   */
  attach(server: Server): void {
    server.prependListener(
      'request',
      (request: IncomingMessage, response: ServerResponse) => {
        if (request.url?.startsWith(LONG_LIVED_PATH_PREFIX)) {
          return;
        }
        if (this.isClosing) {
          // La conexión no se reutiliza: el cliente (o el proxy) abre otra, que
          // ya no encontrará este proceso.
          response.setHeader('Connection', 'close');
        }
        this.pending += 1;
        response.once('close', () => {
          this.pending -= 1;
          if (this.pending === 0) {
            this.releaseWaiters();
          }
        });
      },
    );
  }

  get inFlight(): number {
    return this.pending;
  }

  /** Cerrando: `drain` o `beginClosing` ya corrieron, o el proceso recibió SIGTERM/SIGINT. */
  get isClosing(): boolean {
    return this.closing || isShutdownRequested();
  }

  /** Marca el cierre sin esperar (lo usa `onModuleDestroy`, que corre antes del drenado). */
  beginClosing(): void {
    this.closing = true;
  }

  /**
   * Deja de tratar al servidor como disponible y espera a que terminen las
   * peticiones en curso. `true` si terminaron todas; `false` si venció
   * `timeoutMs` con alguna todavía abierta.
   */
  async drain(timeoutMs: number): Promise<boolean> {
    this.closing = true;
    if (this.pending === 0) {
      return true;
    }
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.idleWaiters = this.idleWaiters.filter((waiter) => waiter !== done);
        resolve(false);
      }, timeoutMs);
      const done = (): void => {
        clearTimeout(timer);
        resolve(true);
      };
      this.idleWaiters.push(done);
    });
  }

  private releaseWaiters(): void {
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const waiter of waiters) {
      waiter();
    }
  }
}
