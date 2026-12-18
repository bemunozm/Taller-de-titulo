import { useCallback, useState } from 'react'
import clsx from 'clsx'
import { EyeSlashIcon, VideoCameraIcon } from '@heroicons/react/24/outline'
import { ConciergeAPI } from '@/api/ConciergeAPI'
import { CameraPlayer } from '@/components/CameraPlayer'
import type { DirectCallEntranceCamera } from '@/helpers/directCall'
import { DIRECT_CALL_CONNECT_TIMEOUT_MS } from '@/helpers/directCall'
import type { WhepNegotiator } from '@/hooks/useWhepStream'
import { DIRECT_CALL_PEER_RETRY_MS, isPeerNotReadyError } from '@/services/directCallTransport'
import type { ResidentCallTone } from './ResidentCallPanel'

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

/**
 * Live view of the visitor's entrance during a direct call (docs/modulos/kiosco-voz-gpt-live.md §17, "Cámaras de
 * la entrada"). Starts on the first camera, in the light sub-stream (phones on 4G), and reuses the camera wall's
 * player with the call's own WHEP route (only the resident who answered, only while the call lives). One camera at a
 * time: switching remounts the player, which closes the previous peer before opening the next. Hiding the video
 * closes it too. Its failures stay inside the player: the call's audio has its own peers and is never touched.
 * No photo button (the `tile` player has none) and nothing is recorded.
 */
export function EntranceCameraViewer({ sessionId, callId, cameras, tone, connected }: EntranceCameraViewerProps) {
  const t = TONES[tone]
  const [selectedId, setSelectedId] = useState<string | null>(cameras[0]?.id ?? null)
  const [hidden, setHidden] = useState(false)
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

  if (hidden) {
    return (
      <button
        type="button"
        onClick={() => setHidden(false)}
        className={clsx('inline-flex min-h-10 items-center gap-2 self-start rounded-full px-3 text-sm font-semibold focus-visible:outline-2', t.chip, t.focus)}
      >
        <VideoCameraIcon aria-hidden="true" className="size-5" />
        Ver la entrada
      </button>
    )
  }

  return (
    <section aria-label="Cámaras de la entrada" className="flex flex-col gap-2">
      <div
        data-testid="entrance-camera-video"
        className="relative h-[min(30svh,calc((100vw-3.5rem)*9/16))] w-full overflow-hidden rounded-xl bg-video sm:h-auto sm:aspect-video"
      >
        {connected ? (
          <CameraPlayer
            key={selected.id}
            cameraId={selected.id}
            name={selected.name}
            variant="tile"
            objectFit="cover"
            quality="sub"
            negotiate={negotiate}
            className="rounded-xl"
          />
        ) : (
          <p className="absolute inset-0 flex items-center justify-center px-4 text-center text-sm font-medium text-white/70">
            El video se abre al conectar la llamada.
          </p>
        )}
      </div>
      <div className="flex items-center gap-2">
        {cameras.length > 1 ? (
          <div role="group" aria-label="Elegir cámara" className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto [scrollbar-width:none]">
            {cameras.map((camera) => {
              const active = camera.id === selected.id
              return (
                <button
                  key={camera.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedId(camera.id)}
                  className={clsx(
                    'min-h-9 shrink-0 rounded-full px-3 text-sm font-semibold whitespace-nowrap transition-colors duration-150 ease-(--ease-out) focus-visible:outline-2 focus-visible:outline-offset-2 motion-reduce:transition-none',
                    active ? t.chipOn : t.chip,
                    t.focus,
                  )}
                >
                  {camera.name}
                </button>
              )
            })}
          </div>
        ) : (
          <span className="min-w-0 flex-1" />
        )}
        <button
          type="button"
          onClick={() => setHidden(true)}
          aria-label="Ocultar video"
          title="Ocultar video"
          className={clsx('flex size-9 shrink-0 items-center justify-center rounded-full focus-visible:outline-2', t.toggle, t.focus)}
        >
          <EyeSlashIcon aria-hidden="true" className="size-5" />
        </button>
      </div>
    </section>
  )
}
