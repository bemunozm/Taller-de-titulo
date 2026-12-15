/**
 * Cuándo invitar a activar los avisos con Vigilia cerrada. La invitación propia (antes del
 * permiso del sistema) no aparece al abrir la app por primera vez: espera a que la persona
 * ya la haya usado un rato. Si dice "Ahora no", no se insiste por un tiempo razonable.
 * Todo se guarda localmente (el permiso del sistema es del navegador, no de la cuenta).
 */

export const INVITATION_STORAGE_KEY = 'vigilia-push-invitation-v1'
const SESSION_FLAG_KEY = 'vigilia-push-invitation-session'

/** Aperturas de la app (una por sesión del navegador) antes de invitar por primera vez. */
export const MIN_VISITS_BEFORE_INVITING = 2
/** Segundos dentro de la app, ya autenticada, antes de mostrar la invitación. */
export const INVITATION_DELAY_MS = 30_000

const DAY_MS = 24 * 60 * 60 * 1000
/** Espera tras cada "Ahora no": la primera vez, dos semanas; la segunda, un mes. */
const SNOOZE_DAYS = [14, 30]
/** Tras tantos "Ahora no" la invitación deja de aparecer sola (queda "Qué me avisan"). */
export const MAX_DISMISSALS = 3

export interface InvitationState {
  visits: number
  dismissals: number
  /** Marca de tiempo (ms) hasta la que no se vuelve a invitar. */
  snoozedUntil: number
}

export const EMPTY_INVITATION_STATE: InvitationState = { visits: 0, dismissals: 0, snoozedUntil: 0 }

function nonNegativeInteger(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

export function parseInvitationState(raw: string | null): InvitationState {
  if (!raw) return EMPTY_INVITATION_STATE
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return EMPTY_INVITATION_STATE
    const record = parsed as Record<string, unknown>
    return {
      visits: nonNegativeInteger(record.visits),
      dismissals: nonNegativeInteger(record.dismissals),
      snoozedUntil: nonNegativeInteger(record.snoozedUntil),
    }
  } catch {
    return EMPTY_INVITATION_STATE
  }
}

export function shouldInvite(state: InvitationState, now: number): boolean {
  return state.visits >= MIN_VISITS_BEFORE_INVITING && state.dismissals < MAX_DISMISSALS && now >= state.snoozedUntil
}

export function withDismissal(state: InvitationState, now: number): InvitationState {
  const index = Math.min(state.dismissals, SNOOZE_DAYS.length - 1)
  return { ...state, dismissals: state.dismissals + 1, snoozedUntil: now + SNOOZE_DAYS[index] * DAY_MS }
}

export function readInvitationState(): InvitationState {
  try {
    return parseInvitationState(window.localStorage.getItem(INVITATION_STORAGE_KEY))
  } catch {
    return EMPTY_INVITATION_STATE
  }
}

export function writeInvitationState(state: InvitationState): void {
  try {
    window.localStorage.setItem(INVITATION_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Almacenamiento no disponible (modo privado): sin memoria, se invita menos, no más.
  }
}

/** Cuenta una apertura de la app por sesión del navegador (varias pestañas o recargas no suman). */
export function recordAppVisit(): InvitationState {
  const state = readInvitationState()
  try {
    if (window.sessionStorage.getItem(SESSION_FLAG_KEY) === '1') return state
    window.sessionStorage.setItem(SESSION_FLAG_KEY, '1')
  } catch {
    return state
  }
  const next = { ...state, visits: state.visits + 1 }
  writeInvitationState(next)
  return next
}

export function recordDismissal(now: number = Date.now()): InvitationState {
  const next = withDismissal(readInvitationState(), now)
  writeInvitationState(next)
  return next
}
