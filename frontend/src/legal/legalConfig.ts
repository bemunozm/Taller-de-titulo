import { z } from 'zod'
import { getConfiguredPrivacyController } from '@/helpers/privacyPolicy'

/**
 * Datos de las partes que completan los textos legales (`[[CLAVE]]`). Salen de UNA variable de build,
 * `VITE_LEGAL_PARTIES`, con un objeto JSON `{ "CLAVE": "valor" }`. Si falta, está vacía o no es un objeto
 * de textos, se ignora entera y cada dato se muestra como "Por completar": la página nunca se cae por ella.
 */
const partiesSchema = z.record(z.string(), z.string())

export type LegalParties = Readonly<Record<string, string>>

/**
 * Datos comerciales o del contrato firmado: NUNCA salen de `VITE_LEGAL_PARTIES` (el bundle es público). Aunque estén
 * en el env se ignoran, y en los textos se pintan como "Según el contrato firmado".
 */
const CONTRACT_ONLY_KEYS: ReadonlySet<string> = new Set([
  'PRECIO',
  'FORMA_DE_PAGO',
  'TOPE_RESPONSABILIDAD',
  'NIVEL_DE_SERVICIO',
  'CANAL_SOPORTE',
  'TIEMPO_RESPUESTA_SOPORTE',
  'PLAZO_CONTRATO',
  'PLAZO_AVISO_TERMINO',
  'PLAZO_DEVOLUCION_DATOS',
  'PLAZO_RETIRO_EQUIPOS',
  'PLAZO_AVISO_CAMBIOS',
  'ORGANO_QUE_AUTORIZA',
  'FECHA_ACUERDO',
  'OPERADOR_REPRESENTANTE',
])

export function isContractOnlyKey(key: string): boolean {
  return CONTRACT_ONLY_KEYS.has(key) || key.startsWith('ESTADO_DPA_')
}

/** Etiqueta legible de cada clave, para el aviso "Por completar: …". */
export const LEGAL_PLACEHOLDER_LABELS: Readonly<Record<string, string>> = {
  ADMINISTRADOR_NOMBRE: 'Nombre del administrador',
  CANAL_SOPORTE: 'Canal de soporte',
  CIUDAD_TRIBUNALES: 'Ciudad de los tribunales',
  COMUNIDAD_DOMICILIO: 'Domicilio de la comunidad',
  COMUNIDAD_NOMBRE: 'Nombre de la comunidad',
  COMUNIDAD_RUT: 'RUT de la comunidad',
  CORREO_PRIVACIDAD: 'Correo de privacidad',
  DELEGADO_PROTECCION_DATOS: 'Delegado de protección de datos',
  ESTADO_DPA_CLOUDFLARE: 'Estado del acuerdo de tratamiento con Cloudflare',
  ESTADO_DPA_NETCUP: 'Estado del acuerdo de tratamiento con netcup',
  ESTADO_DPA_RESEND: 'Estado del acuerdo de tratamiento con Resend',
  ESTADO_DPA_TAILSCALE: 'Estado del acuerdo de tratamiento con Tailscale',
  FECHA_ACUERDO: 'Fecha del acuerdo',
  FECHA_VIGENCIA: 'Fecha de vigencia',
  FORMA_DE_PAGO: 'Forma de pago',
  NIVEL_DE_SERVICIO: 'Nivel de servicio',
  OPERADOR_CORREO: 'Correo del operador',
  OPERADOR_DOMICILIO: 'Domicilio del operador',
  OPERADOR_RAZON_SOCIAL: 'Razón social del operador',
  OPERADOR_REPRESENTANTE: 'Representante del operador',
  OPERADOR_RUT: 'RUT del operador',
  ORGANO_QUE_AUTORIZA: 'Órgano que autoriza',
  PLAZO_AVISO_CAMBIOS: 'Plazo de aviso de cambios',
  PLAZO_AVISO_TERMINO: 'Plazo de aviso de término',
  PLAZO_CONTRATO: 'Plazo del contrato',
  PLAZO_DEVOLUCION_DATOS: 'Plazo de devolución de datos',
  PLAZO_RESPALDOS: 'Plazo de las copias de respaldo',
  PLAZO_RETIRO_EQUIPOS: 'Plazo de retiro de equipos',
  PRECIO: 'Precio',
  REGION_ALMACENAMIENTO_IMAGENES: 'Región del almacenamiento de imágenes',
  TIEMPO_RESPUESTA_SOPORTE: 'Tiempo de respuesta del soporte',
  TOPE_RESPONSABILIDAD: 'Tope de responsabilidad',
}

/** "OPERADOR_RUT" → "Operador rut", para una clave que aún no tiene etiqueta propia. */
export function humanizePlaceholderKey(key: string): string {
  const text = key.toLowerCase().replace(/_/g, ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function getPlaceholderLabel(key: string): string {
  return Object.hasOwn(LEGAL_PLACEHOLDER_LABELS, key) ? LEGAL_PLACEHOLDER_LABELS[key] : humanizePlaceholderKey(key)
}

/** Objeto de `VITE_LEGAL_PARTIES` ya validado; `{}` si falta o es inválido. Las claves vacías se descartan. */
export function parseLegalParties(raw: unknown): Record<string, string> {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return {}
  }
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return {}
  }
  const parsed = partiesSchema.safeParse(json)
  if (!parsed.success) {
    return {}
  }
  const parties: Record<string, string> = {}
  for (const [key, value] of Object.entries(parsed.data)) {
    const trimmed = value.trim()
    if (trimmed !== '' && !isContractOnlyKey(key)) {
      parties[key] = trimmed
    }
  }
  return parties
}

/**
 * Datos vigentes. Orden de prioridad: `VITE_LEGAL_PARTIES` > respaldos de las variables de privacidad
 * (`VITE_PRIVACY_CONTROLLER_NAME` → COMUNIDAD_NOMBRE, `VITE_PRIVACY_CONTACT_EMAIL` → CORREO_PRIVACIDAD) > `defaults`
 * del documento (p. ej. la fecha de vigencia de la política). Se lee en cada llamada para que un cambio de env aplique.
 */
export function getLegalParties(
  env: Record<string, unknown> = import.meta.env,
  defaults: Readonly<Record<string, string>> = {},
): LegalParties {
  const controller = getConfiguredPrivacyController(env)
  const fallbacks: Record<string, string> = { ...defaults }
  if (controller.name !== null) {
    fallbacks.COMUNIDAD_NOMBRE = controller.name
  }
  if (controller.contactEmail !== null) {
    fallbacks.CORREO_PRIVACIDAD = controller.contactEmail
  }
  return { ...fallbacks, ...parseLegalParties(env.VITE_LEGAL_PARTIES) }
}
