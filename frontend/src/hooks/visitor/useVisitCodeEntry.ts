import { useCallback, useEffect, useRef, useState } from 'react'
import type { KioskQrAccess, KioskQrDenialReason, KioskQrRedeemResult } from '@/api/ConciergeAPI'
import { isCompleteCode } from '@/helpers/visitorCode'
import { usePauseCountdown } from '@/hooks/kiosk/usePauseCountdown'
import { VisitorAccessGoneError, VisitorRequestError, type VisitorFailureKind } from '@/services/visitorSessionClient'

export type VisitorResult =
  | { kind: 'granted'; access: KioskQrAccess; doorOpened: boolean }
  | { kind: 'denied'; reason: Exclude<KioskQrDenialReason, 'invalid'> }

export type VisitorPhase = 'typing' | 'redeeming' | 'result'

/** Lo que el campo muestra bajo el código: el servidor lo rechazó, o la llamada no llegó. */
export type VisitorCodeProblem = { kind: 'invalid' } | { kind: 'failed'; failure: VisitorFailureKind }

interface UseVisitCodeEntryResult {
  phase: VisitorPhase
  code: string
  problem: VisitorCodeProblem | null
  /** Segundos que faltan para poder escribir de nuevo; `0` si no hay pausa. */
  pausedSeconds: number
  result: VisitorResult | null
  setCode: (code: string) => void
  submit: () => void
  /** Vuelve al inicio: borra el código, el problema y el resultado (la pausa del servidor sigue corriendo). */
  reset: () => void
}

const SECOND_MS = 1_000

/**
 * Ingreso del código de visita en el celular del visitante.
 * - `invalid` se queda en el campo para corregirlo (el servidor no dice más).
 * - `too_many_attempts` pausa el envío con cuenta regresiva y deja el código escrito.
 * - Red, 429 o 5xx dejan el código y piden un reintento manual: nunca se reintenta solo.
 * - El código es una credencial: solo vive en el estado del componente y se borra al volver al inicio.
 */
export function useVisitCodeEntry(
  redeem: (code: string) => Promise<KioskQrRedeemResult>,
  onGone?: () => void,
  /** Un resultado de pantalla completa (permitido o denegado) acaba de llegar. */
  onResult?: () => void,
): UseVisitCodeEntryResult {
  const [code, setCodeState] = useState('')
  const [phase, setPhase] = useState<VisitorPhase>('typing')
  const [problem, setProblem] = useState<VisitorCodeProblem | null>(null)
  const [result, setResult] = useState<VisitorResult | null>(null)
  const [pauseEndsAt, setPauseEndsAt] = useState<number | null>(null)

  const busyRef = useRef(false)
  const mountedRef = useRef(true)
  const onGoneRef = useRef(onGone)
  const onResultRef = useRef(onResult)

  useEffect(() => {
    onGoneRef.current = onGone
    onResultRef.current = onResult
  })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const pausedSeconds = usePauseCountdown(pauseEndsAt, () => setPauseEndsAt(null))
  const isPaused = pauseEndsAt !== null

  const setCode = useCallback((next: string) => {
    setProblem(null)
    setCodeState(next)
  }, [])

  const submit = useCallback(() => {
    if (phase !== 'typing' || isPaused || busyRef.current || !isCompleteCode(code)) return
    busyRef.current = true
    setProblem(null)
    setPhase('redeeming')

    const settle = (apply: () => void) => {
      busyRef.current = false
      if (mountedRef.current) apply()
    }

    redeem(code).then(
      (response) =>
        settle(() => {
          if (response.status === 'granted') {
            setCodeState('')
            setResult({ kind: 'granted', access: response.access, doorOpened: response.doorOpened })
            setPhase('result')
            onResultRef.current?.()
            return
          }
          if (response.reason === 'too_many_attempts') {
            setPauseEndsAt(Date.now() + response.retryAfterSeconds * SECOND_MS)
            setPhase('typing')
            return
          }
          if (response.reason === 'invalid') {
            setProblem({ kind: 'invalid' })
            setPhase('typing')
            return
          }
          setCodeState('')
          setResult({ kind: 'denied', reason: response.reason })
          setPhase('result')
          onResultRef.current?.()
        }),
      (error: unknown) =>
        settle(() => {
          setPhase('typing')
          if (error instanceof VisitorAccessGoneError) {
            setCodeState('')
            onGoneRef.current?.()
            return
          }
          setProblem({ kind: 'failed', failure: error instanceof VisitorRequestError ? error.kind : 'unexpected' })
        }),
    )
  }, [phase, isPaused, code, redeem])

  const reset = useCallback(() => {
    setCodeState('')
    setProblem(null)
    setResult(null)
    setPhase('typing')
  }, [])

  return { phase, code, problem, pausedSeconds, result, setCode, submit, reset }
}
