import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { errorMessage } from '../common/utils/error-message.util';
import { HubGateway, type DoorOpenConfirmation } from '../hub/hub.gateway';
import { AccessAttempt } from './entities/access-attempt.entity';

/** Tope de órdenes sin confirmar en memoria (igual que las pendientes del hub). */
const ORDERED_ATTEMPTS_MAX = 500;

/**
 * Guarda `openConfirmedAt`: el instante en que el ESP32 confirmó
 * (`relay_pulsed`) la apertura AUTOMÁTICA que originó un intento.
 *
 * DEBE ser un provider ESTÁTICO (singleton): solo depende del repositorio y del
 * gateway. `DetectionsService` es request-scoped (hereda el scope de
 * `TenantContextService` a través de `VehiclesService`/`VisitsService`), así
 * que Nest no le ejecuta `onModuleInit` y cada request tiene su propia
 * instancia: con la suscripción y el mapa allí, ninguna confirmación se
 * guardaba.
 *
 * El mapa `commandId -> attemptId` vive en memoria: la confirmación llega en
 * segundos; un reinicio en ese lapso pierde solo esa apertura.
 */
@Injectable()
export class OpenConfirmationRecorder implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OpenConfirmationRecorder.name);
  private readonly orderedAttempts = new Map<string, string>();
  private readonly inFlight = new Set<Promise<void>>();
  private unsubscribe: (() => void) | null = null;

  constructor(
    @InjectRepository(AccessAttempt)
    private readonly attemptsRepo: Repository<AccessAttempt>,
    private readonly hubGateway: HubGateway,
  ) {}

  onModuleInit(): void {
    this.unsubscribe = this.hubGateway.onDoorOpenConfirmed((confirmation) =>
      this.record(confirmation),
    );
  }

  async onModuleDestroy(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    await this.flush();
  }

  /** Recuerda qué intento originó la orden. Llamar ANTES de enviarla al hub. */
  remember(commandId: string, attemptId: string): void {
    while (this.orderedAttempts.size >= ORDERED_ATTEMPTS_MAX) {
      const oldest = this.orderedAttempts.keys().next();
      if (oldest.done) break;
      this.orderedAttempts.delete(oldest.value);
    }
    this.orderedAttempts.set(commandId, attemptId);
  }

  /** Espera las escrituras en vuelo (cierre ordenado y tests). */
  async flush(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.all([...this.inFlight]);
    }
  }

  /**
   * Solo la PRIMERA confirmación (condicionado a `openConfirmedAt IS NULL`).
   * Fire-and-forget y a prueba de fallos: la métrica nunca afecta al hub.
   */
  private record(confirmation: DoorOpenConfirmation): void {
    const attemptId = this.orderedAttempts.get(confirmation.commandId);
    if (!attemptId) return;
    this.orderedAttempts.delete(confirmation.commandId);
    // `Promise.resolve().then`: un fallo (incluso síncrono) nunca llega al hub.
    const task = Promise.resolve()
      .then(() =>
        this.attemptsRepo.update(
          { id: attemptId, openConfirmedAt: IsNull() },
          { openConfirmedAt: new Date(confirmation.confirmedAt) },
        ),
      )
      .then(() => undefined)
      .catch((error: unknown) => {
        this.logger.error(
          `No se pudo guardar la confirmación de la apertura del intento ${attemptId}: ${errorMessage(error)}`,
        );
      });
    this.inFlight.add(task);
    void task.finally(() => this.inFlight.delete(task));
  }
}
