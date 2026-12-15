import {
  ForbiddenException,
  Injectable,
  Logger,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, Repository } from 'typeorm';
import { Camera } from '../cameras/entities/camera.entity';
import { hasGateSafetyZone } from '../cameras/guardian-zones';
import { errorMessage } from '../common/utils/error-message.util';
import {
  parseGateSafetyMaxHoldMs,
  parseGateSafetyOnNoSignal,
  parseGateSafetyStaleMs,
  type GateSafetyNoSignalPolicy,
} from '../config/env.validation';
import type { ReportPresenceDto } from './dto/report-presence.dto';
import type {
  GateSafetyStatus,
  HeldOpenOutcome,
  OpenDisposition,
  PresenceAck,
  PresenceRecord,
} from './gate-safety.types';

/** Cada cuánto una apertura retenida vuelve a mirar si la puerta quedó libre. */
export const GATE_SAFETY_POLL_INTERVAL_MS = 500;
/**
 * Vida de la lista de cámaras con zona `gate-safety` de un condominio. Corta a
 * propósito: así una zona recién dibujada o borrada se nota sin invalidación
 * explícita desde `CamerasService`.
 */
export const GATE_SAFETY_CONFIG_TTL_MS = 5000;
/**
 * Espera máxima por la consulta de zonas: una BD lenta no puede retrasar sin
 * límite la respuesta "Permitido" al worker LPR (su timeout es de 10 s). Pasado
 * el plazo se usa el último valor conocido (si había cámaras configuradas) o,
 * sin él, `no-signal`; la consulta sigue en segundo plano y refresca la caché.
 */
export const GATE_SAFETY_LOOKUP_WAIT_MS = 1500;
/**
 * Una lista VACÍA conocida ("el condominio no tiene zonas") se sigue usando
 * hasta este tiempo después de vencer su caché, sin esperar la consulta (que
 * se refresca en segundo plano): una organización sin zonas no debe sufrir
 * esperas ni retenciones por una BD lenta. Pasado el plazo, o sin valor previo
 * (arranque en frío), manda el fail-safe (`no-signal`).
 */
export const GATE_SAFETY_EMPTY_STALE_REUSE_MS = 60 * 1000;
/** Espera máxima por el estado en las aperturas de una persona (nunca las retrasa más). */
export const GATE_SAFETY_HUMAN_STATUS_WAIT_MS = 200;
/**
 * Un reporte con `observedAt` ANTERIOR al guardado, pero por menos que esto,
 * es un desorden de red y se ignora. Uno anterior por MÁS tiempo se acepta: lo
 * más probable es que el reloj del worker haya retrocedido (reinicio, NTP) y
 * ignorarlo dejaría la señal vencida hasta que el reloj lo alcance. No hay
 * rechazo absoluto contra el reloj del servidor (el desfase entre procesos no
 * está acotado); la vigencia se mide siempre con `receivedAt`.
 */
export const GATE_SAFETY_REORDER_WINDOW_MS = 10000;
/** Cada cuánto, como máximo, se repite el aviso de cámara con zona pero sin Guardián. */
export const GATE_SAFETY_UNPROTECTED_WARN_MS = 10 * 60 * 1000;

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

interface ConfiguredCamera {
  id: string;
  mountPath: string | null;
}

interface ConfigCacheEntry {
  cameras: ConfiguredCamera[];
  fetchedAt: number;
}

type HoldListener = (outcome: HeldOpenOutcome) => void | Promise<void>;

interface Hold {
  startedAt: number;
  /** Abre de verdad (crea el comando en ESE instante) y devuelve su commandId. */
  open: () => string;
  listeners: HoldListener[];
  timer: NodeJS.Timeout | null;
  lastStatus: GateSafetyStatus;
}

/**
 * Interlock entre el portón vehicular (cuya hoja corre hacia la puerta
 * peatonal) y la presencia de personas en esa puerta.
 *
 * El Guardián de la cámara de la puerta reporta cada ~1 s si hay alguien en la
 * zona `gate-safety` (`POST /gate-safety/presence`). Este servicio guarda esa
 * señal y decide si la apertura automática por patente puede salir ya o debe
 * esperar. Solo se usa en el camino del LPR: la apertura manual, el QR del
 * kiosko, el agente y la respuesta del residente no pasan por acá.
 *
 * ESTADO EN MEMORIA, a propósito: la señal dura segundos (la vigencia es
 * `GATE_SAFETY_STALE_MS`), así que persistirla solo agregaría escrituras por
 * segundo sin valor. Supone UNA instancia del backend; con varias, cada una
 * vería solo los reportes que le tocaron. Tras un reinicio no hay señal hasta
 * el siguiente reporte (~1 s), y entra en juego la política `no-signal`.
 *
 * Todo se indexa por `organizationId`; el condominio sale de la API key de
 * servicio o de la detección, nunca del cuerpo de la request.
 */
@Injectable()
export class GateSafetyService implements OnModuleDestroy {
  private readonly logger = new Logger(GateSafetyService.name);
  private readonly staleMs: number;
  private readonly maxHoldMs: number;
  private readonly onNoSignal: GateSafetyNoSignalPolicy;

  /** condominio -> cámara (id) -> última señal. */
  private readonly presence = new Map<string, Map<string, PresenceRecord>>();
  private readonly configCache = new Map<string, ConfigCacheEntry>();
  private readonly lookups = new Map<string, Promise<ConfiguredCamera[]>>();
  private readonly unprotectedWarnedAt = new Map<string, number>();
  /** Una apertura retenida por condominio como máximo. */
  private readonly holds = new Map<string, Hold>();
  private shuttingDown = false;

  constructor(
    @InjectRepository(Camera)
    private readonly cameraRepository: Repository<Camera>,
    configService: ConfigService,
  ) {
    this.staleMs = parseGateSafetyStaleMs(
      configService.get<string>('GATE_SAFETY_STALE_MS'),
    );
    this.maxHoldMs = parseGateSafetyMaxHoldMs(
      configService.get<string>('GATE_SAFETY_MAX_HOLD_MS'),
    );
    this.onNoSignal = parseGateSafetyOnNoSignal(
      configService.get<string>('GATE_SAFETY_ON_NO_SIGNAL'),
    );
  }

  onModuleDestroy(): void {
    this.shuttingDown = true;
    for (const [organizationId, hold] of [...this.holds]) {
      this.holds.delete(organizationId);
      if (hold.timer) clearTimeout(hold.timer);
      hold.timer = null;
      this.logger.warn(
        `Apertura retenida del condominio ${organizationId} descartada por apagado del servicio (no se abre)`,
      );
      this.notify(hold, { kind: 'aborted', heldMs: this.heldMs(hold) });
    }
  }

  // ------------------------------------------------------------------
  // Señal de presencia
  // ------------------------------------------------------------------

  /**
   * Guarda el reporte de presencia de una cámara DEL condominio de la key.
   * Una cámara ajena o inexistente: 403 (mismo criterio que la ingesta de
   * anomalías). Una cámara propia sin zona `gate-safety` (o con el Guardián
   * apagado): se ignora, `accepted: false`.
   */
  async recordPresence(
    organizationId: string,
    dto: ReportPresenceDto,
  ): Promise<PresenceAck> {
    const cameraId = dto.cameraId.replace('_guardia', '');

    let configured = await this.findConfiguredCamera(organizationId, cameraId);
    if (!configured) {
      // Fuera de la lista (cacheada): ¿ajena, sin zona o zona recién dibujada?
      const camera = await this.findOrganizationCamera(
        organizationId,
        cameraId,
      );
      if (!camera) {
        this.logger.warn(
          `Presencia rechazada: la cámara ${cameraId.slice(0, 60)} no pertenece al condominio de la API key`,
        );
        throw new ForbiddenException(
          'La cámara no pertenece al condominio de la API key de servicio',
        );
      }
      // Una cámara con zona pero Guardián apagado o inactiva también se acepta
      // (cuenta como configurada, ver `configuredCameras`); sin zona, se ignora.
      if (!hasGateSafetyZone(camera.guardianZones)) {
        return { accepted: false };
      }
      this.configCache.delete(organizationId);
      configured = { id: camera.id, mountPath: camera.mountPath ?? null };
    }

    let cameras = this.presence.get(organizationId);
    if (!cameras) {
      cameras = new Map();
      this.presence.set(organizationId, cameras);
    }
    const previous = cameras.get(configured.id);
    if (
      previous &&
      dto.observedAt < previous.observedAt &&
      previous.observedAt - dto.observedAt <= GATE_SAFETY_REORDER_WINDOW_MS
    ) {
      // Llegó fuera de orden: el estado guardado es más nuevo.
      return { accepted: true };
    }
    cameras.set(configured.id, {
      occupied: dto.occupied,
      observedAt: dto.observedAt,
      receivedAt: Date.now(),
    });
    if (previous?.occupied !== dto.occupied) {
      this.logger.log(
        `Puerta peatonal de la cámara ${configured.id}: ${dto.occupied ? 'OCUPADA' : 'libre'}`,
      );
    }
    return { accepted: true };
  }

  /** Estado actual del interlock del condominio. Nunca lanza. */
  async status(organizationId: string): Promise<GateSafetyStatus> {
    const cameras = await this.configuredCameras(organizationId);
    if (cameras === null) {
      // No se pudo saber si hay zona (BD caída y sin caché): sin información
      // fiable, la política de "sin señal" decide.
      return 'no-signal';
    }
    if (cameras.length === 0) {
      this.presence.delete(organizationId);
      return 'not-configured';
    }

    const records = this.presence.get(organizationId);
    const now = Date.now();
    const configuredIds = new Set(cameras.map((camera) => camera.id));
    if (records) {
      for (const id of [...records.keys()]) {
        if (!configuredIds.has(id)) records.delete(id);
      }
    }

    let anyFresh = false;
    let anyOccupied = false;
    let anyMissing = false;
    for (const camera of cameras) {
      const record = records?.get(camera.id);
      if (record && now - record.receivedAt <= this.staleMs) {
        anyFresh = true;
        if (record.occupied) anyOccupied = true;
      } else {
        anyMissing = true;
      }
    }

    if (!anyFresh) return 'no-signal';
    if (anyOccupied) return 'occupied';
    // Una cámara configurada sin señal fresca puede estar viendo a alguien:
    // con la política `block` no se asume que está libre.
    if (anyMissing && this.onNoSignal === 'block') return 'occupied';
    return 'clear';
  }

  /**
   * Estado crudo para las aperturas de una PERSONA (aprobar un paso, botón
   * manual): acotado a GATE_SAFETY_HUMAN_STATUS_WAIT_MS y nunca lanza. Si no
   * llega a tiempo devuelve `undefined` y la apertura sigue sin ese dato.
   */
  async statusForHuman(
    organizationId: string,
  ): Promise<GateSafetyStatus | undefined> {
    try {
      return await this.withTimeout(
        this.status(organizationId),
        GATE_SAFETY_HUMAN_STATUS_WAIT_MS,
      );
    } catch (error) {
      this.logger.warn(
        `No se pudo leer a tiempo el estado del interlock del portón: ${errorMessage(error)}`,
      );
      return undefined;
    }
  }

  // ------------------------------------------------------------------
  // Apertura retenida
  // ------------------------------------------------------------------

  /**
   * Abre el portón cuando la puerta peatonal esté libre.
   *
   *  - Sin interlock configurado, o puerta libre (o sin señal con política
   *    `open`): llama a `open()` YA y devuelve `opened`; es el comportamiento
   *    de siempre, dentro de la misma request.
   *  - Si hay alguien (o sin señal con política `block`): devuelve `held` sin
   *    esperar y sigue en segundo plano; consulta cada 500 ms y llama a
   *    `open()` en cuanto queda libre. Pasado `GATE_SAFETY_MAX_HOLD_MS` NO
   *    abre. El desenlace llega a `onResolved`.
   *  - Si ya hay una apertura esperando en el condominio: `joined` (no se
   *    apila un segundo pulso; recibe el mismo desenlace).
   *
   * `open` debe crear la orden de apertura al ser invocada (el hub rechaza
   * órdenes con `issuedAt` de más de 15 s) y devolver su `commandId`.
   */
  async openWhenClear(
    organizationId: string | null,
    open: () => string,
    onResolved: HoldListener,
  ): Promise<OpenDisposition> {
    if (!organizationId) {
      // Cámara legacy sin condominio: no hay interlock posible (y
      // `sendDoorOpen` ya la descarta con un warning).
      open();
      return 'opened';
    }

    const joined = this.tryJoin(organizationId, onResolved);
    if (joined) return 'joined';

    const decision = await this.evaluate(organizationId);

    // Otra llamada pudo abrir una retención mientras se consultaba.
    if (this.tryJoin(organizationId, onResolved)) return 'joined';

    if (decision.proceed) {
      open();
      return 'opened';
    }

    if (this.shuttingDown) {
      await onResolved({ kind: 'aborted', heldMs: 0 });
      return 'held';
    }

    const hold: Hold = {
      startedAt: Date.now(),
      open,
      listeners: [onResolved],
      timer: null,
      lastStatus: decision.status,
    };
    this.holds.set(organizationId, hold);
    this.logger.warn(
      `Apertura del portón retenida (condominio ${organizationId}, estado ${decision.status}): máx. ${this.maxHoldMs} ms`,
    );
    this.scheduleNextPoll(organizationId, hold);
    return 'held';
  }

  // ------------------------------------------------------------------
  // Internos
  // ------------------------------------------------------------------

  private tryJoin(organizationId: string, listener: HoldListener): boolean {
    const hold = this.holds.get(organizationId);
    if (!hold) return false;
    hold.listeners.push(listener);
    this.logger.warn(
      `Apertura del portón unida a la que ya espera en el condominio ${organizationId} (no se apila otro pulso)`,
    );
    return true;
  }

  /** Estado + si la apertura puede salir (aplica la política de "sin señal"). */
  private async evaluate(
    organizationId: string,
  ): Promise<{ status: GateSafetyStatus; proceed: boolean }> {
    const status = await this.status(organizationId);
    const proceed =
      status === 'not-configured' ||
      status === 'clear' ||
      (status === 'no-signal' && this.onNoSignal === 'open');
    return { status, proceed };
  }

  private heldMs(hold: Hold): number {
    return Math.max(0, Date.now() - hold.startedAt);
  }

  private scheduleNextPoll(organizationId: string, hold: Hold): void {
    const remaining = this.maxHoldMs - this.heldMs(hold);
    // Última consulta justo en el plazo (nunca se pasa de él ni se queda corta).
    const delay = Math.max(
      1,
      Math.min(GATE_SAFETY_POLL_INTERVAL_MS, remaining),
    );
    hold.timer = setTimeout(() => {
      void this.poll(organizationId, hold);
    }, delay);
    hold.timer.unref();
  }

  private async poll(organizationId: string, hold: Hold): Promise<void> {
    if (this.holds.get(organizationId) !== hold) return;
    hold.timer = null;
    try {
      const { status, proceed } = await this.evaluate(organizationId);
      if (this.holds.get(organizationId) !== hold) return;
      hold.lastStatus = status;

      if (proceed) {
        this.release(organizationId, hold);
        return;
      }
      const heldMs = this.heldMs(hold);
      if (heldMs >= this.maxHoldMs) {
        this.cancel(organizationId, hold, status, heldMs);
        return;
      }
    } catch (error) {
      // Sin información fiable la apertura sigue retenida (fail-closed).
      this.logger.error(
        `Error evaluando el interlock del condominio ${organizationId}: ${errorMessage(error)}`,
      );
      if (this.holds.get(organizationId) !== hold) return;
      const heldMs = this.heldMs(hold);
      if (heldMs >= this.maxHoldMs) {
        this.cancel(organizationId, hold, 'no-signal', heldMs);
        return;
      }
    }
    this.scheduleNextPoll(organizationId, hold);
  }

  private release(organizationId: string, hold: Hold): void {
    this.holds.delete(organizationId);
    const heldMs = this.heldMs(hold);
    try {
      const commandId = hold.open();
      this.logger.log(
        `Puerta peatonal libre tras ${heldMs} ms: se abre el portón (condominio ${organizationId})`,
      );
      this.notify(hold, { kind: 'released', heldMs, commandId });
    } catch (error) {
      this.logger.error(
        `No se pudo abrir el portón tras la espera (condominio ${organizationId}): ${errorMessage(error)}`,
      );
      this.notify(hold, { kind: 'failed', heldMs });
    }
  }

  private cancel(
    organizationId: string,
    hold: Hold,
    finalStatus: GateSafetyStatus,
    heldMs: number,
  ): void {
    this.holds.delete(organizationId);
    const kind =
      finalStatus === 'no-signal' ? 'cancelled-no-signal' : 'cancelled-timeout';
    this.logger.warn(
      `Apertura del portón CANCELADA tras ${heldMs} ms (${kind}, condominio ${organizationId})`,
    );
    this.notify(hold, { kind, heldMs });
  }

  private notify(hold: Hold, outcome: HeldOpenOutcome): void {
    for (const listener of hold.listeners) {
      try {
        void Promise.resolve(listener(outcome)).catch((error: unknown) => {
          this.logger.error(
            `Error registrando el desenlace de la apertura retenida: ${errorMessage(error)}`,
          );
        });
      } catch (error) {
        this.logger.error(
          `Error registrando el desenlace de la apertura retenida: ${errorMessage(error)}`,
        );
      }
    }
  }

  /**
   * Cámaras del condominio con una zona `gate-safety` válida, con caché corta.
   * El interlock está configurado aunque la cámara tenga el Guardián apagado o
   * esté inactiva: sin Guardián no hay reportes, la señal vence y manda la
   * política de "sin señal" (apagar el Guardián NO desactiva el interlock).
   *
   * `null` = no se pudo saber (consulta fallida o lenta, sin último valor con
   * cámaras): el llamador lo trata como configurado y sin señal, nunca como
   * "sin interlock".
   */
  private async configuredCameras(
    organizationId: string,
  ): Promise<ConfiguredCamera[] | null> {
    const cached = this.configCache.get(organizationId);
    if (cached && Date.now() - cached.fetchedAt < GATE_SAFETY_CONFIG_TTL_MS) {
      return cached.cameras;
    }
    let lookup = this.lookups.get(organizationId);
    if (!lookup) {
      lookup = this.fetchConfiguredCameras(organizationId).finally(() => {
        this.lookups.delete(organizationId);
      });
      this.lookups.set(organizationId, lookup);
    }
    if (
      cached &&
      cached.cameras.length === 0 &&
      Date.now() - cached.fetchedAt <
        GATE_SAFETY_CONFIG_TTL_MS + GATE_SAFETY_EMPTY_STALE_REUSE_MS
    ) {
      // "Sin zonas" conocido hace poco: se usa ya y se refresca en segundo plano.
      lookup.catch((error: unknown) => {
        this.logger.error(
          `No se pudo refrescar las zonas gate-safety del condominio ${organizationId}: ${errorMessage(error)}`,
        );
      });
      return cached.cameras;
    }
    try {
      return await this.withTimeout(lookup, GATE_SAFETY_LOOKUP_WAIT_MS);
    } catch (error) {
      this.logger.error(
        `No se pudo leer a tiempo las zonas gate-safety del condominio ${organizationId}: ${errorMessage(error)}`,
      );
      // Último valor conocido solo si tenía cámaras (configurado es el lado
      // seguro); una lista vacía vencida hace más de GATE_SAFETY_EMPTY_STALE_REUSE_MS
      // (o inexistente) NO se reutiliza como "sin interlock".
      return cached && cached.cameras.length > 0 ? cached.cameras : null;
    }
  }

  private async fetchConfiguredCameras(
    organizationId: string,
  ): Promise<ConfiguredCamera[]> {
    const rows = await this.cameraRepository.find({
      where: { organizationId },
      select: {
        id: true,
        name: true,
        mountPath: true,
        active: true,
        enableGuardian: true,
        guardianZones: true,
      },
    });
    const cameras: ConfiguredCamera[] = [];
    for (const row of rows) {
      if (!hasGateSafetyZone(row.guardianZones)) continue;
      cameras.push({ id: row.id, mountPath: row.mountPath ?? null });
      if (!row.enableGuardian || !row.active) {
        this.warnUnprotected(row);
      }
    }
    this.configCache.set(organizationId, {
      cameras,
      fetchedAt: Date.now(),
    });
    return cameras;
  }

  private warnUnprotected(camera: Camera): void {
    const now = Date.now();
    const last = this.unprotectedWarnedAt.get(camera.id);
    if (last !== undefined && now - last < GATE_SAFETY_UNPROTECTED_WARN_MS) {
      return;
    }
    this.unprotectedWarnedAt.set(camera.id, now);
    this.logger.warn(
      `La cámara ${camera.name ?? ''} (${camera.id}) tiene una zona gate-safety pero ${
        camera.active ? 'el Guardián está apagado' : 'está inactiva'
      }: no hay señal de presencia y la apertura del portón queda gobernada por GATE_SAFETY_ON_NO_SIGNAL`,
    );
  }

  private withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`la consulta superó ${ms} ms`));
      }, ms);
    });
    return Promise.race([promise, timeout]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  private async findConfiguredCamera(
    organizationId: string,
    cameraId: string,
  ): Promise<ConfiguredCamera | null> {
    const cameras = await this.configuredCameras(organizationId);
    return (
      cameras?.find(
        (camera) => camera.id === cameraId || camera.mountPath === cameraId,
      ) ?? null
    );
  }

  /** Cámara por UUID o mountPath, SIEMPRE acotada al condominio de la key. */
  private async findOrganizationCamera(
    organizationId: string,
    cameraId: string,
  ): Promise<Camera | null> {
    const where: FindOptionsWhere<Camera>[] = [];
    if (UUID_PATTERN.test(cameraId)) {
      where.push({ id: cameraId, organizationId });
    }
    where.push({ mountPath: cameraId, organizationId });
    return this.cameraRepository.findOne({ where });
  }
}
