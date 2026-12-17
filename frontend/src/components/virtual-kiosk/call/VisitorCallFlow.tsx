import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  endVisitorCall,
  endVisitorCallOnUnload,
  endVisitorDirectCall,
  fetchVisitorCallStatus,
  signalVisitorDirectCall,
  startVisitorCall,
} from '@/api/VisitorCallAPI'
import { CALL_UNSUPPORTED_MESSAGE, describeCallOutcome, describeCallProblem, HOUSE_UNAVAILABLE_MESSAGE } from '@/helpers/visitorCallMessages'
import { useCallWakeLock } from '@/hooks/visitor/useCallWakeLock'
import { connectLiveVoice, requestKioskMicrophone } from '@/services/liveVoiceTransport'
import { INITIAL_CALL_STATE, VisitorCallController, type VisitorCallState } from '@/services/visitorCallController'
import type { VisitorSessionClient } from '@/services/visitorSessionClient'
import { VisitorSocketClient } from '@/services/visitorSocket'
import { VisitorNotice } from '../VisitorNotice'
import { VISITOR_PRIMARY_BUTTON, VISITOR_SECONDARY_BUTTON } from '../visitorStyles'
import { VisitorCallScreen } from './VisitorCallScreen'
import { VisitorHouseScreen } from './VisitorHouseScreen'
import { VisitorPrivacyNotice } from './VisitorPrivacyNotice'

export interface VisitorCallFlowProps {
  client: VisitorSessionClient
  /** Vuelve al inicio de la página (retrocede en el historial). */
  onExit: () => void
  /** El afiche perdió vigencia. */
  onGone: () => void
  /** Hay una llamada viva o abriéndose: la página no debe abandonar este paso sin colgar. */
  onActiveChange: (active: boolean) => void
  /** Sube cada vez que el visitante tocó "atrás" con la llamada viva: se le pide confirmar que cuelga. */
  backAttempts: number
}

/** ¿Este navegador puede hacer la llamada? El embebido de algunos lectores de QR no trae WebRTC ni micrófono. */
function supportsCalls(): boolean {
  return typeof RTCPeerConnection === 'function' && typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function'
}

/**
 * Activa el elemento de audio dentro del toque de "Continuar": iOS Safari solo deja sonar sin otro gesto a un
 * elemento que el usuario ya activó. Aún no hay sonido que reproducir; lo pone el transporte al conectar.
 */
function primeAudio(audio: HTMLAudioElement | null): void {
  if (!audio) return
  try {
    const playing: Promise<void> | undefined = audio.play()
    playing?.catch(() => undefined)
  } catch {
    // Sin soporte: el transporte reintenta al recibir el audio.
  }
}

function useCallController(client: VisitorSessionClient, onGone: () => void): VisitorCallController | null {
  const [controller, setController] = useState<VisitorCallController | null>(null)
  const onGoneRef = useRef(onGone)
  useEffect(() => {
    onGoneRef.current = onGone
  })

  // Se crea en un efecto y se destruye en su limpieza: StrictMode monta dos veces y cada montaje tiene el suyo.
  useEffect(() => {
    const getToken = (fresh: boolean) => (fresh ? client.renew() : client.ensureSession()).then((session) => session.visitorToken)
    const created = new VisitorCallController({
      session: client,
      api: { start: startVisitorCall, end: endVisitorCall, status: fetchVisitorCallStatus, endOnUnload: endVisitorCallOnUnload },
      socket: new VisitorSocketClient({ getToken }),
      connectVoice: connectLiveVoice,
      requestMicrophone: requestKioskMicrophone,
      directCall: { signal: signalVisitorDirectCall, end: endVisitorDirectCall },
      onGone: () => onGoneRef.current(),
    })
    setController(created)
    return () => {
      created.dispose()
      setController((current) => (current === created ? null : current))
    }
  }, [client])

  return controller
}

const subscribeNothing = () => () => undefined
const getInitialState = () => INITIAL_CALL_STATE

type Stage = 'house' | 'notice'

/**
 * "Llamar a una casa" en el celular del visitante: casa, aviso de privacidad, llamada y resultado. Todo este
 * módulo (voz, socket y pantallas) se descarga recién cuando el visitante elige llamar.
 */
export function VisitorCallFlow({ client, onExit, onGone, onActiveChange, backAttempts }: VisitorCallFlowProps) {
  const controller = useCallController(client, onGone)
  const call: VisitorCallState = useSyncExternalStore(controller?.subscribe ?? subscribeNothing, controller?.getState ?? getInitialState)
  const audioRef = useRef<HTMLAudioElement>(null)
  // El residente suena en su propio elemento: Sofía puede estar terminando su frase cuando él ya contesta.
  const directAudioRef = useRef<HTMLAudioElement>(null)
  const [stage, setStage] = useState<Stage>('house')
  const [houseInput, setHouseInput] = useState('')
  const [houseNumber, setHouseNumber] = useState<string | null>(null)
  const [confirmingHangUp, setConfirmingHangUp] = useState(false)
  const [supported] = useState(supportsCalls)
  const [linkCopy, setLinkCopy] = useState<'idle' | 'copied' | 'manual'>('idle')

  const isActive = call.phase === 'starting' || call.phase === 'live'
  useCallWakeLock(isActive)

  useEffect(() => {
    onActiveChange(isActive)
  }, [isActive, onActiveChange])

  useEffect(() => {
    if (!isActive) setConfirmingHangUp(false)
  }, [isActive])

  // "Atrás" con la llamada viva: en vez de abandonarla, se pregunta si cuelga. Mientras el navegador aún pide el
  // micrófono no hay llamada que perder: "atrás" la cancela y vuelve al inicio.
  const seenBackAttempts = useRef(backAttempts)
  useEffect(() => {
    if (backAttempts === seenBackAttempts.current) return
    seenBackAttempts.current = backAttempts
    if (!controller?.isActive()) return
    if (controller.getState().startStep === 'microphone') {
      controller.cancelStart()
      onExit()
      return
    }
    setConfirmingHangUp(true)
  }, [backAttempts, controller, onExit])

  // Segundo plano o pantalla bloqueada: la llamada sigue; al volver se concilia. Cerrar o recargar la termina.
  useEffect(() => {
    if (!controller) return undefined
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') controller.handleVisible()
      else controller.handleHidden()
    }
    const handlePageHide = () => controller.handlePageHide()
    const handleOnline = () => controller.handleVisible()
    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('pagehide', handlePageHide)
    window.addEventListener('online', handleOnline)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('pagehide', handlePageHide)
      window.removeEventListener('online', handleOnline)
    }
  }, [controller])

  const startCall = useCallback(
    (house: string) => {
      // Dentro del toque del visitante: activa el audio y recién entonces se pide el micrófono.
      primeAudio(audioRef.current)
      primeAudio(directAudioRef.current)
      void controller?.start(house, audioRef.current, directAudioRef.current)
    },
    [controller],
  )

  const cancelNotice = useCallback(() => {
    controller?.cancelStart()
    setStage('house')
  }, [controller])

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href)
      setLinkCopy('copied')
    } catch {
      setLinkCopy('manual')
    }
  }

  const leave = () => {
    controller?.reset()
    onExit()
  }

  let content: ReactNode
  if (!supported) {
    content = (
      <VisitorNotice {...CALL_UNSUPPORTED_MESSAGE}>
        <div className="flex flex-col gap-3">
          <button type="button" onClick={() => void copyLink()} className={VISITOR_PRIMARY_BUTTON}>
            Copiar enlace
          </button>
          <p aria-live="polite" className="min-h-5 text-sm text-fg-muted">
            {linkCopy === 'copied' ? 'Enlace copiado. Pégalo en Safari o Chrome.' : ''}
            {linkCopy === 'manual' ? 'No pudimos copiarlo. Mantén presionado el enlace para copiarlo:' : ''}
          </p>
          {linkCopy === 'manual' ? (
            <p className="rounded-xl border border-border bg-surface p-3 text-left font-mono text-sm break-all text-fg select-all">{window.location.href}</p>
          ) : null}
          <button type="button" onClick={leave} className={VISITOR_SECONDARY_BUTTON}>
            Volver al inicio
          </button>
        </div>
      </VisitorNotice>
    )
  } else if (call.phase === 'ended' && call.outcome !== null) {
    const message = describeCallOutcome(call.outcome, call.access)
    content = (
      <VisitorNotice {...message}>
        <button type="button" onClick={leave} className={message.tone === 'success' ? VISITOR_SECONDARY_BUTTON : VISITOR_PRIMARY_BUTTON}>
          Volver al inicio
        </button>
      </VisitorNotice>
    )
  } else if (call.phase === 'live' || call.phase === 'ended' || (call.phase === 'starting' && call.startStep === 'connecting')) {
    content = (
      <VisitorCallScreen
        call={call}
        confirmingHangUp={confirmingHangUp}
        onAskHangUp={() => setConfirmingHangUp(true)}
        onCancelHangUp={() => setConfirmingHangUp(false)}
        onHangUp={() => {
          // Con el residente en línea "Colgar" termina solo esa conversación y la llamada sigue: la confirmación se cierra aquí.
          setConfirmingHangUp(false)
          controller?.hangUp()
        }}
        onResumeAudio={() => controller?.resumeAudio()}
      />
    )
  } else if (call.problem !== null && call.problem !== 'house_unavailable' && houseNumber !== null) {
    const message = describeCallProblem(call.problem)
    content = (
      <VisitorNotice tone={message.tone} title={message.title} detail={message.detail}>
        <div className="flex flex-col gap-3">
          {message.retry ? (
            <button type="button" onClick={() => startCall(houseNumber)} className={VISITOR_PRIMARY_BUTTON}>
              Reintentar
            </button>
          ) : null}
          <button type="button" onClick={leave} className={message.retry ? VISITOR_SECONDARY_BUTTON : VISITOR_PRIMARY_BUTTON}>
            Volver al inicio
          </button>
        </div>
      </VisitorNotice>
    )
  } else if (stage === 'notice' && houseNumber !== null && call.problem === null) {
    content = (
      <VisitorPrivacyNotice
        houseNumber={houseNumber}
        isStarting={call.phase === 'starting'}
        onContinue={() => startCall(houseNumber)}
        onCancel={cancelNotice}
      />
    )
  } else {
    content = (
      <VisitorHouseScreen
        value={houseInput}
        problem={call.problem === 'house_unavailable' ? HOUSE_UNAVAILABLE_MESSAGE : null}
        onChange={(value) => {
          setHouseInput(value)
          setStage('house')
          if (call.problem !== null) controller?.reset()
        }}
        onSubmit={(house) => {
          controller?.reset()
          setHouseNumber(house)
          setStage('notice')
        }}
        onBack={leave}
      />
    )
  }

  return (
    <>
      {content}
      {/* Vive toda la llamada y se activa con el toque de "Continuar": así iOS Safari deja sonar a Sofía. */}
      <audio ref={audioRef} autoPlay playsInline className="hidden" />
      {/* Igual para la voz del residente en la llamada directa: se activa en el mismo toque. */}
      <audio ref={directAudioRef} autoPlay playsInline className="hidden" />
    </>
  )
}
