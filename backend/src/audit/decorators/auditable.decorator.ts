import { SetMetadata } from '@nestjs/common';
import { AuditAction, AuditModule } from '../entities/audit-log.entity';
import type { AuditSnapshotter } from '../audit-snapshots';

export interface AuditableOptions {
  module: AuditModule;
  action: AuditAction;
  entityType?: string;
  description?: string;
  /** Guarda la respuesta del handler como `newValue` (redactada). */
  captureResponse?: boolean;
  /**
   * Guarda `request.oldValue` como `oldValue` (redactado). Lo fija el handler
   * con `captureOldValue()` (`audit-capture.ts`) ANTES de llamar al servicio;
   * sin eso queda nulo.
   */
  captureOldValue?: boolean;
  /**
   * Reduce la respuesta a una instantánea acotada antes de guardarla como
   * `newValue` (con `captureResponse`), con la misma forma que el `oldValue`
   * para que se puedan comparar. Ver `audit-snapshots.ts`.
   */
  snapshot?: AuditSnapshotter;
}

export const AUDITABLE_KEY = 'auditable';
export const Auditable = (options: AuditableOptions) =>
  SetMetadata(AUDITABLE_KEY, options);
