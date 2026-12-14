import { isAxiosError } from 'axios'
import api from '@/lib/axios'
import { ApiError, toApiError } from '@/helpers/httpErrors'
import {
  feedbackAvailabilitySchema,
  type FeedbackPayload,
} from '@/types/feedback'

const SEND_FAILED = 'No pudimos enviar tu comentario. Inténtalo de nuevo en unos minutos.'
const UNEXPECTED_RESPONSE = 'No pudimos leer la respuesta del servidor. Inténtalo de nuevo.'

/** ¿El condominio recibe comentarios? Sin esto la entrada "Enviar comentarios" no se ofrece. */
export async function getFeedbackAvailability(): Promise<boolean> {
  const { data } = await api.get<unknown>('/feedback/availability')
  const parsed = feedbackAvailabilitySchema.safeParse(data)
  if (!parsed.success) throw new ApiError(UNEXPECTED_RESPONSE, null)
  return parsed.data.enabled
}

/** Envía un comentario al equipo. 202 `{ received: true }`; 429, 502 y 503 traen un mensaje propio del servidor. */
export async function sendFeedback(payload: FeedbackPayload): Promise<void> {
  try {
    // Un 2xx es un comentario aceptado: si el cuerpo no trae `{ received: true }` no se avisa de un fallo que no ocurrió
    // (el panel ofrecería reenviarlo y llegaría duplicado).
    await api.post<unknown>('/feedback', payload)
  } catch (error) {
    // El 400 trae `message: string[]`: se muestra el primero (el servidor ya los escribe en español).
    if (isAxiosError(error) && error.response?.status === 400) {
      const raw: unknown = error.response.data?.message
      const first = Array.isArray(raw) ? raw.find((part): part is string => typeof part === 'string' && part.trim() !== '') : undefined
      throw new ApiError(first ?? SEND_FAILED, 400)
    }
    throw toApiError(error, SEND_FAILED, {}, { keepRateLimitMessage: true })
  }
}
