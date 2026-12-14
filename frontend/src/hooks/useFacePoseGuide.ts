import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import {
  AUTO_CAPTURE_HOLD_MS,
  AUTO_CAPTURE_MIN_SCALE_PX,
  createPoseSmoother,
  STILLNESS_MAX_DELTA,
  createStabilityTracker,
  createStillnessTracker,
  createZoneHysteresis,
  extractPosePoints,
  faceScalePx,
  poseFromLandmarks,
  sentImageScalePx,
  type GuideDirection,
  type GuidanceStatus,
  type HeadPose,
  type PoseSmoother,
  type StabilityTracker,
  type StillnessTracker,
  type ZoneHysteresis,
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
  /** Último valor medido sin suavizar. */
  rawYaw: number | null
  rawPitch: number | null
  /** Valor suavizado (el que decide la zona y la guía; lo que se envía para calibrar es el crudo). */
  yaw: number | null
  pitch: number | null
  scalePx: number | null
  /** Dentro de la zona con histéresis (entrar con la zona normal, salir con la ampliada). */
  inZone: boolean
  /** Variación del yaw/pitch crudos en la ventana de quietud (máx - mín); `null` sin cuadros. */
  stillDeltaYaw: number | null
  stillDeltaPitch: number | null
  /** Límite de variación por eje para considerar la cabeza quieta. */
  stillMaxDelta: number
  /** La cabeza está quieta (ventana completa y variación dentro del límite en ambos ejes). */
  still: boolean
  /** Lo que falta de tiempo dentro de la zona para disparar (ms); `null` si no se está contando. */
  holdRemainingMs: number | null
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
  /**
   * Yaw/pitch CRUDO (sin suavizar) del último cuadro válido del teléfono, el más cercano al cuadro que se envía, para
   * mandarlo al servidor y calibrar; `null` si no hay cara o la guía no está lista.
   * Estable entre renders: se puede llamar en cualquier momento (p. ej. al tomar la foto).
   */
  getClientPose: () => HeadPose | null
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

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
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
  const smootherRef = useRef<PoseSmoother | null>(null)
  if (!smootherRef.current) smootherRef.current = createPoseSmoother()
  const stillnessRef = useRef<StillnessTracker | null>(null)
  if (!stillnessRef.current) stillnessRef.current = createStillnessTracker()
  const hysteresisRef = useRef<ZoneHysteresis | null>(null)
  if (!hysteresisRef.current) hysteresisRef.current = createZoneHysteresis()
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
    smootherRef.current?.reset()
    stillnessRef.current?.reset()
    hysteresisRef.current?.reset()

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
      smootherRef.current?.reset()
      stillnessRef.current?.reset()
      hysteresisRef.current?.reset()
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
    const smoother = smootherRef.current as PoseSmoother
    const hysteresis = hysteresisRef.current as ZoneHysteresis
    const stillness = stillnessRef.current as StillnessTracker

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
        smoother.reset()
        stillness.reset()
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
          smoother.reset()
          stillness.reset()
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
      let inZone = false
      let measured: HeadPose | null = null
      let smoothed: HeadPose | null = null
      let scale: number | null = null
      if (points) {
        lastSeen = now
        measured = poseFromLandmarks(points)
        smoothed = smoother.push(measured)
        stillness.push(measured)
        scale = sentImageScalePx(faceScalePx(points), video.videoWidth, video.videoHeight)
        const current = hysteresis.evaluate(target, smoothed.yaw, smoothed.pitch)
        view = { status: current.status, progress: roundStep(current.progress), direction: current.direction }
        inZone = current.status === 'in_target'
        eligible = inZone && count === 1 && scale >= AUTO_CAPTURE_MIN_SCALE_PX
      } else {
        // Sin cara: el suavizado y la histéresis empiezan de cero con la próxima.
        smoother.reset()
        stillness.reset()
        hysteresis.reset()
        view = NO_FACE_VIEW
      }

      // La quietud solo posterga el disparo: la cuenta de 500 ms en la zona sigue corriendo y no se reinicia.
      const still = stillness.isStill()
      const shouldFire = tracker.update({ now, pose: target, eligible }) && still
      const nextReady = shouldFire ? target : null
      setReadyPose((current) => (current === nextReady ? current : nextReady))
      setFaces((current) => (current === count ? current : count))
      // Sin cara por poco tiempo se conserva la guía anterior: un cuadro perdido no debe parpadear el texto.
      if (view.status !== 'no_face' || now - lastSeen >= NO_FACE_GRACE_MS) setGuidance((current) => (sameView(current, view) ? current : view))
      if (debugRef.current) {
        const spread = stillness.delta()
        setDebugValues({
          rawYaw: measured ? round3(measured.yaw) : null,
          rawPitch: measured ? round3(measured.pitch) : null,
          yaw: smoothed ? round3(smoothed.yaw) : null,
          pitch: smoothed ? round3(smoothed.pitch) : null,
          scalePx: scale === null ? null : Math.round(scale),
          inZone,
          stillDeltaYaw: spread ? round3(spread.yaw) : null,
          stillDeltaPitch: spread ? round3(spread.pitch) : null,
          stillMaxDelta: STILLNESS_MAX_DELTA,
          still,
          holdRemainingMs: eligible ? Math.max(0, Math.round(AUTO_CAPTURE_HOLD_MS - tracker.heldMs())) : null,
        })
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

  const getClientPose = useCallback((): HeadPose | null => {
    return stillnessRef.current?.last() ?? null
  }, [])

  return { status, guidance, faces, readyPose, autoCaptureReady: readyPose !== null, consumeAutoCapture, getClientPose, debug: debug ? debugValues : null }
}
