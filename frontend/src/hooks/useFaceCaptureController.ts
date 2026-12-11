import { useEffect, useRef, useState, type RefObject } from 'react'
import { POSE_LABELS, describeEnrollmentError, describeRejection } from '@/helpers/biometricMessages'
import { canCapturePose, faceProgress, type FaceProgress } from '@/helpers/biometrics'
import { useFaceCaptureSession, type FaceCaptureSession } from '@/hooks/useFaceCaptureSession'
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

export interface FaceCaptureController {
  session: FaceCaptureSession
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
 * siguiente toma que se propone tras una aceptada. La app NUNCA avanza sola: propone y la persona decide.
 */
export function useFaceCaptureController(state: BiometricState, { initialPose }: ControllerOptions = {}): FaceCaptureController {
  const progress = faceProgress(state)
  const session = useFaceCaptureSession({ accepted: progress.done, initialPose: initialPose ?? progress.next ?? 'front' })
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
    const result = await session.capture(pose)
    if (result?.kind !== 'accepted') return
    setLastAccepted(pose)
    // El estado nuevo trae la toma; si no se pudo leer, se supone la pose agregada.
    const after: BiometricState =
      result.state ?? { ...state, enrollments: [...state.enrollments.filter((entry) => entry.pose !== pose), result.enrollment ?? { id: `new-${pose}`, pose, quality: 0, createdAt: '' }] }
    const next = faceProgress(after).next
    if (next) session.selectPose(next)
  }

  let notice: CaptureNotice | null = null
  if (error) {
    const wait = retryLeft > 0 ? ` Puedes reintentar en ${retryLeft} s.` : ''
    notice = { tone: 'warning', text: `${describeEnrollmentError(error)}${wait}` }
  } else if (currentState.status === 'rejected') {
    notice = { tone: 'warning', text: describeRejection(currentState.reason, currentState.detectedPose, current) }
  } else if (lastAccepted) {
    notice = { tone: 'success', text: `Toma ${POSE_LABELS[lastAccepted]} guardada` }
  }

  const retake = currentState.status === 'rejected' || currentState.status === 'accepted'
  const position = Math.max(state.poses.indexOf(current), 0) + 1
  const primary: FaceCapturePrimary = {
    label: retake ? 'Tomar otra' : progress.complete ? 'Tomar otra toma' : 'Tomar foto',
    disabled: session.cameraStatus !== 'live' || isLocked(current) || session.sending || retryLeft > 0,
    pending: session.sending,
    onClick: () => void take(),
  }

  return {
    session,
    progress,
    state,
    primary,
    primaryRef,
    notice,
    isLocked,
    takeLabel: `Toma ${position} de ${state.poses.length}${progress.complete ? ' · opcional' : ''}`,
  }
}
