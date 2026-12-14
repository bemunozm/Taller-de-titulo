import type { Server } from 'http';

/**
 * Estado de apagado del proceso, compartido entre el listener de señales
 * (`armShutdownWatchdog`, fuera de Nest) y los servicios que lo consultan.
 * Se marca al recibir SIGTERM/SIGINT, antes de que Nest empiece a cerrar los
 * módulos: así `/health` responde 503 y el servidor deja de aceptar conexiones
 * desde el primer instante, no cuando le toca el turno al hook del módulo.
 */
let shutdownRequested = false;

export function markShutdownRequested(): void {
  shutdownRequested = true;
}

export function isShutdownRequested(): boolean {
  return shutdownRequested;
}

/** Solo para los tests: el estado vive en el módulo y se comparte dentro de un mismo archivo. */
export function resetShutdownRequestedForTests(): void {
  shutdownRequested = false;
}

/**
 * Deja de aceptar conexiones nuevas y cierra las inactivas; las peticiones en
 * curso siguen. Idempotente (se llama desde la señal y desde los hooks de Nest).
 */
export function stopAcceptingConnections(server: Server): void {
  server.close();
  server.closeIdleConnections();
}
