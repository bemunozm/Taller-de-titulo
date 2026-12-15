import type { LiveVoiceTranscriptSpeaker } from '@/services/liveVoiceTransport'
import { KIOSK_TRANSCRIPT_TIMELINE_GAP_MS, KIOSK_TRANSCRIPT_TURN_GAP_MS } from '@/helpers/kioskTimings'

/** Turnos que se conservan en memoria; los más viejos se descartan. */
export const KIOSK_TRANSCRIPT_MAX_TURNS = 30
/** Largo máximo de un turno; si lo excede se conserva lo más reciente. */
export const KIOSK_TRANSCRIPT_MAX_TURN_CHARS = 2_000

/** Fragmento de un turno con su posición en la línea de tiempo de la sesión (null = sin marca). */
export interface SpeechFragment {
  text: string
  startMs: number | null
}

export interface SpeechTurn {
  id: string
  speaker: LiveVoiceTranscriptSpeaker
  text: string
  /** Fragmentos ordenados por `startMs`; el texto del turno es su concatenación. */
  fragments: SpeechFragment[]
  /** Rango del turno en la línea de tiempo de la sesión (ms); null si llegó sin marcas. */
  startMs: number | null
  endMs: number | null
  /** Hora de reloj en que se creó el turno (para mostrarlo y ubicar avisos del sistema). */
  startedAt: number
  /** Último delta recibido (reloj); solo mide la pausa de turnos sin marcas. */
  lastDeltaAt: number
}

/** Intervalo [startMs, endMs) del fragmento en la línea de tiempo de la sesión. */
export interface TranscriptDeltaTiming {
  startMs: number
  endMs: number
}

export interface TranscriptTurnLimits {
  /** Pausa de reloj que parte un turno cuando el delta no trae marcas de tiempo. */
  gapMs?: number
  /** Hueco máximo en la línea de tiempo para unir un fragmento a un turno del mismo hablante. */
  timelineGapMs?: number
  maxTurns?: number
  maxTurnChars?: number
}

function joinFragments(fragments: readonly SpeechFragment[], maxTurnChars: number): { fragments: SpeechFragment[]; text: string } {
  let kept = fragments
  let total = kept.reduce((sum, fragment) => sum + fragment.text.length, 0)
  while (kept.length > 1 && total - kept[0].text.length >= maxTurnChars) {
    total -= kept[0].text.length
    kept = kept.slice(1)
  }
  return { fragments: [...kept], text: kept.map((fragment) => fragment.text).join('').slice(-maxTurnChars) }
}

/** Distancia en la línea de tiempo entre el fragmento y el turno (0 si se solapan). */
function timelineDistance(turn: SpeechTurn & { startMs: number; endMs: number }, timing: TranscriptDeltaTiming): number {
  if (timing.startMs >= turn.endMs) {
    return timing.startMs - turn.endMs
  }
  if (timing.endMs <= turn.startMs) {
    return turn.startMs - timing.endMs
  }
  return 0
}

/** ¿Hay un turno del otro hablante que empiece entre el turno y el fragmento? */
function isSeparatedByOtherSpeaker(
  turns: readonly SpeechTurn[],
  turn: SpeechTurn & { startMs: number; endMs: number },
  speaker: LiveVoiceTranscriptSpeaker,
  timing: TranscriptDeltaTiming,
): boolean {
  return turns.some((other) => {
    if (other.speaker === speaker || other.startMs === null) {
      return false
    }
    if (timing.startMs >= turn.endMs) {
      return other.startMs > turn.endMs && other.startMs <= timing.startMs
    }
    if (timing.endMs <= turn.startMs) {
      return other.startMs >= timing.endMs && other.startMs < turn.startMs
    }
    return false
  })
}

function hasTimeline(turn: SpeechTurn): turn is SpeechTurn & { startMs: number; endMs: number } {
  return turn.startMs !== null && turn.endMs !== null
}

function insertByStart(fragments: readonly SpeechFragment[], fragment: SpeechFragment): SpeechFragment[] {
  let index = fragments.length
  while (index > 0) {
    const previous = fragments[index - 1].startMs
    if (previous === null || fragment.startMs === null || previous <= fragment.startMs) {
      break
    }
    index -= 1
  }
  return [...fragments.slice(0, index), fragment, ...fragments.slice(index)]
}

function trim(turns: SpeechTurn[], maxTurns: number): SpeechTurn[] {
  return turns.length > maxTurns ? turns.slice(turns.length - maxTurns) : turns
}

/**
 * Agrega un fragmento de transcripción (sin mutar la lista). Con `timing` se
 * organiza por la línea de tiempo de la sesión, no por orden de llegada: el
 * fragmento se une al turno del MISMO hablante cercano en el tiempo, salvo que
 * el otro hablante haya empezado entre medio; si no, abre un turno. La lista
 * queda ordenada por `startMs`, de modo que texto tardío cae en su burbuja.
 * Sin `timing` se usa el orden de llegada y una pausa de reloj.
 */
export function appendTranscriptDelta(
  turns: readonly SpeechTurn[],
  speaker: LiveVoiceTranscriptSpeaker,
  delta: string,
  now: number,
  timing: TranscriptDeltaTiming | null = null,
  limits: TranscriptTurnLimits = {},
): SpeechTurn[] {
  const {
    gapMs = KIOSK_TRANSCRIPT_TURN_GAP_MS,
    timelineGapMs = KIOSK_TRANSCRIPT_TIMELINE_GAP_MS,
    maxTurns = KIOSK_TRANSCRIPT_MAX_TURNS,
    maxTurnChars = KIOSK_TRANSCRIPT_MAX_TURN_CHARS,
  } = limits
  if (delta === '') {
    return turns as SpeechTurn[]
  }

  if (timing === null) {
    const last = turns[turns.length - 1]
    if (last !== undefined && last.speaker === speaker && last.startMs === null && now - last.lastDeltaAt <= gapMs) {
      const merged = joinFragments([...last.fragments, { text: delta, startMs: null }], maxTurnChars)
      return [...turns.slice(0, -1), { ...last, ...merged, lastDeltaAt: now }]
    }
    return trim(
      [...turns, buildTurn(turns.length, speaker, delta, now, null, maxTurnChars)],
      maxTurns,
    )
  }

  let bestIndex = -1
  let bestDistance = Number.POSITIVE_INFINITY
  turns.forEach((turn, index) => {
    if (turn.speaker !== speaker || !hasTimeline(turn)) {
      return
    }
    const distance = timelineDistance(turn, timing)
    if (
      distance <= timelineGapMs &&
      distance < bestDistance &&
      !isSeparatedByOtherSpeaker(turns, turn, speaker, timing)
    ) {
      bestIndex = index
      bestDistance = distance
    }
  })

  if (bestIndex >= 0) {
    const target = turns[bestIndex]
    const merged = joinFragments(insertByStart(target.fragments, { text: delta, startMs: timing.startMs }), maxTurnChars)
    const updated: SpeechTurn = {
      ...target,
      ...merged,
      startMs: Math.min(target.startMs ?? timing.startMs, timing.startMs),
      endMs: Math.max(target.endMs ?? timing.endMs, timing.endMs),
      lastDeltaAt: now,
    }
    const next = [...turns.slice(0, bestIndex), updated, ...turns.slice(bestIndex + 1)]
    return reorder(next)
  }

  return trim(reorder([...turns, buildTurn(turns.length, speaker, delta, now, timing, maxTurnChars)]), maxTurns)
}

function buildTurn(
  count: number,
  speaker: LiveVoiceTranscriptSpeaker,
  delta: string,
  now: number,
  timing: TranscriptDeltaTiming | null,
  maxTurnChars: number,
): SpeechTurn {
  return {
    id: `speech-${now}-${count}-${speaker}`,
    speaker,
    text: delta.slice(-maxTurnChars),
    fragments: [{ text: delta, startMs: timing?.startMs ?? null }],
    startMs: timing?.startMs ?? null,
    endMs: timing?.endMs ?? null,
    startedAt: now,
    lastDeltaAt: now,
  }
}

/** Ordena por `startMs` (estable); los turnos sin marcas conservan su lugar. */
function reorder(turns: SpeechTurn[]): SpeechTurn[] {
  const timedSlots: number[] = []
  turns.forEach((turn, index) => {
    if (turn.startMs !== null) {
      timedSlots.push(index)
    }
  })
  const sorted = timedSlots
    .map((index) => turns[index])
    .sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0))
  const result = [...turns]
  timedSlots.forEach((slot, i) => {
    result[slot] = sorted[i]
  })
  return result
}
