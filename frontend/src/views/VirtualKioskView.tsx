import { useCallback, useEffect, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { ArrowPathIcon } from '@heroicons/react/24/outline'
import { VisitCodeScreen } from '@/components/virtual-kiosk/VisitCodeScreen'
import { VisitorHome, type VisitorActionId } from '@/components/virtual-kiosk/VisitorHome'
import { VisitorNotice } from '@/components/virtual-kiosk/VisitorNotice'
import { VisitorShell } from '@/components/virtual-kiosk/VisitorShell'
import { VISITOR_PRIMARY_BUTTON, VISITOR_SECONDARY_BUTTON } from '@/components/virtual-kiosk/visitorStyles'
import { ACCESS_GONE_MESSAGE, describeDenied, describeFailure, describeGranted } from '@/helpers/visitorMessages'
import { useVisitCodeEntry } from '@/hooks/visitor/useVisitCodeEntry'
import { useVisitorAccess } from '@/hooks/visitor/useVisitorAccess'
import { useVisitorCallFlow } from '@/hooks/visitor/useVisitorCallFlow'
import { useVisitorDocument } from '@/hooks/visitor/useVisitorDocument'


/**
 * Los pasos de la página viven en el historial del navegador (`location.state`, nunca en la dirección): el botón
 * "atrás" de Android o del navegador vuelve al inicio de la página en vez de salir de ella. El estado solo dice
 * QUÉ pantalla es; el código y el resultado viven en memoria, así que "adelante" no reabre un resultado
 * antiguo ni reenvía un canje. "Llamar a una casa" es un solo paso (`call`): la casa, el aviso de privacidad, la
 * llamada y su resultado viven en memoria dentro de él.
 */
type VisitorStep = 'code' | 'result' | 'call'

function readStep(state: unknown): VisitorStep | null {
  if (typeof state !== 'object' || state === null || !('step' in state)) return null
  return state.step === 'code' || state.step === 'result' || state.step === 'call' ? state.step : null
}

const HOME_STATE = null

interface VisitorAccessPageProps {
  accessToken: string
}

function VisitorAccessPage({ accessToken }: VisitorAccessPageProps) {
  const { state, retry, redeem, client, markGone } = useVisitorAccess(accessToken)
  const location = useLocation()
  const navigate = useNavigate()
  const step = readStep(location.state)
  const { pathname } = location

  const replaceWith = useCallback(
    (next: VisitorStep | null) => navigate(pathname, { replace: true, state: next === null ? HOME_STATE : { step: next } }),
    [navigate, pathname],
  )
  const entry = useVisitCodeEntry(
    redeem,
    () => replaceWith(null),
    () => replaceWith('result'),
  )
  const { reset } = entry

  useVisitorDocument(state.status === 'ready' ? state.condominiumName : null)

  // De vuelta en el inicio (atrás o "Volver"), nada del paso anterior queda en memoria.
  useEffect(() => {
    if (step === null) reset()
  }, [step, reset])

  // "Adelante" hacia un resultado que ya no está en memoria: no se reabre, se limpia la entrada.
  useEffect(() => {
    if (step === 'result' && entry.phase !== 'result') replaceWith(null)
  }, [step, entry.phase, replaceWith])

  const openAction = (action: VisitorActionId) => navigate(pathname, { state: { step: action } })

  // Hay una llamada viva o abriéndose. "Atrás" no la abandona: se vuelve al paso y se pide confirmar que cuelga.
  const [callActive, setCallActive] = useState(false)
  const [backAttempts, setBackAttempts] = useState(0)
  useEffect(() => {
    if (!callActive || step === 'call') return
    navigate(pathname, { state: { step: 'call' } })
    setBackAttempts((value) => value + 1)
  }, [callActive, step, navigate, pathname])

  // La voz, el socket y sus pantallas se descargan recién al entrar a "Llamar a una casa".
  const showCall = state.status === 'ready' && (step === 'call' || callActive)
  const callFlow = useVisitorCallFlow(showCall)
  // Si la página deja de mostrar la llamada (el afiche perdió vigencia), ya no hay nada que retener.
  useEffect(() => {
    if (state.status !== 'ready') setCallActive(false)
  }, [state.status])

  // Los pasos se abren con "push", así que volver es retroceder una entrada; si no hay (entrada directa), se limpia en su lugar.
  const goBack = () => {
    const index = (window.history.state as { idx?: number } | null)?.idx
    if (typeof index === 'number' && index > 0) navigate(-1)
    else replaceWith(null)
  }

  let screen: 'home' | 'code' | 'result' = 'home'
  if (step !== null) {
    if (entry.phase === 'result' && entry.result) screen = 'result'
    else if (step === 'code') screen = 'code'
  }

  if (state.status === 'opening') {
    return (
      <VisitorShell>
        <div role="status" className="flex flex-1 flex-col items-center justify-center gap-4 text-fg-muted">
          <ArrowPathIcon aria-hidden="true" className="size-8 motion-safe:animate-spin" />
          <p className="text-base">Conectando…</p>
        </div>
      </VisitorShell>
    )
  }

  if (state.status === 'gone') {
    return (
      <VisitorShell>
        <VisitorNotice {...ACCESS_GONE_MESSAGE} />
      </VisitorShell>
    )
  }

  if (state.status === 'failed') {
    return (
      <VisitorShell>
        <VisitorNotice tone="warning" title="No pudimos conectar" detail={describeFailure(state.failure)}>
          <button type="button" onClick={retry} className={VISITOR_PRIMARY_BUTTON}>
            Reintentar
          </button>
        </VisitorNotice>
      </VisitorShell>
    )
  }

  if (screen === 'result' && entry.result) {
    const message =
      entry.result.kind === 'granted'
        ? describeGranted(entry.result.access, entry.result.doorOpened)
        : describeDenied(entry.result.reason)
    return (
      <VisitorShell>
        <VisitorNotice {...message}>
          <button type="button" onClick={goBack} className={message.tone === 'success' ? VISITOR_SECONDARY_BUTTON : VISITOR_PRIMARY_BUTTON}>
            Volver al inicio
          </button>
        </VisitorNotice>
      </VisitorShell>
    )
  }

  if (showCall) {
    const flowModule = callFlow.module
    return (
      <VisitorShell>
        {flowModule.status === 'ready' ? (
          <flowModule.Flow client={client} onExit={goBack} onGone={markGone} onActiveChange={setCallActive} backAttempts={backAttempts} />
        ) : flowModule.status === 'failed' ? (
          <VisitorNotice tone="warning" title="No pudimos cargar la llamada" detail="Revisa tu internet e inténtalo de nuevo.">
            <div className="flex flex-col gap-3">
              <button type="button" onClick={callFlow.retry} className={VISITOR_PRIMARY_BUTTON}>
                Reintentar
              </button>
              <button type="button" onClick={goBack} className={VISITOR_SECONDARY_BUTTON}>
                Volver al inicio
              </button>
            </div>
          </VisitorNotice>
        ) : (
          <div role="status" className="flex flex-1 flex-col items-center justify-center gap-4 text-fg-muted">
            <ArrowPathIcon aria-hidden="true" className="size-8 motion-safe:animate-spin" />
            <p className="text-base">Preparando la llamada…</p>
          </div>
        )}
      </VisitorShell>
    )
  }

  return (
    <VisitorShell>
      {screen === 'code' ? (
        <VisitCodeScreen
          phase={entry.phase}
          code={entry.code}
          problem={entry.problem}
          pausedSeconds={entry.pausedSeconds}
          onCodeChange={entry.setCode}
          onSubmit={entry.submit}
          onBack={goBack}
        />
      ) : (
        <VisitorHome condominiumName={state.condominiumName} onSelect={openAction} />
      )}
    </VisitorShell>
  )
}

/**
 * Kiosco virtual: la página que abre el QR impreso en el acceso, en el celular PERSONAL del visitante
 * (`/acceso/:accessToken`). Sin sesión humana ni layout de la app; tampoco usa nada del kiosko fijo
 * (modo documento, PWA, wake lock, reposo). El token de acceso solo viaja al backend.
 */
export function VirtualKioskView() {
  const { accessToken } = useParams<{ accessToken: string }>()
  if (!accessToken) return <VisitorGone />
  return <VisitorAccessPage key={accessToken} accessToken={accessToken} />
}

function VisitorGone() {
  return (
    <VisitorShell>
      <VisitorNotice {...ACCESS_GONE_MESSAGE} />
    </VisitorShell>
  )
}
