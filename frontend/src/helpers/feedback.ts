import { friendlyErrorMessage } from '@/helpers/friendlyError'
import { ApiError } from '@/helpers/httpErrors'
import { getBuildVersion } from '@/helpers/appVersion'
import type { FeedbackCategory, FeedbackContext } from '@/types/feedback'

export const FEEDBACK_MESSAGE_MAX = 2000

export const FEEDBACK_CATEGORY_OPTIONS: ReadonlyArray<{ value: FeedbackCategory; label: string }> = [
  { value: 'problem', label: 'Algo no funciona' },
  { value: 'idea', label: 'Una idea' },
  { value: 'other', label: 'Otro' },
]

const PATH_MAX = 200
const USER_AGENT_MAX = 300
const APP_VERSION_MAX = 40

interface ContextSource {
  pathname: string
  viewportWidth: number
  viewportHeight: number
  userAgent: string
}

/**
 * Datos técnicos para quien lee el comentario: la pantalla (sin query ni hash, que pueden traer datos de la
 * persona), el tamaño de la ventana, el navegador y la versión de la app si se conoce. Cada campo se recorta
 * al tope del servidor; un campo vacío se omite.
 */
export function buildFeedbackContext(source: ContextSource): FeedbackContext {
  const context: FeedbackContext = {}
  const path = source.pathname.startsWith('/') ? source.pathname.slice(0, PATH_MAX) : ''
  if (path !== '') context.path = path
  const width = Math.round(source.viewportWidth)
  const height = Math.round(source.viewportHeight)
  if (width > 0 && height > 0) context.viewport = `${width}x${height}`
  const userAgent = source.userAgent.trim().slice(0, USER_AGENT_MAX)
  if (userAgent !== '') context.userAgent = userAgent
  const version = getBuildVersion()
  if (version !== null) context.appVersion = version.slice(0, APP_VERSION_MAX)
  return context
}

const SEND_FALLBACK = 'No pudimos enviar tu comentario. Inténtalo de nuevo en unos minutos.'
const UNAVAILABLE = 'Por ahora no podemos recibir comentarios. Inténtalo de nuevo en un rato.'

/** El texto de un error al enviar: el del servidor si es legible (429, 502, 503) y, si no, uno propio. */
export function describeFeedbackError(error: unknown): string {
  const status = error instanceof ApiError ? error.status : null
  return friendlyErrorMessage(error, status === 502 || status === 503 ? UNAVAILABLE : SEND_FALLBACK)
}
