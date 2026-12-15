import { Html5Qrcode } from 'html5-qrcode'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

/** Fotogramas por segundo que se analizan: suficiente para un QR frente a la cámara sin recalentar el equipo. */
export const QR_CAMERA_FPS = 10

export type QrCameraStatus = 'off' | 'starting' | 'running' | 'error'

/**
 * Por qué no hay cámara: la persona (o el equipo) bloqueó el permiso, el equipo
 * no tiene cámara, o falló al encender (ocupada por otra app, sin HTTPS, etc.).
 */
export type QrCameraErrorKind = 'denied' | 'no-camera' | 'failed'

export type QrCameraFacing = 'rear' | 'front' | 'unknown'

/** Contador de lectores: el id de cada arranque es único en el documento. */
let readerCounter = 0

export function classifyCameraError(error: unknown): QrCameraErrorKind {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error)
  if (/NotAllowed|Permission|denied|SecurityError/i.test(text)) return 'denied'
  if (/NotFound|DevicesNotFound|no cameras?|Requested device not found/i.test(text)) return 'no-camera'
  return 'failed'
}

function readFacing(scanner: Html5Qrcode): QrCameraFacing {
  try {
    const { facingMode } = scanner.getRunningTrackSettings()
    if (facingMode === 'environment') return 'rear'
    if (facingMode === 'user') return 'front'
  } catch {
    // Sin pista activa: no se sabe.
  }
  return 'unknown'
}

function readTorchSupport(scanner: Html5Qrcode): boolean {
  try {
    return scanner.getRunningTrackCameraCapabilities().torchFeature().isSupported()
  } catch {
    return false
  }
}

/**
 * Cámaras que el equipo ofrece, y la que está en uso (por `deviceId` de la pista).
 *
 * Ojo: NO usar `Html5Qrcode.getCameras()`. Esa función abre su propio
 * `getUserMedia({ video: true })` (la cámara por defecto, la frontal en un
 * celular) y lo cierra: en Android eso mata o congela el video de la cámara
 * trasera recién encendida y deja la linterna sin efecto. `enumerateDevices`
 * lista las cámaras sin abrir ninguna.
 */
async function readCameras(scanner: Html5Qrcode): Promise<{ ids: string[]; currentId: string | null }> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    const ids = devices.filter((device) => device.kind === 'videoinput' && device.deviceId !== '').map((device) => device.deviceId)
    const trackId = scanner.getRunningTrackSettings().deviceId
    return { ids, currentId: trackId && ids.includes(trackId) ? trackId : (ids[0] ?? null) }
  } catch {
    return { ids: [], currentId: null }
  }
}

function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden')
  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  return visible
}

interface UseQrCameraOptions {
  /**
   * Contenedor donde `html5-qrcode` dibuja el video. Cada arranque crea su
   * propio hijo con id único: dos arranques seguidos (StrictMode, un reintento,
   * un cambio de cámara) no se pisan al limpiar.
   */
  containerRef: RefObject<HTMLElement | null>
  /** `false` apaga la cámara (p. ej. mientras se pide el permiso). La pestaña oculta también la apaga. */
  active: boolean
  /** Contenido de cada código leído. Es una credencial: quien lo recibe no lo registra. */
  onDecoded: (text: string) => void
}

export interface QrCamera {
  status: QrCameraStatus
  errorKind: QrCameraErrorKind | null
  facing: QrCameraFacing
  /** El equipo tiene más de una cámara. */
  canSwitch: boolean
  torchSupported: boolean
  torchOn: boolean
  switchCamera: () => void
  toggleTorch: () => Promise<void>
  /** Vuelve a intentar encender tras un error. */
  retry: () => void
}

/**
 * Cámara del escáner de portería sobre `html5-qrcode`. Parte sola cuando
 * `active` es verdadero y queda encendida; se libera SIEMPRE al apagarla, al
 * ocultarse la pestaña y al desmontar (también si el desmontaje llega a medio
 * arrancar). La linterna y el cambio de cámara solo se ofrecen si el equipo
 * los tiene.
 */
export function useQrCamera({ containerRef, active, onDecoded }: UseQrCameraOptions): QrCamera {
  const visible = useDocumentVisible()
  const run = active && visible
  const [status, setStatus] = useState<QrCameraStatus>('off')
  const [errorKind, setErrorKind] = useState<QrCameraErrorKind | null>(null)
  const [facing, setFacing] = useState<QrCameraFacing>('unknown')
  const [cameraIds, setCameraIds] = useState<string[]>([])
  const [currentId, setCurrentId] = useState<string | null>(null)
  // Solo se llena cuando la persona cambia de cámara: antes manda `facingMode` (la trasera).
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [torchSupported, setTorchSupported] = useState(false)
  const [torchOn, setTorchOn] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const scannerRef = useRef<Html5Qrcode | null>(null)
  // Cada arranque espera a que termine de apagarse el anterior: dos `getUserMedia` solapados pelean por la cámara.
  const stopChainRef = useRef<Promise<void>>(Promise.resolve())
  const onDecodedRef = useRef(onDecoded)

  useEffect(() => {
    onDecodedRef.current = onDecoded
  })

  useEffect(() => {
    const host = containerRef.current
    if (!run || !host) {
      setStatus('off')
      setFacing('unknown')
      setTorchSupported(false)
      setTorchOn(false)
      return undefined
    }

    const reader = document.createElement('div')
    reader.id = `qr-scanner-reader-${(readerCounter += 1)}`
    host.appendChild(reader)

    let disposed = false
    let released = false
    const scanner = new Html5Qrcode(reader.id, false)
    scannerRef.current = scanner

    const releaseCamera = (startPromise: Promise<unknown>) => {
      if (released) return
      released = true
      const stop = async () => {
        try {
          await scanner.stop()
        } catch {
          // Nunca llegó a arrancar o ya estaba detenida.
        }
        try {
          scanner.clear()
        } catch {
          // Sin nada que limpiar.
        }
        reader.remove()
      }
      // Si el desmontaje llega con la cámara arrancando, se detiene apenas arranca; el siguiente arranque espera a que termine.
      stopChainRef.current = startPromise.then(stop, stop)
    }

    setStatus('starting')
    setErrorKind(null)
    setTorchOn(false)
    setTorchSupported(false)

    const startPromise = stopChainRef.current
      .then(() => {
        // Si este arranque se descartó mientras esperaba, no llega a pedir la cámara.
        if (disposed) return undefined
        return scanner.start(
          selectedId ?? { facingMode: 'environment' },
          { fps: QR_CAMERA_FPS },
          (decodedText) => {
            if (!disposed) onDecodedRef.current(decodedText)
          },
          () => undefined,
        )
      })
      .then(async () => {
        if (disposed) return
        setFacing(readFacing(scanner))
        setTorchSupported(readTorchSupport(scanner))
        setStatus('running')
        const cameras = await readCameras(scanner)
        if (disposed) return
        // Algunos equipos declaran la linterna recién con el video corriendo: se vuelve a mirar.
        if (readTorchSupport(scanner)) setTorchSupported(true)
        setCameraIds((previous) =>
          previous.length === cameras.ids.length && previous.every((id, index) => id === cameras.ids[index])
            ? previous
            : cameras.ids,
        )
        setCurrentId(cameras.currentId)
      })
      .catch((error: unknown) => {
        if (disposed) return
        setErrorKind(classifyCameraError(error))
        setStatus('error')
      })

    return () => {
      disposed = true
      if (scannerRef.current === scanner) scannerRef.current = null
      releaseCamera(startPromise)
    }
  }, [containerRef, run, selectedId, attempt])

  const switchCamera = useCallback(() => {
    if (cameraIds.length < 2) return
    const index = currentId ? cameraIds.indexOf(currentId) : 0
    setSelectedId(cameraIds[(index + 1) % cameraIds.length] ?? null)
  }, [cameraIds, currentId])

  const toggleTorch = useCallback(async () => {
    const scanner = scannerRef.current
    if (!scanner) return
    try {
      const torch = scanner.getRunningTrackCameraCapabilities().torchFeature()
      if (!torch.isSupported()) return
      const next = !torchOn
      await torch.apply(next)
      setTorchOn(next)
    } catch {
      // El equipo la rechazó: se queda como estaba.
    }
  }, [torchOn])

  const retry = useCallback(() => setAttempt((previous) => previous + 1), [])

  return {
    status: run ? status : 'off',
    errorKind: run && status === 'error' ? errorKind : null,
    facing,
    canSwitch: cameraIds.length > 1,
    torchSupported,
    torchOn,
    switchCamera,
    toggleTorch,
    retry,
  }
}
