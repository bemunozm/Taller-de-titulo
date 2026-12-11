/**
 * Contenido "de datos" de la política de privacidad pública (art. 14 ter,
 * Ley 21.719) y del aviso previo al micrófono del kiosko. Contrato de
 * contenido: `docs/modulos/privacidad-ley-21719.md` (§3 plazos, §5.2 aviso
 * del kiosko, §5.3 secciones de la política).
 */

/** Ruta pública (sin sesión) de la política de privacidad. */
export const PRIVACY_POLICY_ROUTE = '/privacy-policy'

/** `/my-profile#privacidad` abre el perfil en "Privacidad y mis datos". */
export const PROFILE_PRIVACY_HASH = '#privacidad'
export const PROFILE_PRIVACY_PATH = `/my-profile${PROFILE_PRIVACY_HASH}`

/**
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
export const PRIVACY_POLICY_VERSION = '5.0'
/** Fecha de vigencia de esta versión, para `<time dateTime>`. */
export const PRIVACY_POLICY_EFFECTIVE_DATE = '2026-12-10'
export const PRIVACY_POLICY_EFFECTIVE_DATE_LABEL = '10 de diciembre de 2026'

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
} as const

export type RetentionKey = keyof typeof RETENTION_DAYS

/** Retención de los logs de monitoreo de abuso del proveedor de IA (OpenAI). */
export const AI_PROVIDER_ABUSE_LOG_DAYS = 30

/** Plazo legal de respuesta a una solicitud de derechos (días corridos, prorrogable una vez). */
export const RIGHTS_RESPONSE_DAYS = 30

export interface RetentionRule {
  key: RetentionKey | 'audio'
  data: string
  detail: string
  /** Qué pasa al vencer el plazo. */
  action: string
  /** `null`: el dato no se almacena (audio de las llamadas). */
  days: number | null
  /** Desde cuándo corre el plazo. */
  from: string
  /** Texto de la columna "Plazo" cuando no hay un número de días (ninguna fila lo usa hoy). */
  periodLabel?: string
}

export const RETENTION_RULES: readonly RetentionRule[] = [
  {
    key: 'images',
    data: 'Imágenes',
    detail: 'Recortes y fotogramas del lector de patentes, y fotos de eventos de seguridad y del registro de personas (incluido el recorte del rostro, si está activo)',
    action: 'Se borra la imagen; el registro queda sin foto',
    days: RETENTION_DAYS.images,
    from: 'desde la captura',
  },
  {
    key: 'lprLocalFrames',
    data: 'Fotogramas en el equipo del acceso',
    detail: 'Copia local que guarda el equipo del lector de patentes',
    action: 'Se borran',
    days: RETENTION_DAYS.lprLocalFrames,
    from: 'desde la captura',
  },
  {
    key: 'visits',
    data: 'Datos del visitante',
    detail: 'Nombre, RUT, teléfono, patente, motivo y código QR de la visita',
    action: 'Se anonimizan',
    days: RETENTION_DAYS.visits,
    from: 'desde que la visita termina',
  },
  {
    key: 'conciergeSessions',
    data: 'Llamadas con la asistente',
    detail: 'Datos del visitante y registro de la conversación con el conserje digital',
    action: 'Se anonimizan',
    days: RETENTION_DAYS.conciergeSessions,
    from: 'desde que termina la llamada',
  },
  {
    key: 'accessLogs',
    data: 'Registros de acceso',
    detail: 'Patentes detectadas, intentos de ingreso y su motivo',
    action: 'Se anonimizan; quedan solo estadísticas',
    days: RETENTION_DAYS.accessLogs,
    from: 'desde el registro',
  },
  {
    key: 'anomalies',
    data: 'Eventos de seguridad',
    detail: 'Anomalías detectadas por las cámaras y su análisis',
    action: 'Se borran',
    days: RETENTION_DAYS.anomalies,
    from: 'desde el evento',
  },
  {
    key: 'pedestrianLog',
    data: 'Registro de personas que cruzan la puerta',
    detail:
      'Hora, dirección (entró o salió) y cámara de cada paso. No incluye nombres: el registro del paso no identifica a la persona (el resultado de la comparación de rostros, si está activa en esa cámara, se guarda aparte)',
    action: 'Se borra',
    days: RETENTION_DAYS.pedestrianLog,
    from: 'desde el paso',
  },
  {
    key: 'notifications',
    data: 'Notificaciones',
    detail: 'Avisos enviados a residentes, que incluyen datos del visitante',
    action: 'Se borran',
    days: RETENTION_DAYS.notifications,
    from: 'desde el envío',
  },
  {
    key: 'pendingActions',
    data: 'Solicitudes de aprobación',
    detail: 'Acciones de la asistente que esperaban la decisión de una persona',
    action: 'Se borran, salvo las que siguen pendientes',
    days: RETENTION_DAYS.pendingActions,
    from: 'desde que se crean',
  },
  {
    key: 'audit',
    data: 'Registro de auditoría',
    detail:
      'Quién hizo cada acción, con su dirección IP y su navegador, con fines de seguridad; los demás datos personales de los cambios van ocultos',
    action: 'Se borra',
    days: RETENTION_DAYS.audit,
    from: 'desde el registro',
  },
  {
    key: 'systemLogs',
    data: 'Registros técnicos del servidor',
    detail: 'Errores y eventos de funcionamiento, con teléfonos y patentes enmascarados',
    action: 'Se borran',
    days: RETENTION_DAYS.systemLogs,
    from: 'desde el registro',
  },
  {
    key: 'disabledUsers',
    data: 'Cuenta dada de baja',
    detail: 'Nombre, correo, RUT, teléfono y foto de perfil, y los vehículos de la cuenta',
    action: 'Se anonimiza la cuenta y se borran sus vehículos',
    days: RETENTION_DAYS.disabledUsers,
    from: 'desde la baja',
  },
  {
    key: 'faceInactive',
    data: 'Registro de tu rostro (solo si lo autorizas)',
    detail:
      'Un código numérico y un recorte pequeño por cada toma. Si revocas la autorización, el código se borra en el momento y el recorte también (si el almacenamiento falla, en el siguiente barrido diario)',
    action: 'Se borra',
    days: RETENTION_DAYS.faceInactive,
    from: 'sin actividad registrada en el sistema',
  },
  {
    key: 'faceConsentEvidence',
    data: 'Constancia de tu autorización de rostro',
    detail:
      'Si la revocas, queda marcada como revocada, con su fecha, la versión del texto aceptado, tu edad registrada y el motivo. La dirección IP y el navegador desde los que la diste se conservan mientras la autorización siga vigente y hasta el plazo indicado después de revocarla',
    action: 'Se borran la dirección IP y el navegador; si pides borrar tus datos, se borran de inmediato',
    days: RETENTION_DAYS.faceConsentEvidence,
    from: 'desde que la revocas (dirección IP y navegador)',
  },
  {
    key: 'faceComparison',
    data: 'Resultado de la comparación de rostros',
    detail:
      'Solo en las cámaras donde el condominio activa la comparación. Si el sistema identificó a una persona registrada: a quién (y, si un administrador lo revisó, a quién confirmó), números de parecido, la cámara y la hora. De quien no está registrado: solo que no hubo identificación, el motivo y un número de parecido, sin nombre ni vínculo con ninguna persona',
    action: 'Se borra, junto con la foto del paso. Si revocas tu autorización, se borran de inmediato los resultados asociados a ti',
    days: RETENTION_DAYS.faceComparison,
    from: 'desde el paso',
  },
  {
    key: 'audio',
    data: 'Audio de las llamadas',
    detail: 'Tu voz en el citófono o el kiosko',
    action: 'Se procesa en tiempo real y no se guarda',
    days: null,
    from: 'nunca se almacena',
  },
]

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

/** Columna "Plazo" de la tabla: los días, o el texto propio de la fila cuando no hay un número. */
export function describeRetentionPeriod(rule: Pick<RetentionRule, 'days' | 'periodLabel'>): string {
  return rule.periodLabel ?? formatRetention(rule.days)
}

/** "30 días" / "No se guarda". */
export function formatRetention(days: number | null): string {
  if (days === null) {
    return 'No se guarda'
  }
  return days === 1 ? '1 día' : `${days} días`
}

/** Las 13 secciones del §5.3, en orden: índice, anclas y numeración. */
export const PRIVACY_POLICY_SECTIONS = [
  { id: 'responsable', title: 'Responsable y contacto' },
  { id: 'datos', title: 'Datos que tratamos' },
  { id: 'finalidades', title: 'Para qué los usamos y con qué base legal' },
  { id: 'encargados', title: 'Proveedores que tratan datos por encargo' },
  { id: 'transferencias', title: 'Transferencias internacionales' },
  { id: 'conservacion', title: 'Cuánto tiempo conservamos los datos' },
  { id: 'seguridad', title: 'Medidas de seguridad' },
  { id: 'derechos', title: 'Tus derechos y cómo ejercerlos' },
  { id: 'reclamo', title: 'Reclamo ante la Agencia' },
  { id: 'fuentes', title: 'De dónde obtenemos los datos' },
  { id: 'decisiones', title: 'Decisiones automatizadas' },
  { id: 'biometria', title: 'Reconocimiento facial solo con tu autorización' },
  { id: 'version', title: 'Versión y cambios' },
] as const

export type PrivacySectionId = (typeof PRIVACY_POLICY_SECTIONS)[number]['id']

export interface PrivacySection {
  id: PrivacySectionId
  title: string
  /** "01" … "13". */
  number: string
}

export function getPrivacySection(id: PrivacySectionId): PrivacySection {
  const index = PRIVACY_POLICY_SECTIONS.findIndex((section) => section.id === id)
  return {
    id,
    title: PRIVACY_POLICY_SECTIONS[index].title,
    number: String(index + 1).padStart(2, '0'),
  }
}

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

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function readEnvString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * Responsable (la administración del condominio) y su correo de contacto,
 * desde `VITE_PRIVACY_CONTROLLER_NAME` / `VITE_PRIVACY_CONTACT_EMAIL`. Se lee
 * en cada llamada (no al cargar el módulo) para que un cambio de env aplique.
 */
export function getPrivacyController(env: Record<string, unknown> = import.meta.env): PrivacyController {
  const email = readEnvString(env.VITE_PRIVACY_CONTACT_EMAIL)
  return {
    name: readEnvString(env.VITE_PRIVACY_CONTROLLER_NAME) ?? DEFAULT_PRIVACY_CONTROLLER_NAME,
    contactEmail: email !== null && EMAIL_PATTERN.test(email) ? email : null,
  }
}

// --- Kiosko: aviso previo al micrófono (§5.2) ---

/** El texto del §5.2, por oraciones (el kiosko las muestra con un ícono cada una). */
export const KIOSK_PRIVACY_NOTICE_PARTS = [
  'Vas a hablar con Sofía, una asistente de inteligencia artificial.',
  'Para gestionar tu visita, tu voz se procesa en tiempo real con un proveedor de IA (OpenAI, EE.UU.).',
  `Registramos tu nombre, RUT, teléfono, patente y motivo, que se conservan ${RETENTION_DAYS.visits} días.`,
] as const

export const KIOSK_PRIVACY_NOTICE = KIOSK_PRIVACY_NOTICE_PARTS.join(' ')

/** URL absoluta de la política, para el QR del kiosko. */
export function getPrivacyPolicyUrl(origin: string = window.location.origin): string {
  return new URL(PRIVACY_POLICY_ROUTE, origin).toString()
}

/** URL corta y legible ("condominio.cl/privacy-policy") para escribirla a mano. */
export function getPrivacyPolicyDisplayUrl(origin: string = window.location.origin): string {
  const { host } = new URL(origin)
  return `${host}${PRIVACY_POLICY_ROUTE}`
}
