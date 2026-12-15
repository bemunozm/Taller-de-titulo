import { useEffect, useRef, useState, type RefObject } from 'react'
import { POSE_LABELS, describeEnrollmentError, describeRejection } from '@/helpers/biometricMessages'
import { canCapturePose, faceProgress, type FaceProgress } from '@/helpers/biometrics'
import { useFaceCaptureSession, type FaceCaptureSession } from '@/hooks/useFaceCaptureSession'
import { useFacePoseGuide, type FacePoseGuide } from '@/hooks/useFacePoseGuide'
import type { BiometricPose, BiometricState } from '@/types/biometrics'

export interface CaptureNotice {
  tone: 'success' | 'warning'
  text: string
}

/** Lo que el contenedor necesita para pintar el botón principal (en el pie del asistente o dentro del panel). */
export interface FaceCapturePrimary {
  label: string
  disabled: boolean
  pending: boolean
  onClick: () => void
}

/** Datos del panel de diagnóstico (solo con `?faceDebug=1`). */
export interface FaceDebugInfo {
  phone: FacePoseGuide['debug']
  guideStatus: FacePoseGuide['status']
  guidanceStatus: FacePoseGuide['guidance']['status']
  faces: number
  autoCaptureReady: boolean
  /** Lo que midió el servidor en la última foto rechazada de la pose actual. */
  server: { reason: string; detectedPose: string | null; yaw: number | null; pitch: number | null } | null
}

/** El panel de diagnóstico se pide con `?faceDebug=1` en la URL; no hay otra forma de verlo. */
function isFaceDebugRequested(): boolean {
  return typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('faceDebug') === '1'
}

export interface FaceCaptureController {
  session: FaceCaptureSession
  /** Guía de ángulo en vivo (MediaPipe). `unavailable` o cargando: la captura manual funciona igual. */
  guide: FacePoseGuide
  debug: FaceDebugInfo | null
  progress: FaceProgress
  state: BiometricState
  primary: FaceCapturePrimary
  /**
   * El botón principal que pinta quien contiene la captura debe llevar este `ref`: tras encender la cámara y
   * tras cada respuesta de una toma el foco vuelve a él (el botón se deshabilita mientras se envía y el
   * navegador suelta el foco).
   */
  primaryRef: RefObject<HTMLButtonElement | null>
  notice: CaptureNotice | null
  isLocked: (pose: BiometricPose) => boolean
  /** "Toma 2 de 5", con "· opcional" una vez cumplido el mínimo. */
  takeLabel: string
}

interface ControllerOptions {
  /** Pose con la que empieza (por defecto, la siguiente que falta). */
  initialPose?: BiometricPose
}

/**
 * Une la sesión de captura con el estado del servidor: qué pose toca, el botón principal, el aviso en línea y la
 * siguiente toma que se propone tras una aceptada. La persona sigue eligiendo las poses: la app propone la
 * siguiente y NUNCA cambia de pose por su cuenta. Lo único que hace sola es disparar la foto de la pose elegida
 * cuando la guía ve la cabeza en la zona de esa pose de forma estable (con el mismo camino y las mismas
 * condiciones que el botón, y solo si la pose está pendiente o rechazada); el botón "Tomar foto" queda siempre
 * como respaldo y, al usarlo, consume la entrada en la zona.
 */
export function useFaceCaptureController(state: BiometricState, { initialPose }: ControllerOptions = {}): FaceCaptureController {
  const progress = faceProgress(state)
  const session = useFaceCaptureSession({ accepted: progress.done, initialPose: initialPose ?? progress.next ?? 'front' })
  const [debugRequested] = useState(isFaceDebugRequested)
  const guide = useFacePoseGuide({ videoRef: session.videoRef, cameraStatus: session.cameraStatus, pose: session.currentPose, debug: debugRequested })
  const [lastAccepted, setLastAccepted] = useState<BiometricPose | null>(null)
  const [retryLeft, setRetryLeft] = useState(0)
  const primaryRef = useRef<HTMLButtonElement | null>(null)
  const wasLive = useRef(false)
  const wasSending = useRef(false)

  const live = session.cameraStatus === 'live'
  const { sending } = session
  // El foco no se pierde en el <body>: tras encender la cámara y tras cada respuesta queda en el botón principal.
  useEffect(() => {
    const justStarted = live && !wasLive.current
    const justAnswered = !sending && wasSending.current
    wasLive.current = live
    wasSending.current = sending
    if (justStarted || justAnswered) primaryRef.current?.focus()
  }, [live, sending])

  const { error, retryAfterSeconds } = session
  // Con una espera por reintentos el botón queda deshabilitado y suelta el foco: al terminar la espera, si el foco
  // quedó en el <body>, vuelve al botón.
  const wasWaiting = useRef(false)
  useEffect(() => {
    const finishedWaiting = wasWaiting.current && retryLeft === 0
    wasWaiting.current = retryLeft > 0
    if (finishedWaiting && document.activeElement === document.body) primaryRef.current?.focus()
  }, [retryLeft])

  useEffect(() => {
    if (!error || !retryAfterSeconds) {
      setRetryLeft(0)
      return
    }
    setRetryLeft(Math.ceil(retryAfterSeconds))
    const timer = window.setInterval(() => {
      setRetryLeft((left) => {
        if (left <= 1) {
          window.clearInterval(timer)
          return 0
        }
        return left - 1
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [error, retryAfterSeconds])

  const isLocked = (pose: BiometricPose) => !canCapturePose(state, pose)
  const current = session.currentPose
  const currentState = session.poseStates[current]

  const take = async () => {
    const pose = session.currentPose
    setLastAccepted(null)
    // El ángulo del teléfono se toma ahora (antes de codificar el cuadro): es el valor del instante de la foto.
    const result = await session.capture(pose, guide.getClientPose())
    if (result?.kind !== 'accepted') return
    setLastAccepted(pose)
    // El estado nuevo trae la toma; si no se pudo leer, se supone la pose agregada.
    const after: BiometricState =
      result.state ?? { ...state, enrollments: [...state.enrollments.filter((entry) => entry.pose !== pose), result.enrollment ?? { id: `new-${pose}`, pose, quality: 0, createdAt: '' }] }
    const next = faceProgress(after).next
    if (next) session.selectPose(next)
  }

  const primaryDisabled = session.cameraStatus !== 'live' || isLocked(current) || session.sending || retryLeft > 0

  // Captura automática: misma ruta que el botón y solo si el botón estaría habilitado. Solo se toma de forma
  // automática una pose pendiente o rechazada: re-tomar una ya aceptada es una acción manual ("Tomar otra"). Y el
  // "listo" debe ser de la pose que está seleccionada ahora: al cambiar de pose, uno anterior no vale.
  const takeRef = useRef(take)
  takeRef.current = take
  const { readyPose, consumeAutoCapture } = guide
  const autoEligible = currentState.status === 'pending' || currentState.status === 'rejected'
  useEffect(() => {
    if (readyPose === null || readyPose !== current || !autoEligible || primaryDisabled) return
    consumeAutoCapture()
    void takeRef.current()
  }, [readyPose, current, autoEligible, primaryDisabled, consumeAutoCapture])

  let notice: CaptureNotice | null = null
  if (error) {
    const wait = retryLeft > 0 ? ` Puedes reintentar en ${retryLeft} s.` : ''
    notice = { tone: 'warning', text: `${describeEnrollmentError(error)}${wait}` }
  } else if (currentState.status === 'rejected') {
    notice = { tone: 'warning', text: describeRejection(currentState.reason, currentState.detectedPose, current, currentState.yaw, currentState.pitch) }
  } else if (lastAccepted) {
    notice = { tone: 'success', text: `Toma ${POSE_LABELS[lastAccepted]} guardada` }
  }

  const retake = currentState.status === 'rejected' || currentState.status === 'accepted'
  const position = Math.max(state.poses.indexOf(current), 0) + 1
  const primary: FaceCapturePrimary = {
    label: retake ? 'Tomar otra' : progress.complete ? 'Tomar otra toma' : 'Tomar foto',
    disabled: primaryDisabled,
    pending: session.sending,
    // Un disparo manual consume la entrada en la zona: la captura automática exige salir y volver a entrar.
    onClick: () => {
      consumeAutoCapture()
      void take()
    },
  }

  const debug: FaceDebugInfo | null = debugRequested
    ? {
        phone: guide.debug,
        guideStatus: guide.status,
        guidanceStatus: guide.guidance.status,
        faces: guide.faces,
        autoCaptureReady: guide.autoCaptureReady,
        server: currentState.status === 'rejected' ? { reason: currentState.reason, detectedPose: currentState.detectedPose, yaw: currentState.yaw, pitch: currentState.pitch } : null,
      }
    : null

  return {
    session,
    guide,
    debug,
    progress,
    state,
    primary,
    primaryRef,
    notice,
    isLocked,
    takeLabel: `Toma ${position} de ${state.poses.length}${progress.complete ? ' · opcional' : ''}`,
  }
}
