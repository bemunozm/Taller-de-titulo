import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from './audit.service';
import { AuditAction, AuditModule } from './entities/audit-log.entity';
import { maskPlate } from '../common/privacy/pii-mask';

/** Una misma persona buscando lo mismo deja una sola fila por esta ventana. */
export const SEARCH_AUDIT_WINDOW_MS = 10 * 60 * 1000;
/** Tope de búsquedas recordadas en memoria (el sondeo no puede hacerla crecer sin límite). */
export const SEARCH_AUDIT_MAX_ENTRIES = 5000;

export const ACCESS_HISTORY_SEARCH_DESCRIPTION =
  'Búsqueda en el historial de accesos';

export interface AccessHistorySearch {
  userId: string;
  organizationId: string | null;
  /** Patente buscada, ya normalizada (mayúsculas, sin separadores). Vacía = no hay búsqueda. */
  term: string;
  ip?: string;
  userAgent?: string;
  /** Ruta SIN query string (la query lleva el término sin enmascarar). */
  endpoint: string;
}

/**
 * Deja rastro de las BÚSQUEDAS dirigidas en el historial de accesos (quién
 * consultó los movimientos de qué vehículo) sin auditar el sondeo.
 *
 *  - Solo audita cuando hay un término de búsqueda no vacío: el listado sin
 *    filtros que la pantalla de Trazabilidad refresca cada 15 s no deja filas.
 *  - El término se guarda ENMASCARADO (`AB**12`) en `entityLabel`; el valor
 *    completo no llega a la base ni a los logs.
 *  - Como máximo una fila por usuario + término cada 10 minutos
 *    (`SEARCH_AUDIT_WINDOW_MS`): refrescar la misma búsqueda no la repite.
 *
 * LÍMITE: la memoria de deduplicación es del PROCESO. Con varias instancias
 * del backend cada una la lleva por su cuenta, así que la misma búsqueda puede
 * dejar hasta una fila por instancia cada 10 minutos (nunca se pierde una
 * búsqueda; a lo sumo se repite). Un reinicio también la vacía.
 */
@Injectable()
export class AuditSearchRecorder {
  private readonly logger = new Logger(AuditSearchRecorder.name);
  /** clave (hash usuario+término) -> instante en que vuelve a poder registrarse. */
  private readonly recent = new Map<string, number>();

  constructor(private readonly auditService: AuditService) {}

  /** Registra la búsqueda si corresponde. Nunca lanza ni retrasa la respuesta. */
  async recordAccessHistorySearch(search: AccessHistorySearch): Promise<void> {
    const term = search.term.trim();
    if (term.length === 0 || !this.claim(search.userId, term)) {
      return;
    }
    try {
      await this.auditService.log({
        module: AuditModule.DETECTIONS,
        action: AuditAction.READ,
        userId: search.userId,
        organizationId: search.organizationId,
        entityLabel: maskPlate(term),
        metadata: {
          ip: search.ip,
          userAgent: search.userAgent,
          endpoint: search.endpoint,
          method: 'GET',
          statusCode: 200,
        },
        description: ACCESS_HISTORY_SEARCH_DESCRIPTION,
      });
    } catch (error) {
      this.logger.error(
        'Failed to log audit search',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** `true` si esta búsqueda no se registró en los últimos 10 minutos (y la deja marcada). */
  private claim(userId: string, term: string): boolean {
    const now = Date.now();
    const key = createHash('sha256').update(`${userId}\0${term}`).digest('hex');
    const until = this.recent.get(key);
    if (until !== undefined && until > now) {
      return false;
    }
    this.makeRoom(now);
    // Reinsertar mueve la clave al final: el orden del Map es el de expiración.
    this.recent.delete(key);
    this.recent.set(key, now + SEARCH_AUDIT_WINDOW_MS);
    return true;
  }

  /** Mantiene el tope: primero descarta lo vencido y, si hace falta, lo más antiguo. */
  private makeRoom(now: number): void {
    if (this.recent.size < SEARCH_AUDIT_MAX_ENTRIES) {
      return;
    }
    for (const [key, until] of this.recent) {
      if (until <= now) {
        this.recent.delete(key);
      }
    }
    while (this.recent.size >= SEARCH_AUDIT_MAX_ENTRIES) {
      const oldest = this.recent.keys().next();
      if (oldest.done) {
        break;
      }
      this.recent.delete(oldest.value);
    }
  }
}
