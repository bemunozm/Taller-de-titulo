import type { LiveVoiceClosingReason } from '../dto/live-voice.dto';
import type { ResidentOutcome } from '../live-voice-outcome';
import { classifyVisitorTurn, type FarewellClass } from './live-call-farewell';

/**
 * Cierre ordenado de una llamada Live (docs/modulos/kiosco-voz-gpt-live.md,
 * "Cierre de la llamada"). Una instancia por llamada; la gobierna
 * `LiveSidebandService`.
 *
 * gpt-live NO tiene eventos de fin de turno, de inicio de habla ni de fin de
 * audio (solo deltas de transcripción con `start_ms`/`end_ms`). Las tres
 * señales se ESTIMAN aquí por tiempo (constantes de abajo, aprobadas como
 * estimaciones) y el corte fino lo da el navegador (`closing` -> mide el audio
 * real y llama `/end`); el servidor siempre tiene un respaldo duro.
 *
 * Fases: `pre` (antes del desenlace: nunca hay cierre automático) ->
 * `announcing` (desenlace entregado, Sofía aún no termina de decirlo) ->
 * `open` (fase de cierre: despedida, silencio y tope) -> `wrapping` (se
 * decidió cerrar: despedida corta y corte al terminar de sonar) -> `done`.
 *
 * Privacidad: el texto del turno vive solo en memoria mientras el turno está
 * abierto (tope `MAX_TURN_TEXT_LENGTH`) y nunca sale de esta clase; hacia
 * afuera solo van la clase y la causa.
 */

/** Turno del visitante cerrado tras este silencio de deltas de entrada (estimación). */
export const TURN_QUIET_MS = 900;
/** Sofía calló: sin deltas de salida por este plazo Y pasada la línea de tiempo (estimación). */
export const SOFIA_OUTPUT_QUIET_MS = 800;
/** Gracia tras el fin estimado de la despedida antes de colgar. */
export const HANGUP_GRACE_MS = 1_200;
/** Tope duro de la despedida (y del cierre por tope post-desenlace). */
export const WRAP_MAX_MS = 8_000;
/** Silencio del visitante tras un rechazo o sin respuesta. */
export const NEGATIVE_IDLE_SECONDS = 10;
/** Silencio del visitante tras una cortesía corta (`weak`). */
export const WEAK_IDLE_SECONDS = 6;
/** Tope duro tras un rechazo o sin respuesta. */
export const NEGATIVE_MAX_SECONDS = 60;
/** Sin habla de Sofía tras el desenlace por este plazo: se entra igual en fase de cierre. */
export const ANNOUNCE_FALLBACK_MS = 10_000;
/** La línea de tiempo no se cree más allá de esto por delante del último delta. */
export const MAX_TIMELINE_AHEAD_MS = 15_000;
/** Tope del texto de un turno (lo mismo que procesa el clasificador). */
export const MAX_TURN_TEXT_LENGTH = 200;

/** Por qué se inició el cierre ordenado. */
export type ClosingCause =
  | 'farewell'
  | 'silence'
  | 'weak_silence'
  | 'post_outcome_max'
  | 'tool'
  /** A resident took a direct call: Sofía says one phrase and hands over. */
  | 'direct_call';

/**
 * Causa final del cierre de una llamada (log de observabilidad, sin
 * contenido): las del cierre ordenado más colgar desde el dispositivo, el
 * tope total de la llamada y los errores.
 */
export type LiveCallEndCause = ClosingCause | 'device' | 'call_max' | 'error';

/** Umbrales resueltos de una llamada (ver `closingThresholdsFrom`). */
export interface ClosingThresholds {
  approvedIdleMs: number;
  negativeIdleMs: number;
  weakIdleMs: number;
  approvedMaxMs: number;
  negativeMaxMs: number;
  /** Respaldo del cierre pedido por `finalizar_llamada` (OPENAI_LIVE_HANGUP_DELAY_MS). */
  toolBackupMs: number;
}

/**
 * Umbrales desde la config: el silencio y el tope tras una aprobación son las
 * variables `OPENAI_LIVE_POST_OUTCOME_*`; los de rechazo/sin respuesta y el de
 * `weak` son constantes, nunca más largos que los configurados.
 */
export function closingThresholdsFrom(values: {
  postOutcomeIdleSeconds: number;
  postOutcomeMaxSeconds: number;
  hangupDelayMs: number;
}): ClosingThresholds {
  const idle = values.postOutcomeIdleSeconds;
  const max = values.postOutcomeMaxSeconds;
  return {
    approvedIdleMs: idle * 1000,
    negativeIdleMs: Math.min(NEGATIVE_IDLE_SECONDS, idle) * 1000,
    weakIdleMs: Math.min(WEAK_IDLE_SECONDS, idle) * 1000,
    approvedMaxMs: max * 1000,
    negativeMaxMs: Math.min(NEGATIVE_MAX_SECONDS, max) * 1000,
    toolBackupMs: values.hangupDelayMs,
  };
}

/** Efectos hacia afuera (los implementa el sideband). */
export interface LiveCallClosingHooks {
  now: () => number;
  startTimer: (callback: () => void, delayMs: number) => NodeJS.Timeout;
  /** Pide a Sofía UNA frase corta de despedida (`session.instructions.append`). */
  sendFarewellInstruction: (cause: ClosingCause) => void;
  /**
   * `session.instructions.append` es acumulativo: revoca de forma explícita
   * un pedido de despedida anterior (la conversación sigue).
   */
  revokeFarewellInstruction: () => void;
  emitClosing: (
    reason: LiveVoiceClosingReason,
    deadlineMs: number,
    expectFarewell: boolean,
  ) => void;
  emitClosingCancelled: () => void;
  /** Cuelga de verdad (`session.close`). Se llama una sola vez. */
  hangUp: (cause: ClosingCause) => void;
}

type Phase = 'pre' | 'announcing' | 'open' | 'wrapping' | 'done';
/** Durante `announcing`: qué falta para dar por dicho el desenlace. */
type AnnounceStage = 'current-end' | 'speech' | 'speaking';
/** Durante `wrapping`: qué falta para colgar. */
type WrapStage = 'await-speech' | 'await-end' | 'grace';

type TimerKey =
  | 'turnTimer'
  | 'sofiaEndTimer'
  | 'silenceTimer'
  | 'maxTimer'
  | 'announceTimer'
  | 'graceTimer'
  | 'backupTimer';

const CANCELLABLE_CAUSES: ReadonlySet<ClosingCause> = new Set([
  'farewell',
  'silence',
  'weak_silence',
]);

function closingReasonOf(cause: ClosingCause): LiveVoiceClosingReason {
  switch (cause) {
    case 'farewell':
      return 'farewell';
    case 'silence':
    case 'weak_silence':
      return 'silence';
    case 'post_outcome_max':
      return 'max';
    case 'tool':
    case 'direct_call':
      return 'tool';
  }
}

function isApproved(outcome: ResidentOutcome): boolean {
  return outcome === 'admitted' || outcome === 'approved-not-opened';
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export class LiveCallClosing {
  private phase: Phase = 'pre';
  private outcome: ResidentOutcome | null = null;
  private outcomeAtWall: number | null = null;
  private announceStage: AnnounceStage = 'speech';
  private pendingFarewell = false;
  private weakArmed = false;
  /**
   * El visitante cerró un turno y Sofía aún no le respondió: si ella responde,
   * el silencio se vuelve a armar recién al terminar su respuesta (el silencio
   * cuenta desde que Sofía terminó, nunca durante su respuesta).
   */
  private awaitingReply = false;
  private cause: ClosingCause | null = null;
  private cancellable = false;
  private wrapStage: WrapStage = 'await-speech';
  private cancelledFarewells = 0;
  /** Se pidió una despedida a Sofía y no se ha revocado. */
  private farewellRequested = false;

  // Línea de tiempo de Sofía.
  private startedAtWall: number | null = null;
  private lastOutputAt: number | null = null;
  private maxOutputEndMs: number | null = null;

  // Turno del visitante.
  private turnOpen = false;
  private turnText = '';
  private turnLastEndMs: number | null = null;
  private lastClosedTurnEndMs: number | null = null;

  private turnTimer: NodeJS.Timeout | null = null;
  private sofiaEndTimer: NodeJS.Timeout | null = null;
  private silenceTimer: NodeJS.Timeout | null = null;
  private maxTimer: NodeJS.Timeout | null = null;
  private announceTimer: NodeJS.Timeout | null = null;
  private graceTimer: NodeJS.Timeout | null = null;
  private backupTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly thresholds: ClosingThresholds,
    private readonly hooks: LiveCallClosingHooks,
  ) {}

  // -------------------------------------------------------------- consultas

  /** ¿Hay un cierre ordenado en marcha? */
  isWrapping(): boolean {
    return this.phase === 'wrapping';
  }

  /** Causa del cierre ordenado en curso (o del que colgó), si hubo. */
  closingCause(): ClosingCause | null {
    return this.cause;
  }

  /** Despedidas/silencios cancelados porque el visitante volvió a hablar. */
  cancelledCount(): number {
    return this.cancelledFarewells;
  }

  /** Reloj (ms) de la última entrega de desenlace, o `null`. */
  outcomeDeliveredAt(): number | null {
    return this.outcomeAtWall;
  }

  /** Estimación: ¿Sofía está sonando ahora? */
  isSofiaSpeaking(): boolean {
    const end = this.expectedSofiaEnd();
    return end !== null && this.hooks.now() < end;
  }

  // ---------------------------------------------------------------- señales

  onSessionStarted(): void {
    this.startedAtWall ??= this.hooks.now();
  }

  /** Delta de transcripción del visitante (el texto nunca sale de aquí). */
  onVisitorTranscript(
    delta: string,
    startMsRaw: unknown,
    endMsRaw: unknown,
  ): void {
    if (this.phase === 'done' || delta.trim() === '') {
      return;
    }
    const endMs = finiteOrNull(endMsRaw) ?? finiteOrNull(startMsRaw);
    if (!this.turnOpen) {
      // Fragmento rezagado del turno anterior: no abre un turno nuevo.
      if (
        endMs !== null &&
        this.lastClosedTurnEndMs !== null &&
        endMs <= this.lastClosedTurnEndMs
      ) {
        return;
      }
      this.turnOpen = true;
      this.turnText = '';
      this.turnLastEndMs = null;
      this.onVisitorTurnStarted();
    }
    if (endMs !== null) {
      this.turnLastEndMs = Math.max(this.turnLastEndMs ?? endMs, endMs);
    }
    // Antes del desenlace no se guarda texto: nada que clasificar.
    if (this.phase !== 'pre' && this.turnText.length < MAX_TURN_TEXT_LENGTH) {
      this.turnText = (this.turnText + delta).slice(0, MAX_TURN_TEXT_LENGTH);
    }
    this.restart('turnTimer', () => this.closeTurn(), TURN_QUIET_MS);
  }

  /** Delta de salida de Sofía (transcripción o audio reflejado). */
  onSofiaOutput(startMsRaw: unknown, endMsRaw: unknown): void {
    if (this.phase === 'done') {
      return;
    }
    const startMs = finiteOrNull(startMsRaw);
    const endMs = finiteOrNull(endMsRaw) ?? startMs;
    this.lastOutputAt = this.hooks.now();
    if (endMs !== null) {
      this.maxOutputEndMs = Math.max(this.maxOutputEndMs ?? endMs, endMs);
    }
    // Sofía empezó a responder: el turno del visitante terminó.
    if (
      this.turnOpen &&
      startMs !== null &&
      this.turnLastEndMs !== null &&
      startMs >= this.turnLastEndMs
    ) {
      this.closeTurn();
    }
    if (this.phase === 'open' && this.awaitingReply) {
      this.awaitingReply = false;
      this.clear('silenceTimer');
    }
    if (this.phase === 'announcing' && this.announceStage === 'speech') {
      this.announceStage = 'speaking';
      this.clear('announceTimer');
    }
    if (this.phase === 'wrapping') {
      if (this.wrapStage === 'await-speech') {
        this.wrapStage = 'await-end';
      } else if (this.wrapStage === 'grace') {
        // Volvió a hablar durante la gracia: se espera de nuevo su fin.
        this.clear('graceTimer');
        this.wrapStage = 'await-end';
      }
    }
    this.scheduleSofiaEndCheck();
  }

  /** El desenlace (o una decisión tardía) se entregó a la voz. */
  onOutcomeDelivered(outcome: ResidentOutcome): void {
    if (this.phase === 'done') {
      return;
    }
    if (this.phase === 'wrapping') {
      this.abortWrap(false);
    }
    this.clear('silenceTimer');
    this.phase = 'announcing';
    this.outcome = outcome;
    this.outcomeAtWall = this.hooks.now();
    this.pendingFarewell = false;
    this.weakArmed = false;
    this.announceStage = this.isSofiaSpeaking() ? 'current-end' : 'speech';
    this.restart('announceTimer', () => this.enterOpen(), ANNOUNCE_FALLBACK_MS);
    this.restart(
      'maxTimer',
      () => this.onMaxReached(),
      isApproved(outcome)
        ? this.thresholds.approvedMaxMs
        : this.thresholds.negativeMaxMs,
    );
    if (this.announceStage === 'current-end') {
      this.scheduleSofiaEndCheck();
    }
  }

  /**
   * Se vuelve a esperar al residente (reenvío tras "sin respuesta" o
   * insistencia tras un rechazo): fuera de la fase de cierre, sin timers.
   */
  onAwaitingAgain(): void {
    if (this.phase === 'done') {
      return;
    }
    if (this.phase === 'wrapping') {
      this.abortWrap(false);
    }
    this.revokeFarewellIfRequested();
    for (const key of ['silenceTimer', 'maxTimer', 'announceTimer'] as const) {
      this.clear(key);
    }
    this.phase = 'pre';
    this.outcome = null;
    this.pendingFarewell = false;
    this.weakArmed = false;
  }

  /** `finalizar_llamada` exitosa: cierre ordenado sin cortar a Sofía. */
  onToolFinalize(): void {
    if (this.phase === 'done') {
      return;
    }
    if (this.phase === 'wrapping') {
      // Ya se está cerrando: la tool lo vuelve definitivo.
      this.cancellable = false;
      return;
    }
    this.beginWrap('tool');
  }

  /**
   * A resident took a direct call (the sideband already asked Sofía for ONE
   * handover phrase): from any phase, close as soon as she finishes saying it
   * (same speech estimation and grace as a farewell, hard cap `WRAP_MAX_MS`).
   * Not cancellable (the visitor talking does not stop it) and no `closing`
   * event: the client gets the `direct_call` events instead.
   */
  onDirectCallHandoff(): void {
    if (this.phase === 'done') {
      return;
    }
    for (const key of [
      'silenceTimer',
      'maxTimer',
      'announceTimer',
      'graceTimer',
      'backupTimer',
    ] as const) {
      this.clear(key);
    }
    // The handover phrase supersedes any pending farewell request.
    this.farewellRequested = false;
    this.pendingFarewell = false;
    this.weakArmed = false;
    this.phase = 'wrapping';
    this.cause = 'direct_call';
    this.cancellable = false;
    // Waits for the phrase (or the end of what she is saying, then the phrase).
    this.wrapStage = 'await-speech';
    this.restart('backupTimer', () => this.finish(), WRAP_MAX_MS);
  }

  /** Limpia todos los temporizadores (fin de la llamada por cualquier vía). */
  dispose(): void {
    this.phase = 'done';
    this.turnText = '';
    for (const key of [
      'turnTimer',
      'sofiaEndTimer',
      'silenceTimer',
      'maxTimer',
      'announceTimer',
      'graceTimer',
      'backupTimer',
    ] as const) {
      this.clear(key);
    }
  }

  // ---------------------------------------------------------------- interno

  private onVisitorTurnStarted(): void {
    // El silencio solo cuenta el del visitante: hablar lo reinicia.
    this.clear('silenceTimer');
    if (this.phase === 'wrapping' && this.cancellable) {
      this.abortWrap(true);
    }
  }

  private closeTurn(): void {
    this.clear('turnTimer');
    if (!this.turnOpen) {
      return;
    }
    this.turnOpen = false;
    this.lastClosedTurnEndMs = this.turnLastEndMs ?? this.lastClosedTurnEndMs;
    const text = this.turnText;
    this.turnText = '';
    if (this.phase === 'pre' || this.phase === 'done') {
      return;
    }
    this.onVisitorTurn(classifyVisitorTurn(text));
  }

  private onVisitorTurn(turnClass: FarewellClass): void {
    switch (this.phase) {
      case 'announcing':
        // Se aplica al entrar en fase de cierre (si el último turno se despidió).
        this.pendingFarewell = turnClass === 'farewell';
        this.weakArmed = turnClass === 'weak';
        return;
      case 'open':
        if (turnClass === 'farewell') {
          this.beginWrap('farewell');
          return;
        }
        this.weakArmed = turnClass === 'weak';
        this.awaitingReply = true;
        this.armSilenceIfReady();
        return;
      default:
        // `wrapping` no cancelable (tope o tool): se sigue cerrando.
        if (this.phase === 'wrapping' && this.wrapStage === 'grace') {
          this.armGrace();
        }
        return;
    }
  }

  private enterOpen(): void {
    if (this.phase !== 'announcing') {
      return;
    }
    this.clear('announceTimer');
    this.phase = 'open';
    if (this.pendingFarewell) {
      this.pendingFarewell = false;
      this.beginWrap('farewell');
      return;
    }
    this.armSilenceIfReady();
  }

  private armSilenceIfReady(): void {
    if (
      this.phase !== 'open' ||
      this.turnOpen ||
      this.silenceTimer !== null ||
      this.isSofiaSpeaking() ||
      this.outcome === null
    ) {
      return;
    }
    const weak = this.weakArmed;
    const delayMs = weak
      ? this.thresholds.weakIdleMs
      : isApproved(this.outcome)
        ? this.thresholds.approvedIdleMs
        : this.thresholds.negativeIdleMs;
    this.silenceTimer = this.hooks.startTimer(() => {
      this.silenceTimer = null;
      if (this.phase === 'open' && !this.turnOpen) {
        this.beginWrap(weak ? 'weak_silence' : 'silence');
      }
    }, delayMs);
  }

  private onMaxReached(): void {
    this.maxTimer = null;
    if (this.phase === 'wrapping') {
      this.cancellable = false;
      return;
    }
    if (this.phase === 'announcing' || this.phase === 'open') {
      this.beginWrap('post_outcome_max');
    }
  }

  private beginWrap(cause: ClosingCause): void {
    if (this.phase === 'wrapping' || this.phase === 'done') {
      return;
    }
    this.clear('silenceTimer');
    this.clear('announceTimer');
    this.phase = 'wrapping';
    this.cause = cause;
    this.cancellable = CANCELLABLE_CAUSES.has(cause);
    const speakingNow = this.isSofiaSpeaking();
    let expectFarewell: boolean;
    if (cause === 'tool') {
      // La delegación vocaliza su texto final tras la tool: no se inyecta nada.
      expectFarewell = !speakingNow;
      this.wrapStage = speakingNow ? 'await-end' : 'await-speech';
    } else if (speakingNow) {
      // Sofía ya está respondiendo: no se inyecta nada, se espera su fin.
      expectFarewell = false;
      this.wrapStage = 'await-end';
    } else {
      expectFarewell = true;
      this.wrapStage = 'await-speech';
      this.farewellRequested = true;
      this.hooks.sendFarewellInstruction(cause);
    }
    const deadlineMs =
      cause === 'tool' ? this.thresholds.toolBackupMs : WRAP_MAX_MS;
    this.restart('backupTimer', () => this.finish(), deadlineMs);
    this.hooks.emitClosing(closingReasonOf(cause), deadlineMs, expectFarewell);
    if (this.wrapStage === 'await-end') {
      this.scheduleSofiaEndCheck();
    }
  }

  /** Cancela el cierre en curso y vuelve a la fase de cierre abierta. */
  private abortWrap(countAsCancelled: boolean): void {
    this.clear('graceTimer');
    this.clear('backupTimer');
    if (countAsCancelled) {
      this.cancelledFarewells += 1;
    }
    this.phase = 'open';
    this.weakArmed = false;
    this.cause = null;
    this.revokeFarewellIfRequested();
    this.hooks.emitClosingCancelled();
  }

  private revokeFarewellIfRequested(): void {
    if (!this.farewellRequested) {
      return;
    }
    this.farewellRequested = false;
    this.hooks.revokeFarewellInstruction();
  }

  private onSofiaFinished(): void {
    if (this.phase === 'announcing') {
      if (this.announceStage === 'current-end') {
        this.announceStage = 'speech';
        return;
      }
      if (this.announceStage === 'speaking') {
        this.enterOpen();
      }
      return;
    }
    if (this.phase === 'open') {
      this.armSilenceIfReady();
      return;
    }
    if (this.phase === 'wrapping' && this.wrapStage === 'await-end') {
      this.wrapStage = 'grace';
      this.armGrace();
    }
  }

  private armGrace(): void {
    this.restart(
      'graceTimer',
      () => {
        if (this.phase !== 'wrapping' || this.wrapStage !== 'grace') {
          return;
        }
        if (this.isSofiaSpeaking()) {
          this.wrapStage = 'await-end';
          this.scheduleSofiaEndCheck();
          return;
        }
        // Nunca con el visitante a mitad de frase: se espera a que cierre su
        // turno (el respaldo de 8 s sigue corriendo).
        if (this.turnOpen) {
          return;
        }
        this.finish();
      },
      HANGUP_GRACE_MS,
    );
  }

  private finish(): void {
    if (this.phase !== 'wrapping') {
      return;
    }
    const cause = this.cause ?? 'tool';
    this.dispose();
    this.cause = cause;
    this.hooks.hangUp(cause);
  }

  /** Fin estimado del audio de Sofía (reloj), o `null` si nunca habló. */
  private expectedSofiaEnd(): number | null {
    if (this.lastOutputAt === null) {
      return null;
    }
    const quietEnd = this.lastOutputAt + SOFIA_OUTPUT_QUIET_MS;
    if (this.startedAtWall === null || this.maxOutputEndMs === null) {
      return quietEnd;
    }
    const timelineEnd = Math.min(
      this.startedAtWall + this.maxOutputEndMs,
      this.lastOutputAt + MAX_TIMELINE_AHEAD_MS,
    );
    return Math.max(quietEnd, timelineEnd);
  }

  private scheduleSofiaEndCheck(): void {
    const end = this.expectedSofiaEnd();
    if (end === null || this.phase === 'done') {
      return;
    }
    const delay = Math.max(0, end - this.hooks.now());
    this.restart(
      'sofiaEndTimer',
      () => {
        if (this.isSofiaSpeaking()) {
          this.scheduleSofiaEndCheck();
          return;
        }
        this.onSofiaFinished();
      },
      delay,
    );
  }

  private restart(key: TimerKey, callback: () => void, delayMs: number): void {
    this.clear(key);
    this[key] = this.hooks.startTimer(() => {
      this[key] = null;
      callback();
    }, delayMs);
  }

  private clear(key: TimerKey): void {
    const timer = this[key];
    if (timer !== null) {
      clearTimeout(timer);
      this[key] = null;
    }
  }
}
