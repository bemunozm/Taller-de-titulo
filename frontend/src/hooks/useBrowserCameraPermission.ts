import { useCallback, useEffect, useState } from 'react'
import { useCameraCapture } from '@/hooks/useCameraCapture'

/**
 * - `prompt`: todavía no se pidió; el botón "Permitir cámara" la pide.
 * - `asking`: el navegador está mostrando su diálogo.
 * - `granted` / `denied`: la persona ya eligió.
 * - `unavailable`: el equipo no tiene cámara (o el navegador no la deja usar en esta página).
 * - `error`: la cámara existe pero no arrancó (p. ej. otra aplicación la está usando).
 */
export type BrowserCameraPermissionState = 'prompt' | 'asking' | 'granted' | 'denied' | 'unavailable' | 'error'

type Outcome = 'granted' | 'denied' | 'unavailable' | 'error'
type Queried = 'granted' | 'denied' | 'prompt'

export interface BrowserCameraPermission {
  state: BrowserCameraPermissionState
  /** Pide el permiso. Llamarlo desde un botón: el navegador lo exige tras un gesto de la persona. */
  request: () => void
}

const NO_OP = () => undefined

function hasCameraApi(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)
}

/**
 * Estado del permiso de la cámara del navegador, sin pedirlo por sí solo. Donde existe,
 * `navigator.permissions.query` muestra el estado actual sin preguntar (y se mantiene al día si la persona lo
 * cambia en los ajustes). Para pedirlo usa la misma cámara del resto de la app (`useCameraCapture`) y la
 * suelta de inmediato: aquí solo importa el permiso, no la imagen.
 */
export function useBrowserCameraPermission(): BrowserCameraPermission {
  const [queried, setQueried] = useState<Queried | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const { status, close, open } = useCameraCapture({ onCapture: NO_OP })

  useEffect(() => {
    let cancelled = false
    let result: PermissionStatus | null = null
    const onChange = () => {
      if (result && !cancelled) setQueried(result.state)
    }
    const permissions = typeof navigator === 'undefined' ? undefined : navigator.permissions
    if (!permissions?.query) return
    Promise.resolve()
      .then(() => permissions.query({ name: 'camera' as PermissionName }))
      .then((found) => {
        if (cancelled) return
        result = found
        setQueried(found.state)
        found.addEventListener('change', onChange)
      })
      .catch(() => {
        // Algunos navegadores no conocen el permiso "camera": se queda en "sin preguntar".
      })
    return () => {
      cancelled = true
      result?.removeEventListener('change', onChange)
    }
  }, [])

  // La cámara arrancó (permiso concedido) o falló: se anota el resultado y se apaga la cámara al instante.
  useEffect(() => {
    if (status === 'live') {
      setOutcome('granted')
      close()
    } else if (status === 'denied' || status === 'unavailable' || status === 'error') {
      setOutcome(status)
      close()
    }
  }, [status, close])

  const request = useCallback(() => {
    setOutcome(null)
    open()
  }, [open])

  let state: BrowserCameraPermissionState
  if (!hasCameraApi() || outcome === 'unavailable') state = 'unavailable'
  else if (status === 'starting' || status === 'live') state = 'asking'
  else if (queried === 'granted' || queried === 'denied') state = queried
  else state = outcome ?? 'prompt'

  return { state, request }
}
