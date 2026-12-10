import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

/**
 * - `closed`: la cámara está apagada.
 * - `starting`: se pidió el permiso y la cámara está arrancando.
 * - `live`: se ve la imagen y se puede tomar la foto.
 * - `denied`: la persona (o el navegador) bloqueó el permiso.
 * - `unavailable`: el equipo no tiene cámara (o el navegador no deja usarla en esta página).
 * - `error`: la cámara existe pero no arrancó (p. ej. otra aplicación la está usando).
 */
export type CameraCaptureStatus = 'closed' | 'starting' | 'live' | 'denied' | 'unavailable' | 'error'

interface UseCameraCaptureOptions {
  /** Recibe la foto tomada, como archivo JPEG. */
  onCapture: (file: File) => void
  facingMode?: 'user' | 'environment'
  fileName?: string
}

export interface CameraCaptureController {
  status: CameraCaptureStatus
  /** `true` en cualquier estado salvo `closed`: es cuando se muestra el diálogo. */
  isOpen: boolean
  videoRef: RefObject<HTMLVideoElement | null>
  /** Enciende la cámara. Pedir el permiso exige un gesto de la persona: llamarlo desde un botón. */
  open: () => void
  /** Apaga la cámara y cierra el diálogo. */
  close: () => void
  /** Toma la foto del cuadro actual, apaga la cámara y la entrega con `onCapture`. */
  capture: () => void
}

const JPEG_QUALITY = 0.95

function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => track.stop())
}

function classifyFailure(error: unknown): CameraCaptureStatus {
  const name = error instanceof DOMException || error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'denied'
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return 'unavailable'
  return 'error'
}

/**
 * Cámara del equipo para sacar una foto. Se encarga de lo delicado: apagar siempre la luz de la cámara
 * (al cerrar, al capturar y al desmontar, incluso si el permiso llega después de cerrar) y distinguir
 * permiso denegado, equipo sin cámara y fallo al arrancar.
 */
export function useCameraCapture({ onCapture, facingMode = 'user', fileName = 'photo.jpg' }: UseCameraCaptureOptions): CameraCaptureController {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  // Cada apertura tiene un número: una respuesta tardía de un intento anterior se descarta y apaga su cámara.
  const attemptRef = useRef(0)
  const onCaptureRef = useRef(onCapture)
  const [status, setStatus] = useState<CameraCaptureStatus>('closed')

  useEffect(() => {
    onCaptureRef.current = onCapture
  }, [onCapture])

  const release = useCallback(() => {
    attemptRef.current += 1
    stopStream(streamRef.current)
    streamRef.current = null
  }, [])

  const close = useCallback(() => {
    release()
    setStatus('closed')
  }, [release])

  const open = useCallback(() => {
    release()
    const attempt = attemptRef.current
    setStatus('starting')

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setStatus('unavailable')
      return
    }

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode, width: 640, height: 480 } })
      .then((stream) => {
        if (attempt !== attemptRef.current) {
          stopStream(stream)
          return
        }
        streamRef.current = stream
        setStatus('live')
      })
      .catch((error: unknown) => {
        if (attempt === attemptRef.current) setStatus(classifyFailure(error))
      })
  }, [facingMode, release])

  // El video existe una vez que el estado pasó a `live`: ahí se le conecta la imagen.
  useEffect(() => {
    if (status !== 'live') return
    const video = videoRef.current
    const stream = streamRef.current
    if (!video || !stream) return
    video.srcObject = stream
    void Promise.resolve(video.play()).catch(() => {
      // El navegador puede rechazar play() si el equipo se quedó sin la cámara a mitad de camino.
      release()
      setStatus('error')
    })
  }, [status, release])

  // Al desmontar (cambio de pantalla, recarga de la ruta) la cámara nunca queda encendida.
  useEffect(() => release, [release])

  const capture = useCallback(() => {
    const video = videoRef.current
    if (!video || video.videoWidth === 0) return
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const context = canvas.getContext('2d')
    if (!context) return
    context.drawImage(video, 0, 0)
    canvas.toBlob(
      (blob) => {
        if (!blob) return
        onCaptureRef.current(new File([blob], fileName, { type: 'image/jpeg' }))
        release()
        setStatus('closed')
      },
      'image/jpeg',
      JPEG_QUALITY,
    )
  }, [fileName, release])

  return { status, isOpen: status !== 'closed', videoRef, open, close, capture }
}
