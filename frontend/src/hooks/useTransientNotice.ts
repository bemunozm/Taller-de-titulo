import { useCallback, useEffect, useRef, useState } from 'react'

export interface TransientNotice {
  id: number
  text: string
  actionLabel?: string
  onAction?: () => void
}

/** Mensaje que se va solo (por defecto en 6 s), con una acción opcional como "Deshacer". */
export function useTransientNotice(durationMs = 6000) {
  const [notice, setNotice] = useState<TransientNotice | null>(null)
  const timer = useRef<number | null>(null)
  const counter = useRef(0)

  const clear = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
    setNotice(null)
  }, [])

  const show = useCallback(
    (next: Omit<TransientNotice, 'id'>) => {
      if (timer.current !== null) window.clearTimeout(timer.current)
      counter.current += 1
      setNotice({ ...next, id: counter.current })
      timer.current = window.setTimeout(() => {
        timer.current = null
        setNotice(null)
      }, durationMs)
    },
    [durationMs],
  )

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    [],
  )

  return { notice, show, clear }
}
