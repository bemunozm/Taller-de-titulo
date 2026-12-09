import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { errorMessage } from '../common/utils/error-message.util';
import { doorLabelFor } from '../audit/entity-label';
import type { HubLinkRecovery } from './hub-telemetry';

/** Tipo de entidad de la fila de auditoría de desplazamientos repetidos. */
export const HUB_DISPLACEMENT_AUDIT_ENTITY_TYPE = 'HubDisplacement';

/** Tipo de entidad de la fila de una orden de apertura que el módulo no ejecutó. */
export const DOOR_OPEN_REJECTED_AUDIT_ENTITY_TYPE = 'DoorOpenRejected';

/** Tipo de entidad de la fila de un enlace WiFi que el módulo recuperó (`link_recovered`). */
export const HUB_LINK_RECOVERED_AUDIT_ENTITY_TYPE = 'HubLinkRecovered';

/**
 * Auditoría best-effort (fuera del camino crítico, nunca lanza) de eventos de
 * seguridad del namespace `/hub`. Mismo patrón que `DoorOpenAuditor`.
 */
@Injectable()
export class HubEventAuditor {
  private readonly logger = new Logger(HubEventAuditor.name);

  constructor(private readonly auditService: AuditService) {}

  /** Una orden `hub:door_open` que el módulo NO ejecutó (la rechazó por la razón dada). */
  recordDoorOpenRejected(
    hubId: string,
    organizationId: string | null,
    commandId: string,
    accessType: string,
    reason: string,
  ): void {
    void this.auditService
      .log({
        module: AuditModule.DIGITAL_CONCIERGE,
        action: AuditAction.CREATE,
        organizationId,
        entityId: commandId,
        entityType: DOOR_OPEN_REJECTED_AUDIT_ENTITY_TYPE,
        entityLabel: doorLabelFor(accessType),
        newValue: { hubId, commandId, accessType, executed: false, reason },
        description: `Orden de apertura NO ejecutada por el módulo (${reason})`,
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `No se pudo auditar el rechazo de la orden ${commandId}: ${errorMessage(error)}`,
        );
      });
  }

  /** El módulo recuperó el enlace tras una caída (`hub:stateChanged` `link_recovered`). */
  recordLinkRecovered(
    hubId: string,
    organizationId: string | null,
    recovery: HubLinkRecovery,
  ): void {
    const downSeconds =
      recovery.downMs === undefined
        ? 'n/a'
        : Math.round(recovery.downMs / 1000);
    void this.auditService
      .log({
        module: AuditModule.DIGITAL_CONCIERGE,
        action: AuditAction.CREATE,
        organizationId,
        entityId: hubId,
        entityType: HUB_LINK_RECOVERED_AUDIT_ENTITY_TYPE,
        entityLabel: hubId,
        newValue: { hubId, ...recovery },
        description: `Enlace del módulo recuperado tras ${downSeconds} s caído`,
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `No se pudo auditar la recuperación de enlace del hub ${hubId}: ${errorMessage(error)}`,
        );
      });
  }

  /**
   * Un `hubId` fue desplazado varias veces en poco tiempo por reconexiones
   * (dos dispositivos con el mismo hubId: p. ej. un secret robado).
   */
  recordDisplacement(
    hubId: string,
    organizationId: string | null,
    count: number,
    windowMinutes: number,
  ): void {
    void this.auditService
      .log({
        module: AuditModule.DIGITAL_CONCIERGE,
        action: AuditAction.CREATE,
        organizationId,
        entityId: hubId,
        entityType: HUB_DISPLACEMENT_AUDIT_ENTITY_TYPE,
        entityLabel: hubId,
        newValue: { hubId, displacements: count, windowMinutes },
        description: `Hub desplazado ${count} veces en ${windowMinutes} min por reconexiones`,
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `No se pudo auditar el desplazamiento del hub ${hubId}: ${errorMessage(error)}`,
        );
      });
  }
}
