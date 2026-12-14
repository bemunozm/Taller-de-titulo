import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useFeedbackAvailability } from '@/hooks/useFeedback'
import { FeedbackPanel } from './FeedbackPanel'
import { FeedbackPanelContext } from './feedbackPanelContext'

/** Tras cerrar, el panel termina su transición y el diálogo restaura el foco por su cuenta: se espera a que acabe. */
const FOCUS_RETURN_DELAYS_MS: readonly number[] = [0, 400]

/** Monta el panel de comentarios una sola vez para toda la app autenticada. */
export function FeedbackProvider({ children }: { children: ReactNode }) {
  const available = useFeedbackAvailability()
  const [open, setOpen] = useState(false)
  const returnFocusRef = useRef<HTMLElement | null>(null)

  const openPanel = useCallback((returnFocusTo?: HTMLElement | null) => {
    const active = document.activeElement
    const explicit = returnFocusTo instanceof HTMLElement ? returnFocusTo : null
    returnFocusRef.current = explicit ?? (active instanceof HTMLElement && active !== document.body ? active : null)
    setOpen(true)
  }, [])
  const closePanel = useCallback(() => setOpen(false), [])
  const value = useMemo(() => ({ available, open: openPanel }), [available, openPanel])

  const wasOpen = useRef(false)
  useEffect(() => {
    const justClosed = wasOpen.current && !open
    wasOpen.current = open
    if (!justClosed) return
    const target = returnFocusRef.current
    returnFocusRef.current = null
    if (!target) return
    const timers = FOCUS_RETURN_DELAYS_MS.map((delay) =>
      window.setTimeout(() => {
        if (target.isConnected) target.focus({ preventScroll: true })
      }, delay),
    )
    return () => timers.forEach((timer) => window.clearTimeout(timer))
  }, [open])

  return (
    <FeedbackPanelContext.Provider value={value}>
      {children}
      {available ? <FeedbackPanel open={open} onClose={closePanel} /> : null}
    </FeedbackPanelContext.Provider>
  )
}
