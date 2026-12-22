import { useEffect, useRef } from 'react'
import { BottomSheet, BottomSheetBody, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { useIsArrivalCardMounted } from '@/hooks/arrivalCardPresence'
import { isActionable, responseKind } from '@/helpers/notifications'
import { usePendingResponses } from '@/hooks/useNotifications'
import { useServerNow } from '@/hooks/useServerNow'
import { useMatchMedia } from '@/hooks/useMatchMedia'
import { serverNowMs } from '@/helpers/serverClock'
import { residentDirectCall, useResidentDirectCall } from '@/services/residentDirectCall'
import { ResponseCard, RESPONSE_SURFACE } from './ResponseCard'
import { responseDialog, useIsResponseHeld, useOpenResponseId } from './responseDialogStore'

/** Desde aquí el pop-up de una llamada con video se muestra como diálogo centrado (antes, hoja inferior). */
const CALL_DIALOG_QUERY = '(min-width: 768px) and (min-height: 501px)'
/** Celular apaisado: la llamada ocupa toda la pantalla (video a la izquierda, datos y acciones a la derecha). */
const SHORT_LANDSCAPE_QUERY = '(max-height: 500px) and (orientation: landscape)'

/**
 * Si el kiosco de la última llamada tenía cámaras de la entrada. El servidor las entrega al tomar la llamada, así que
 * antes de saberlo se usa esto (al principio, que sí): el pop-up no cambia de ancho entre "tomando" y "sonando".
 */
let lastCallHadCameras = true

/** Cuánto se queda a la vista el resultado antes de cerrarse solo: lo que respondió la persona / lo que resolvió otra. */
export const SETTLED_CLOSE_BUTTON_MS = 1600
export const SETTLED_CLOSE_OTHER_MS = 4500

/**
 * Pop-up de los avisos que piden respuesta: salta cuando llega uno con la app abierta (hoja inferior
 * en celular, diálogo en PC) y se alimenta de los mismos datos que las tarjetas de "Esperan tu
 * respuesta". Cada aviso salta una sola vez; si se cierra sin responder no se pierde: sigue en esa
 * sección y la campana lo indica. Si otra persona responde o vence mientras está abierto, muestra el
 * resultado y se cierra solo.
 */
export function ResponseDialogs() {
  const responses = usePendingResponses()
  const openId = useOpenResponseId()
  const isArrivalCardMounted = useIsArrivalCardMounted()
  const now = useServerNow(1000)
  const shown = useRef(new Set<string>())
  const held = useIsResponseHeld(openId ?? '')
  const items = responses.items
  const item = openId ? (items.find((candidate) => candidate.id === openId) ?? null) : null
  const settled = item !== null && !isActionable(item, now.getTime())
  // Con una llamada directa en curso el pop-up pasa a ser la consola de la llamada: el video manda, así que se ensancha.
  const callSessionId = typeof item?.data.sessionId === 'string' ? item.data.sessionId : ''
  const call = useResidentDirectCall(callSessionId)
  // Mientras la llamada de esa sesión viva el pop-up es su consola, aunque el aviso venza o salga de la lista: "Colgar"
  // siempre a mano y el micrófono nunca queda abierto sin hoja.
  const inCall =
    item !== null && responseKind(item) === 'intercom' && call !== null && (call.phase === 'starting' || call.phase === 'ringing' || call.phase === 'connected')
  const shortLandscape = useMatchMedia(SHORT_LANDSCAPE_QUERY, false)
  useEffect(() => {
    if (call !== null && call.phase !== 'starting' && call.phase !== 'idle') lastCallHadCameras = call.entranceCameras.length > 0
  }, [call])
  // Sin cámaras no hay nada que ensanchar; se sabe al tomar la llamada, y hasta entonces vale lo de la última.
  const wide = inCall && (call.phase === 'starting' ? lastCallHadCameras : call.entranceCameras.length > 0)
  // Sesión de la última llamada vista, por si el aviso desaparece de la lista con la llamada viva.
  const lastSessionId = useRef('')
  if (callSessionId !== '') lastSessionId.current = callSessionId

  // Salto automático: el siguiente aviso vigente que no se haya mostrado todavía.
  useEffect(() => {
    if (openId) {
      shown.current.add(openId)
      return
    }
    const nowMs = serverNowMs()
    const next = items.find((candidate) => {
      if (shown.current.has(candidate.id) || !isActionable(candidate, nowMs)) return false
      const kind = responseKind(candidate)
      if (kind === 'guardian') return false
      // La vista de visitas atiende las llamadas del citófono con su propia tarjeta.
      return !(kind === 'intercom' && isArrivalCardMounted)
    })
    if (next) {
      shown.current.add(next.id)
      responseDialog.open(next.id)
    }
  }, [items, openId, isArrivalCardMounted])

  // El aviso abierto desapareció (se eliminó o ya no existe): no queda un diálogo vacío, ni una llamada sin hoja.
  useEffect(() => {
    if (!openId || item || responses.isLoading) return
    if (lastSessionId.current !== '' && residentDirectCall.getState().sessionId === lastSessionId.current) residentDirectCall.hangUp()
    responseDialog.close()
  }, [openId, item, responses.isLoading])

  // Resuelto o vencido con el diálogo abierto: se ve el resultado y se cierra solo.
  const resolvedByMe = item?.resolvedByMe === true
  useEffect(() => {
    // Con la llamada viva no se cierra (se cerraría sin colgar): se cierra cuando termine.
    if (!settled || held || !openId || inCall) return
    const timer = window.setTimeout(() => responseDialog.close(), resolvedByMe ? SETTLED_CLOSE_BUTTON_MS : SETTLED_CLOSE_OTHER_MS)
    return () => window.clearTimeout(timer)
  }, [settled, held, openId, resolvedByMe, inCall])

  // Cerrar el aviso con una llamada directa en curso la cuelga: sin la hoja no queda cómo colgar.
  const close = () => {
    const sessionId = typeof item?.data.sessionId === 'string' ? item.data.sessionId : null
    if (sessionId !== null && residentDirectCall.getState().sessionId === sessionId) residentDirectCall.hangUp()
    responseDialog.close()
  }

  return (
    <BottomSheet
      open={item !== null}
      onClose={close}
      size={wide ? 'media' : 'md'}
      desktopQuery={inCall ? CALL_DIALOG_QUERY : undefined}
      desktopSurface="surface"
      mobileLayout={inCall && shortLandscape ? 'fullscreen' : 'sheet'}
      className={inCall ? 'max-md:h-[min(92dvh,100%)]' : undefined}
    >
      <BottomSheetHeader title={item?.title || 'Aviso que espera tu respuesta'} closeLabel="Cerrar sin responder" />
      {/* El mismo árbol con y sin llamada (solo cambian las clases): la tarjeta no se remonta y conserva su estado
          (respuesta en curso, aviso de "no se abrió", error). */}
      <BottomSheetBody
        safeArea
        className={inCall ? 'flex flex-col overflow-hidden! px-0! pb-0!' : undefined}
      >
        {item ? (
          <div className={inCall ? 'contents' : `${RESPONSE_SURFACE} p-2.5`}>
            <ResponseCard key={item.id} item={item} layout="dialog" />
          </div>
        ) : null}
      </BottomSheetBody>
    </BottomSheet>
  )
}
