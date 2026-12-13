import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import {
  AUTO_CAPTURE_MIN_SCALE_PX,
  createStabilityTracker,
  extractPosePoints,
  faceScalePx,
  poseFromLandmarks,
  poseGuidance,
  sentImageScalePx,
  type GuideDirection,
  type GuidanceStatus,
  type HeadPose,
  type StabilityTracker,
} from '@/helpers/facePose'
import type { FaceCameraStatus } from '@/hooks/useFaceCaptureSession'
import { acquireFaceLandmarker, type FaceLandmarkerLease, type FaceLandmarks } from '@/lib/faceLandmarker'
import type { BiometricPose } from '@/types/biometrics'

/** Detecciones por segundo como máximo. */
export const GUIDE_MAX_FPS = 12
/** Si MediaPipe no está listo en este tiempo, la guía se da por no disponible y la captura sigue manual. */
export const GUIDE_LOAD_TIMEOUT_MS = 20_000
/** Si el modelo se queda recreándose (`detect` devuelve `null`) más de esto con la cámara en vivo, la guía se da por no disponible. */
export const GUIDE_STALL_MS = 5000
/** Sin cara menos de esto, se conserva la última guía (evita parpadeos). */
const NO_FACE_GRACE_MS = 400
const MIN_INTERVAL_MS = 1000 / GUIDE_MAX_FPS - 4

export type FacePoseGuideStatus = 'loading' | 'ready' | 'unavailable'

export interface GuideView {
  status: GuidanceStatus
  /** 0..1, redondeado a pasos de 0,05 para no repintar en cada cuadro. */
  progress: number
  direction: GuideDirection | null
}

export interface GuideDebug {
  yaw: number | null
  pitch: number | null
  scalePx: number | null
}

export interface FacePoseGuide {
  status: FacePoseGuideStatus
  guidance: GuideView
  /** Caras detectadas en el último cuadro. */
  faces: number
  /** Pose para la que se cumplió la estabilidad en la zona; `null` si no hay un "listo". Quien dispara debe exigir que sea la pose actual. */
  readyPose: BiometricPose | null
  /** Hay un "listo" pendiente (`readyPose !== null`). */
  autoCaptureReady: boolean
  /**
   * Marca que se disparó (o se descartó) la toma de la pose actual, sea sola o con el botón: no vuelve a estar
   * listo hasta salir de la zona y volver.
   */
  consumeAutoCapture: () => void
  /** Solo con `debug`: valores medidos en el teléfono. */
  debug: GuideDebug | null
}

interface Options {
  videoRef: RefObject<HTMLVideoElement | null>
  cameraStatus: FaceCameraStatus
  /** Pose pedida (la que está seleccionada). */
  pose: BiometricPose
  /** Reunir yaw/pitch/escala para el panel de diagnóstico. */
  debug?: boolean
}

const NO_FACE_VIEW: GuideView = { status: 'no_face', progress: 0, direction: null }

function sameView(a: GuideView, b: GuideView): boolean {
  return a.status === b.status && a.progress === b.progress && a.direction === b.direction
}

function roundStep(value: number): number {
  return Math.round(value * 20) / 20
}

/** La cara más grande (por ancho de la caja de sus puntos) cuando el modelo ve más de una. */
function primaryFace(faces: FaceLandmarks): FaceLandmarks[number] | null {
  let best: FaceLandmarks[number] | null = null
  let bestSpan = -1
  for (const face of faces) {
    if (face.length === 0) continue
    let min = Infinity
    let max = -Infinity
    for (const point of face) {
      if (point.x < min) min = point.x
      if (point.x > max) max = point.x
    }
    if (max - min > bestSpan) {
      bestSpan = max - min
      best = face
    }
  }
  return best
}

/**
 * Guía en vivo del ángulo de la cabeza con MediaPipe (en el navegador, sin enviar nada). Carga el modelo cuando
 * la cámara está en vivo, mide yaw/pitch ~12 veces por segundo y dice cómo va la persona respecto de la pose
 * pedida. Se detiene con la cámara apagada, la pestaña oculta o al desmontar. Nunca lanza: si algo falla (la carga
 * tarda más de 20 s, o el modelo no se recupera en 5 s) queda en `unavailable` hasta la próxima sesión de cámara y la
 * captura sigue como antes (manual).
 */
export function useFacePoseGuide({ videoRef, cameraStatus, pose, debug = false }: Options): FacePoseGuide {
  const [status, setStatus] = useState<FacePoseGuideStatus>('loading')
  const [guidance, setGuidance] = useState<GuideView>(NO_FACE_VIEW)
  const [faces, setFaces] = useState(0)
  const [readyPose, setReadyPose] = useState<BiometricPose | null>(null)
  const [debugValues, setDebugValues] = useState<GuideDebug | null>(null)

  const poseRef = useRef(pose)
  const debugRef = useRef(debug)
  const trackerRef = useRef<StabilityTracker | null>(null)
  if (!trackerRef.current) trackerRef.current = createStabilityTracker()
  const leaseRef = useRef<FaceLandmarkerLease | null>(null)
  poseRef.current = pose
  debugRef.current = debug

  const live = cameraStatus === 'live'

  // Carga: solo con la cámara en vivo. Al apagarla se libera el modelo y se olvidan los topes de la sesión.
  useEffect(() => {
    if (!live) return
    let cancelled = false
    let timedOut = false
    let timer: number | undefined
    setStatus('loading')
    trackerRef.current?.reset()

    const giveUp = () => {
      if (cancelled) return
      timedOut = true
      setStatus('unavailable')
    }
    timer = window.setTimeout(giveUp, GUIDE_LOAD_TIMEOUT_MS)

    acquireFaceLandmarker().then(
      (lease) => {
        // Un modelo que llega después de rendirse (o de apagar la cámara) se libera: la guía no se activa sola a
        // mitad de la sesión; se vuelve a intentar al apagar y encender la cámara.
        if (cancelled || timedOut) {
          lease.release()
          return
        }
        window.clearTimeout(timer)
        leaseRef.current = lease
        setStatus('ready')
      },
      () => {
        window.clearTimeout(timer)
        giveUp()
      },
    )

    return () => {
      cancelled = true
      window.clearTimeout(timer)
      timer = undefined
      leaseRef.current?.release()
      leaseRef.current = null
      setReadyPose(null)
      setFaces(0)
      setGuidance(NO_FACE_VIEW)
      setDebugValues(null)
    }
  }, [live])

  // Al cambiar de pose, un "listo" de la anterior no vale.
  useEffect(() => {
    setReadyPose(null)
  }, [pose])

  // Bucle de detección.
  useEffect(() => {
    if (!live || status !== 'ready') return
    const lease = leaseRef.current
    if (!lease) return
    let frame = 0
    let last = -Infinity
    let lastSeen = -Infinity
    let nullSince: number | null = null
    let stopped = false

    const tick = (now: number) => {
      if (stopped) return
      frame = window.requestAnimationFrame(tick)
      if (document.hidden) {
        nullSince = null
        return
      }
      if (now - last < MIN_INTERVAL_MS) return
      const video = videoRef.current
      if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return
      last = now

      let detected: FaceLandmarks | null
      try {
        detected = lease.detect(video, now)
      } catch {
        stopped = true
        window.cancelAnimationFrame(frame)
        setReadyPose(null)
        setStatus('unavailable')
        return
      }
      if (detected === null) {
        // El modelo se está recreando. Si no vuelve en un tiempo razonable, la guía se rinde (la captura sigue manual).
        nullSince ??= now
        if (now - nullSince > GUIDE_STALL_MS) {
          stopped = true
          window.cancelAnimationFrame(frame)
          setReadyPose(null)
          setStatus('unavailable')
        }
        return
      }
      nullSince = null

      const count = detected.length
      const face = primaryFace(detected)
      const points = face ? extractPosePoints(face, video.videoWidth, video.videoHeight) : null
      const tracker = trackerRef.current as StabilityTracker
      const target = poseRef.current

      let view: GuideView
      let eligible = false
      let measured: HeadPose | null = null
      let scale: number | null = null
      if (points) {
        lastSeen = now
        measured = poseFromLandmarks(points)
        scale = sentImageScalePx(faceScalePx(points), video.videoWidth, video.videoHeight)
        const raw = poseGuidance(target, measured.yaw, measured.pitch)
        view = { status: raw.status, progress: roundStep(raw.progress), direction: raw.direction }
        eligible = raw.status === 'in_target' && count === 1 && scale >= AUTO_CAPTURE_MIN_SCALE_PX
      } else {
        view = NO_FACE_VIEW
      }

      const shouldFire = tracker.update({ now, pose: target, eligible })
      const nextReady = shouldFire ? target : null
      setReadyPose((current) => (current === nextReady ? current : nextReady))
      setFaces((current) => (current === count ? current : count))
      // Sin cara por poco tiempo se conserva la guía anterior: un cuadro perdido no debe parpadear el texto.
      if (view.status !== 'no_face' || now - lastSeen >= NO_FACE_GRACE_MS) setGuidance((current) => (sameView(current, view) ? current : view))
      if (debugRef.current) {
        setDebugValues({ yaw: measured ? Math.round(measured.yaw * 1000) / 1000 : null, pitch: measured ? Math.round(measured.pitch * 1000) / 1000 : null, scalePx: scale === null ? null : Math.round(scale) })
      }
    }
    frame = window.requestAnimationFrame(tick)
    return () => {
      stopped = true
      window.cancelAnimationFrame(frame)
    }
  }, [live, status, videoRef])

  const consumeAutoCapture = useCallback(() => {
    trackerRef.current?.consume(poseRef.current)
    setReadyPose(null)
  }, [])

  return { status, guidance, faces, readyPose, autoCaptureReady: readyPose !== null, consumeAutoCapture, debug: debug ? debugValues : null }
}
