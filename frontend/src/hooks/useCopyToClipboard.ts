import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'react-toastify'

/** Cuánto dura el visto de "copiado". */
export const COPIED_FEEDBACK_MS = 2000

/**
 * Copia un texto al portapapeles y avisa con un visto de dos segundos en el
 * botón que lo pidió (`copiedKey`); si el navegador lo impide, avisa del error.
 */
export function useCopyToClipboard(): { copiedKey: string | null; copy: (key: string, text: string) => Promise<void> } {
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const timer = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    [],
  )

  const copy = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      toast.error('No se pudo copiar. Selecciona el texto y cópialo a mano.')
      return
    }
    setCopiedKey(key)
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopiedKey(null), COPIED_FEEDBACK_MS)
  }, [])

  return { copiedKey, copy }
}
