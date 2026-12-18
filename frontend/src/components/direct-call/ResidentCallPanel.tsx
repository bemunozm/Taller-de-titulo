import clsx from 'clsx'
import type { ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ExclamationTriangleIcon, MicrophoneIcon, PhoneIcon, PhoneXMarkIcon, SpeakerWaveIcon } from '@heroicons/react/24/outline'
import { describeResidentCallEnd, describeResidentCallProblem } from '@/helpers/directCallMessages'
import { residentDirectCall, type ResidentCallState } from '@/services/residentDirectCall'
import { CallDuration } from './CallDuration'
import { EntranceCameraViewer } from './EntranceCameraViewer'

export type ResidentCallTone = 'surface' | 'pass'

const TONES: Record<ResidentCallTone, { frame: string; muted: string; live: string; warn: string; chip: string; focus: string }> = {
  surface: {
    frame: 'bg-surface-2 text-fg ring-1 ring-hairline',
    muted: 'text-fg-muted',
    live: 'text-success',
    warn: 'text-warning',
    chip: 'bg-surface text-fg ring-1 ring-hairline',
    focus: 'focus-visible:outline-accent',
  },
  pass: {
    frame: 'bg-white/8 text-white ring-1 ring-white/12',
    muted: 'text-pass-tone-muted',
    live: 'text-pass-tone-success',
    warn: 'text-pass-tone-warning',
    chip: 'bg-white/10 text-white',
    focus: 'focus-visible:outline-white',
  },
}

const HANG_UP =
  'inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-danger px-4 text-base font-semibold text-bg ' +
  'transition-[scale,opacity] duration-150 ease-(--ease-out) active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 ' +
  'disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:scale-100'

interface ResidentCallPanelProps {
  call: ResidentCallState
  tone: ResidentCallTone
  /** "Dejar entrar" and "Rechazar" of the card (same `/respond`); they stay visible during the whole call. */
  decisionActions: ReactNode
}

/** Three bars that move while the visitor talks; still when silent. Decorative: the text says it. */
function VoiceBars({ active, className }: { active: boolean; className: string }) {
  return (
    <span aria-hidden="true" className={clsx('flex h-4 items-end gap-0.5', className)}>
      {[0, 1, 2].map((bar) => (
        <span
          key={bar}
          className={clsx(
            'h-full w-1 origin-bottom rounded-full bg-current',
            active ? 'motion-safe:animate-voice-bar' : 'scale-y-25',
          )}
          style={active ? { animationDelay: `${bar * 150}ms` } : undefined}
        />
      ))}
    </span>
  )
}

/**
 * The call with the visitor inside the request card: status, duration, whether the visitor is heard, and
 * "Dejar entrar", "Rechazar" and "Colgar" always at hand. Once over, only the line saying why remains (the card
 * shows its normal buttons again).
 */
export function ResidentCallPanel({ call, tone, decisionActions }: ResidentCallPanelProps) {
  const t = TONES[tone]
  const live = call.phase === 'starting' || call.phase === 'ringing' || call.phase === 'connected'

  if (!live) {
    const text = call.problem ? describeResidentCallProblem(call.problem) : describeResidentCallEnd(call.cause, call.pendingDecisionMs ?? undefined)
    if (!text) return null
    return (
      <p role="status" className={clsx('flex items-start gap-2 text-sm font-semibold', call.problem ? t.warn : t.muted)}>
        {call.problem ? (
          <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
        ) : (
          <PhoneXMarkIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
        )}
        <span>{text}</span>
      </p>
    )
  }

  const connected = call.phase === 'connected'
  const title = connected ? 'En llamada con la visita' : 'Conectando…'
  const subtitle =
    call.phase === 'starting'
      ? 'Activando tu micrófono.'
      : call.phase === 'ringing'
        ? 'Uniendo el audio con la visita.'
        : call.activity.remoteSpeaking
          ? 'La visita está hablando.'
          : call.activity.remoteFlowing
            ? 'Se oye a la visita.'
            : 'Aún no llega audio de la visita.'

  const showCameras = call.sessionId !== null && call.callId !== null && call.entranceCameras.length > 0

  return (
    <section aria-label="Llamada con la visita" className={clsx('flex flex-col rounded-2xl p-3', showCameras ? 'gap-2' : 'gap-3', t.frame)}>
      {showCameras && call.sessionId !== null && call.callId !== null ? (
        <EntranceCameraViewer
          key={call.callId}
          sessionId={call.sessionId}
          callId={call.callId}
          cameras={call.entranceCameras}
          tone={tone}
          connected={call.phase === 'connected'}
        />
      ) : null}
      <div className="flex items-center gap-3">
        <span className={clsx('relative flex shrink-0 items-center justify-center', showCameras ? 'size-9' : 'size-11')}>
          <span
            aria-hidden="true"
            className={clsx(
              'absolute inset-0 rounded-full',
              connected ? 'bg-success/25' : 'bg-accent/25',
              connected
                ? call.activity.remoteSpeaking && 'motion-safe:animate-ping [animation-duration:1.4s]'
                : 'motion-safe:animate-pulse',
            )}
          />
          <span className={clsx('relative flex size-full items-center justify-center rounded-full', connected ? 'bg-success text-bg' : 'bg-accent text-bg')}>
            <PhoneIcon aria-hidden="true" className="size-5" />
          </span>
        </span>
        <div className="min-w-0 flex-1">
          {/* Región viva: se anuncia el cambio de fase, no la duración. */}
          <p role="status" className={clsx('leading-tight font-semibold', showCameras ? 'truncate text-sm' : 'text-base')}>
            {title}
          </p>
          <p
            className={clsx(
              'mt-0.5 flex items-center gap-1.5',
              showCameras ? 'text-xs' : 'text-sm',
              connected && call.activity.remoteFlowing ? t.live : t.muted,
            )}
          >
            {connected ? <VoiceBars active={call.activity.remoteSpeaking} className={clsx('shrink-0', t.live)} /> : null}
            <span className={clsx(showCameras && 'truncate')}>{subtitle}</span>
          </p>
        </div>
        {connected && call.connectedAt !== null ? (
          <CallDuration since={call.connectedAt} maxDurationMs={call.maxDurationMs} className="shrink-0 text-base font-semibold" />
        ) : null}
        {connected && showCameras ? (
          // With the video on top there is no room for the microphone chip: the same state as a small badge.
          <span className={clsx('flex size-8 shrink-0 items-center justify-center rounded-full', t.chip)}>
            <MicrophoneIcon aria-hidden="true" className={clsx('size-4', call.activity.localSpeaking ? t.live : t.muted)} />
            <span className="sr-only">{call.activity.localSpeaking ? 'Te está escuchando' : 'Tu micrófono está activo'}</span>
          </span>
        ) : null}
      </div>

      {connected && !showCameras ? (
        <p className={clsx('flex items-center gap-1.5 self-start rounded-full px-2.5 py-1 text-xs font-medium', t.chip)}>
          <MicrophoneIcon aria-hidden="true" className={clsx('size-4', call.activity.localSpeaking ? t.live : t.muted)} />
          {call.activity.localSpeaking ? 'Te está escuchando' : 'Tu micrófono está activo'}
        </p>
      ) : null}

      {call.playbackBlocked ? (
        <button
          type="button"
          onClick={() => residentDirectCall.resumePlayback()}
          className={clsx('inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-3 text-sm font-semibold focus-visible:outline-2', t.chip, t.focus)}
        >
          <SpeakerWaveIcon aria-hidden="true" className="size-5" />
          Activar sonido
        </button>
      ) : null}

      {showCameras ? (
        // With the video on top, "Colgar" joins the decision row (a red hang-up icon) so all three fit on a 360x640 phone.
        <div className="grid grid-cols-[1fr_1fr_auto] gap-2">
          {decisionActions}
          <button type="button" onClick={() => residentDirectCall.hangUp()} className={clsx(HANG_UP, 'w-12 px-0', t.focus)}>
            <PhoneXMarkIcon aria-hidden="true" className="size-5" />
            <span className="sr-only">Colgar</span>
          </button>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">{decisionActions}</div>
          <button type="button" onClick={() => residentDirectCall.hangUp()} className={clsx(HANG_UP, t.focus)}>
            <PhoneXMarkIcon aria-hidden="true" className="size-5" />
            Colgar
          </button>
        </>
      )}
    </section>
  )
}

interface TalkButtonProps {
  sessionId: string
  className: string
  disabled?: boolean
  /** "La visita pide hablar contigo": the button gets the emphasis. */
  requested?: boolean
  /** Runs in the same tap, before the call starts (e.g. open the pop-up so the call is seen big). */
  onStart?: () => void
}

/** "Hablar": runs inside the tap (microphone + audio activation), then the call shows in the card. */
export function TalkButton({ sessionId, className, disabled = false, requested = false, onStart }: TalkButtonProps) {
  const queryClient = useQueryClient()
  const talk = () => {
    onStart?.()
    // Taken, refused or failed: "can talk" of the request changed either way.
    void residentDirectCall.start(sessionId).finally(() => {
      void queryClient.invalidateQueries({ queryKey: ['concierge', 'session-request'] })
    })
  }
  return (
    <button
      type="button"
      className={className}
      disabled={disabled}
      aria-describedby={requested ? `talk-request-${sessionId}` : undefined}
      onClick={talk}
    >
      <PhoneIcon aria-hidden="true" className="size-5 shrink-0" />
      Hablar
    </button>
  )
}

/** "La visita pide hablar contigo". */
export function TalkRequestNote({ sessionId, className }: { sessionId: string; className: string }) {
  return (
    <p id={`talk-request-${sessionId}`} className={className}>
      <PhoneIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
      <span>La visita pide hablar contigo</span>
    </p>
  )
}
