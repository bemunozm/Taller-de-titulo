/**
 * Constantes de la política de privacidad pública (art. 14 ter, Ley 21.719) y del aviso previo al micrófono
 * del kiosko. El TEXTO de la política vive en `src/legal/documents/01-politica-de-privacidad.md` (fuente única,
 * se pinta con `src/legal/markdown`); aquí quedan los números que deben coincidir con el backend y que el
 * texto referencia con `{{retention.*}}`, `{{aiAbuseLogDays}}`, `{{rightsResponseDays}}` y `{{r2LifecycleDays}}`.
 */

/** Ruta pública (sin sesión) de la política de privacidad. */
export const PRIVACY_POLICY_ROUTE = '/privacy-policy'

/** `/my-profile#privacidad` abre el perfil en "Privacidad y mis datos". */
export const PROFILE_PRIVACY_HASH = '#privacidad'
export const PROFILE_PRIVACY_PATH = `/my-profile${PROFILE_PRIVACY_HASH}`

/**
 * Versión 6.0 (2026-12-14): revisión completa según la Ley 21.719, ahora con los textos en `src/legal/documents`:
 * términos de uso como documento aparte (con su propia aceptación), responsable (la comunidad) y encargado
 * (el operador) identificados, tabla de tratamientos con su base legal, menores, cookies, proveedores nombrados,
 * transferencias con su garantía y autorización del rostro 2.0. Es un cambio de versión mayor: quien aceptó una
 * versión anterior la acepta de nuevo.
 *
 * Versión 5.0 (2026-12-10): se declara el registro opcional del rostro del
 * residente (solo con su autorización, para mayores de 18 años): qué se guarda,
 * por cuánto tiempo y cómo se revoca, y la comparación "en sombra" del rostro de
 * quien cruza una puerta con los rostros registrados, donde el condominio la
 * activa: el resultado solo lo ve la administración, no abre ni avisa nada, y de
 * quien no se registró no se guarda el código del rostro. La sección 12 deja de
 * decir "sin reconocimiento facial". Un tratamiento nuevo es un cambio de
 * versión mayor, y quien ya aceptó una versión anterior la acepta de nuevo.
 *
 * Versión 4.0 (2026-12-09): se declara el recorte del rostro de quien cruza una
 * puerta con registro de personas (opcional, apagado por defecto; no identifica
 * a nadie ni genera plantilla biométrica; mismo plazo que la foto del paso).
 * Un tratamiento nuevo es un cambio de versión mayor.
 *
 * Versión 3.0 (2026-12-05): se agrega el registro de personas en la puerta
 * (bitácora peatonal) y Cloudflare reemplaza a Cloudinary como encargado que
 * almacena las imágenes. Un tratamiento nuevo o un encargado nuevo es un
 * cambio de versión mayor.
 */
export const PRIVACY_POLICY_VERSION = '6.0'
/** Fecha de vigencia de esta versión, para `<time dateTime>`. */
export const PRIVACY_POLICY_EFFECTIVE_DATE = '2026-12-14'
export const PRIVACY_POLICY_EFFECTIVE_DATE_LABEL = '14 de diciembre de 2026'

/**
 * Plazos de conservación por defecto del backend (`RetentionService`, P7 ·
 * `RETENTION_*_DAYS`). Son el ÚNICO lugar del frontend con estos números: la
 * tabla de la política, el resumen y el aviso del kiosko se derivan de acá.
 * Si el backend se despliega con otros valores, se cambian aquí.
 */
export const RETENTION_DAYS = {
  /** Recortes de patente, frames del LPR y fotos de anomalías (`RETENTION_IMAGES_DAYS`). */
  images: 30,
  /** Frames en el disco del equipo del LPR (`LPR_RETENTION_DAYS`). */
  lprLocalFrames: 7,
  /** Datos del visitante en una visita terminal (`RETENTION_VISITS_DAYS`). */
  visits: 90,
  /** Sesiones terminales del conserje digital (`RETENTION_VISITS_DAYS`). */
  conciergeSessions: 90,
  /** Detecciones e intentos de acceso (`RETENTION_ACCESS_LOG_DAYS`). */
  accessLogs: 90,
  /** Anomalías (`RETENTION_ANOMALIES_DAYS`). */
  anomalies: 90,
  /** Registro de personas que cruzan la puerta (bitácora peatonal): el registro; su foto cae con `images`. */
  pedestrianLog: 90,
  /** Notificaciones (`RETENTION_NOTIFICATIONS_DAYS`). */
  notifications: 90,
  /** Acciones pendientes terminales (`RETENTION_PENDING_ACTIONS_DAYS`). */
  pendingActions: 90,
  /** Auditoría (`RETENTION_AUDIT_DAYS`). */
  audit: 365,
  /** Logs del sistema (`RETENTION_SYSTEM_LOGS_DAYS`). */
  systemLogs: 30,
  /** Usuario deshabilitado → anonimizado (`RETENTION_DISABLED_USERS_DAYS`). */
  disabledUsers: 30,
  /** Registro del rostro (códigos y recortes) sin actividad registrada en el sistema (`RETENTION_BIOMETRICS_INACTIVE_DAYS`). */
  faceInactive: 365,
  /** Dirección IP y navegador de una autorización de rostro revocada, desde la revocación (`RETENTION_BIOMETRIC_EVIDENCE_DAYS`). */
  faceConsentEvidence: 365,
  /** Resultado de la comparación de rostros de un paso: cae con la foto del paso (`RETENTION_IMAGES_DAYS`). */
  faceComparison: 30,
  /** Solicitudes para sumar a una persona al hogar, rechazadas, canceladas o vencidas (`RETENTION_INVITATIONS_CLOSED_DAYS`). */
  invitationsClosed: 90,
  /** Solicitudes para sumar a una persona al hogar, aprobadas (`RETENTION_INVITATIONS_APPROVED_DAYS`). */
  invitationsApproved: 30,
} as const

export type RetentionKey = keyof typeof RETENTION_DAYS

/**
 * Red de seguridad del almacenamiento de imágenes: la regla de ciclo de vida del bucket borra todo objeto con más
 * de este plazo. Es configuración de infraestructura (no una variable del backend), por eso va como constante.
 */
export const R2_IMAGE_LIFECYCLE_DAYS = 120

/** Retención de los logs de monitoreo de abuso del proveedor de IA (OpenAI). */
export const AI_PROVIDER_ABUSE_LOG_DAYS = 30

/** Plazo legal de respuesta a una solicitud de derechos (días corridos, prorrogable una vez). */
export const RIGHTS_RESPONSE_DAYS = 30

/**
 * Qué entrega "Descargar mis datos" (`GET /auth/me/data-export`, P7.R). Lo
 * demás (registros de acceso, llamadas, imágenes, auditoría) se pide por correo.
 */
export const DATA_EXPORT_CONTENTS: readonly string[] = [
  'Tu perfil: nombre, RUT, correo y teléfono',
  'Tu grupo familiar y tu unidad',
  'Tus vehículos',
  'Las visitas que creaste',
  'Tus notificaciones',
  'Cada autorización de rostro que diste: versión del texto, fechas en que la diste y la revocaste, motivo, edad registrada, declaración de mayoría de edad, y la dirección IP y el navegador mientras se conservan',
  'Tus tomas de rostro activas (posición, calidad y fecha), sin imágenes ni códigos',
  'Los pasos por una cámara con comparación de rostros en que el sistema te propuso o un administrador te confirmó: fecha, cámara y resultado',
]

/** Lo que "Descargar mis datos" no incluye y se pide al correo de contacto. */
export const DATA_EXPORT_EXCLUDED =
  'registros de acceso y de patentes, llamadas con la asistente, imágenes de las cámaras y registros de auditoría'

/**
 * Terceros que reciben la dirección IP del visitante al cargar la aplicación
 * (fuentes tipográficas: `index.html` y `src/index.css`). Un test verifica que
 * todo host externo que carga el frontend esté declarado aquí; si se dejan
 * de cargar (fuentes propias), se quitan de la lista y de la política.
 */
export const THIRD_PARTY_FONT_PROVIDERS: readonly { name: string; hosts: readonly string[]; detail: string }[] = [
  {
    name: 'Google Fonts',
    hosts: ['fonts.googleapis.com', 'fonts.gstatic.com'],
    detail: 'fuentes Outfit y Geist Mono',
  },
  {
    name: 'rsms.me',
    hosts: ['rsms.me'],
    detail: 'fuente Inter',
  },
]

// --- Responsable del tratamiento (configurable por env) ---

export const DEFAULT_PRIVACY_CONTROLLER_NAME = 'La administración del condominio'
/** Respaldo visible cuando `VITE_PRIVACY_CONTACT_EMAIL` falta o no es un correo. */
export const MISSING_PRIVACY_CONTACT_TEXT =
  'Pide el correo de contacto a la administración o a la conserjería del condominio.'

export interface PrivacyController {
  name: string
  /** `null` si `VITE_PRIVACY_CONTACT_EMAIL` falta o no es un correo válido. */
  contactEmail: string | null
}

/**
 * Correo estricto: sin espacios ni los caracteres que en un `mailto:` abren parámetros u otros destinatarios
 * (`? & # % / , ; < > " '` y `\`), de modo que `x@y.cl?bcc=a@b.cl` no es un correo.
 */
const EMAIL_PATTERN = /^[^\s@?&#%/\\,;<>"']+@[^\s@?&#%/\\,;<>"']+\.[^\s@?&#%/\\,;<>"']+$/

function readEnvString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * Lo que `VITE_PRIVACY_CONTROLLER_NAME` / `VITE_PRIVACY_CONTACT_EMAIL` traen de verdad: `null` si faltan (o el
 * correo no lo es). Los textos legales lo usan para saber si hay un dato configurado o hay que mostrar "por completar".
 */
export function getConfiguredPrivacyController(env: Record<string, unknown> = import.meta.env): {
  name: string | null
  contactEmail: string | null
} {
  const email = readEnvString(env.VITE_PRIVACY_CONTACT_EMAIL)
  return {
    name: readEnvString(env.VITE_PRIVACY_CONTROLLER_NAME),
    contactEmail: email !== null && EMAIL_PATTERN.test(email) ? email : null,
  }
}

/**
 * Responsable (la administración del condominio) y su correo de contacto,
 * desde `VITE_PRIVACY_CONTROLLER_NAME` / `VITE_PRIVACY_CONTACT_EMAIL`. Se lee
 * en cada llamada (no al cargar el módulo) para que un cambio de env aplique.
 */
export function getPrivacyController(env: Record<string, unknown> = import.meta.env): PrivacyController {
  const configured = getConfiguredPrivacyController(env)
  return {
    name: configured.name ?? DEFAULT_PRIVACY_CONTROLLER_NAME,
    contactEmail: configured.contactEmail,
  }
}

export function isEmailAddress(value: string): boolean {
  return EMAIL_PATTERN.test(value)
}

/** URL absoluta de la política, para el QR del kiosko. */
export function getPrivacyPolicyUrl(origin: string = window.location.origin): string {
  return new URL(PRIVACY_POLICY_ROUTE, origin).toString()
}

/** URL corta y legible ("condominio.cl/privacy-policy") para escribirla a mano. */
export function getPrivacyPolicyDisplayUrl(origin: string = window.location.origin): string {
  const { host } = new URL(origin)
  return `${host}${PRIVACY_POLICY_ROUTE}`
}
