import { useCallback, useEffect, useRef, useState } from 'react'
import type { KioskQrRedeemResult } from '@/api/ConciergeAPI'
import { VisitorAccessGoneError, VisitorRequestError, VisitorSessionClient, type VisitorFailureKind } from '@/services/visitorSessionClient'

export type VisitorAccessState =
  | { status: 'opening' }
  | { status: 'ready'; condominiumName: string }
  /** El afiche ya no sirve (404): sin reintento. */
  | { status: 'gone' }
  /** No se pudo abrir la sesión por red o servicio: reintento manual. */
  | { status: 'failed'; failure: VisitorFailureKind }

interface UseVisitorAccessResult {
  state: VisitorAccessState
  /** Reintento manual tras `failed`. */
  retry: () => void
  /** Canjea un código; pasa a `gone` si el afiche perdió vigencia mientras tanto. */
  redeem: (code: string) => Promise<KioskQrRedeemResult>
  /** La sesión del visitante, para lo que no es el canje (la llamada a una casa). */
  client: VisitorSessionClient
  /** El afiche perdió vigencia mientras se hacía otra cosa (una llamada). */
  markGone: () => void
}

/**
 * Sesión del visitante para la página `/acceso/:accessToken`: abre la sesión al cargar (para mostrar el
 * condominio y detectar un afiche vencido antes de que escriba nada) y expone el canje. El token de sesión
 * vive solo dentro del cliente, en memoria. Cada token de acceso nuevo pide un cliente nuevo (`key` en la vista).
 */
export function useVisitorAccess(accessToken: string, client?: VisitorSessionClient): UseVisitorAccessResult {
  const [ownClient] = useState(() => new VisitorSessionClient(accessToken))
  const activeClient = client ?? ownClient
  const [state, setState] = useState<VisitorAccessState>({ status: 'opening' })
  const mountedRef = useRef(true)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    let current = true
    // StrictMode ejecuta el efecto dos veces: el cliente comparte la apertura en curso, no abre dos sesiones.
    activeClient.ensureSession().then(
      (session) => {
        if (current) setState({ status: 'ready', condominiumName: session.condominium.name })
      },
      (error: unknown) => {
        if (!current) return
        if (error instanceof VisitorAccessGoneError) setState({ status: 'gone' })
        else setState({ status: 'failed', failure: failureOf(error) })
      },
    )
    return () => {
      current = false
    }
  }, [activeClient, attempt])

  const retry = useCallback(() => {
    setState({ status: 'opening' })
    setAttempt((value) => value + 1)
  }, [])

  const redeem = useCallback(
    async (code: string) => {
      try {
        return await activeClient.redeem(code)
      } catch (error) {
        if (error instanceof VisitorAccessGoneError && mountedRef.current) setState({ status: 'gone' })
        throw error
      }
    },
    [activeClient],
  )

  const markGone = useCallback(() => {
    if (mountedRef.current) setState({ status: 'gone' })
  }, [])

  return { state, retry, redeem, client: activeClient, markGone }
}

function failureOf(error: unknown): VisitorFailureKind {
  return error instanceof VisitorRequestError ? error.kind : 'unexpected'
}
