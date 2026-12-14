import { Logger } from '@nestjs/common';
import type { Server } from 'http';
import { SHUTDOWN_WATCHDOG_MS } from './graceful-shutdown.service';
import {
  markShutdownRequested,
  stopAcceptingConnections,
} from './shutdown-state';

const logger = new Logger('Shutdown');

/**
 * Escucha SIGTERM/SIGINT para dos cosas:
 *  1. Marcar el apagado y, si se pasa el servidor HTTP, dejar de aceptar
 *     conexiones EN EL ACTO (síncrono, dentro del propio listener). Nest cierra
 *     los módulos después (`onModuleDestroy` corre antes que
 *     `beforeApplicationShutdown`): sin esto `/health` seguiría en 200 y se
 *     aceptarían conexiones nuevas mientras otros módulos terminan de cerrar.
 *     Hay que llamarla ANTES de `app.enableShutdownHooks()`: los listeners
 *     corren en el orden en que se registraron.
 *  2. Tope duro: arma un temporizador que termina el proceso (código 1) si el
 *     cierre ordenado no acabó a tiempo. Un hook de módulo colgado o una
 *     conexión que nunca cierra no debe dejar al proceso esperando hasta que
 *     Docker lo mate. No mantiene vivo el proceso (`unref`).
 */
export function armShutdownWatchdog(
  timeoutMs: number = SHUTDOWN_WATCHDOG_MS,
  server?: Server,
): void {
  const arm = (signal: NodeJS.Signals): void => {
    markShutdownRequested();
    if (server) {
      stopAcceptingConnections(server);
    }
    setTimeout(() => {
      logger.error(
        `El cierre tras ${signal} no terminó en ${timeoutMs} ms: se fuerza la salida`,
      );
      process.exit(1);
    }, timeoutMs).unref();
  };
  process.once('SIGTERM', arm);
  process.once('SIGINT', arm);
}
