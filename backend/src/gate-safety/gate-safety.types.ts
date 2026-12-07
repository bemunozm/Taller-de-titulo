/**
 * Estado del interlock "portón vehicular / puerta peatonal" de un condominio.
 *
 *  - `not-configured`: ninguna cámara activa con Guardián tiene una zona
 *    `gate-safety`: el portón se comporta como siempre.
 *  - `clear`: hay señal fresca y ninguna persona en la puerta peatonal.
 *  - `occupied`: alguna cámara ve a alguien en la zona (o, con política
 *    `block`, una cámara configurada no tiene señal fresca).
 *  - `no-signal`: hay zona configurada pero ninguna cámara reportó dentro de
 *    `GATE_SAFETY_STALE_MS` (worker caído, stream cortado, Guardián apagado).
 */
export type GateSafetyStatus =
  | 'not-configured'
  | 'clear'
  | 'occupied'
  | 'no-signal';

/** Última señal de presencia de una cámara (solo en memoria). */
export interface PresenceRecord {
  occupied: boolean;
  /** Instante (epoch ms) que el worker dice haber observado. Informativo. */
  observedAt: number;
  /** Instante (epoch ms, reloj del backend) en que llegó. Decide la frescura. */
  receivedAt: number;
}

/** Resultado de `POST /gate-safety/presence`. */
export interface PresenceAck {
  /** `false` si la cámara no tiene zona `gate-safety` (el reporte se ignora). */
  accepted: boolean;
}

/** Cómo terminó una apertura que tuvo que esperar. */
export type HeldOpenOutcome =
  | { kind: 'released'; heldMs: number; commandId: string }
  | { kind: 'cancelled-timeout'; heldMs: number }
  | { kind: 'cancelled-no-signal'; heldMs: number }
  /** El servicio se apaga con la apertura pendiente: no se abre. */
  | { kind: 'aborted'; heldMs: number }
  /** `open` lanzó al intentar abrir: no se pudo abrir. */
  | { kind: 'failed'; heldMs: number };

/**
 * Qué hizo `openWhenClear` con la orden:
 *  - `opened`: la puerta estaba libre (o sin interlock): se abrió ya.
 *  - `held`: quedó esperando en segundo plano.
 *  - `joined`: ya había una apertura esperando en el condominio; esta se une
 *    a ella (un solo pulso) y recibe el mismo desenlace.
 */
export type OpenDisposition = 'opened' | 'held' | 'joined';

/**
 * Prefijos ESTABLES de los textos que el interlock agrega a
 * `access_attempts.reason` (la decisión sigue siendo `Permitido`): la interfaz
 * los usa para detectar que el portón no se abrió o se retuvo.
 */
export const GATE_HOLD_REASON_PREFIXES = [
  'Apertura retenida',
  'Apertura cancelada',
  'Apertura fallida',
  'Apertura descartada',
  // The gate DID open (human-triggered) although the interlock was not clear.
  'Apertura con aviso',
] as const;

/** Suffix when a human opened the gate with the interlock not clear; null otherwise. */
export function approvalGateWarningText(
  status: GateSafetyStatus | undefined,
): string | null {
  if (status === 'occupied') {
    return 'Apertura con aviso: había una persona en la puerta peatonal';
  }
  if (status === 'no-signal') {
    return 'Apertura con aviso: sin señal de la cámara de seguridad del portón';
  }
  return null;
}

/** Texto al retener una apertura (o unirla a otra ya retenida). */
export function heldOpenStartText(joined: boolean): string {
  return joined
    ? 'Apertura retenida: se abrirá junto con la anterior (persona en la puerta peatonal)'
    : 'Apertura retenida: persona en la puerta peatonal';
}

/**
 * Regex (Postgres, `regexp_replace`) que reconoce, al FINAL del `reason`, el
 * sufijo de inicio de retención que escribió `heldOpenStartText`. Sirve para
 * REEMPLAZARLO por el desenlace y dejar un único sufijo del interlock.
 */
export const HELD_START_SUFFIX_PATTERN =
  ' - Apertura retenida: (persona en la puerta peatonal|se abrirá junto con la anterior \\(persona en la puerta peatonal\\))$';

/** Texto del desenlace de una apertura retenida. */
export function heldOpenOutcomeText(outcome: HeldOpenOutcome): string {
  const seconds = Math.max(1, Math.round(outcome.heldMs / 1000));
  switch (outcome.kind) {
    case 'released':
      return `Apertura retenida ${seconds} s: persona en la puerta peatonal`;
    case 'cancelled-timeout':
      return `Apertura cancelada: persona en la puerta peatonal durante ${seconds} s`;
    case 'cancelled-no-signal':
      return 'Apertura cancelada: sin señal de la cámara de seguridad del portón';
    case 'failed':
      return 'Apertura fallida tras la espera: no se pudo emitir la orden al portón';
    case 'aborted':
      return 'Apertura descartada: el servicio se reinició durante la espera';
  }
}
