import { useEffect, useId, useRef, type ComponentType, type SVGProps } from 'react'
import {
  BellAlertIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  MicrophoneIcon,
  PhoneArrowUpRightIcon,
  PhoneXMarkIcon,
  SpeakerWaveIcon,
  UserIcon,
  VideoCameraIcon,
  XCircleIcon,
} from '@heroicons/react/24/outline'
import { describeCallOutcome } from '@/helpers/visitorCallMessages'
import { describeVisitorCallEnd, VISITOR_DIRECT_CALL_TEXT } from '@/helpers/directCallMessages'
import { CallDuration } from '@/components/direct-call/CallDuration'
import type { VisitorCallState } from '@/services/visitorCallController'
import { VISITOR_ENTER, VISITOR_SECONDARY_BUTTON } from '../visitorStyles'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

interface VisitorCallScreenProps {
  call: VisitorCallState
  /** La confirmación de "Colgar" está abierta (por el botón, o porque se tocó "atrás" con la llamada viva). */
  confirmingHangUp: boolean
  onAskHangUp: () => void
  onCancelHangUp: () => void
  onHangUp: () => void
  onResumeAudio: () => void
}

interface Presence {
  /** Lo que se ve bajo el indicador. */
  label: string
  hint: string
  icon: Icon
  ring: 'talk' | 'listen' | 'wait' | 'still'
  tone: 'accent' | 'success' | 'warning' | 'danger'
}

function presenceOf(call: VisitorCallState): Presence {
  if (call.phase === 'ended') {
    return { label: 'Terminando la llamada…', hint: '', icon: PhoneXMarkIcon, ring: 'still', tone: 'accent' }
  }
  if (call.phase !== 'live') {
    return {
      label: 'Conectando con Sofía…',
      hint: 'Toma unos segundos. Sube el volumen de tu celular para escucharla.',
      icon: SpeakerWaveIcon,
      ring: 'wait',
      tone: 'accent',
    }
  }
  if (call.decision !== null) {
    const message = describeCallOutcome(call.decision, call.access)
    const tone = message.tone === 'success' ? 'success' : message.tone === 'danger' ? 'danger' : 'warning'
    const icon = call.decision === 'admitted' ? CheckCircleIcon : call.decision === 'denied' ? XCircleIcon : ExclamationTriangleIcon
    return { label: message.title, hint: message.detail, icon, ring: 'still', tone }
  }
  const direct = call.direct
  if (direct !== null) {
    if (direct.phase === 'ringing') {
      return {
        label: VISITOR_DIRECT_CALL_TEXT.ringingTitle,
        hint: direct.mediaProblem ? VISITOR_DIRECT_CALL_TEXT.ringingProblem : VISITOR_DIRECT_CALL_TEXT.ringingDetail,
        icon: PhoneArrowUpRightIcon,
        ring: 'wait',
        tone: direct.mediaProblem ? 'warning' : 'accent',
      }
    }
    if (direct.phase === 'connected') {
      return {
        label: VISITOR_DIRECT_CALL_TEXT.connectedTitle,
        hint: direct.activity.remoteFlowing ? VISITOR_DIRECT_CALL_TEXT.connectedDetail : VISITOR_DIRECT_CALL_TEXT.connectedNoAudio,
        icon: UserIcon,
        ring: direct.activity.remoteSpeaking ? 'talk' : direct.activity.localSpeaking ? 'listen' : 'still',
        tone: 'success',
      }
    }
    if (direct.requestPending) {
      return {
        label: VISITOR_DIRECT_CALL_TEXT.pendingTitle,
        hint: `${describeVisitorCallEnd(direct.cause)} Su respuesta aparecerá aquí: mantén esta página abierta.`,
        icon: BellAlertIcon,
        ring: 'wait',
        tone: 'accent',
      }
    }
    return { label: VISITOR_DIRECT_CALL_TEXT.decidedTitle, hint: VISITOR_DIRECT_CALL_TEXT.decidedDetail, icon: BellAlertIcon, ring: 'wait', tone: 'accent' }
  }
  if (call.unstable) {
    return { label: 'Recuperando la conexión…', hint: 'No cierres esta página.', icon: ExclamationTriangleIcon, ring: 'wait', tone: 'warning' }
  }
  if (call.awaitingResident) {
    return {
      label: 'Esperando al residente',
      hint: call.house ? `Le avisamos a la casa ${call.house}. Mantén esta página abierta.` : 'Le avisamos a la casa. Mantén esta página abierta.',
      icon: BellAlertIcon,
      ring: 'wait',
      tone: 'accent',
    }
  }
  if (call.activity === 'speaking') {
    return { label: 'Sofía está hablando', hint: 'Escúchala y responde cuando termine.', icon: SpeakerWaveIcon, ring: 'talk', tone: 'accent' }
  }
  if (call.activity === 'listening') {
    return { label: 'Sofía te escucha', hint: 'Habla con calma, cerca del celular.', icon: MicrophoneIcon, ring: 'listen', tone: 'accent' }
  }
  return { label: 'En llamada con Sofía', hint: 'Habla cuando quieras.', icon: MicrophoneIcon, ring: 'still', tone: 'accent' }
}

/**
 * Lo que oye un lector de pantalla: solo los cambios gruesos (conectando, en llamada, esperando, resultado).
 * Quién habla en cada instante no se anuncia: ya se oye en la llamada y taparía la voz de Sofía.
 */
function announcementOf(call: VisitorCallState): string {
  if (call.phase === 'ended') return 'Terminando la llamada.'
  if (call.phase !== 'live') return 'Conectando con Sofía.'
  if (call.decision !== null) return describeCallOutcome(call.decision, call.access).detail
  if (call.direct?.phase === 'ringing') return 'Te estamos comunicando con el residente.'
  if (call.direct?.phase === 'connected') return 'Hablando con el residente.'
  if (call.awaitingResident) return 'Esperando la respuesta del residente.'
  return 'En llamada con Sofía, la conserje digital.'
}

const TONE: Record<Presence['tone'], { disc: string; ring: string }> = {
  accent: { disc: 'bg-selected text-accent ring-accent/25', ring: 'bg-accent/20' },
  success: { disc: 'bg-success/12 text-success ring-success/30', ring: 'bg-success/20' },
  warning: { disc: 'bg-warning/12 text-warning ring-warning/30', ring: 'bg-warning/20' },
  danger: { disc: 'bg-danger/10 text-danger ring-danger/30', ring: 'bg-danger/20' },
}

const RING_MOTION: Record<Presence['ring'], string> = {
  talk: 'motion-safe:animate-ping [animation-duration:1.6s]',
  listen: 'motion-safe:animate-pulse [animation-duration:1.4s] scale-125',
  wait: 'motion-safe:animate-pulse [animation-duration:2.4s] scale-125',
  still: 'hidden',
}

/**
 * Pantalla de la llamada en el celular del visitante: un indicador grande de qué está pasando, los datos que
 * Sofía registra, la conversación escrita y "Colgar" siempre a mano. Página de desplazamiento normal (no la
 * pantalla fija del kiosko): en horizontal o con letra grande se desplaza y el botón queda pegado abajo.
 */
export function VisitorCallScreen({ call, confirmingHangUp, onAskHangUp, onCancelHangUp, onHangUp, onResumeAudio }: VisitorCallScreenProps) {
  const titleId = useId()
  const confirmTitleId = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const keepRef = useRef<HTMLButtonElement>(null)
  const hangUpRef = useRef<HTMLButtonElement>(null)
  const logRef = useRef<HTMLOListElement>(null)
  const wasConfirming = useRef(false)

  const presence = presenceOf(call)
  const tone = TONE[presence.tone]
  const PresenceIcon = presence.icon
  const { name, document: visitorDocument, plate, reason } = call.collected
  const hasData = Boolean(name || visitorDocument || plate || reason)
  const turnCount = call.turns.length
  const lastLength = call.turns[turnCount - 1]?.text.length ?? 0
  const canHangUp = call.phase === 'starting' || call.phase === 'live'
  // Con el residente en línea, "Colgar" termina solo esa conversación: la solicitud sigue esperando su decisión.
  const talkingToResident = call.direct !== null && (call.direct.phase === 'ringing' || call.direct.phase === 'connected')

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true })
  }, [])

  // La confirmación toma el foco en la opción segura; al cerrarse vuelve a "Colgar".
  useEffect(() => {
    if (confirmingHangUp) keepRef.current?.focus()
    else if (wasConfirming.current) hangUpRef.current?.focus()
    wasConfirming.current = confirmingHangUp
  }, [confirmingHangUp])

  useEffect(() => {
    if (!confirmingHangUp) return undefined
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancelHangUp()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [confirmingHangUp, onCancelHangUp])

  // La conversación crece hacia abajo: siempre se ve lo último.
  useEffect(() => {
    const log = logRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [turnCount, lastLength])

  return (
    <section aria-labelledby={titleId} className={`flex flex-1 flex-col pt-5 ${VISITOR_ENTER}`}>
      <h1
        ref={headingRef}
        id={titleId}
        tabIndex={-1}
        className="text-xs font-semibold tracking-[0.14em] text-fg-muted uppercase outline-none"
      >
        Llamada a la casa{' '}
        <span className="font-mono tracking-normal text-fg normal-case [overflow-wrap:anywhere]">{call.house ?? ''}</span>
      </h1>
      <p role="status" aria-live="polite" className="sr-only">
        {announcementOf(call)}
      </p>

      <div className="mt-6 flex flex-col items-center text-center [@media(max-height:480px)]:mt-3 [@media(max-height:480px)]:flex-row [@media(max-height:480px)]:gap-4 [@media(max-height:480px)]:text-left">
        <div className="relative flex size-28 shrink-0 items-center justify-center [@media(max-height:480px)]:size-16">
          <span aria-hidden="true" className={`absolute inset-0 rounded-full ${tone.ring} ${RING_MOTION[presence.ring]}`} />
          <span className={`relative flex size-full items-center justify-center rounded-full ring-1 ${tone.disc}`}>
            <PresenceIcon aria-hidden="true" className="size-12 [@media(max-height:480px)]:size-8" strokeWidth={1.5} />
          </span>
        </div>
        <div aria-hidden="true" className="mt-5 min-w-0 [@media(max-height:480px)]:mt-0">
          <p className="text-[1.5rem] leading-tight font-semibold tracking-[-0.02em] text-balance">{presence.label}</p>
          {call.direct?.phase === 'connected' && call.direct.connectedAt !== null && call.decision === null ? (
            <CallDuration
              since={call.direct.connectedAt}
              maxDurationMs={call.direct.maxDurationMs}
              className="mt-1 block text-base font-semibold text-success"
            />
          ) : null}
          <p className="mx-auto mt-2 min-h-10 max-w-xs text-sm text-pretty text-fg-muted [@media(max-height:480px)]:mx-0 [@media(max-height:480px)]:min-h-0">
            {presence.hint}
          </p>
        </div>
      </div>

      {talkingToResident && call.direct?.entranceCamerasVisible ? (
        <p className="mt-4 flex items-center gap-2.5 rounded-2xl bg-surface px-4 py-3 text-sm font-medium text-fg ring-1 ring-hairline">
          <VideoCameraIcon aria-hidden="true" className="size-5 shrink-0 text-fg-muted" />
          <span>{VISITOR_DIRECT_CALL_TEXT.cameraNotice}</span>
        </p>
      ) : null}

      {call.phase === 'live' && call.closing && call.direct === null ? (
        <div role="status" className="mt-4 rounded-2xl bg-surface p-3 ring-1 ring-hairline">
          <p className="text-sm font-medium text-fg">La llamada terminará en unos segundos</p>
          <div aria-hidden="true" className="mt-2 h-1 overflow-hidden rounded-full bg-hairline">
            <div className="h-full w-full animate-pulse rounded-full bg-accent motion-reduce:animate-none" />
          </div>
        </div>
      ) : null}

      {call.audioBlocked || call.direct?.playbackBlocked ? (
        <div role="alert" className="mt-4 flex flex-col gap-3 rounded-2xl bg-warning/10 p-4 ring-1 ring-warning/30">
          <p className="text-sm text-fg">
            {call.direct?.playbackBlocked
              ? 'Tu navegador silenció la llamada. Toca el botón para escuchar al residente.'
              : 'Tu navegador silenció la llamada. Toca el botón para escuchar a Sofía.'}
          </p>
          <button type="button" onClick={onResumeAudio} className={VISITOR_SECONDARY_BUTTON}>
            <SpeakerWaveIcon aria-hidden="true" className="size-5" />
            Activar sonido
          </button>
        </div>
      ) : null}

      {call.microphoneLost ? (
        <div role="alert" className="mt-4 rounded-2xl bg-warning/10 p-4 ring-1 ring-warning/30">
          <p className="text-sm text-fg">
            Dejamos de recibir tu micrófono. Revisa que otra aplicación no lo esté usando; si Sofía no te escucha, cuelga y vuelve a llamar.
          </p>
        </div>
      ) : null}

      <section aria-label="Datos que registró Sofía" className="mt-5 rounded-[22px] border border-hairline bg-surface p-4 shadow-card">
        <h2 className="text-xs font-semibold tracking-[0.14em] text-fg-muted uppercase">Datos de tu visita</h2>
        {hasData ? (
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            {name ? <DataRow label="Nombre" value={name} /> : null}
            {visitorDocument ? <DataRow label="RUT o pasaporte" value={visitorDocument} mono /> : null}
            {plate ? <DataRow label="Patente" value={plate} mono /> : null}
            {reason ? <DataRow label="Motivo" value={reason} /> : null}
          </dl>
        ) : (
          <p className="mt-2 text-sm text-fg-muted">Aquí verás lo que Sofía vaya anotando: tu nombre, tu RUT o pasaporte y, si vienes en auto, la patente.</p>
        )}
      </section>

      {turnCount > 0 ? (
        <section aria-label="Conversación" className="mt-3 rounded-[22px] border border-hairline bg-surface p-4 shadow-card">
          <h2 className="text-xs font-semibold tracking-[0.14em] text-fg-muted uppercase">Conversación</h2>
          {/* Sin `aria-live`: un lector de pantalla leyendo la transcripción taparía la voz de la llamada. */}
          <ol ref={logRef} tabIndex={0} aria-label="Transcripción de la llamada" className="mt-2 flex max-h-44 flex-col gap-2 overflow-y-auto overscroll-contain rounded-lg pr-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            {call.turns.map((turn) => (
              <li key={turn.id} className="text-sm leading-snug">
                <span className={turn.speaker === 'agent' ? 'font-semibold text-accent' : 'font-semibold text-fg'}>
                  {turn.speaker === 'agent' ? 'Sofía' : 'Tú'}:
                </span>{' '}
                <span className="text-fg [overflow-wrap:anywhere] whitespace-pre-wrap">{turn.text}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {/* Pegado abajo: "Colgar" queda a mano aunque la página se desplace (horizontal, letra grande). */}
      <div className="sticky bottom-0 z-10 -mx-1 mt-auto bg-bg/95 px-1 pt-4 pb-1 backdrop-blur-sm">
        {confirmingHangUp ? (
          <div role="alertdialog" aria-labelledby={confirmTitleId} className="rounded-[22px] border border-border bg-surface p-4 shadow-card">
            <p id={confirmTitleId} className="text-base font-semibold text-fg">
              {talkingToResident ? '¿Colgar al residente?' : '¿Terminar la llamada?'}
            </p>
            <p className="mt-1 text-sm text-fg-muted">
              {talkingToResident
                ? 'La conversación terminará, pero el residente todavía podrá decidir si entras.'
                : call.awaitingResident
                  ? 'Si cuelgas ahora, el residente ya no podrá responderte.'
                  : call.direct !== null
                    ? 'La llamada terminará.'
                    : 'La llamada con Sofía se cortará.'}
            </p>
            <div className="mt-3 grid grid-cols-1 gap-2 min-[440px]:grid-cols-2">
              <button ref={keepRef} type="button" onClick={onCancelHangUp} className={VISITOR_SECONDARY_BUTTON}>
                Seguir en la llamada
              </button>
              <button type="button" onClick={onHangUp} className={HANG_UP_BUTTON}>
                Sí, colgar
              </button>
            </div>
          </div>
        ) : (
          <button ref={hangUpRef} type="button" onClick={onAskHangUp} disabled={!canHangUp} className={`${HANG_UP_BUTTON} min-h-14 text-lg`}>
            <PhoneXMarkIcon aria-hidden="true" className="size-6" />
            Colgar
          </button>
        )}
      </div>
    </section>
  )
}

/** Sobre `danger` va el color de fondo de la página: contraste AA en claro y en oscuro (blanco no lo da en oscuro). */
const HANG_UP_BUTTON =
  'inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-danger px-5 text-base font-semibold text-bg transition-[transform,opacity] duration-150 ease-(--ease-out) active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger'

function DataRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <>
      <dt className="text-fg-muted">{label}</dt>
      <dd className={`min-w-0 font-semibold text-fg [overflow-wrap:anywhere] ${mono ? 'font-mono' : ''}`}>{value}</dd>
    </>
  )
}
