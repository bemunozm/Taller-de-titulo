import { useQuery } from '@tanstack/react-query'
import { ConciergeAPI, type SessionRequestDetail } from '@/api/ConciergeAPI'
import { useAuth } from '@/hooks/useAuth'

export const sessionRequestKey = (userId: string | undefined, sessionId: string) =>
  ['concierge', 'session-request', userId, sessionId] as const

/**
 * Quién llama del citófono (nombre, patente completa y casa), pedido por la sesión. Si falla, quien
 * muestra la tarjeta sigue con lo que trae el aviso (nombre y patente enmascarada).
 */
export function useSessionRequest(sessionId: string, enabled: boolean = true) {
  const { data: user } = useAuth()
  return useQuery<SessionRequestDetail>({
    queryKey: sessionRequestKey(user?.id, sessionId),
    queryFn: () => ConciergeAPI.getSessionRequest(sessionId),
    enabled: enabled && !!user?.id && sessionId !== '',
    staleTime: 30_000,
    retry: false,
  })
}
