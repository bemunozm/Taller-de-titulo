import { useMutation, useQuery } from '@tanstack/react-query'
import { getFeedbackAvailability, sendFeedback } from '@/api/FeedbackAPI'
import type { FeedbackPayload } from '@/types/feedback'

export const FEEDBACK_AVAILABILITY_KEY = ['feedback', 'availability'] as const

/**
 * ¿Se ofrece "Enviar comentarios"? Solo con una respuesta afirmativa del servidor: mientras carga, si la consulta
 * falla o si dice que no, la entrada no aparece en ningún lugar.
 */
export function useFeedbackAvailability(): boolean {
  const { data } = useQuery({
    queryKey: FEEDBACK_AVAILABILITY_KEY,
    queryFn: getFeedbackAvailability,
    retry: false,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  })
  return data === true
}

export function useSendFeedback() {
  return useMutation<void, Error, FeedbackPayload>({ mutationFn: sendFeedback })
}
