import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react'
import type { VisitorCallFlowProps } from '@/components/virtual-kiosk/call/VisitorCallFlow'

export type VisitorCallFlowModule =
  | { status: 'idle' | 'loading' | 'failed' }
  | { status: 'ready'; Flow: ComponentType<VisitorCallFlowProps> }

interface UseVisitorCallFlowResult {
  module: VisitorCallFlowModule
  /** Reintento manual tras `failed` (sin red al bajar el módulo). */
  retry: () => void
}

/**
 * Descarga "Llamar a una casa" (voz WebRTC, socket y sus pantallas) recién cuando el visitante lo elige: quien
 * solo trae un código no baja nada de esto con sus datos móviles. Si la descarga falla, se puede reintentar.
 */
export function useVisitorCallFlow(wanted: boolean): UseVisitorCallFlowResult {
  const [module, setModule] = useState<VisitorCallFlowModule>({ status: 'idle' })
  const [attempt, setAttempt] = useState(0)
  const readyRef = useRef(false)

  useEffect(() => {
    if (!wanted || readyRef.current) return undefined
    let current = true
    setModule({ status: 'loading' })
    import('@/components/virtual-kiosk/call/VisitorCallFlow').then(
      ({ VisitorCallFlow }) => {
        // Aunque el visitante haya vuelto al inicio mientras bajaba: la próxima vez ya está listo.
        readyRef.current = true
        setModule({ status: 'ready', Flow: VisitorCallFlow })
      },
      () => {
        if (current) setModule({ status: 'failed' })
      },
    )
    return () => {
      current = false
    }
  }, [wanted, attempt])

  const retry = useCallback(() => setAttempt((value) => value + 1), [])

  return { module, retry }
}
