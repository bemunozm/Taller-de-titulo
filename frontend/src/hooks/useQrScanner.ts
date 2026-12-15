import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useReducer, useRef, type RefObject } from 'react'
import { checkInVisit, checkOutVisit, lookupVisit } from '@/api/VisitAPI'
import { KIOSK_QR_CODE_PATTERN } from '@/helpers/kioskQr'
import { ApiError } from '@/helpers/httpErrors'
import {
  getLookupErrorVerdict,
  getVisitVerdict,
  NOT_VIGILIA_VERDICT,
  type ScanAction,
  type ScanVerdict,
} from '@/helpers/scanVerdict'
import { normalizeShortCode, SHORT_CODE_LENGTH } from '@/helpers/shortCode'
import {
  deriveStage,
  initialScannerState,
  scannerReducer,
  type RegisteredCheck,
  type RegisterState,
  type ScanOutcome,
  type ScannerStage,
} from '@/hooks/qrScannerMachine'
import { useQrCamera, type QrCamera } from '@/hooks/useQrCamera'
import type { Visit } from '@/types/index'

/** Tras registrar una entrada o salida, la cámara vuelve sola a buscar. */
export const SCAN_RETURN_MS = 3_000
/** Cuánto dura el aviso de "este código no es de Vigilia" una vez que el QR deja de estar a la vista. */
export const SCAN_NOTICE_MS = 4_000
/** Un QR que no es de Vigilia vuelve a leerse varias veces por segundo: el aviso se renueva como mucho una vez por este tiempo. */
export const SCAN_NOTICE_REFRESH_MS = 1_000
/** Tras cerrar un resultado, el mismo código que sigue frente a la cámara no se vuelve a leer en este tiempo. */
export const SCAN_REREAD_COOLDOWN_MS = 2_000
/**
 * Tras registrar, el pase suele seguir frente a la cámara cuando la pantalla vuelve sola (3 s): leerlo de nuevo
 * abriría el resultado contrario (una salida). Por eso el enfriamiento cubre ese retorno y un margen más.
 */
export const SCAN_REREAD_AFTER_REGISTER_MS = SCAN_RETURN_MS + SCAN_REREAD_COOLDOWN_MS
/** Tras un fallo que cambió la acción disponible, el botón grande espera este tiempo antes de aceptar un toque. */
export const SCAN_ACTION_LOCK_MS = 1_500
/** Vibración breve al leer un código (si el equipo la tiene). */
const READ_VIBRATION_MS = 40

/** Clave de la lista "Lo último que registraste". */
export const MY_RECENT_CHECKS_QUERY_KEY = ['my-recent-checks'] as const

type LookupSource = 'camera' | 'typed'

const MANUAL_NOT_FOUND_MESSAGE = 'No hay ningún pase con este código. Revisa las letras.'

const REGISTER_FAILURE: Record<ScanAction, string> = {
  'check-in': 'Revisa la conexión e inténtalo de nuevo.',
  'check-out': 'Revisa la conexión e inténtalo de nuevo.',
}

function remainingUsesAfter(visit: Visit): number | null {
  if (visit.maxUses === null || visit.maxUses === undefined) return null
  if (typeof visit.usedCount !== 'number') return null
  return Math.max(0, visit.maxUses - visit.usedCount)
}

interface UseQrScannerOptions {
  /** Contenedor donde se dibuja la cámara (ver `useQrCamera`). */
  containerRef: RefObject<HTMLElement | null>
}

export interface QrScanner {
  stage: ScannerStage
  camera: QrCamera
  outcome: ScanOutcome | null
  /** Veredicto de la lectura abierta. */
  verdict: ScanVerdict | null
  /** Aviso de un QR ajeno mientras la cámara sigue buscando. */
  noticeVerdict: ScanVerdict | null
  register: RegisterState
  /** La visita cambió tras un fallo de registro: se avisa y hay que revisar antes de volver a registrar. */
  actionChanged: boolean
  /** El botón grande espera un instante tras ese cambio. */
  actionLocked: boolean
  registered: RegisteredCheck | null
  manualOpen: boolean
  manualError: string | null
  /** Se está verificando un código (leído o escrito). */
  isVerifying: boolean
  activateCamera: () => void
  /** Registra la entrada o salida de la visita abierta. */
  registerCheck: (action: ScanAction) => Promise<void>
  /** Cierra el resultado o el registrado y vuelve a buscar. */
  dismiss: () => void
  /** Reintenta con el mismo código tras un error de red (el código no se muestra ni se guarda en estado). */
  retry: () => void
  openManual: () => void
  closeManual: () => void
  /** Código escrito de 8 caracteres. */
  submitManual: (code: string) => void
  editManual: () => void
}

/**
 * Escáner de portería: la cámara (`useQrCamera`) más la máquina de estados
 * (`qrScannerMachine`). Parte sola, deja la cámara encendida y por cada
 * lectura busca la visita (`POST /visits/lookup`), muestra el veredicto y deja
 * registrar la entrada o salida de un toque.
 *
 * - El código leído es una credencial: vive solo en una `ref`, nunca en el
 *   estado, en una `queryKey` ni en pantalla.
 * - Mientras hay un resultado abierto, o una búsqueda en curso, las lecturas
 *   repetidas se ignoran.
 * - Un QR que no tiene formato de Vigilia avisa y la cámara sigue buscando.
 */
export function useQrScanner({ containerRef }: UseQrScannerOptions): QrScanner {
  const queryClient = useQueryClient()
  const [state, dispatch] = useReducer(scannerReducer, initialScannerState)

  const stateRef = useRef(state)
  const codeRef = useRef<{ code: string; source: LookupSource } | null>(null)
  // Evita dos búsquedas por dos lecturas del mismo cuadro, antes de que React re-renderice.
  const lockRef = useRef(false)
  const requestRef = useRef(0)
  const dismissedRef = useRef<{ code: string; until: number } | null>(null)
  const lastNoticeRef = useRef(0)

  useEffect(() => {
    stateRef.current = state
  })

  // Permiso: si el navegador todavía va a preguntar, se explica antes; si no, la cámara parte sola.
  useEffect(() => {
    let cancelled = false
    const permissions = typeof navigator === 'undefined' ? undefined : navigator.permissions
    if (!permissions || typeof permissions.query !== 'function') {
      dispatch({ type: 'camera-armed' })
      return undefined
    }
    permissions
      .query({ name: 'camera' as PermissionName })
      .then((result) => {
        if (!cancelled) dispatch({ type: result.state === 'prompt' ? 'permission-needed' : 'camera-armed' })
      })
      .catch(() => {
        if (!cancelled) dispatch({ type: 'camera-armed' })
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Una respuesta que llega tras desmontar no hace nada.
  useEffect(
    () => () => {
      requestRef.current += 1
    },
    [],
  )

  const lookup = useCallback(async (code: string, source: LookupSource) => {
    requestRef.current += 1
    const requestId = requestRef.current
    lockRef.current = true
    codeRef.current = { code, source }
    dispatch({ type: 'lookup-start' })
    if (typeof navigator.vibrate === 'function' && source === 'camera') navigator.vibrate(READ_VIBRATION_MS)

    try {
      const visit = await lookupVisit(code)
      if (requestId !== requestRef.current) return
      dispatch({ type: 'lookup-done', outcome: { kind: 'visit', visit, readAt: new Date() } })
    } catch (error) {
      if (requestId !== requestRef.current) return
      const status = error instanceof ApiError ? error.status : null
      if (source === 'typed' && (status === 404 || status === 400)) {
        // Un código escrito mal se corrige en el mismo campo, sin salir a una pantalla de resultado.
        lockRef.current = false
        codeRef.current = null
        dispatch({ type: 'manual-rejected', message: MANUAL_NOT_FOUND_MESSAGE })
        return
      }
      dispatch({ type: 'lookup-done', outcome: { kind: 'error', status, readAt: new Date() } })
    }
  }, [])

  const handleDecoded = useCallback(
    (text: string) => {
      const current = stateRef.current
      if (lockRef.current || current.phase !== 'searching' || current.manualOpen) return

      const code = text.trim()
      if (!KIOSK_QR_CODE_PATTERN.test(code)) {
        const now = Date.now()
        if (now - lastNoticeRef.current >= SCAN_NOTICE_REFRESH_MS) {
          lastNoticeRef.current = now
          dispatch({ type: 'invalid-read' })
        }
        return
      }

      const dismissed = dismissedRef.current
      if (dismissed && dismissed.code === code && Date.now() < dismissed.until) return

      void lookup(code, 'camera')
    },
    [lookup],
  )

  const camera = useQrCamera({ containerRef, active: state.cameraArmed, onDecoded: handleDecoded })

  const dismiss = useCallback(() => {
    const held = codeRef.current
    if (held && held.source === 'camera') {
      const cooldown = stateRef.current.phase === 'registered' ? SCAN_REREAD_AFTER_REGISTER_MS : SCAN_REREAD_COOLDOWN_MS
      dismissedRef.current = { code: held.code, until: Date.now() + cooldown }
    }
    codeRef.current = null
    requestRef.current += 1
    lockRef.current = false
    dispatch({ type: 'dismiss' })
  }, [])

  // Tras registrar, la cámara vuelve sola.
  useEffect(() => {
    if (state.phase !== 'registered') return undefined
    const timer = setTimeout(dismiss, SCAN_RETURN_MS)
    return () => clearTimeout(timer)
  }, [state.phase, dismiss])

  // Tras un cambio de acción por un fallo, el botón grande queda bloqueado un instante.
  useEffect(() => {
    if (!state.actionLocked) return undefined
    const timer = setTimeout(() => dispatch({ type: 'action-unlock' }), SCAN_ACTION_LOCK_MS)
    return () => clearTimeout(timer)
  }, [state.actionLocked])

  // El aviso de un QR ajeno se va solo cuando deja de estar a la vista.
  useEffect(() => {
    if (state.notice === null) return undefined
    const timer = setTimeout(() => dispatch({ type: 'notice-clear' }), SCAN_NOTICE_MS)
    return () => clearTimeout(timer)
  }, [state.notice, state.noticeTick])

  // Tras un fallo de registro se vuelve a pedir la visita; si mientras tanto hubo otra lectura, la respuesta se descarta.
  const refreshAfterFailure = useCallback(async () => {
    const held = codeRef.current
    if (!held) return
    const requestId = requestRef.current
    try {
      const visit = await lookupVisit(held.code)
      if (requestId !== requestRef.current) return
      dispatch({ type: 'lookup-refreshed', visit, readAt: new Date() })
    } catch {
      // Sin red o sin acceso: se queda el resultado anterior con su aviso de error.
    }
  }, [])

  const registerCheck = useCallback(
    async (action: ScanAction) => {
      const current = stateRef.current
      if (current.phase !== 'result' || current.outcome?.kind !== 'visit' || current.register.status === 'saving' || current.actionLocked) return
      const { visit } = current.outcome

      dispatch({ type: 'register-start' })
      try {
        const updated = action === 'check-in' ? await checkInVisit(visit.id) : await checkOutVisit(visit.id)
        void queryClient.invalidateQueries({ queryKey: ['visits'] })
        void queryClient.invalidateQueries({ queryKey: MY_RECENT_CHECKS_QUERY_KEY })
        dispatch({
          type: 'register-done',
          registered: {
            kind: action,
            visitorName: visit.visitorName,
            at: new Date(),
            remainingUses: action === 'check-in' ? remainingUsesAfter(updated) : null,
          },
        })
      } catch (error) {
        const message = error instanceof Error && error.message.trim() !== '' ? error.message : REGISTER_FAILURE[action]
        dispatch({ type: 'register-failed', message })
        // Un 409 significa que la visita cambió: el resultado se actualiza con lo que hay ahora.
        void queryClient.invalidateQueries({ queryKey: ['visits'] })
        void refreshAfterFailure()
      }
    },
    [queryClient, refreshAfterFailure],
  )

  const retry = useCallback(() => {
    const held = codeRef.current
    if (held) void lookup(held.code, held.source)
  }, [lookup])

  const openManual = useCallback(() => {
    codeRef.current = null
    requestRef.current += 1
    lockRef.current = false
    dispatch({ type: 'manual-open' })
  }, [])

  const closeManual = useCallback(() => dispatch({ type: 'manual-close' }), [])
  const editManual = useCallback(() => dispatch({ type: 'manual-edit' }), [])

  const submitManual = useCallback(
    (code: string) => {
      const normalized = normalizeShortCode(code)
      if (normalized.length !== SHORT_CODE_LENGTH || lockRef.current) return
      void lookup(normalized, 'typed')
    },
    [lookup],
  )

  const activateCamera = useCallback(() => dispatch({ type: 'camera-armed' }), [])

  const { outcome } = state
  const verdict = useMemo<ScanVerdict | null>(() => {
    if (!outcome) return null
    return outcome.kind === 'visit' ? getVisitVerdict(outcome.visit, outcome.readAt) : getLookupErrorVerdict(outcome.status)
  }, [outcome])

  return {
    stage: deriveStage(state, camera.status),
    camera,
    outcome,
    verdict,
    noticeVerdict: state.notice ? NOT_VIGILIA_VERDICT : null,
    register: state.register,
    actionChanged: state.actionChanged,
    actionLocked: state.actionLocked,
    registered: state.registered,
    manualOpen: state.manualOpen,
    manualError: state.manualError,
    isVerifying: state.phase === 'verifying',
    activateCamera,
    registerCheck,
    dismiss,
    retry,
    openManual,
    closeManual,
    submitManual,
    editManual,
  }
}
