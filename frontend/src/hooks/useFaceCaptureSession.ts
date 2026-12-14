import { useQueryClient } from '@tanstack/react-query'
import { isCancel } from 'axios'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { uploadFaceEnrollment } from '@/api/BiometricsAPI'
import { classifyCameraFailure, isCameraBusyError } from '@/helpers/cameraFailure'
import { encodeFrameAsJpeg } from '@/helpers/faceFrame'
import { BIOMETRIC_STATE_KEY } from '@/hooks/useBiometrics'
import { BIOMETRIC_POSES } from '@/types/biometrics'
import type { BiometricPose, EnrollmentErrorCode, EnrollmentUploadResult, FaceRejectionReason } from '@/types/biometrics'

/**
 * - `idle`: la cámara está apagada (aún no se pidió, se apagó con `stop()` o la pestaña quedó oculta).
 * - `starting`: se pidió el permiso y la cámara está arrancando.
 * - `live`: hay imagen; se puede capturar.
 * - `denied`: la persona (o el navegador) bloqueó el permiso.
 * - `unavailable`: el equipo no tiene cámara, o el navegador no deja usarla en esta página.
 * - `busy`: la cámara existe pero otra aplicación la tiene tomada.
 * - `error`: la cámara existe pero no arrancó, o se perdió a mitad de camino.
 */
export type FaceCameraStatus = 'idle' | 'starting' | 'live' | 'denied' | 'unavailable' | 'busy' | 'error'

/** Estado de cada pose en la sesión. `rejected` trae el motivo para decirle a la persona qué corregir. */
export type PoseCaptureState =
  | { status: 'pending' }
  | { status: 'sending' }
  | { status: 'accepted' }
  | { status: 'rejected'; reason: FaceRejectionReason; detectedPose: BiometricPose | null; yaw: number | null; pitch: number | null }

interface UseFaceCaptureSessionOptions {
  /** Poses que el servidor ya tiene (p. ej. `faceProgress(state).done`): arrancan como `accepted`. */
  accepted?: readonly BiometricPose[]
  /** Pose con la que empieza la sesión (por defecto, `front`). */
  initialPose?: BiometricPose
}

export interface FaceCaptureSession {
  cameraStatus: FaceCameraStatus
  /** Para el `<video playsInline muted autoPlay>` del componente. Debe estar en pantalla cuando `cameraStatus` pasa a `live`. */
  videoRef: RefObject<HTMLVideoElement | null>
  /** Tamaño real del video (para respetar su proporción); `null` hasta que la cámara entrega el primer cuadro. */
  videoSize: { width: number; height: number } | null
  /** Siempre `true`: la vista previa se pinta como espejo (CSS `scaleX(-1)`); lo que se envía NO está volteado. */
  mirrored: true
  /** Enciende la cámara. Llamarlo directo desde un toque: el permiso exige un gesto de la persona. */
  start: () => void
  /** Apaga las pistas de la cámara. */
  stop: () => void
  currentPose: BiometricPose
  selectPose: (pose: BiometricPose) => void
  poseStates: Readonly<Record<BiometricPose, PoseCaptureState>>
  /** Hay un envío en curso (solo uno a la vez). */
  sending: boolean
  /**
   * Por qué falló el último intento (no es un rechazo de la foto: ese va en `poseStates`). `null` si no falló.
   * Con `busy` o `in_progress` la pose queda pendiente (no rechazada) y se puede reintentar; el reintento lo decide la pantalla.
   */
  error: EnrollmentErrorCode | null
  /** Segundos que el servidor sugiere esperar antes de reintentar (`busy`/`in_progress`); `null` si no los informó o no hubo error. */
  retryAfterSeconds: number | null
  /**
   * Toma el cuadro actual, lo envía y devuelve el resultado. `null` si no se hizo nada: la cámara no está lista,
   * ya hay un envío en curso, o la sesión se reinició/cerró mientras tanto. Una pose distinta de `front` sin la de
   * frente aceptada no se envía: devuelve un error `front_required` sin llamar a la red.
   * `clientPose` es el último yaw/pitch suavizado del teléfono (se envía para calibrar); sin él no se manda nada.
   */
  capture: (pose?: BiometricPose, clientPose?: { yaw: number; pitch: number } | null) => Promise<EnrollmentUploadResult | null>
  /** Descarta el envío en curso y deja todas las poses como las tiene el servidor. La cámara sigue encendida. */
  reset: () => void
}

const CONSTRAINTS: MediaStreamConstraints = { video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } }

function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => track.stop())
}

/**
 * Sesión de captura del rostro, sin interfaz ni textos. Mantiene la cámara encendida entre poses, manda cada toma
 * (JPEG sin espejar, lado mayor de hasta 1280 px, menos de 2 MB) y no guarda el archivo después del envío. Apaga
 * la cámara al llamar `stop()`, al desmontar y cuando la pestaña queda oculta.
 */
export function useFaceCaptureSession({ accepted = [], initialPose = 'front' }: UseFaceCaptureSessionOptions = {}): FaceCaptureSession {
  const queryClient = useQueryClient()
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  // Cada arranque de cámara y cada envío tienen un número: una respuesta tardía de uno anterior se descarta.
  const cameraAttemptRef = useRef(0)
  const uploadAttemptRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const sendingRef = useRef(false)

  const [cameraStatus, setCameraStatus] = useState<FaceCameraStatus>('idle')
  const cameraStatusRef = useRef<FaceCameraStatus>('idle')
  const [videoSize, setVideoSize] = useState<{ width: number; height: number } | null>(null)
  const [currentPose, setCurrentPose] = useState<BiometricPose>(initialPose)
  const currentPoseRef = useRef<BiometricPose>(initialPose)
  const [session, setSession] = useState<Partial<Record<BiometricPose, PoseCaptureState>>>({})
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<EnrollmentErrorCode | null>(null)
  const [retryAfterSeconds, setRetryAfterSeconds] = useState<number | null>(null)
  // La toma de frente cuenta como aceptada si el servidor ya la tiene o si esta sesión la acaba de registrar.
  const frontAcceptedRef = useRef(false)

  const updateCamera = useCallback((next: FaceCameraStatus | ((current: FaceCameraStatus) => FaceCameraStatus)) => {
    const value = typeof next === 'function' ? next(cameraStatusRef.current) : next
    cameraStatusRef.current = value
    setCameraStatus(value)
  }, [])

  const release = useCallback(() => {
    cameraAttemptRef.current += 1
    stopStream(streamRef.current)
    streamRef.current = null
    const video = videoRef.current
    if (video) video.srcObject = null
  }, [])

  const stop = useCallback(() => {
    release()
    setVideoSize(null)
    updateCamera('idle')
  }, [release, updateCamera])

  const start = useCallback(() => {
    release()
    const attempt = cameraAttemptRef.current
    updateCamera('starting')

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      updateCamera('unavailable')
      return
    }

    navigator.mediaDevices
      .getUserMedia(CONSTRAINTS)
      .then((stream) => {
        if (attempt !== cameraAttemptRef.current) {
          stopStream(stream)
          return
        }
        streamRef.current = stream
        updateCamera('live')
      })
      .catch((failure: unknown) => {
        if (attempt !== cameraAttemptRef.current) return
        updateCamera(isCameraBusyError(failure) ? 'busy' : classifyCameraFailure(failure))
      })
  }, [release, updateCamera])

  // El video existe cuando el estado pasó a `live`: ahí se le conecta la imagen y se sigue su tamaño real.
  useEffect(() => {
    if (cameraStatus !== 'live') return
    const video = videoRef.current
    const stream = streamRef.current
    if (!video || !stream) return
    const attempt = cameraAttemptRef.current

    const syncSize = () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) setVideoSize({ width: video.videoWidth, height: video.videoHeight })
    }
    video.srcObject = stream
    video.addEventListener('loadedmetadata', syncSize)
    video.addEventListener('resize', syncSize)
    syncSize()
    void Promise.resolve(video.play()).catch(() => {
      // El navegador puede rechazar play() si el equipo se quedó sin la cámara a mitad de camino.
      if (attempt !== cameraAttemptRef.current) return
      release()
      updateCamera('error')
    })
    return () => {
      video.removeEventListener('loadedmetadata', syncSize)
      video.removeEventListener('resize', syncSize)
    }
  }, [cameraStatus, release, updateCamera])

  // Con la pestaña oculta la cámara no puede quedar encendida.
  useEffect(() => {
    const onVisibility = () => {
      if (!document.hidden) return
      release()
      setVideoSize(null)
      updateCamera((current) => (current === 'live' || current === 'starting' ? 'idle' : current))
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [release, updateCamera])

  // Al desmontar: cámara apagada y envío cancelado (sin tocar el estado de un componente que ya no está).
  useEffect(
    () => () => {
      cameraAttemptRef.current += 1
      stopStream(streamRef.current)
      streamRef.current = null
      uploadAttemptRef.current += 1
      abortRef.current?.abort()
      abortRef.current = null
      sendingRef.current = false
    },
    [],
  )

  const selectPose = useCallback((pose: BiometricPose) => {
    currentPoseRef.current = pose
    setCurrentPose(pose)
  }, [])

  const refreshServerState = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: BIOMETRIC_STATE_KEY })
  }, [queryClient])

  const reset = useCallback(() => {
    uploadAttemptRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    sendingRef.current = false
    setSending(false)
    setSession({})
    setError(null)
    setRetryAfterSeconds(null)
  }, [])

  const capture = useCallback(
    async (pose: BiometricPose = currentPoseRef.current, clientPose?: { yaw: number; pitch: number } | null): Promise<EnrollmentUploadResult | null> => {
      if (sendingRef.current) return null
      if (pose !== 'front' && !frontAcceptedRef.current) {
        setError('front_required')
        setRetryAfterSeconds(null)
        return { kind: 'error', code: 'front_required', status: null, retryAfterSeconds: null }
      }
      const video = videoRef.current
      if (!video || cameraStatusRef.current !== 'live' || video.videoWidth === 0 || video.videoHeight === 0) return null

      sendingRef.current = true
      const attempt = ++uploadAttemptRef.current
      const controller = new AbortController()
      abortRef.current = controller
      const isCurrent = () => attempt === uploadAttemptRef.current
      const mark = (value: PoseCaptureState | null) =>
        setSession((previous) => {
          const next = { ...previous }
          if (value) next[pose] = value
          else delete next[pose]
          return next
        })

      setSending(true)
      setError(null)
      setRetryAfterSeconds(null)
      mark({ status: 'sending' })

      const finish = (state: PoseCaptureState | null, failure: EnrollmentErrorCode | null, retryAfter: number | null = null) => {
        sendingRef.current = false
        abortRef.current = null
        setSending(false)
        mark(state)
        setError(failure)
        setRetryAfterSeconds(retryAfter)
      }

      try {
        const blob = await encodeFrameAsJpeg(video, video.videoWidth, video.videoHeight)
        if (!isCurrent()) return null
        if (!blob) {
          finish(null, 'invalid')
          return { kind: 'error', code: 'invalid', status: null, retryAfterSeconds: null }
        }
        const result = await uploadFaceEnrollment(clientPose ? { file: blob, pose, clientYaw: clientPose.yaw, clientPitch: clientPose.pitch } : { file: blob, pose }, controller.signal)
        // La foto no sale de esta función: ninguna referencia ni estado la conserva tras el envío.
        if (!isCurrent()) {
          // Se descartó la respuesta, pero el servidor pudo haber guardado la pose: se vuelve a leer su estado.
          if (result.kind === 'accepted') refreshServerState()
          return null
        }

        if (result.kind === 'accepted') {
          if (result.state) queryClient.setQueryData(BIOMETRIC_STATE_KEY, result.state)
          else refreshServerState()
          finish({ status: 'accepted' }, null)
        } else if (result.kind === 'rejected') {
          finish({ status: 'rejected', reason: result.reason, detectedPose: result.detectedPose, yaw: result.yaw, pitch: result.pitch }, null)
        } else {
          // Incluye `busy` e `in_progress`: la pose vuelve a pendiente (no a rechazada) con el error reintentable expuesto.
          finish(null, result.code, result.retryAfterSeconds)
        }
        return result
      } catch (failure) {
        if (isCancel(failure) || !isCurrent()) {
          // El envío se canceló al desmontar o reiniciar: el servidor pudo haberlo procesado igual.
          refreshServerState()
          return null
        }
        finish(null, 'network')
        return { kind: 'error', code: 'network', status: null, retryAfterSeconds: null }
      }
    },
    [queryClient, refreshServerState],
  )

  const acceptedKey = accepted.join(',')
  const poseStates = useMemo(() => {
    const server = new Set(acceptedKey === '' ? [] : acceptedKey.split(','))
    const states = {} as Record<BiometricPose, PoseCaptureState>
    for (const pose of BIOMETRIC_POSES) states[pose] = session[pose] ?? (server.has(pose) ? { status: 'accepted' } : { status: 'pending' })
    return states
  }, [session, acceptedKey])
  const frontAccepted = poseStates.front.status === 'accepted'
  useEffect(() => {
    frontAcceptedRef.current = frontAccepted
  }, [frontAccepted])

  return { cameraStatus, videoRef, videoSize, mirrored: true, start, stop, currentPose, selectPose, poseStates, sending, error, retryAfterSeconds, capture, reset }
}
