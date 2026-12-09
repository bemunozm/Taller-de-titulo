import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { errorMessage } from '../common/utils/error-message.util';
import { redactPersonalData } from '../common/privacy/pii-redaction';
import { doorLabelFor } from '../audit/entity-label';
import type { DoorAccessType } from './hub-access-type';

/** Quién pidió la apertura física. */
export type DoorOpenSource =
  /** Apertura manual desde la web (`POST /access/manual-open`). */
  | 'manual'
  /** Lectura de patente autorizada por el worker LPR. */
  | 'lpr'
  /** Conserje aprobó un paso pendiente de patente (`PATCH /detections/pending/:id/respond`). */
  | 'lpr-approval'
  /** Tool `abrir_acceso` del agente (citófono o conserje). */
  | 'agent_tool'
  /** Respuesta del residente a la visita del citófono/kiosko. */
  | 'concierge_response'
  /** Canje de QR en el kiosko. */
  | 'kiosk_qr';

/** Lo que queda en `audit_logs` de una orden de apertura física. */
export interface DoorOpenAuditEntry {
  source: DoorOpenSource;
  accessType: DoorAccessType;
  organizationId: string | null;
  /** Cuántos módulos recibieron la orden (`HubGateway.sendDoorOpen`). */
  modules: number;
  /** `commandId` que viajó en `hub:door_open`: une esta fila con el log del hub. */
  commandId: string;
  /** Usuario humano que la pidió (apertura manual); sin él, queda null. */
  userId?: string | null;
  /** Hub/dispositivo de la sesión que originó la orden. */
  hubId?: string | null;
  sessionId?: string | null;
  visitId?: string | null;
  detectionId?: string | null;
  /** Intento de acceso aprobado (`lpr-approval`). */
  attemptId?: string | null;
  /**
   * Raw gate-safety interlock status at the moment of a HUMAN-triggered
   * vehicular opening (`lpr-approval`, `manual`). Informative: those openings
   * never wait for it.
   */
  gateSafetyStatus?: string | null;
  /** Patente (se enmascara antes de guardarse, igual que el resto de la auditoría). */
  plate?: string | null;
  /** Actor del agente (usuario o hub) y su canal. */
  actorId?: string | null;
  channel?: string | null;
}

/** Tipo de entidad de las filas de auditoría de una orden de apertura. */
export const DOOR_OPEN_AUDIT_ENTITY_TYPE = 'DoorOpenCommand';

/**
 * Ciclo de una apertura automática que el interlock de la puerta peatonal
 * (`gate-safety`) retuvo: `held` al retenerla, `joined` si se unió a otra ya
 * retenida y luego UNO de los desenlaces (`released` = se abrió, el resto = no
 * se abrió).
 */
export type DoorOpenHoldEvent =
  | 'held'
  | 'joined'
  | 'released'
  | 'cancelled-timeout'
  | 'cancelled-no-signal'
  | 'failed'
  | 'aborted';

/** Lo que queda en `audit_logs` de una apertura retenida por el interlock. */
export interface DoorOpenHoldAuditEntry {
  event: DoorOpenHoldEvent;
  organizationId: string | null;
  /** Detección que originó la apertura (es el `entityId` de la fila). */
  detectionId: string;
  /** Patente (se enmascara antes de guardarse). */
  plate?: string | null;
  /** Milisegundos que esperó (en los desenlaces). */
  heldMs?: number;
  /** `commandId` de la orden de apertura (solo `released`). */
  commandId?: string | null;
}

/** Tipo de entidad de las filas de auditoría de una apertura retenida. */
export const DOOR_OPEN_HOLD_AUDIT_ENTITY_TYPE = 'DoorOpenHold';

const HOLD_EVENT_DESCRIPTIONS: Record<DoorOpenHoldEvent, string> = {
  held: 'apertura retenida: persona en la puerta peatonal',
  joined: 'apertura unida a otra ya retenida (no se apila otro pulso)',
  released: 'apertura liberada: la puerta peatonal quedó libre',
  'cancelled-timeout':
    'apertura cancelada: persona en la puerta peatonal hasta el límite de espera',
  'cancelled-no-signal':
    'apertura cancelada: sin señal de la cámara de seguridad del portón',
  failed: 'apertura fallida tras la espera: no se pudo emitir la orden',
  aborted: 'apertura descartada: el servicio se apagó durante la espera',
};

/**
 * Auditoría de TODA apertura física (relé del portón o la puerta). Se usa
 * desde cada punto que llama a `HubGateway.sendDoorOpen`.
 *
 * BEST-EFFORT y fuera del camino crítico: `record` NO es asíncrono para quien
 * lo llama y nunca lanza; la escritura corre aparte y un fallo solo deja un
 * warning. Una auditoría caída no puede impedir ni retrasar una apertura (la
 * orden ya salió hacia el hub antes de llamar acá).
 *
 * La fila usa `AuditAction.CREATE` + `entityType: 'DoorOpenCommand'` con el
 * `commandId` como `entityId` (mismo módulo que la apertura manual y el canje
 * de QR). Reutiliza una acción existente a propósito: `AuditAction` es un
 * enum de Postgres y uno nuevo exigiría una migración. La patente pasa por
 * `redactPersonalData` (`AB**12`); nunca se guardan RUT, teléfono ni nombres.
 */
@Injectable()
export class DoorOpenAuditor {
  private readonly logger = new Logger(DoorOpenAuditor.name);

  constructor(private readonly auditService: AuditService) {}

  record(entry: DoorOpenAuditEntry): void {
    void this.write(entry).catch((error: unknown) => {
      this.logger.warn(
        `No se pudo auditar la apertura (${entry.source}, commandId=${entry.commandId}): ${errorMessage(error)}`,
      );
    });
  }

  /**
   * Auditoría de una apertura retenida por el interlock. Mismas garantías que
   * `record`: best-effort, no asíncrona para quien la llama y nunca lanza.
   */
  recordHold(entry: DoorOpenHoldAuditEntry): void {
    void this.writeHold(entry).catch((error: unknown) => {
      this.logger.warn(
        `No se pudo auditar la apertura retenida (${entry.event}, detectionId=${entry.detectionId}): ${errorMessage(error)}`,
      );
    });
  }

  private async writeHold(entry: DoorOpenHoldAuditEntry): Promise<void> {
    await this.auditService.log({
      module: AuditModule.DIGITAL_CONCIERGE,
      action: AuditAction.CREATE,
      organizationId: entry.organizationId,
      entityId: entry.detectionId,
      entityType: DOOR_OPEN_HOLD_AUDIT_ENTITY_TYPE,
      entityLabel: doorLabelFor('vehicular'),
      newValue: redactPersonalData({
        event: entry.event,
        source: 'lpr',
        accessType: 'vehicular',
        detectionId: entry.detectionId,
        plate: entry.plate ?? undefined,
        heldMs: entry.heldMs,
        commandId: entry.commandId ?? undefined,
      }),
      description: `Interlock del portón (lpr, vehicular): ${HOLD_EVENT_DESCRIPTIONS[entry.event]}`,
    });
  }

  private async write(entry: DoorOpenAuditEntry): Promise<void> {
    const delivered = entry.modules > 0;
    await this.auditService.log({
      module: AuditModule.DIGITAL_CONCIERGE,
      action: AuditAction.CREATE,
      organizationId: entry.organizationId,
      userId: entry.userId ?? undefined,
      entityId: entry.commandId,
      entityType: DOOR_OPEN_AUDIT_ENTITY_TYPE,
      entityLabel: doorLabelFor(entry.accessType),
      newValue: redactPersonalData({
        source: entry.source,
        accessType: entry.accessType,
        delivered,
        modules: entry.modules,
        commandId: entry.commandId,
        hubId: entry.hubId ?? undefined,
        sessionId: entry.sessionId ?? undefined,
        visitId: entry.visitId ?? undefined,
        detectionId: entry.detectionId ?? undefined,
        attemptId: entry.attemptId ?? undefined,
        gateSafetyStatus: entry.gateSafetyStatus ?? undefined,
        plate: entry.plate ?? undefined,
        actorId: entry.actorId ?? undefined,
        channel: entry.channel ?? undefined,
      }),
      description: `Apertura física (${entry.source}, ${entry.accessType}): ${delivered ? 'orden entregada' : 'sin módulos conectados'}`,
    });
  }
}
