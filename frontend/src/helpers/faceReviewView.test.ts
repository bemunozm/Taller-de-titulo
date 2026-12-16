import { describe, expect, it } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { HIDDEN_IDENTIFICATION, makeFaceReviewConfirmedPerson, makeFaceReviewItem } from '@/test/faceReviewFixtures'
import type { FaceReviewDecision, FaceReviewItem, FaceReviewLatestConfig, ThresholdSweepRow } from '@/types/faceReview'
import {
  canConfirmPerson,
  canViewReviewImages,
  describeLatestConfig,
  isRateLimited,
  loadErrorMessage,
  describeReviewOutcome,
  formatPassageMoment,
  formatPassageWhen,
  nextPendingItem,
  rangeStartIso,
  readBlindOnly,
  readFaceReviewTab,
  readMinSimilarity,
  readRangeDays,
  readResultDays,
  readReviewReason,
  readReviewStatus,
  resolveShortcut,
  reviewedFilterOf,
  statusChipOf,
  sweepProposedCount,
  sweepRowMatching,
  withKeptItem,
  type ShortcutEventLike,
} from './faceReviewView'

const params = (query: string) => new URLSearchParams(query)

const decision = (overrides: Partial<FaceReviewDecision> = {}): FaceReviewDecision => ({
  outcome: 'confirmed',
  confirmed: makeFaceReviewConfirmedPerson(),
  reviewedBy: { id: 'admin-1', name: 'Admin' },
  reviewedAt: '2026-12-10T12:00:00.000Z',
  proposalSeen: false,
  ...overrides,
})

const reviewed = (review: FaceReviewDecision, identification: Partial<FaceReviewItem['identification']> = {}): FaceReviewItem => makeFaceReviewItem({ review }, identification)

describe('estado en la URL', () => {
  it('la pestaña, el estado y los rangos caen en sus valores por defecto con datos inválidos', () => {
    expect(readFaceReviewTab(params(''))).toBe('review')
    expect(readFaceReviewTab(params('tab=results'))).toBe('results')
    expect(readFaceReviewTab(params('tab=otra'))).toBe('review')
    expect(readReviewStatus(params(''))).toBe('pending')
    expect(readReviewStatus(params('status=all'))).toBe('all')
    expect(readReviewStatus(params('status=zzz'))).toBe('pending')
    expect(readRangeDays(params('range=7'))).toBe(7)
    expect(readRangeDays(params('range=5'))).toBe(30)
    expect(readResultDays(params('days=7'))).toBe(7)
    expect(readResultDays(params('days=1'))).toBe(30)
  })

  it('el filtro de revisados y el de motivo: el motivo solo vale entre los revisados', () => {
    expect(reviewedFilterOf('pending')).toBe(false)
    expect(reviewedFilterOf('reviewed')).toBe(true)
    expect(reviewedFilterOf('all')).toBeUndefined()
    expect(readReviewReason(params('status=reviewed&reason=low_score'), 'reviewed')).toBe('low_score')
    expect(readReviewReason(params('reason=low_score'), 'pending')).toBeUndefined()
    expect(readReviewReason(params('status=reviewed&reason=inventado'), 'reviewed')).toBeUndefined()
  })

  it('"solo a ciegas" viene activado y ?all=1 lo apaga', () => {
    expect(readBlindOnly(params(''))).toBe(true)
    expect(readBlindOnly(params('all=1'))).toBe(false)
  })

  it('el parecido mínimo solo acepta las opciones del control; cualquier otro valor vuelve al de siempre', () => {
    expect(readMinSimilarity(params(''))).toBe(0.55)
    expect(readMinSimilarity(params('sim=0.7'))).toBe(0.7)
    expect(readMinSimilarity(params('sim=0.45'))).toBe(0.45)
    expect(readMinSimilarity(params('sim=0.95'))).toBe(0.95)
    expect(readMinSimilarity(params('sim=0.57'))).toBe(0.55)
    expect(readMinSimilarity(params('sim=0.1'))).toBe(0.55)
    expect(readMinSimilarity(params('sim=3'))).toBe(0.55)
    expect(readMinSimilarity(params('sim=abc'))).toBe(0.55)
    expect(readMinSimilarity(params('sim='))).toBe(0.55)
  })

  it('el inicio del rango es medianoche de Chile y no cambia durante el día', () => {
    const first = rangeStartIso(7, '2026-12-13')
    expect(first).toBe(rangeStartIso(7, '2026-12-13'))
    expect(new Date(first).getTime()).toBeLessThan(new Date(rangeStartIso(1, '2026-12-13')).getTime())
    expect(rangeStartIso(1, '2026-12-13')).toBe('2026-12-13T03:00:00.000Z')
  })
})

describe('estado y fechas de un paso', () => {
  it('chip de estado con los nombres de la pantalla', () => {
    expect(statusChipOf({ review: null })).toEqual({ tone: 'accent', label: 'Pendiente' })
    expect(statusChipOf({ review: decision() })).toEqual({ tone: 'success', label: 'Confirmada' })
    expect(statusChipOf({ review: decision({ outcome: 'unknown', confirmed: null }) })).toEqual({ tone: 'muted', label: 'No es nadie registrado' })
    expect(statusChipOf({ review: decision({ outcome: 'unusable', confirmed: null }) })).toEqual({ tone: 'muted', label: 'No se distingue' })
  })

  it('la hora relativa: hace N min el mismo día, ayer con la hora y la fecha corta después', () => {
    const now = new Date('2026-12-13T20:00:00.000Z')
    expect(formatPassageWhen('2026-12-13T19:48:00.000Z', now)).toBe('hace 12 min')
    expect(formatPassageWhen('2026-12-12T20:00:00.000Z', now)).toMatch(/^ayer \d{2}:\d{2}$/)
    expect(formatPassageWhen('2026-12-08T20:00:00.000Z', now)).toMatch(/^8 dic \d{2}:\d{2}$/)
    expect(formatPassageMoment('2026-12-13T19:48:00.000Z', now)).toMatch(/^Hoy, \d{2}:\d{2}$/)
    expect(formatPassageWhen('no es fecha', now)).toBe('')
  })
})

describe('cola', () => {
  const pending = (id: string) => makeFaceReviewItem({ passageId: id })
  const done = (id: string) => makeFaceReviewItem({ passageId: id, review: decision() })

  it('la fila recién guardada vuelve a su lugar si el servidor ya no la trae', () => {
    const items = [pending('a'), pending('c')]
    const kept = { item: done('b'), index: 1 }
    expect(withKeptItem(items, kept).map((entry) => entry.passageId)).toEqual(['a', 'b', 'c'])
    expect(withKeptItem(items, null).map((entry) => entry.passageId)).toEqual(['a', 'c'])
    expect(withKeptItem([pending('a'), done('b')], kept).map((entry) => entry.passageId)).toEqual(['a', 'b'])
    expect(withKeptItem(items, { item: done('z'), index: 99 }).map((entry) => entry.passageId)).toEqual(['a', 'c', 'z'])
  })

  it('el siguiente pendiente salta los revisados y da la vuelta', () => {
    const items = [pending('a'), done('b'), pending('c')]
    expect(nextPendingItem(items, 'a')?.passageId).toBe('c')
    expect(nextPendingItem(items, 'c')?.passageId).toBe('a')
    expect(nextPendingItem([done('a'), done('b')], 'a')).toBeNull()
    expect(nextPendingItem([pending('a')], 'a')).toBeNull()
    expect(nextPendingItem([], null)).toBeNull()
    expect(nextPendingItem(items, null)?.passageId).toBe('a')
  })
})

describe('qué se puede decidir', () => {
  it('sin recorte o sin permiso solo cabe "No se distingue"', () => {
    expect(canConfirmPerson({ hasCrop: true, canSeeImages: true })).toBe(true)
    expect(canConfirmPerson({ hasCrop: false, canSeeImages: true })).toBe(false)
    expect(canConfirmPerson({ hasCrop: true, canSeeImages: false })).toBe(false)
  })

  it('ver las imágenes exige Trazabilidad y ver todo el condominio, salvo el super administrador', () => {
    const has = (...granted: string[]) => (permission: string) => granted.includes(permission)
    expect(canViewReviewImages({ has: has('detections.read', 'condominium.view-all'), isSuperAdmin: false })).toBe(true)
    expect(canViewReviewImages({ has: has('detections.read'), isSuperAdmin: false })).toBe(false)
    expect(canViewReviewImages({ has: has('condominium.view-all'), isSuperAdmin: false })).toBe(false)
    expect(canViewReviewImages({ has: has(), isSuperAdmin: true })).toBe(true)
  })
})

describe('describeReviewOutcome', () => {
  it('pendiente: nada que contar', () => {
    expect(describeReviewOutcome(makeFaceReviewItem())).toBeNull()
  })

  it('coincide: verde, con el parecido y el detalle técnico', () => {
    const result = describeReviewOutcome(reviewed(decision()))
    expect(result?.tone).toBe('success')
    expect(result?.title).toBe('Coincide con el sistema')
    expect(result?.lines[0]).toContain('El sistema también dijo Ana Pérez')
    expect(result?.lines[0]).toContain('62,0')
    expect(result?.footnote).toBe('Cuenta como un acierto del sistema en Resultados.')
    expect(result?.technicalSummary).toBe('5 de 7 recortes · margen 0,21 · umbral 0,40')
  })

  it('propuso a otra persona: ámbar, con el nombre y el parecido', () => {
    const result = describeReviewOutcome(reviewed(decision({ confirmed: makeFaceReviewConfirmedPerson({ id: 'u9', name: 'Pedro Soto' }) })))
    expect(result?.tone).toBe('warning')
    expect(result?.title).toBe('El sistema había propuesto a otra persona')
    expect(result?.lines.join(' ')).toContain('Tú confirmaste a Pedro Soto.')
    expect(result?.lines.join(' ')).toContain('El sistema propuso a Ana Pérez · 62,0')
    expect(result?.footnote).toBe('Cuenta como un error del sistema en Resultados.')
  })

  it('dijiste "no es nadie" y el sistema había propuesto a alguien: ámbar', () => {
    const result = describeReviewOutcome(reviewed(decision({ outcome: 'unknown', confirmed: null })))
    expect(result?.tone).toBe('warning')
    expect(result?.lines.join(' ')).toContain('Tú dijiste que no es nadie registrado.')
  })

  it('no identificó a nadie: neutro, con el motivo y sin guardar a quién se parecía', () => {
    const result = describeReviewOutcome(reviewed(decision({ outcome: 'unknown', confirmed: null }), { matched: null, reason: 'low_score', score: 0.314 }))
    expect(result?.tone).toBe('neutral')
    expect(result?.title).toBe('El sistema tampoco identificó a nadie')
    expect(result?.lines.join(' ')).toContain('Parecido insuficiente (31,4')
    expect(result?.lines).toContain('No se guarda a quién se parecía.')
    expect(result?.footnote).toBe('Cuenta como un acierto del sistema en Resultados.')
  })

  it('confirmaste a alguien y el sistema no identificó a nadie: no reconoció a quien sí estaba', () => {
    const result = describeReviewOutcome(reviewed(decision(), { matched: null, reason: 'low_margin', score: 0.45 }))
    expect(result?.title).toBe('El sistema no identificó a nadie')
    expect(result?.footnote).toBe('Cuenta como un error del sistema en Resultados.')
  })

  it('"No se distingue" no se compara con la propuesta', () => {
    const result = describeReviewOutcome(reviewed(decision({ outcome: 'unusable', confirmed: null })))
    expect(result?.title).toBe('No cuenta en los resultados')
    expect(result?.footnote).toBeNull()
  })

  it('avisa si la revisión se hizo viendo la propuesta', () => {
    const seen = describeReviewOutcome(reviewed(decision({ proposalSeen: true })))
    expect(seen?.lines.join(' ')).toContain('no entra en las cifras a ciegas')
    const blind = describeReviewOutcome(reviewed(decision({ proposalSeen: false })))
    expect(blind?.lines.join(' ')).not.toContain('a ciegas')
  })

  it('con la propuesta aún oculta no inventa nada; con la revelada por separado, sí', () => {
    const item = reviewed(decision(), HIDDEN_IDENTIFICATION)
    expect(describeReviewOutcome(item)).toBeNull()
    const proposal = { passageId: 'p1', aggregation: null, crops: null, matched: { id: 'u1', name: 'Ana Pérez' }, score: 0.62, margin: 0.2, votes: 5, frames: 7, reason: 'identified' as const, proposalSeenAt: null }
    expect(describeReviewOutcome(item, proposal)?.title).toBe('Coincide con el sistema')
    expect(describeReviewOutcome(item, { ...proposal, passageId: 'otro' })).toBeNull()
  })

  it('la persona propuesta ya no está registrada: no se puede comparar', () => {
    const result = describeReviewOutcome(reviewed(decision(), { matched: null, reason: 'identified' }))
    expect(result?.title).toBe('No se puede comparar con la propuesta')
  })
})

describe('umbral de la última comparación', () => {
  const row = (threshold: number, noLongerAccepted: number): ThresholdSweepRow => ({ threshold, stillAccepted: 10, stillAcceptedCorrect: 8, stillAcceptedIncorrect: 2, noLongerAccepted, noLongerAcceptedWereCorrect: 0 })
  const rows = [row(0.35, 0), row(0.4, 0), row(0.45, 3), row(0.5, 6)]
  const config = (threshold: number, usedAt = '2026-12-13T15:00:00.000Z'): FaceReviewLatestConfig => ({ threshold, minMargin: 0.05, model: 'm', usedAt })

  it('sin latestConfig no afirma ningún umbral y lo dice', () => {
    expect(describeLatestConfig(null, rows)).toBe('Aún no hay comparaciones para saber qué umbral usa el sistema.')
  })

  it('coincidencia exacta con una fila: rotula con la fecha; la tabla nunca se recorta', () => {
    expect(sweepRowMatching(rows, 0.4)?.threshold).toBe(0.4)
    expect(sweepRowMatching(rows, 0.42)).toBeNull()
    expect(describeLatestConfig(config(0.35), rows)).toBe('Umbral de la última comparación: 0,35, el 13 de diciembre')
  })

  it('una fecha ilegible omite el "el …" en vez de fallar', () => {
    expect(describeLatestConfig(config(0.35, 'no es fecha'), rows)).toBe('Umbral de la última comparación: 0,35')
  })

  it('sin coincidencia dice entre qué filas cae, o que queda fuera', () => {
    expect(describeLatestConfig(config(0.42), rows)).toBe('Umbral de la última comparación: 0,42 (entre las filas 0,40 y 0,45)')
    expect(describeLatestConfig(config(0.2), rows)).toContain('fuera de la tabla')
    expect(describeLatestConfig(config(0.9), rows)).toContain('fuera de la tabla')
  })

  it('los pasos con propuesta salen de la primera fila', () => {
    expect(sweepProposedCount(rows)).toBe(10)
    expect(sweepProposedCount([])).toBe(0)
  })
})

describe('errores de carga', () => {
  it('el 429 tiene su propio texto; el resto usa el del servidor o el de respaldo', () => {
    expect(isRateLimited(new ApiError('x', 429))).toBe(true)
    expect(isRateLimited(new ApiError('x', 500))).toBe(false)
    expect(loadErrorMessage(new ApiError('Demasiadas solicitudes', 429), 'respaldo')).toBe('Hiciste muchas consultas seguidas. Espera un minuto y vuelve a intentar.')
    expect(loadErrorMessage(new ApiError('Internal server error', 500), 'respaldo')).toBe('respaldo')
    expect(loadErrorMessage(new ApiError('Para revisar necesitas poder ver las fotos de los pasos.', 403), 'respaldo')).toBe('Para revisar necesitas poder ver las fotos de los pasos.')
  })
})

describe('atajos de teclado', () => {
  const press = (key: string, extra: Partial<ShortcutEventLike> = {}, target: EventTarget | null = document.body): ShortcutEventLike => ({
    key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target,
    ...extra,
  })
  const closed = { dialogOpen: false }

  it('1, 2, 3 y la flecha hacia abajo con el foco fuera de un campo', () => {
    expect(resolveShortcut(press('1'), closed)).toBe('focus-search')
    expect(resolveShortcut(press('2'), closed)).toBe('choose-unknown')
    expect(resolveShortcut(press('3'), closed)).toBe('choose-unusable')
    expect(resolveShortcut(press('ArrowDown'), closed)).toBe('next')
    expect(resolveShortcut(press('4'), closed)).toBeNull()
  })

  it('no se dispara con modificadores, repetición ni composición de texto', () => {
    expect(resolveShortcut(press('1', { ctrlKey: true }), closed)).toBeNull()
    expect(resolveShortcut(press('1', { metaKey: true }), closed)).toBeNull()
    expect(resolveShortcut(press('1', { altKey: true }), closed)).toBeNull()
    expect(resolveShortcut(press('1', { shiftKey: true }), closed)).toBeNull()
    expect(resolveShortcut(press('1', { repeat: true }), closed)).toBeNull()
    expect(resolveShortcut(press('1', { isComposing: true }), closed)).toBeNull()
    expect(resolveShortcut(press('1', { defaultPrevented: true }), closed)).toBeNull()
  })

  it('no se dispara en un campo de texto, un select, un diálogo ni con un diálogo abierto', () => {
    for (const markup of ['<input />', '<textarea></textarea>', '<select></select>', '<div role="combobox"></div>', '<div role="listbox"></div>', '<div role="dialog"><button>x</button></div>', '<div contenteditable="true"></div>']) {
      const host = document.createElement('div')
      host.innerHTML = markup
      document.body.append(host)
      const target = host.querySelector('button') ?? host.firstElementChild
      expect(resolveShortcut(press('1', {}, target), closed)).toBeNull()
      host.remove()
    }
    expect(resolveShortcut(press('1'), { dialogOpen: true })).toBeNull()
  })
})
