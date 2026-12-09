import { beforeEach, describe, expect, it } from 'vitest'
import { isSnoozed, snoozeForDays } from './localSnooze'
import {
  EMPTY_INVITATION_STATE,
  INVITATION_STORAGE_KEY,
  MAX_DISMISSALS,
  MIN_VISITS_BEFORE_INVITING,
  parseInvitationState,
  readInvitationState,
  recordAppVisit,
  recordDismissal,
  shouldInvite,
  withDismissal,
} from './pushInvitation'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-09T12:00:00Z')

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
})

describe('shouldInvite', () => {
  it('no invita en la primera apertura: espera a que la persona haya usado la app', () => {
    expect(shouldInvite({ ...EMPTY_INVITATION_STATE, visits: 1 }, NOW)).toBe(false)
    expect(shouldInvite({ ...EMPTY_INVITATION_STATE, visits: MIN_VISITS_BEFORE_INVITING }, NOW)).toBe(true)
  })

  it('tras "Ahora no" no insiste por un tiempo, y luego vuelve a invitar', () => {
    const dismissed = withDismissal({ visits: 5, dismissals: 0, snoozedUntil: 0 }, NOW)

    expect(shouldInvite(dismissed, NOW + 13 * DAY_MS)).toBe(false)
    expect(shouldInvite(dismissed, NOW + 14 * DAY_MS)).toBe(true)
  })

  it('espera más tras el segundo "Ahora no" y deja de invitar sola tras el tercero', () => {
    const first = withDismissal({ visits: 9, dismissals: 0, snoozedUntil: 0 }, NOW)
    const second = withDismissal(first, NOW)
    const third = withDismissal(second, NOW)

    expect(first.snoozedUntil - NOW).toBe(14 * DAY_MS)
    expect(second.snoozedUntil - NOW).toBe(30 * DAY_MS)
    expect(third.dismissals).toBe(MAX_DISMISSALS)
    expect(shouldInvite(third, NOW + 365 * DAY_MS)).toBe(false)
  })
})

describe('parseInvitationState', () => {
  it.each([[null], [''], ['no es json'], ['[]'], ['"texto"'], ['null']])('un valor inválido (%j) parte de cero', (raw) => {
    expect(parseInvitationState(raw)).toEqual(EMPTY_INVITATION_STATE)
  })

  it('descarta números negativos o con tipos raros', () => {
    expect(parseInvitationState(JSON.stringify({ visits: -3, dismissals: 'x', snoozedUntil: null }))).toEqual(EMPTY_INVITATION_STATE)
    expect(parseInvitationState(JSON.stringify({ visits: 4.9, dismissals: 1, snoozedUntil: 10 }))).toEqual({
      visits: 4,
      dismissals: 1,
      snoozedUntil: 10,
    })
  })
})

describe('almacenamiento local', () => {
  it('cuenta una apertura por sesión del navegador: recargar no suma', () => {
    expect(recordAppVisit().visits).toBe(1)
    expect(recordAppVisit().visits).toBe(1)
    expect(readInvitationState().visits).toBe(1)

    window.sessionStorage.clear()
    expect(recordAppVisit().visits).toBe(2)
  })

  it('"Ahora no" se guarda y sobrevive a recargas', () => {
    recordAppVisit()
    recordDismissal(NOW)

    expect(JSON.parse(window.localStorage.getItem(INVITATION_STORAGE_KEY) ?? '{}')).toMatchObject({
      dismissals: 1,
      snoozedUntil: NOW + 14 * DAY_MS,
    })
    expect(readInvitationState().dismissals).toBe(1)
  })

  it('sin almacenamiento disponible (modo privado) no lanza y no invita de más', () => {
    const original = Storage.prototype.getItem
    Storage.prototype.getItem = () => {
      throw new Error('bloqueado')
    }
    try {
      expect(readInvitationState()).toEqual(EMPTY_INVITATION_STATE)
      expect(() => recordAppVisit()).not.toThrow()
    } finally {
      Storage.prototype.getItem = original
    }
  })
})

describe('localSnooze', () => {
  it('posterga algo por días y lo vuelve a permitir pasado el plazo', () => {
    snoozeForDays('clave', 30, NOW)

    expect(isSnoozed('clave', NOW + 29 * DAY_MS)).toBe(true)
    expect(isSnoozed('clave', NOW + 30 * DAY_MS)).toBe(false)
    expect(isSnoozed('otra', NOW)).toBe(false)
  })

  it('ignora un valor corrupto', () => {
    window.localStorage.setItem('clave', 'basura')

    expect(isSnoozed('clave', NOW)).toBe(false)
  })
})
