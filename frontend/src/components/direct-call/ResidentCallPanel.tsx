import clsx from 'clsx'
import { useEffect, useRef, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ExclamationTriangleIcon, MicrophoneIcon, PhoneIcon, PhoneXMarkIcon, SpeakerWaveIcon, VideoCameraSlashIcon } from '@heroicons/react/24/outline'
import { describeResidentCallEnd, describeResidentCallProblem } from '@/helpers/directCallMessages'
import { residentDirectCall, type ResidentCallState } from '@/services/residentDirectCall'
import { CALL_HANGUP_BUTTON } from './callButtonStyles'
import { CallDuration } from './CallDuration'
import { EntranceCameraViewer } from './EntranceCameraViewer'

export type ResidentCallTone = 'surface' | 'pass'

/**
 * - `inline`: dentro de una tarjeta (lista de avisos, vista de visitas): compacto.
 * - `dialog`: la consola del pop-up (diálogo en PC y tablet, hoja en celular): el video a todo el ancho,
 *   los datos de la visita y las acciones fijas abajo. Usa los tokens del tema, no los del pase.
 */
export type ResidentCallLayout = 'inline' | 'dialog'

/** Quién llama, para la consola (el aviso ya lo dice en la tarjeta en línea). */
export interface ResidentCallVisitor {
  name: string
  unit: string | null
  /** La patente ya dibujada (`LicensePlate`); `null` si la visita no viene en vehículo. */
  plate: ReactNode
}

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
  admit: ReactNode
  reject: ReactNode
  layout?: ResidentCallLayout
  /** Only the `dialog` layout draws who is calling. */
  visitor?: ResidentCallVisitor
  /** Only the `dialog` layout: warnings and errors that stay in the action bar (QR call, request no longer waiting). */
  notice?: ReactNode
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

function isLive(call: ResidentCallState): boolean {
  return call.phase === 'starting' || call.phase === 'ringing' || call.phase === 'connected'
}

function describeCall(call: ResidentCallState): { title: string; subtitle: string } {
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
  return { title, subtitle }
}

/** Whether the call can show the entrance video (the session and call exist, and the kiosk lists cameras). */
function hasEntranceVideo(call: ResidentCallState): boolean {
  return call.sessionId !== null && call.callId !== null && call.entranceCameras.length > 0
}

/** What the call left behind once it is over: why, or the problem that stopped it. */
function CallNotice({ call, tone }: { call: ResidentCallState; tone: ResidentCallTone }) {
  const t = TONES[tone]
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

function PlaybackBlockedButton({ tone, className }: { tone: ResidentCallTone; className?: string }) {
  const t = TONES[tone]
  return (
    <button
      type="button"
      onClick={() => residentDirectCall.resumePlayback()}
      className={clsx('inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-3 text-sm font-semibold focus-visible:outline-2', t.chip, t.focus, className)}
    >
      <SpeakerWaveIcon aria-hidden="true" className="size-5" />
      Activar sonido
    </button>
  )
}

/**
 * The call with the visitor: status, duration, whether the visitor is heard, and "Dejar entrar", "Rechazar" and
 * "Colgar" always at hand. Once over, only the line saying why remains (the card shows its normal buttons again).
 */
export function ResidentCallPanel({ call, tone, admit, reject, layout = 'inline', visitor, notice }: ResidentCallPanelProps) {
  if (!isLive(call)) return <CallNotice call={call} tone={tone} />
  if (layout === 'dialog') return <CallConsole call={call} admit={admit} reject={reject} visitor={visitor} notice={notice} />
  return <InlineCall call={call} tone={tone} admit={admit} reject={reject} />
}

interface InlineCallProps {
  call: ResidentCallState
  tone: ResidentCallTone
  admit: ReactNode
  reject: ReactNode
}

function InlineCall({ call, tone, admit, reject }: InlineCallProps) {
  const t = TONES[tone]
  const connected = call.phase === 'connected'
  const { title, subtitle } = describeCall(call)
  const showCameras = hasEntranceVideo(call)

  return (
    <section
      aria-label="Llamada con la visita"
      className={clsx(
        'flex flex-col rounded-2xl p-3',
        showCameras ? 'gap-2 lg:grid lg:grid-cols-[minmax(0,1fr)_16rem] lg:items-start lg:gap-4' : 'gap-3',
        t.frame,
      )}
    >
      {showCameras && call.sessionId !== null && call.callId !== null ? (
        <EntranceCameraViewer
          key={call.callId}
          sessionId={call.sessionId}
          callId={call.callId}
          cameras={call.entranceCameras}
          tone={tone}
          connected={connected}
        />
      ) : null}
      {/* On a wide screen the video takes the left column and the call (status and actions) the right one. */}
      <div className={clsx(showCameras ? 'flex flex-col gap-2 lg:gap-3' : 'contents')}>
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
            <p role="status" className={clsx('leading-tight font-semibold', showCameras ? 'truncate text-sm lg:overflow-visible lg:whitespace-normal' : 'text-base')}>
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
              <span className={clsx(showCameras && 'truncate lg:overflow-visible lg:whitespace-normal')}>{subtitle}</span>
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

        {call.playbackBlocked ? <PlaybackBlockedButton tone={tone} /> : null}

        {showCameras ? (
          // With the video on top, "Colgar" joins the decision row (a red hang-up icon) so all three fit on a 360x640 phone;
          // in the wide layout the three stack in the right column and Colgar gets its word back.
          <div className="grid grid-cols-[1fr_1fr_auto] gap-2 lg:grid-cols-1">
            {reject}
            {admit}
            <button type="button" onClick={() => residentDirectCall.hangUp()} className={clsx(HANG_UP, 'w-12 px-0 lg:w-full lg:px-4', t.focus)}>
              <PhoneXMarkIcon aria-hidden="true" className="size-5" />
              <span className="sr-only lg:not-sr-only">Colgar</span>
            </button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2">
              {reject}
              {admit}
            </div>
            <button type="button" onClick={() => residentDirectCall.hangUp()} className={clsx(HANG_UP, t.focus)}>
              <PhoneXMarkIcon aria-hidden="true" className="size-5" />
              Colgar
            </button>
          </>
        )}
      </div>
    </section>
  )
}

/** Microphone state (whether the visitor can hear you). In the camera bar it is icon-only on a tablet, where there is no room for its text. */
function MicrophoneState({ call, compact }: { call: ResidentCallState; compact: boolean }) {
  const t = TONES.surface
  return (
    <span className={clsx('flex min-h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium', t.chip)}>
      <MicrophoneIcon aria-hidden="true" className={clsx('size-4', call.activity.localSpeaking ? t.live : t.muted)} />
      <span className={clsx(compact && '@max-sm:sr-only @xl:@max-4xl:sr-only')}>{call.activity.localSpeaking ? 'Te está escuchando' : 'Tu micrófono está activo'}</span>
    </span>
  )
}

interface CallConsoleProps {
  call: ResidentCallState
  admit: ReactNode
  reject: ReactNode
  visitor: ResidentCallVisitor | undefined
  notice: ReactNode
}

/**
 * The call in the pop-up. Top to bottom: the entrance video edge to edge (16:9, as tall as the dialog allows),
 * the camera selector, and a bar that never scrolls with who is calling, the call's state and the three actions.
 * Only the middle scrolls, and only on a very short screen.
 */
function CallConsole({ call, admit, reject, visitor, notice }: CallConsoleProps) {
  const t = TONES.surface
  const connected = call.phase === 'connected'
  const { title, subtitle } = describeCall(call)
  const showCameras = hasEntranceVideo(call)

  // "Hablar" (que vivía en la tarjeta) desaparece al empezar la llamada: el foco pasa a la consola y, al irse esta,
  // vuelve al pop-up (si sigue abierto) en vez de quedar en el vacío.
  const consoleRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const element = consoleRef.current
    const dialog = element?.closest<HTMLElement>('[data-layout]') ?? null
    // The dialog takes its own initial focus right after opening (same tap as "Hablar"): wait for it, and only take the
    // focus if nobody else holds it (it is on the page's body or on the dialog itself).
    const timer = window.setTimeout(() => {
      const active = document.activeElement
      if (active === null || active === document.body || active === dialog) element?.focus({ preventScroll: true })
    }, 60)
    return () => {
      window.clearTimeout(timer)
      if (dialog?.isConnected && !dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true })
    }
  }, [])

  return (
    <section
      ref={consoleRef}
      tabIndex={-1}
      aria-label="Llamada con la visita"
      className="@container flex min-h-0 flex-1 animate-call-in flex-col outline-none motion-reduce:animate-camera-fade short:flex-row"
    >
      <div
        data-sheet-no-drag=""
        className={clsx(
          '@container flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain pb-3',
          // Room left for the video: the dialog's own height minus the camera bar, the action bar and its notices.
          // Sized by the console's own width (a phone sheet, a tablet dialog, a wide dialog), not by the screen's.
          notice ? '[--call-notice:5rem]' : '[--call-notice:0rem]',
          '[--call-video-max:calc(92dvh-22rem-var(--call-notice))]',
          '@xl:[--call-video-max:calc(min(90dvh,860px)-18rem-var(--call-notice))]',
          '@4xl:[--call-video-max:calc(min(90dvh,860px)-16rem-var(--call-notice))]',
        )}
      >
        {showCameras && call.sessionId !== null && call.callId !== null ? (
          <EntranceCameraViewer
            key={call.callId}
            sessionId={call.sessionId}
            callId={call.callId}
            cameras={call.entranceCameras}
            tone="surface"
            connected={connected}
            layout="stage"
            trailing={connected ? <MicrophoneState call={call} compact /> : null}
          />
        ) : (
          <div className="flex flex-col items-center gap-3 px-6 py-8 text-center">
            <span aria-hidden="true" className="flex size-14 items-center justify-center rounded-full bg-surface-2 text-fg-muted">
              <VideoCameraSlashIcon className="size-7" />
            </span>
            <p className="max-w-xs text-sm text-fg-muted">Este acceso no tiene cámaras configuradas: solo se escucha a la visita.</p>
            {connected ? <MicrophoneState call={call} compact={false} /> : null}
          </div>
        )}
        {call.playbackBlocked ? <PlaybackBlockedButton tone="surface" className="mx-4 @xl:mx-5" /> : null}
      </div>

      <footer
        data-sheet-no-drag=""
        className="@container shrink-0 border-t border-hairline px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] @xl:px-5 @xl:pt-4 @xl:pb-5 short:w-72 short:overflow-y-auto short:border-t-0 short:border-l short:px-4 short:py-3"
      >
        {notice ? <div className="mb-3 flex flex-col gap-1.5">{notice}</div> : null}
        <div className="flex flex-col gap-3 @4xl:flex-row @4xl:items-center @4xl:justify-between @4xl:gap-6">
          <div className="min-w-0 flex-1">
            {visitor ? (
              <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span className="truncate text-base font-semibold">{visitor.name}</span>
                {visitor.unit ? <span className="text-sm text-fg-muted">Unidad {visitor.unit}</span> : null}
                {visitor.plate}
              </p>
            ) : null}
            <div className={clsx('flex flex-wrap items-center gap-x-2.5 gap-y-0.5', visitor && 'mt-1.5')}>
              <span
                aria-hidden="true"
                className={clsx('size-2.5 shrink-0 rounded-full', connected ? 'bg-success' : 'bg-accent motion-safe:animate-pulse')}
              />
              {/* Región viva: se anuncia el cambio de fase, no la duración. */}
              <p role="status" className="text-sm font-semibold">
                {title}
              </p>
              {connected && call.connectedAt !== null ? (
                <CallDuration since={call.connectedAt} maxDurationMs={call.maxDurationMs} className="text-sm font-semibold text-fg-muted" />
              ) : null}
              {/* On a short screen the line goes away only while the audio is fine: "Aún no llega audio" must always show. */}
              <p className={clsx('flex items-center gap-1.5 text-sm', connected && call.activity.remoteFlowing ? clsx(t.live, 'tight:hidden short:flex') : t.muted)}>
                {connected ? <VoiceBars active={call.activity.remoteSpeaking} className={clsx('shrink-0', t.live)} /> : null}
                <span>{subtitle}</span>
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 @xl:grid-cols-3 @4xl:flex @4xl:shrink-0 @4xl:items-center">
            {/* Same order on screen and in the keyboard's: the main action first, the hang-up last. */}
            <div className="col-span-2 @xl:col-span-1 [&>*]:w-full">{admit}</div>
            <div className="[&>*]:w-full">{reject}</div>
            <div>
              <button type="button" onClick={() => residentDirectCall.hangUp()} className={clsx(CALL_HANGUP_BUTTON, 'w-full')}>
                <PhoneXMarkIcon aria-hidden="true" className="size-5" />
                Colgar
              </button>
            </div>
          </div>
        </div>
      </footer>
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
