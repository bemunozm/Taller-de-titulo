import { describe, expect, it } from 'vitest'
import { KIOSK_TRANSCRIPT_TIMELINE_GAP_MS, KIOSK_TRANSCRIPT_TURN_GAP_MS } from './kioskTimings'
import { appendTranscriptDelta, type SpeechTurn, type TranscriptTurnLimits } from './transcriptTurns'

const T0 = 1_000_000

type Speaker = 'visitor' | 'agent'
/** [hablante, delta, startMs, endMs] en la línea de tiempo; el orden del arreglo es el de llegada. */
type TimedStep = [Speaker, string, number, number]

function feedTimed(steps: TimedStep[], limits: TranscriptTurnLimits = {}): SpeechTurn[] {
  return steps.reduce<SpeechTurn[]>(
    (turns, [speaker, delta, startMs, endMs], i) =>
      appendTranscriptDelta(turns, speaker, delta, T0 + i, { startMs, endMs }, limits),
    [],
  )
}

function feedUntimed(steps: Array<[Speaker, string, number]>, limits: TranscriptTurnLimits = {}): SpeechTurn[] {
  return steps.reduce<SpeechTurn[]>(
    (turns, [speaker, delta, at]) => appendTranscriptDelta(turns, speaker, delta, at, null, limits),
    [],
  )
}

const view = (turns: SpeechTurn[]) => turns.map((turn) => [turn.speaker, turn.text])

describe('appendTranscriptDelta con línea de tiempo', () => {
  it('une fragmentos contiguos del mismo hablante en un turno', () => {
    const turns = feedTimed([
      ['visitor', 'Hola', 0, 300],
      ['visitor', ', busco ', 300, 700],
      ['visitor', 'la casa 12', 800, 1_400],
    ])

    expect(view(turns)).toEqual([['visitor', 'Hola, busco la casa 12']])
    expect(turns[0]).toMatchObject({ startMs: 0, endMs: 1_400 })
  })

  it('un hueco dentro del umbral une; pasado el umbral parte el turno', () => {
    const joined = feedTimed([
      ['agent', 'uno', 0, 500],
      ['agent', ' dos', 500 + KIOSK_TRANSCRIPT_TIMELINE_GAP_MS, 2_000],
    ])
    expect(joined).toHaveLength(1)

    const split = feedTimed([
      ['agent', 'uno', 0, 500],
      ['agent', 'dos', 500 + KIOSK_TRANSCRIPT_TIMELINE_GAP_MS + 1, 2_000],
    ])
    expect(view(split)).toEqual([['agent', 'uno'], ['agent', 'dos']])
    expect(new Set(split.map((turn) => turn.id)).size).toBe(2)
  })

  it('el otro hablante empezando entre medio corta el turno', () => {
    const turns = feedTimed([
      ['agent', 'Buenas tardes', 0, 800],
      ['visitor', 'Hola', 1_000, 1_400],
      ['agent', '¿A qué casa?', 1_600, 2_200],
    ])

    expect(view(turns)).toEqual([
      ['agent', 'Buenas tardes'],
      ['visitor', 'Hola'],
      ['agent', '¿A qué casa?'],
    ])
  })

  it('intercalado fuera de orden: el visitante llega tarde y cae en su lugar sin partir a Sofía', () => {
    const turns = feedTimed([
      ['agent', 'Buenas tardes, ', 0, 600],
      ['agent', 'soy Sofía. ', 600, 1_200],
      ['agent', '¿En qué ayudo?', 3_000, 3_600],
      ['visitor', 'Hola, ', 1_500, 1_800],
      ['visitor', 'vengo a la casa 12', 1_800, 2_600],
    ])

    expect(view(turns)).toEqual([
      ['agent', 'Buenas tardes, soy Sofía. '],
      ['visitor', 'Hola, vengo a la casa 12'],
      ['agent', '¿En qué ayudo?'],
    ])
  })

  it('un fragmento tardío del mismo hablante se inserta en su posición dentro del turno', () => {
    const turns = feedTimed([
      ['visitor', 'Mi nombre ', 0, 500],
      ['visitor', 'es Ana', 1_000, 1_500],
      ['visitor', 'real ', 500, 1_000],
    ])

    expect(view(turns)).toEqual([['visitor', 'Mi nombre real es Ana']])
    expect(turns[0].fragments.map((fragment) => fragment.startMs)).toEqual([0, 500, 1_000])
  })

  it('ordena los turnos por startMs aunque el turno tardío llegue último', () => {
    const turns = feedTimed([
      ['agent', 'B', 5_000, 5_500],
      ['agent', 'A', 0, 500],
    ])

    expect(view(turns)).toEqual([['agent', 'A'], ['agent', 'B']])
  })

  it('no muta la lista recibida y ignora deltas vacíos', () => {
    const original = feedTimed([['visitor', 'hola', 0, 300]])
    const snapshot = JSON.stringify(original)

    expect(appendTranscriptDelta(original, 'visitor', '', T0, { startMs: 0, endMs: 1 })).toBe(original)
    appendTranscriptDelta(original, 'visitor', ' mundo', T0, { startMs: 300, endMs: 600 })
    appendTranscriptDelta(original, 'agent', 'x', T0, { startMs: 10, endMs: 20 })
    expect(JSON.stringify(original)).toBe(snapshot)
  })

  it('conserva solo los últimos N turnos', () => {
    const turns = feedTimed(
      Array.from({ length: 6 }, (_, i): TimedStep => [i % 2 === 0 ? 'visitor' : 'agent', `t${i}`, i * 10_000, i * 10_000 + 500]),
      { maxTurns: 3 },
    )

    expect(turns.map((turn) => turn.text)).toEqual(['t3', 't4', 't5'])
  })

  it('acota el largo de un turno conservando lo más reciente', () => {
    const turns = feedTimed(
      [
        ['visitor', '12345', 0, 100],
        ['visitor', '6789', 100, 200],
        ['visitor', 'ABCDEFGHIJ', 200, 300],
      ],
      { maxTurnChars: 8 },
    )

    expect(turns).toHaveLength(1)
    expect(turns[0].text).toBe('CDEFGHIJ')
  })
})

describe('appendTranscriptDelta sin marcas de tiempo (respaldo por llegada)', () => {
  it('el mismo hablante agrega al turno actual y cambiar de hablante abre uno nuevo', () => {
    const turns = feedUntimed([
      ['agent', 'Buenas ', T0],
      ['agent', 'tardes', T0 + 200],
      ['visitor', 'Hola', T0 + 400],
      ['agent', '¿A qué casa?', T0 + 600],
    ])

    expect(view(turns)).toEqual([['agent', 'Buenas tardes'], ['visitor', 'Hola'], ['agent', '¿A qué casa?']])
    expect(turns[0]).toMatchObject({ startMs: null, startedAt: T0, lastDeltaAt: T0 + 200 })
  })

  it('una pausa de reloj mayor al hueco parte el turno; justo en el límite no', () => {
    expect(
      feedUntimed([
        ['visitor', 'uno', T0],
        ['visitor', ' dos', T0 + KIOSK_TRANSCRIPT_TURN_GAP_MS],
      ]),
    ).toHaveLength(1)

    const past = feedUntimed([
      ['visitor', 'uno', T0],
      ['visitor', 'dos', T0 + KIOSK_TRANSCRIPT_TURN_GAP_MS + 1],
    ])
    expect(past.map((turn) => turn.text)).toEqual(['uno', 'dos'])
  })

  it('acota el largo de un turno y los turnos conservados', () => {
    const long = feedUntimed(
      [
        ['visitor', '12345', T0],
        ['visitor', '6789', T0 + 10],
        ['visitor', 'ABCDEFGHIJ', T0 + 20],
      ],
      { maxTurnChars: 8 },
    )
    expect(long[0].text).toBe('CDEFGHIJ')

    const many = feedUntimed(
      Array.from({ length: 6 }, (_, i): [Speaker, string, number] => [i % 2 === 0 ? 'visitor' : 'agent', `t${i}`, T0 + i * 10]),
      { maxTurns: 3 },
    )
    expect(many.map((turn) => turn.text)).toEqual(['t3', 't4', 't5'])
  })
})
