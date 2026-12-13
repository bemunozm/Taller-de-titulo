import { Logger } from '@nestjs/common';
import type { AuditSnapshotter } from './audit-snapshots';

/**
 * Lo que la auditoría lee de la request (ver `AuditInterceptor`): el handler
 * deja aquí el estado anterior y, si la respuesta no sirve, el estado nuevo.
 */
export interface AuditCaptureRequest {
  oldValue?: unknown;
  auditNewValue?: unknown;
  /**
   * Condominio efectivo de la operación cuando difiere del contexto del actor
   * (un super-administrador que actúa sobre un condominio ajeno).
   */
  auditOrganizationId?: string;
  /** Entidad afectada cuando ni la ruta (`:id`) ni la respuesta (`id`) la traen. */
  auditEntityId?: string;
  /**
   * Autor de la operación en una ruta pública (sin sesión) que un token de un
   * solo uso ya identificó (ver `AuditInterceptor`). Solo se fija DESPUÉS de
   * validar el token.
   */
  auditActorId?: string;
  /**
   * No registrar esta operación en la bitácora (ni éxito ni error): una acción
   * idempotente sin cambios o un rechazo esperado y frecuente. Ver
   * `AuditInterceptor`. Solo se respeta si el handler declara
   * `@Auditable({ allowSkip: true })`.
   */
  auditSkip?: boolean;
}

const logger = new Logger('AuditCapture');

/** Solo la clase del error: el mensaje puede traer datos del cliente. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'error';
}

/**
 * Deja en `request.oldValue` la instantánea de la entidad ANTES del cambio
 * (la que `@Auditable({ captureOldValue: true })` guarda como `oldValue`).
 *
 * Best-effort y sin efecto sobre la operación: si la entidad no se puede
 * cargar (404, fuera de alcance, error de BD) el valor queda sin fijar y es la
 * operación real la que responde el error que corresponda; la auditoría nunca
 * cambia el resultado de la request. Lee antes de que el servicio escriba, así
 * que un cambio concurrente entre ambas lecturas puede no reflejarse.
 */
export async function captureOldValue<T>(
  request: AuditCaptureRequest,
  load: () => Promise<T>,
  snapshot: AuditSnapshotter,
): Promise<void> {
  try {
    request.oldValue = snapshot(await load()) ?? undefined;
  } catch (error) {
    logger.debug(`Estado anterior no capturado (${errorName(error)})`);
  }
}

/**
 * Deja en `request.auditNewValue` la instantánea del estado DESPUÉS del
 * cambio, para endpoints cuya respuesta no es la entidad (p. ej. `{ affected }`).
 * Mismas garantías que `captureOldValue`.
 */
export async function captureNewValue<T>(
  request: AuditCaptureRequest,
  load: () => Promise<T>,
  snapshot: AuditSnapshotter,
): Promise<void> {
  try {
    request.auditNewValue = snapshot(await load()) ?? undefined;
  } catch (error) {
    logger.debug(`Estado nuevo no capturado (${errorName(error)})`);
  }
}
