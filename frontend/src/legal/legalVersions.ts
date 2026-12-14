import { PRIVACY_POLICY_ROUTE } from '@/helpers/privacyPolicy'

/**
 * Versiones y rutas de los documentos legales, en un módulo liviano: no importa los textos (`.md`), así que lo
 * pueden usar la aceptación, las guardas, los enlaces y el router sin arrastrar el contenido al bundle principal.
 */

/** Versión de los Términos y Condiciones de Uso (`02-terminos-y-condiciones-de-uso.md`). */
export const TERMS_VERSION = '1.0'

export const LEGAL_INDEX_ROUTE = '/legal'

/** Ruta pública de cada documento. La política conserva `/privacy-policy`: los carteles y códigos QR ya apuntan ahí. */
export const LEGAL_DOCUMENT_ROUTES = {
  privacidad: PRIVACY_POLICY_ROUTE,
  terminos: '/legal/terminos',
  condominios: '/legal/condominios',
  'contrato-de-encargo': '/legal/contrato-de-encargo',
  'autorizacion-biometrica': '/legal/autorizacion-biometrica',
  avisos: '/legal/avisos',
  confidencialidad: '/legal/confidencialidad',
} as const

export type LegalDocumentSlug = keyof typeof LEGAL_DOCUMENT_ROUTES

export const TERMS_ROUTE = LEGAL_DOCUMENT_ROUTES.terminos
