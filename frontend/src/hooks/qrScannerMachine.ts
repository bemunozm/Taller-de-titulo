import { getVisitVerdict, type ScanAction, type ScanVerdictTone } from '@/helpers/scanVerdict'
import type { Visit } from '@/types/index'

/**
 * Máquina de estados del escáner de portería (puro, sin efectos). La cámara
 * queda encendida durante todo el ciclo; lo que cambia es qué se hace con cada
 * lectura:
 *
 *   searching ──lectura──▶ verifying ──▶ result ──registrar──▶ registered
 *       ▲                                  │                        │
 *       └──────────── dismiss ◀────────────┴──────── 3 s ──────────┘
 *
 * El permiso y los errores de cámara no son fases: dependen de la cámara y se
 * combinan con la fase al derivar el `stage` que ve la persona.
 */

export type ScanPhase = 'searching' | 'verifying' | 'result' | 'registered'

/** Lo que devolvió la búsqueda: la visita o por qué no se pudo (estado HTTP, `null` si fue la red). */
export type ScanOutcome =
  | { kind: 'visit'; visit: Visit; readAt: Date }
  | { kind: 'error'; status: number | null; readAt: Date }

export type RegisterState = { status: 'idle' } | { status: 'saving' } | { status: 'error'; message: string }

export interface RegisteredCheck {
  kind: ScanAction
  visitorName: string
  at: Date
  /** Ingresos que le quedan tras la entrada; `null` si no hay límite o no aplica. */
  remainingUses: number | null
}

export interface ScannerState {
  phase: ScanPhase
  /** La cámara puede encenderse (la persona ya dio, o ya tenía dado, el permiso). */
  cameraArmed: boolean
  /** Hay que explicar el permiso antes de que el navegador lo pregunte. */
  permissionPending: boolean
  outcome: ScanOutcome | null
  /** Un QR que no es de un pase: aviso que no detiene la cámara. */
  notice: 'not-vigilia' | null
  /** Se incrementa en cada aviso para reiniciar su temporizador mientras el QR siga a la vista. */
  noticeTick: number
  register: RegisterState
  /** Tras un fallo de registro la visita cambió y la acción disponible ya no es la misma: hay que avisarlo. */
  actionChanged: boolean
  /** La acción nueva se deshabilita un instante para que un toque reflejo no registre lo contrario. */
  actionLocked: boolean
  registered: RegisteredCheck | null
  manualOpen: boolean
  manualError: string | null
}

export const initialScannerState: ScannerState = {
  phase: 'searching',
  cameraArmed: false,
  permissionPending: false,
  outcome: null,
  notice: null,
  noticeTick: 0,
  register: { status: 'idle' },
  actionChanged: false,
  actionLocked: false,
  registered: null,
  manualOpen: false,
  manualError: null,
}

export type ScannerAction =
  | { type: 'permission-needed' }
  | { type: 'camera-armed' }
  | { type: 'invalid-read' }
  | { type: 'notice-clear' }
  | { type: 'lookup-start' }
  | { type: 'lookup-done'; outcome: ScanOutcome }
  | { type: 'lookup-refreshed'; visit: Visit; readAt: Date }
  | { type: 'manual-rejected'; message: string }
  | { type: 'register-start' }
  | { type: 'register-failed'; message: string }
  | { type: 'register-done'; registered: RegisteredCheck }
  | { type: 'action-unlock' }
  | { type: 'dismiss' }
  | { type: 'manual-open' }
  | { type: 'manual-close' }
  | { type: 'manual-edit' }

export function scannerReducer(state: ScannerState, action: ScannerAction): ScannerState {
  switch (action.type) {
    case 'permission-needed':
      return { ...state, permissionPending: true, cameraArmed: false }
    case 'camera-armed':
      return { ...state, permissionPending: false, cameraArmed: true }
    case 'invalid-read':
      if (state.phase !== 'searching') return state
      return { ...state, notice: 'not-vigilia', noticeTick: state.noticeTick + 1 }
    case 'notice-clear':
      return state.notice === null ? state : { ...state, notice: null }
    case 'lookup-start':
      // Se busca desde "buscando" o, al reintentar tras un error de red, desde el resultado.
      if (state.phase !== 'searching' && state.phase !== 'result') return state
      return { ...state, phase: 'verifying', notice: null, manualError: null, register: { status: 'idle' }, actionChanged: false, actionLocked: false }
    case 'lookup-done':
      return {
        ...state,
        phase: 'result',
        outcome: action.outcome,
        manualOpen: false,
        manualError: null,
        register: { status: 'idle' },
        actionChanged: false,
        actionLocked: false,
      }
    case 'lookup-refreshed': {
      // Solo si sigue abierta la MISMA visita: una respuesta vieja no pisa una lectura nueva.
      if (state.phase !== 'result' || state.outcome?.kind !== 'visit' || state.outcome.visit.id !== action.visit.id) return state
      const before = getVisitVerdict(state.outcome.visit, state.outcome.readAt).action
      const after = getVisitVerdict(action.visit, action.readAt).action
      // Tras un fallo de registro, que la acción cambie (p. ej. de entrada a salida) no puede pasar inadvertido.
      const changed = state.register.status === 'error' && before !== after
      return {
        ...state,
        outcome: { kind: 'visit', visit: action.visit, readAt: action.readAt },
        actionChanged: state.actionChanged || changed,
        actionLocked: state.actionLocked || changed,
      }
    }
    case 'manual-rejected':
      return { ...state, phase: 'searching', outcome: null, manualError: action.message }
    case 'register-start':
      if (state.phase !== 'result') return state
      return { ...state, register: { status: 'saving' }, actionChanged: false, actionLocked: false }
    case 'register-failed':
      if (state.phase !== 'result') return state
      return { ...state, register: { status: 'error', message: action.message } }
    case 'register-done':
      // Un registro que termina cuando ya se cerró el resultado no debe reabrir un "registrado" ajeno.
      if (state.phase !== 'result') return state
      return { ...state, phase: 'registered', registered: action.registered, register: { status: 'idle' }, actionChanged: false, actionLocked: false }
    case 'action-unlock':
      return state.actionLocked ? { ...state, actionLocked: false } : state
    case 'dismiss':
      return {
        ...state,
        phase: 'searching',
        outcome: null,
        notice: null,
        register: { status: 'idle' },
        actionChanged: false,
        actionLocked: false,
        registered: null,
        manualError: null,
      }
    case 'manual-open':
      // Un resultado abierto se cierra: el teclado reemplaza la lectura.
      if (state.phase === 'verifying' || state.phase === 'registered') return state
      return { ...state, phase: 'searching', outcome: null, notice: null, register: { status: 'idle' }, actionChanged: false, actionLocked: false, manualOpen: true, manualError: null }
    case 'manual-close':
      return { ...state, manualOpen: false, manualError: null }
    case 'manual-edit':
      return state.manualError === null ? state : { ...state, manualError: null }
  }
}

export type ScannerStage =
  | 'permission'
  | 'starting'
  | 'searching'
  | 'verifying'
  | 'result'
  | 'registered'
  | 'camera-error'

/** Lo que ve la persona: la fase combinada con el estado de la cámara. */
export function deriveStage(
  state: Pick<ScannerState, 'phase' | 'cameraArmed' | 'permissionPending'>,
  cameraStatus: 'off' | 'starting' | 'running' | 'error',
): ScannerStage {
  if (state.phase !== 'searching') return state.phase
  if (!state.cameraArmed) return state.permissionPending ? 'permission' : 'starting'
  if (cameraStatus === 'error') return 'camera-error'
  if (cameraStatus === 'running') return 'searching'
  return 'starting'
}

/** Color del marco del visor: celeste buscando, y el tono del veredicto al leer. */
export type ReticleTone = 'idle' | 'success' | 'warning' | 'danger'

export function reticleToneFor(stage: ScannerStage, verdictTone: ScanVerdictTone | null): ReticleTone {
  if (stage === 'verifying' || stage === 'registered') return 'success'
  if (stage !== 'result') return 'idle'
  switch (verdictTone) {
    case 'success':
    case 'accent':
      return 'success'
    case 'warning':
      return 'warning'
    case 'danger':
      return 'danger'
    default:
      return 'idle'
  }
}
