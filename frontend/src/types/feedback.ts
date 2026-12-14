import { z } from 'zod'

/** Comentarios al equipo de Vigilia (`GET /feedback/availability` y `POST /feedback`). */

export const FEEDBACK_CATEGORIES = ['problem', 'idea', 'other'] as const
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number]

export const feedbackAvailabilitySchema = z.object({ enabled: z.boolean() })

export const feedbackReceivedSchema = z.object({ received: z.literal(true) })

/** Datos técnicos opcionales; cada uno respeta el tope que valida el servidor. */
export interface FeedbackContext {
  /** Ruta de la pantalla, sin query ni hash: empieza con "/" (hasta 200). */
  path?: string
  /** Tamaño de la ventana, por ejemplo "390x844" (hasta 20). */
  viewport?: string
  /** Navegador (hasta 300). */
  userAgent?: string
  /** Versión de la app (hasta 40). */
  appVersion?: string
}

export interface FeedbackPayload {
  category: FeedbackCategory
  /** De 1 a 2000 caracteres. */
  message: string
  context?: FeedbackContext
}
