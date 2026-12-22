import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import { EyeSlashIcon, VideoCameraIcon } from '@heroicons/react/24/outline'
import { ConciergeAPI } from '@/api/ConciergeAPI'
import { CameraPlayer } from '@/components/CameraPlayer'
import type { DirectCallEntranceCamera } from '@/helpers/directCall'
import { DIRECT_CALL_CONNECT_TIMEOUT_MS } from '@/helpers/directCall'
import type { WhepNegotiator } from '@/hooks/useWhepStream'
import { DIRECT_CALL_PEER_RETRY_MS, isPeerNotReadyError } from '@/services/directCallTransport'
import type { ResidentCallTone } from './ResidentCallPanel'

/**
 * - `inline`: dentro de una tarjeta (lista de avisos, vista de visitas): marco compacto con chips.
 * - `stage`: la consola de la llamada en el pop-up: el video a todo el ancho y el selector segmentado debajo.
 */
export type EntranceCameraLayout = 'inline' | 'stage'

const TONES: Record<ResidentCallTone, { chip: string; chipOn: string; toggle: string; focus: string }> = {
  surface: {
    chip: 'bg-surface text-fg-muted ring-1 ring-hairline pointer-fine:hover:text-fg',
    chipOn: 'bg-fg text-bg ring-1 ring-fg',
    toggle: 'text-fg-muted pointer-fine:hover:text-fg',
    focus: 'focus-visible:outline-accent',
  },
  pass: {
    chip: 'bg-white/10 text-pass-tone-muted pointer-fine:hover:text-white',
    chipOn: 'bg-white text-[#0b1f33]',
    toggle: 'text-pass-tone-muted pointer-fine:hover:text-white',
    focus: 'focus-visible:outline-white',
  },
}

interface EntranceCameraViewerProps {
  sessionId: string
  callId: string
  cameras: readonly DirectCallEntranceCamera[]
  tone: ResidentCallTone
  /**
   * The call is connected (both sides publish their audio). The backend serves the video only then
   * (`409 peer_not_ready` before): until then the frame waits with a neutral line and nothing is negotiated.
   */
  connected: boolean
  layout?: EntranceCameraLayout
  /** Next to "Ocultar video" (the console puts the microphone state there). */
  trailing?: ReactNode
}

/** Resolves after `ms`, or rejects as soon as `signal` aborts (the player was closed). */
function waitOrAbort(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Most `peer_not_ready` retries of one negotiation: the whole connect window, at the audio's pace. */
const MAX_PEER_NOT_READY_RETRIES = Math.ceil(DIRECT_CALL_CONNECT_TIMEOUT_MS / DIRECT_CALL_PEER_RETRY_MS)

interface CameraSelectorProps {
  cameras: readonly DirectCallEntranceCamera[]
  selectedId: string
  onSelect: (id: string) => void
  tone: ResidentCallTone
  stage: boolean
}

/**
 * Which camera is on screen: a radio group (one choice, arrows move it, Home/End jump), like a native one.
 * Only the checked camera is a tab stop.
 */
function CameraSelector({ cameras, selectedId, onSelect, tone, stage }: CameraSelectorProps) {
  const t = TONES[stage ? 'surface' : tone]
  const radios = useRef<(HTMLButtonElement | null)[]>([])

  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = cameras.length - 1
    let next: number
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = index === last ? 0 : index + 1
        break
      case 'ArrowLeft':
      case 'ArrowUp':
        next = index === 0 ? last : index - 1
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = last
        break
      default:
        return
    }
    event.preventDefault()
    const camera = cameras[next]
    if (!camera) return
    onSelect(camera.id)
    radios.current[next]?.focus()
  }

  return (
    <div
      role="radiogroup"
      aria-label="Elegir cámara"
      className={clsx(
        'flex min-w-0 overflow-x-auto [scrollbar-width:none]',
        stage ? 'w-full gap-1 rounded-xl bg-surface-2 p-1 @xl:w-auto' : 'flex-1 gap-1.5',
      )}
    >
      {cameras.map((camera, index) => {
        const active = camera.id === selectedId
        return (
          <button
            key={camera.id}
            ref={(element) => {
              radios.current[index] = element
            }}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect(camera.id)}
            onKeyDown={(event) => move(event, index)}
            className={clsx(
              'min-h-11 shrink-0 px-3.5 text-sm @max-sm:px-2.5 font-semibold whitespace-nowrap transition-colors duration-150 ease-(--ease-out) focus-visible:outline-2 focus-visible:outline-offset-2 motion-reduce:transition-none',
              stage ? 'rounded-lg' : 'rounded-full',
              stage ? (active ? 'bg-fg text-bg' : 'text-fg-muted pointer-fine:hover:text-fg') : active ? t.chipOn : t.chip,
              t.focus,
            )}
          >
            {camera.name}
          </button>
        )
      })}
    </div>
  )
}

/**
 * Live view of the visitor's entrance during a direct call (docs/modulos/kiosco-voz-gpt-live.md §17, "Cámaras de
 * la entrada"). Starts on the first camera, in the light sub-stream (phones on 4G), and reuses the camera wall's
 * player with the call's own WHEP route (only the resident who answered, only while the call lives). One camera at a
 * time: switching remounts the player, which closes the previous peer before opening the next. Hiding the video
 * closes it too. Its failures stay inside the player: the call's audio has its own peers and is never touched.
 * No photo button (the `tile` player has none) and nothing is recorded.
 */
export function EntranceCameraViewer({ sessionId, callId, cameras, tone, connected, layout = 'inline', trailing }: EntranceCameraViewerProps) {
  const stage = layout === 'stage'
  const t = TONES[stage ? 'surface' : tone]
  const [selectedId, setSelectedId] = useState<string | null>(cameras[0]?.id ?? null)
  const [hidden, setHidden] = useState(false)
  // On a phone the frame fills the height the console leaves it (taller than 16:9, up to 6:5): `cover` there so the
  // picture grows with it (at most a third of the width is trimmed); never `cover` on a frame wider than 16:9.
  const frameRef = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState<'cover' | 'contain'>('contain')
  useEffect(() => {
    const frame = frameRef.current
    if (!stage || frame === null || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const { width, height } = frame.getBoundingClientRect()
      setFit(height > 0 && width / height < 16 / 9 - 0.02 ? 'cover' : 'contain')
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(frame)
    return () => observer.disconnect()
  }, [stage, hidden])
  const selected = cameras.find((camera) => camera.id === selectedId) ?? cameras[0] ?? null

  // The route always serves the light sub-stream (the server decides; the player's quality is not sent).
  // A `409 peer_not_ready` (the backend has not seen the call connected yet) is not an error for the
  // resident: it is retried quietly at the audio's pace, never longer than the connect window.
  const negotiate = useCallback<WhepNegotiator>(
    async ({ cameraId, offer, signal }) => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await ConciergeAPI.watchDirectCallCamera(sessionId, { callId, cameraId, offer, signal })
        } catch (error) {
          if (!isPeerNotReadyError(error) || attempt >= MAX_PEER_NOT_READY_RETRIES) throw error
          await waitOrAbort(DIRECT_CALL_PEER_RETRY_MS, signal)
        }
      }
    },
    [sessionId, callId],
  )

  if (selected === null) return null

  if (hidden && !stage) {
    return (
      <button
        type="button"
        onClick={() => setHidden(false)}
        className={clsx('inline-flex min-h-11 items-center gap-2 self-start rounded-full px-3.5 text-sm font-semibold focus-visible:outline-2', t.chip, t.focus)}
      >
        <VideoCameraIcon aria-hidden="true" className="size-5" />
        Ver la entrada
      </button>
    )
  }

  return (
    <section aria-label="Cámaras de la entrada" className={clsx('flex flex-col', stage ? 'min-h-0 flex-1 gap-3 @xl:flex-none' : 'gap-2')}>
      <div
        ref={frameRef}
        data-testid="entrance-camera-video"
        data-sheet-no-drag=""
        className={clsx(
          'relative w-full overflow-hidden bg-video',
          stage
            ? // Phone: fills what is left (up to 6:5). From a tablet up: 16:9, as tall as the dialog allows.
              'mx-auto min-h-32 flex-1 max-h-[84cqw] @xl:min-h-40 @xl:flex-none @xl:aspect-video @xl:max-h-(--call-video-max)'
            : // In a wide card the frame would grow to the card's width and push "Dejar entrar" below the fold: cap its
              // height to what is left under the page header and above the buttons, and its width to keep 16:9.
              'h-[min(30svh,calc((100vw-3.5rem)*9/16))] rounded-xl sm:mx-auto sm:aspect-video sm:h-auto sm:max-h-[max(14rem,calc(100dvh-34rem))] sm:max-w-[calc(max(14rem,100dvh-34rem)*16/9)] lg:max-h-[calc(100dvh-14rem)] lg:max-w-none',
        )}
      >
        {hidden ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-4 text-center">
            <p className="flex items-center gap-2 text-sm font-medium text-white/70">
              <EyeSlashIcon aria-hidden="true" className="size-5" />
              Video oculto
            </p>
            <button
              type="button"
              onClick={() => setHidden(false)}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-white px-4 text-sm font-semibold text-[#0b1f33] transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white pointer-fine:hover:bg-slate-100 motion-reduce:transition-none motion-reduce:active:scale-100"
            >
              <VideoCameraIcon aria-hidden="true" className="size-5" />
              Ver la entrada
            </button>
          </div>
        ) : connected ? (
          // Keyed by camera: switching remounts the player (closing the old peer) and the new frame fades in.
          <div key={selected.id} className="size-full animate-camera-fade motion-reduce:animate-none">
            <CameraPlayer
              cameraId={selected.id}
              name={selected.name}
              variant="tile"
              objectFit={stage ? fit : 'contain'}
              quality="sub"
              negotiate={negotiate}
              className={stage ? 'rounded-none' : 'rounded-xl'}
            />
          </div>
        ) : (
          <p className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center text-sm font-medium text-white/70">
            <VideoCameraIcon aria-hidden="true" className="size-6" />
            El video se abre al conectar la llamada.
          </p>
        )}
      </div>
      <div className={clsx('flex items-center gap-2', stage && 'flex-wrap px-4 @xl:flex-nowrap @xl:px-5')}>
        {cameras.length > 1 && !hidden ? (
          <CameraSelector cameras={cameras} selectedId={selected.id} onSelect={setSelectedId} tone={tone} stage={stage} />
        ) : null}
        {trailing}
        <span className="min-w-0 flex-1" />
        {hidden ? null : (
          <button
            type="button"
            onClick={() => setHidden(true)}
            aria-label="Ocultar video"
            title="Ocultar video"
            className={clsx(
              'flex shrink-0 items-center justify-center gap-2 rounded-xl text-sm font-semibold focus-visible:outline-2',
              stage ? 'h-11 min-w-11 px-3 pointer-fine:hover:bg-surface-2 @4xl:px-3.5' : 'size-11 rounded-full',
              t.toggle,
              t.focus,
            )}
          >
            <EyeSlashIcon aria-hidden="true" className="size-5" />
            {stage ? <span className="@max-sm:sr-only @xl:@max-4xl:hidden">Ocultar video</span> : null}
          </button>
        )}
      </div>
    </section>
  )
}
