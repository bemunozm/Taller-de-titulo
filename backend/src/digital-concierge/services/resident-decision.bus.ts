import { Injectable, Logger } from '@nestjs/common';
import { errorMessage } from '../../common/utils/error-message.util';
import type { DoorAccessType } from '../../hub/hub-access-type';

/** Decisión del residente sobre la solicitud de una sesión. */
export interface ResidentDecision {
  sessionId: string;
  outcome: 'admitted' | 'approved-not-opened' | 'denied';
  /** Con aprobación: qué acceso abre la solicitud (portón o puerta peatonal). */
  access?: DoorAccessType;
}

export type ResidentDecisionListener = (decision: ResidentDecision) => void;

/**
 * Bus en proceso de las decisiones del residente.
 *
 * DEBE ser un provider SINGLETON y sin dependencias request-scoped:
 * `DigitalConciergeService` y `LiveSidebandService` pueden terminar
 * instanciándose por request (heredan el scope de `TenantContextService`
 * a través de `ToolRegistryService`), y quien publica (el request del
 * residente) y quien escucha (la llamada Live, nacida en otro request) son
 * instancias distintas. El estado compartido vive acá, en una sola instancia.
 */
@Injectable()
export class ResidentDecisionBus {
  private readonly logger = new Logger(ResidentDecisionBus.name);
  private readonly listeners = new Set<ResidentDecisionListener>();

  /** Suscribe un listener; devuelve la función para desuscribirse. */
  subscribe(listener: ResidentDecisionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Avisa a todos; un listener que falla no afecta a los demás ni a quien publica. */
  publish(decision: ResidentDecision): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(decision);
      } catch (error: unknown) {
        this.logger.error(
          `Listener de decisión del residente falló: ${errorMessage(error)}`,
        );
      }
    }
  }
}
