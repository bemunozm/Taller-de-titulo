import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { isActionable } from '@/helpers/notifications'
import { serverNowMs } from '@/helpers/serverClock'
import { usePendingResponses } from '@/hooks/useNotifications'
import { residentDirectCall } from '@/services/residentDirectCall'
import { webSocketService } from '@/services/WebSocketService'

/** Short pattern: "someone wants to talk to you". Only with the app open; no ringtone (autoplay is not allowed). */
const TALK_REQUEST_VIBRATION: readonly number[] = [180, 90, 180]

const SESSION_REQUEST_PREFIX = ['concierge', 'session-request'] as const

function wantsToTalk(data: Record<string, unknown>): boolean {
  return data.visitorWantsToTalk === true
}

/**
 * Glue of the resident's direct calls with the app (mounted once per user, outside the kiosk):
 * - the `<audio playsInline>` where the visitor sounds (activated by the "Hablar" tap);
 * - `concierge:direct_call` from the socket: moves the app's call and refreshes "can talk" of the request
 *   (another resident took it, the call ended);
 * - a new "La visita pide hablar contigo" notice vibrates once (the pop-up already opens by itself);
 * - logging out or leaving hangs up whatever is live.
 */
export function ResidentDirectCallHost() {
  const audioRef = useRef<HTMLAudioElement>(null)
  const queryClient = useQueryClient()
  const { items } = usePendingResponses()
  const alerted = useRef(new Set<string>())

  useEffect(() => {
    residentDirectCall.attachAudio(audioRef.current)
    return () => {
      residentDirectCall.attachAudio(null)
      residentDirectCall.hangUp()
      residentDirectCall.reset()
    }
  }, [])

  useEffect(
    () =>
      webSocketService.onDirectCall((event) => {
        residentDirectCall.handleEvent(event)
        void queryClient.invalidateQueries({ queryKey: [...SESSION_REQUEST_PREFIX] })
      }),
    [queryClient],
  )

  useEffect(() => {
    const nowMs = serverNowMs()
    const fresh = items.filter((item) => item.eventKey === 'intercom.call' && wantsToTalk(item.data) && isActionable(item, nowMs) && !alerted.current.has(item.id))
    if (fresh.length === 0) return
    fresh.forEach((item) => alerted.current.add(item.id))
    // The request detail (`visitorWantsToTalk`, `canTalk`) changed with this notice.
    void queryClient.invalidateQueries({ queryKey: [...SESSION_REQUEST_PREFIX] })
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate([...TALK_REQUEST_VIBRATION])
      } catch {
        // Some browsers throw without a prior gesture: the visible notice is enough.
      }
    }
  }, [items, queryClient])

  return <audio ref={audioRef} autoPlay playsInline className="hidden" aria-hidden="true" />
}
