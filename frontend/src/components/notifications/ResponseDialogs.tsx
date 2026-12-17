import { useEffect, useRef } from 'react'
import { BottomSheet, BottomSheetBody, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { useIsArrivalCardMounted } from '@/hooks/arrivalCardPresence'
import { isActionable, responseKind } from '@/helpers/notifications'
import { usePendingResponses } from '@/hooks/useNotifications'
import { useServerNow } from '@/hooks/useServerNow'
import { serverNowMs } from '@/helpers/serverClock'
import { residentDirectCall } from '@/services/residentDirectCall'
import { ResponseCard, RESPONSE_SURFACE } from './ResponseCard'
import { responseDialog, useIsResponseHeld, useOpenResponseId } from './responseDialogStore'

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

  // El aviso abierto desapareció (se eliminó o ya no existe): no queda un diálogo vacío.
  useEffect(() => {
    if (openId && !item && !responses.isLoading) responseDialog.close()
  }, [openId, item, responses.isLoading])

  // Resuelto o vencido con el diálogo abierto: se ve el resultado y se cierra solo.
  const resolvedByMe = item?.resolvedByMe === true
  useEffect(() => {
    if (!settled || held || !openId) return
    const timer = window.setTimeout(() => responseDialog.close(), resolvedByMe ? SETTLED_CLOSE_BUTTON_MS : SETTLED_CLOSE_OTHER_MS)
    return () => window.clearTimeout(timer)
  }, [settled, held, openId, resolvedByMe])

  // Cerrar el aviso con una llamada directa en curso la cuelga: sin la hoja no queda cómo colgar.
  const close = () => {
    const sessionId = typeof item?.data.sessionId === 'string' ? item.data.sessionId : null
    if (sessionId !== null && residentDirectCall.getState().sessionId === sessionId) residentDirectCall.hangUp()
    responseDialog.close()
  }

  return (
    <BottomSheet open={item !== null} onClose={close} size="md" desktopSurface="surface">
      <BottomSheetHeader title={item?.title || 'Aviso que espera tu respuesta'} closeLabel="Cerrar sin responder" />
      <BottomSheetBody safeArea>
        {item ? (
          <div className={`${RESPONSE_SURFACE} p-2.5`}>
            <ResponseCard item={item} layout="dialog" />
          </div>
        ) : null}
      </BottomSheetBody>
    </BottomSheet>
  )
}
