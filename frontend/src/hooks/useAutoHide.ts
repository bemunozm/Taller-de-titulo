import { useCallback, useEffect, useRef, useState } from 'react'

interface AutoHide {
  visible: boolean
  /** Muestra y reinicia la cuenta regresiva para ocultar. */
  show: () => void
}

/** Un estado "visible" que se apaga solo `delayMs` después del último `show`. */
export function useAutoHide(delayMs: number): AutoHide {
  const [visible, setVisible] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const show = useCallback(() => {
    setVisible(true)
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setVisible(false), delayMs)
  }, [delayMs])

  useEffect(() => () => clearTimeout(timerRef.current), [])

  return { visible, show }
}
