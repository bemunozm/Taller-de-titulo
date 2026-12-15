import { useCallback, useEffect, useRef, useState } from 'react'
import { ConciergeAPI } from '@/api/ConciergeAPI'
import { isRateLimitError } from '@/helpers/httpErrors'
import { outcomeFromRedeemResult, type KioskQrOutcome } from '@/helpers/kioskQr'
import { normalizeShortCode, SHORT_CODE_LENGTH } from '@/helpers/shortCode'
import { KIOSK_QR_RESULT_MS } from '@/hooks/kiosk/useKioskQrRedeem'
import { usePauseCountdown } from '@/hooks/kiosk/usePauseCountdown'

/** Sin tocar el teclado en este tiempo, vuelve al inicio. */
export const KIOSK_TYPED_IDLE_MS = 45_000

const SECOND_MS = 1_000

export type KioskTypedPhase = 'typing' | 'redeeming' | 'result'

interface UseKioskTypedCodeOptions {
  /** Volver al inicio: por inactividad, por el fin del resultado o si la persona cancela. */
  onExit: () => void
}

interface UseKioskTypedCodeResult {
  phase: KioskTypedPhase
  /** Lo escrito hasta ahora (hasta 8 caracteres del alfabeto). */
  code: string
  /** El último código enviado no existe: se queda en pantalla para corregirlo. */
  notFound: boolean
  /** Segundos que faltan para poder escribir de nuevo; `0` si el teclado está activo. */
  pausedSeconds: number
  /** Desenlace de pantalla completa (permitido, vencido, error...). */
  outcome: KioskQrOutcome | null
  press: (key: string) => void
  erase: () => void
  submit: () => void
}

/**
 * Entrada del código corto en el kiosko ("No puedo mostrar mi código"): el
 * visitante escribe los 8 caracteres en un teclado propio y los canjea
 * (`ConciergeAPI.redeemVisitQr(code, 'typed')`).
 *
 * - Un código que no existe se corrige en la misma pantalla.
 * - `too_many_attempts` pausa SOLO el teclado (cuenta regresiva): el kiosko, la
 *   cámara y la llamada siguen disponibles.
 * - Sin tocar el teclado en 45 s vuelve al inicio (no mientras dura la pausa: ahí manda la cuenta
 *   regresiva); un resultado se muestra 6 s.
 * - El código es una credencial: no se guarda ni se registra.
 */
export function useKioskTypedCode({ onExit }: UseKioskTypedCodeOptions): UseKioskTypedCodeResult {
  const [code, setCode] = useState('')
  const [phase, setPhase] = useState<KioskTypedPhase>('typing')
  const [outcome, setOutcome] = useState<KioskQrOutcome | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [pauseEndsAt, setPauseEndsAt] = useState<number | null>(null)
  const [idleTick, setIdleTick] = useState(0)

  const onExitRef = useRef(onExit)
  const disposedRef = useRef(false)
  const busyRef = useRef(false)

  useEffect(() => {
    onExitRef.current = onExit
  })

  useEffect(() => {
    disposedRef.current = false
    return () => {
      disposedRef.current = true
    }
  }, [])

  // Inactividad: cada toque reinicia el plazo (`idleTick`); no corre mientras se canjea, se muestra un resultado
  // ni dura la pausa (la persona espera la cuenta regresiva; al terminar el plazo parte de cero).
  useEffect(() => {
    if (phase !== 'typing' || pauseEndsAt !== null) return undefined
    const timer = setTimeout(() => onExitRef.current(), KIOSK_TYPED_IDLE_MS)
    return () => clearTimeout(timer)
  }, [phase, idleTick, pauseEndsAt])

  // Resultado de pantalla completa: se muestra 6 s y vuelve al inicio.
  useEffect(() => {
    if (phase !== 'result') return undefined
    const timer = setTimeout(() => onExitRef.current(), KIOSK_QR_RESULT_MS)
    return () => clearTimeout(timer)
  }, [phase])

  // Cuenta regresiva de la pausa del teclado.
  const pausedSeconds = usePauseCountdown(pauseEndsAt, () => setPauseEndsAt(null))

  const isPaused = pauseEndsAt !== null

  const press = useCallback(
    (key: string) => {
      if (phase !== 'typing' || isPaused) return
      const char = normalizeShortCode(key)
      if (char.length !== 1) return
      setIdleTick((tick) => tick + 1)
      setNotFound(false)
      setCode((previous) => (previous.length >= SHORT_CODE_LENGTH ? previous : previous + char))
    },
    [phase, isPaused],
  )

  const erase = useCallback(() => {
    if (phase !== 'typing' || isPaused) return
    setIdleTick((tick) => tick + 1)
    setNotFound(false)
    setCode((previous) => previous.slice(0, -1))
  }, [phase, isPaused])

  const submit = useCallback(() => {
    if (phase !== 'typing' || isPaused || busyRef.current || code.length !== SHORT_CODE_LENGTH) return
    busyRef.current = true
    setPhase('redeeming')

    const finish = (result: KioskQrOutcome) => {
      busyRef.current = false
      if (disposedRef.current) return
      if (result.kind === 'denied' && result.reason === 'invalid') {
        // No dice si se parece a uno real: solo que no existe.
        setNotFound(true)
        setPhase('typing')
        return
      }
      if (result.kind === 'too-many-attempts') {
        setPauseEndsAt(Date.now() + result.retryAfterSeconds * SECOND_MS)
        setPhase('typing')
        return
      }
      setOutcome(result)
      setPhase('result')
    }

    void ConciergeAPI.redeemVisitQr(code, 'typed').then(
      (result) => finish(outcomeFromRedeemResult(result)),
      (error: unknown) => finish(isRateLimitError(error) ? { kind: 'rate-limited' } : { kind: 'error' }),
    )
  }, [phase, isPaused, code])

  return { phase, code, notFound, pausedSeconds, outcome, press, erase, submit }
}
