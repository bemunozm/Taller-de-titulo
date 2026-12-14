import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
  Optional,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { Server } from 'http';
import { InFlightRequests } from './in-flight-requests';
import {
  isShutdownRequested,
  stopAcceptingConnections,
} from './shutdown-state';

/**
 * Cuánto se espera a que terminen las peticiones en curso al recibir
 * SIGTERM/SIGINT. Con el resto del cierre (hooks de módulos, cierre de la
 * conexión a la BD) debe caber en `SHUTDOWN_WATCHDOG_MS` y este en el
 * `stop_grace_period` del servicio (deploy/docker-compose.prod.yml).
 */
export const SHUTDOWN_DRAIN_TIMEOUT_MS = 15_000;

/** Token para cambiar el plazo de espera (solo los tests lo hacen). */
export const SHUTDOWN_DRAIN_TIMEOUT_TOKEN = 'SHUTDOWN_DRAIN_TIMEOUT_MS';

/** Tope duro del cierre completo: pasado, el proceso sale aunque algo siga colgado. */
export const SHUTDOWN_WATCHDOG_MS = 25_000;

/**
 * Apagado ordenado del servidor HTTP.
 *
 * Sin `app.enableShutdownHooks()` el proceso (PID 1 del contenedor) ignora
 * SIGTERM y Docker lo mata a los 10 s con peticiones a medias: p. ej. una
 * creación ya guardada cuya respuesta nunca llega. Con los hooks, Nest cierra
 * el servidor HTTP al final de la secuencia de cierre y sin plazo. Este
 * servicio (hook `beforeApplicationShutdown`) lo acota: deja de aceptar
 * conexiones nuevas, cierra las inactivas, espera —hasta
 * `SHUTDOWN_DRAIN_TIMEOUT_MS`— a que terminen las peticiones en curso y corta
 * las que sigan abiertas. Mientras tanto `GET /health` responde 503.
 */
@Injectable()
export class GracefulShutdownService
  implements OnModuleInit, OnModuleDestroy, BeforeApplicationShutdown
{
  private readonly logger = new Logger(GracefulShutdownService.name);
  private readonly requests = new InFlightRequests();

  constructor(
    private readonly httpAdapterHost: HttpAdapterHost,
    @Optional()
    @Inject(SHUTDOWN_DRAIN_TIMEOUT_TOKEN)
    private readonly drainTimeoutMs: number = SHUTDOWN_DRAIN_TIMEOUT_MS,
  ) {}

  onModuleInit(): void {
    const server = this.httpServer();
    if (server) {
      this.requests.attach(server);
    }
  }

  /**
   * `true` desde que empezó el cierre: desde la señal SIGTERM/SIGINT (estado
   * compartido, ver `shutdown-state`) o desde `onModuleDestroy` si el cierre
   * no vino de una señal.
   */
  isShuttingDown(): boolean {
    return isShutdownRequested() || this.requests.isClosing;
  }

  /**
   * Nest corre `onModuleDestroy` ANTES de `beforeApplicationShutdown`: marcar
   * el cierre y dejar de aceptar conexiones aquí evita una ventana en que
   * `/health` respondería 200 mientras otros módulos terminan de cerrarse (si
   * el cierre vino de una señal, el listener de `armShutdownWatchdog` ya lo hizo).
   */
  onModuleDestroy(): void {
    this.requests.beginClosing();
    const server = this.httpServer();
    if (server) {
      stopAcceptingConnections(server);
    }
  }

  async beforeApplicationShutdown(signal?: string): Promise<void> {
    const server = this.httpServer();
    if (!server) {
      return;
    }
    const pending = this.requests.inFlight;
    this.logger.log(
      `Apagado ordenado${signal ? ` (${signal})` : ''}: sin conexiones nuevas, ${pending} petición(es) en curso`,
    );
    stopAcceptingConnections(server);
    const drained = await this.requests.drain(this.drainTimeoutMs);
    if (drained) {
      this.logger.log('Peticiones en curso terminadas');
      server.closeIdleConnections();
    } else {
      this.logger.warn(
        `Pasaron ${this.drainTimeoutMs} ms con ${this.requests.inFlight} petición(es) sin terminar: se cortan`,
      );
      server.closeAllConnections();
    }
  }

  private httpServer(): Server | null {
    const adapter = this.httpAdapterHost.httpAdapter as
      | { getHttpServer(): Server }
      | undefined;
    return adapter?.getHttpServer() ?? null;
  }
}
