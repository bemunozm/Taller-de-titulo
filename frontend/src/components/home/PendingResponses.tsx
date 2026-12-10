import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ResponsesSection } from '@/components/notifications/ResponsesSection'
import { serverNowMs } from '@/helpers/serverClock'
import { dropSettledResponses } from '@/helpers/notificationsCache'
import { useAuth } from '@/hooks/useAuth'
import { usePendingResponses } from '@/hooks/useNotifications'
import { useServerNow } from '@/hooks/useServerNow'

/**
 * "Esperan tu respuesta" arriba de Inicio cuando hay una visita o un vehículo que responder. Es el
 * mismo bloque, en vivo, que muestra Avisos: se reutiliza, no se vuelve a armar. Al salir de Inicio, lo
 * ya resuelto o vencido deja de mostrarse.
 */
export function PendingResponses() {
  const { items } = usePendingResponses()
  const now = useServerNow(1000)
  const queryClient = useQueryClient()
  const { data: user } = useAuth()
  const userId = user?.id

  useEffect(() => () => dropSettledResponses(queryClient, userId, serverNowMs()), [queryClient, userId])

  if (items.length === 0) return null
  return <ResponsesSection items={items} nowMs={now.getTime()} variant="panel" />
}
