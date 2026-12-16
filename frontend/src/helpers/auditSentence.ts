import { getAuditModuleLabel, type AuditLogRow } from '@/types/audit'
import { buildAuditDiff, softenMask, summarizeDiff } from './auditDiff'
import { chileDayKey } from './chileTime'
import { formatCount, formatDayShort } from './metricsFormat'
import { parseUserAgent } from './userAgent'

/**
 * Cada registro como una frase: "Carla Rojas cambió la cámara Portón 1". Sale de módulo +
 * acción + tipo de entidad + rótulo + descripción. Lo que no está previsto cae en un
 * respaldo que usa la descripción del servidor; nunca se muestra texto técnico crudo.
 */

export interface SentencePart {
  text: string
  strong?: boolean
}

export interface AuditSentence {
  parts: SentencePart[]
  /** La frase en texto plano (título del detalle, exportación, nombre accesible). */
  plain: string
  /** Segunda línea corta; `null` si no hay nada útil que agregar. */
  detail: string | null
  /** La operación falló: no se completó. */
  failed: boolean
}

const plainPart = (text: string): SentencePart => ({ text })
const strongPart = (text: string): SentencePart => ({ text, strong: true })

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalize(text: string | null | undefined): string {
  return (text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

/** ¿Falló? La descripción termina en "- FAILED: …" o la respuesta fue un error HTTP. */
export function isFailedLog(log: Pick<AuditLogRow, 'description' | 'metadata'>): boolean {
  if (log.description !== null && log.description.includes('FAILED')) return true
  const status = log.metadata?.statusCode
  return typeof status === 'number' && status >= 400
}

// --- Áreas -----------------------------------------------------------------

/** Etiqueta de cada área en el filtro (un módulo del servidor = una opción). */
const AREA_FILTER_LABELS: Record<string, string> = {
  AUTH: 'Acceso y sesiones',
  USERS: 'Personas',
  ROLES: 'Roles',
  PERMISSIONS: 'Permisos',
  FAMILIES: 'Familias',
  CAMERAS: 'Cámaras',
  STREAMS: 'Video en vivo',
  VISITS: 'Visitas',
  VEHICLES: 'Vehículos',
  DETECTIONS: 'Detecciones',
  DIGITAL_CONCIERGE: 'Portón y citófono',
  PRIVACY: 'Privacidad',
  UNITS: 'Unidades',
  BIOMETRICS: 'Reconocimiento facial',
}

export function areaFilterLabel(module: string): string {
  return AREA_FILTER_LABELS[module] ?? getAuditModuleLabel(module)
}

const GATE_ENTITY_TYPES: ReadonlyArray<string> = ['ManualAccessOpen', 'DoorOpenCommand', 'DoorOpenHold', 'DoorOpenRejected']

/** Etiqueta del área en la fila: más fina que el filtro (el portón y las visitas del kiosco no son "Conserje"). */
export function rowAreaLabel(log: Pick<AuditLogRow, 'module' | 'action' | 'entityType'>): string {
  if (log.module === 'AUTH') {
    return log.entityType === 'ApiKey' ? 'Claves de servicio' : 'Sesiones'
  }
  if (log.module === 'DIGITAL_CONCIERGE') {
    if (log.entityType !== null && GATE_ENTITY_TYPES.includes(log.entityType)) return 'Portón'
    if (log.action === 'VISIT_QR_VALIDATE') return 'Visitas'
    return 'Módulos'
  }
  return areaFilterLabel(log.module)
}

// --- Piezas de las frases ----------------------------------------------------

interface Context {
  log: AuditLogRow
  actor: string | null
  label: string | null
  description: string
  newValue: Record<string, unknown> | null
}

interface Phrase {
  /** `actor`: empieza con quien lo hizo (o "El sistema"). `none`: la frase ya trae su sujeto. */
  subject: 'actor' | 'none'
  parts: SentencePart[]
  detail?: string | null
}

function named(prefix: string, label: string | null, bare: string): SentencePart[] {
  return label ? [plainPart(`${prefix} `), strongPart(label)] : [plainPart(bare)]
}

/** "Unidad A-101" se dice "de la Unidad A-101"; cualquier otro rótulo va entre paréntesis. */
function withUnit(base: string, label: string | null, link: string): SentencePart[] {
  if (!label) return [plainPart(base)]
  if (label.toLowerCase().startsWith('unidad')) return [plainPart(`${base} ${link} `), strongPart(label)]
  return [plainPart(`${base} (`), strongPart(label), plainPart(')')]
}

type DoorKind = 'gate' | 'door' | 'unknown'

function doorKind(ctx: Context): DoorKind {
  const text = normalize(ctx.log.entityLabel)
  if (text.includes('porton')) return 'gate'
  if (text.includes('puerta')) return 'door'
  const access = ctx.newValue?.accessType
  if (access === 'vehicular') return 'gate'
  if (access === 'pedestrian') return 'door'
  return 'unknown'
}

const DOOR_NAMES: Record<DoorKind, { the: string; of: string }> = {
  gate: { the: 'el portón', of: 'del portón' },
  door: { the: 'la puerta peatonal', of: 'de la puerta peatonal' },
  unknown: { the: 'el acceso', of: 'del acceso' },
}

const DOOR_OPEN_SOURCES: Record<string, string> = {
  manual: 'Desde la web',
  lpr: 'Por el lector de patentes',
  'lpr-approval': 'Aprobada por la conserjería',
  agent_tool: 'Pedida por el asistente de voz',
  concierge_response: 'Respuesta de un residente',
  kiosk_qr: 'Con el código QR del kiosco',
  kiosk: 'Con el código QR del kiosco',
}

/** Cuánto se esperó, "2,4 s". */
function formatMillis(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (value < 1000) return `${Math.round(value)} ms`
  return `${(value / 1000).toFixed(1).replace('.', ',')} s`
}

const HOLD_TEXT: Record<string, { sentence: string; detail: string | null }> = {
  held: { sentence: 'El portón esperó para abrir: había una persona en la puerta peatonal', detail: 'Apertura retenida' },
  joined: { sentence: 'Se sumó a una apertura del portón que ya estaba en espera', detail: null },
  released: { sentence: 'El portón se abrió tras esperar que la puerta peatonal quedara libre', detail: 'Apertura liberada' },
  'cancelled-timeout': { sentence: 'Se canceló la apertura del portón: la persona no salió de la puerta peatonal', detail: 'Se agotó la espera' },
  'cancelled-no-signal': { sentence: 'Se canceló la apertura del portón: sin señal de la cámara de seguridad', detail: 'Sin señal de la cámara' },
  failed: { sentence: 'No se pudo abrir el portón después de esperar', detail: 'No se pudo emitir la orden' },
  aborted: { sentence: 'Se anuló la apertura del portón que estaba en espera', detail: null },
}

const QR_DENIAL: Record<string, string> = {
  invalid: 'Código no válido',
  not_yet_valid: 'Aún no es la hora de la visita',
  expired: 'El código venció',
  already_inside: 'La visita ya estaba dentro',
  no_uses_left: 'El código ya no tiene usos',
  host_inactive: 'La persona que invitó no está activa',
  too_many_attempts: 'Demasiados intentos seguidos',
}

const LOGIN_REASONS: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: 'Correo o contraseña incorrectos',
  INVALID_PASSWORD: 'Contraseña incorrecta',
  USER_NOT_FOUND: 'No existe una cuenta con ese correo',
  EMAIL_NOT_VERIFIED: 'La cuenta aún no está activada',
  INVALID_EMAIL: 'El correo no es válido',
  ACCOUNT_DISABLED: 'La cuenta está deshabilitada',
  too_many_attempts: 'Demasiados intentos seguidos',
}

function userAgentLabel(ctx: Context): string | null {
  return parseUserAgent(ctx.log.metadata?.userAgent).label
}

/** Cuánto estuvo caído un módulo ("4 s", "2 min"). */
function downFor(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  const seconds = Math.round(value / 1000)
  return seconds < 120 ? `${seconds} s` : `${Math.round(seconds / 60)} min`
}

// --- Resolución por módulo ---------------------------------------------------

function resolveAuth(ctx: Context): Phrase | null {
  const { log, label } = ctx
  switch (log.action) {
    case 'LOGIN':
      return { subject: 'actor', parts: [plainPart('inició sesión')], detail: userAgentLabel(ctx) }
    case 'LOGOUT':
      return { subject: 'actor', parts: [plainPart('cerró sesión')], detail: userAgentLabel(ctx) }
    case 'LOGIN_FAILED': {
      const email = typeof ctx.newValue?.attemptedEmail === 'string' ? softenMask(ctx.newValue.attemptedEmail) : null
      const reason = typeof ctx.newValue?.reason === 'string' ? LOGIN_REASONS[ctx.newValue.reason] : undefined
      return {
        subject: 'none',
        parts: email ? [plainPart('Alguien intentó entrar con '), strongPart(email)] : [plainPart('Alguien intentó iniciar sesión sin lograrlo')],
        detail: reason ?? 'No pudo entrar',
      }
    }
    case 'PASSWORD_CHANGE':
      return { subject: 'actor', parts: [plainPart('cambió su contraseña')], detail: userAgentLabel(ctx) }
    case 'PASSWORD_RESET':
      return { subject: 'actor', parts: [plainPart('restableció su contraseña')], detail: userAgentLabel(ctx) }
    case 'EMAIL_CHANGE_REQUEST':
      // Con la contraseña mal puesta el intento queda igual: "pidió" no admite el "intentó pedir" automático.
      return { subject: 'actor', parts: [plainPart(isFailedLog(log) ? 'intentó cambiar su correo' : 'pidió cambiar su correo')], detail: userAgentLabel(ctx) }
    case 'EMAIL_CHANGE_CONFIRM':
      // El intento con un enlace que no sirve se audita sin autor: no hay a quién atribuirlo.
      if (ctx.actor === null) return { subject: 'none', parts: [plainPart('Alguien intentó confirmar un cambio de correo con un enlace que no sirvió')] }
      return { subject: 'actor', parts: [plainPart('confirmó el cambio de su correo')], detail: userAgentLabel(ctx) }
    case 'EMAIL_CHANGE_CANCEL':
      return { subject: 'actor', parts: [plainPart('canceló el cambio de su correo')], detail: userAgentLabel(ctx) }
    case 'CREATE':
      if (log.entityType === 'ApiKey') return { subject: 'actor', parts: named('creó la clave de servicio', label, 'creó una clave de servicio') }
      return null
    case 'UPDATE':
      if (log.entityType === 'ApiKey') return { subject: 'actor', parts: named('revocó la clave de servicio', label, 'revocó una clave de servicio') }
      return null
    default:
      return null
  }
}

function resolveUsers(ctx: Context): Phrase | null {
  const { log, description } = ctx
  if (log.entityType !== null && log.entityType !== 'User') return null
  if (log.action === 'CREATE') return { subject: 'actor', parts: [plainPart('creó una cuenta')] }
  if (log.action === 'DELETE') return { subject: 'actor', parts: [plainPart('deshabilitó a un usuario')] }
  if (log.action !== 'UPDATE') return null
  if (description.includes('foto') && description.includes('elimin')) return { subject: 'actor', parts: [plainPart('eliminó su foto de perfil')] }
  if (description.includes('foto')) return { subject: 'actor', parts: [plainPart('cambió su foto de perfil')] }
  if (description.includes('perfil')) return { subject: 'actor', parts: [plainPart('actualizó su perfil')] }
  if (description.includes('deshabilit')) return { subject: 'actor', parts: [plainPart('deshabilitó a un usuario')] }
  if (description.includes('habilitado')) return { subject: 'actor', parts: [plainPart('habilitó de nuevo a un usuario')] }
  if (description.includes('activacion')) return { subject: 'actor', parts: [plainPart('reenvió un correo de activación')] }
  return { subject: 'actor', parts: [plainPart('actualizó una cuenta')] }
}

function resolveCrud(ctx: Context, noun: { named: string; bare: string }): Phrase | null {
  const { log, label, description } = ctx
  const restored = description.includes('restaurad')
  const verbs: Record<string, string> = { CREATE: 'creó', UPDATE: restored ? 'restauró' : 'cambió', DELETE: 'eliminó' }
  const verb = verbs[log.action]
  if (!verb) return null
  return { subject: 'actor', parts: named(`${verb} ${noun.named}`, label, `${verb} ${noun.bare}`) }
}

function resolveCameras(ctx: Context): Phrase | null {
  const { log, label, description } = ctx
  if (log.action === 'CAMERA_REGISTER') {
    return { subject: 'actor', parts: label ? [plainPart('registró la cámara '), strongPart(label), plainPart(' en el servidor de video')] : [plainPart('registró una cámara en el servidor de video')] }
  }
  if (log.action === 'READ') {
    return { subject: 'actor', parts: label ? [plainPart('consultó la dirección de origen de la cámara '), strongPart(label)] : [plainPart('consultó la dirección de origen de una cámara')] }
  }
  const phrase = resolveCrud(ctx, { named: 'la cámara', bare: 'una cámara' })
  if (phrase && log.action === 'UPDATE' && phrase.detail === undefined) {
    const topic = description.includes('patente') || description.includes('lpr') ? 'lectura de patentes' : description.includes('guardian') ? 'Guardián' : description.includes('zona') ? 'zonas de detección' : description.includes('linea') ? 'línea de paso' : description.includes('vision') ? 'visión' : null
    phrase.detail = topic ? `Ajuste de ${topic}` : null
  }
  return phrase
}

/** Una patente enmascarada ("TB••40") dice algo; una del todo tapada ("•••") no. */
function isUsefulPlateLabel(label: string | null): label is string {
  return label !== null && /[A-Za-z0-9]/.test(label)
}

/** "del 1 dic al 8 dic" a partir del rango que guarda la exportación; `null` si no vino o no se entiende. */
function exportRange(newValue: Record<string, unknown> | null): string | null {
  const range = newValue?.range
  if (!isRecord(range) || typeof range.from !== 'string' || typeof range.to !== 'string') return null
  const from = new Date(range.from)
  const to = new Date(range.to)
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return null
  const start = formatDayShort(chileDayKey(from))
  const end = formatDayShort(chileDayKey(to))
  return start === end ? `el ${start}` : `del ${start} al ${end}`
}

/**
 * Detecciones. Dos filas nuevas, según el contrato:
 *  - "Búsqueda en el historial de accesos": una lectura (READ) con la patente buscada, enmascarada, en
 *    el rótulo. Como toda lectura, solo está en la lista con "Incluir consultas" (o filtrando por la acción).
 *  - "Exportación de tiempos de respuesta": no es una lectura (DATA_EXPORT del módulo DETECTIONS), así que
 *    aparece sin activar nada y dentro de "Cambios"; no es de "Privacidad", que es solo del módulo PRIVACY.
 */
function resolveDetections(ctx: Context): Phrase | null {
  const { log, description } = ctx
  if (log.action === 'DATA_EXPORT') {
    const range = exportRange(ctx.newValue)
    const total = typeof ctx.newValue?.rowCount === 'number' ? ctx.newValue.rowCount : null
    const truncated = ctx.newValue?.truncated === true
    const detail = [range ? `Pasadas ${range}` : null, total !== null ? `${formatCount(total)} ${total === 1 ? 'fila' : 'filas'}${truncated ? ' (las más recientes)' : ''}` : null]
      .filter((part): part is string => part !== null)
      .join(' · ')
    return { subject: 'actor', parts: [plainPart('exportó los tiempos de respuesta')], detail: detail || null }
  }
  if (log.action === 'READ' && log.entityType === null && description.includes('busqueda en el historial')) {
    return {
      subject: 'actor',
      parts: isUsefulPlateLabel(ctx.label)
        ? [plainPart('buscó la patente '), strongPart(ctx.label), plainPart(' en el historial de accesos')]
        : [plainPart('buscó una patente en el historial de accesos')],
    }
  }
  if (log.entityType === 'AnomalyEvent') return { subject: 'actor', parts: [plainPart('revisó una anomalía del Guardián')] }
  if (log.action === 'UPDATE') return { subject: 'actor', parts: [plainPart('respondió una detección pendiente')] }
  if (log.action === 'READ') {
    if (description.includes('recorte')) return { subject: 'actor', parts: [plainPart('consultó el recorte de una patente')] }
    if (description.includes('cuadro')) return { subject: 'actor', parts: [plainPart('consultó el cuadro completo de una detección')] }
    if (description.includes('intento')) return { subject: 'actor', parts: [plainPart('consultó un intento de acceso')] }
    return { subject: 'actor', parts: [plainPart('consultó detecciones')] }
  }
  return null
}

/**
 * Solicitudes para sumar a un familiar (`INVITATION_*`, entidad `HouseholdInvitation`). La bitácora no guarda
 * el nombre, RUT ni correo del invitado (solo el correo enmascarado), así que la frase no los nombra.
 */
function resolveInvitation(ctx: Context): Phrase | null {
  const reasonGiven = ctx.newValue?.rejectionReasonProvided === true
  switch (ctx.log.action) {
    case 'INVITATION_REQUEST':
      return { subject: 'actor', parts: [plainPart('pidió sumar a un familiar a su hogar')], detail: 'Espera la aprobación de la administración' }
    case 'INVITATION_APPROVE':
      return {
        subject: 'actor',
        parts: [plainPart('aprobó la solicitud para sumar a un familiar')],
        detail:
          ctx.newValue?.activationEmailSent === false
            ? 'Se creó la cuenta, pero el correo de activación no salió'
            : 'Se creó la cuenta y salió el correo de activación',
      }
    case 'INVITATION_REJECT':
      return { subject: 'actor', parts: [plainPart('rechazó la solicitud para sumar a un familiar')], detail: reasonGiven ? 'Con motivo para el titular' : null }
    case 'INVITATION_CANCEL':
      // Sin actor, la cancelación la hizo el sistema (p. ej. el titular dejó de serlo o se anonimizó la cuenta).
      if (ctx.actor === null) {
        return { subject: 'none', parts: [plainPart('Se canceló automáticamente una solicitud para sumar a un familiar')] }
      }
      return { subject: 'actor', parts: [plainPart('canceló su solicitud para sumar a un familiar')] }
    case 'INVITATION_EXPIRE':
      return { subject: 'none', parts: [plainPart('Venció una solicitud para sumar a un familiar')], detail: 'Pasaron 30 días sin respuesta' }
    default:
      return null
  }
}

function resolveFamilies(ctx: Context): Phrase | null {
  const { log, label, description } = ctx
  const invitation = resolveInvitation(ctx)
  if (invitation) return invitation
  // El titular reenvía la activación de un familiar. Acción propia que define el backend; una acción que esta
  // aplicación no conoce cae en la frase genérica.
  const rawAction: string = log.action
  if (rawAction === 'ACTIVATION_RESEND') {
    return {
      subject: 'actor',
      parts: [plainPart('reenvió el correo de activación de un familiar')],
      detail: ctx.newValue?.activationEmailSent === false ? 'El correo no salió' : null,
    }
  }
  if (log.action !== 'CREATE' && log.action !== 'UPDATE' && log.action !== 'DELETE') return null
  const restored = description.includes('restaurad')
  const verb = log.action === 'CREATE' ? 'creó' : log.action === 'DELETE' ? 'eliminó' : restored ? 'restauró' : 'cambió'
  let detail: string | null = null
  if (description.includes('multiples miembros')) detail = 'Agregó varios miembros'
  else if (description.includes('miembro') && description.includes('agregado')) detail = 'Agregó un miembro'
  else if (description.includes('miembro') && description.includes('removido')) detail = 'Quitó un miembro'
  return { subject: 'actor', parts: withUnit(`${verb} una familia`, label, 'de la'), detail }
}

function resolveVisits(ctx: Context): Phrase | null {
  const { log, label } = ctx
  switch (log.action) {
    case 'CREATE':
      return { subject: 'actor', parts: withUnit('registró una visita', label, 'para la') }
    case 'UPDATE':
      return { subject: 'actor', parts: withUnit(ctx.description.includes('cancel') ? 'canceló una visita' : 'cambió una visita', label, 'para la') }
    case 'DELETE':
      return { subject: 'actor', parts: withUnit('eliminó una visita', label, 'para la') }
    case 'VISIT_CHECK_IN':
      return { subject: 'actor', parts: [plainPart('registró el ingreso de una visita')], detail: label }
    case 'VISIT_CHECK_OUT':
      return { subject: 'actor', parts: [plainPart('registró la salida de una visita')], detail: label }
    case 'VISIT_QR_VALIDATE':
      return { subject: 'actor', parts: [plainPart('validó el código de una visita')], detail: label }
    default:
      return null
  }
}

function resolveConcierge(ctx: Context): Phrase | null {
  const { log, label, actor } = ctx
  const nv = ctx.newValue
  const door = DOOR_NAMES[doorKind(ctx)]
  switch (log.entityType) {
    case 'ManualAccessOpen':
      return { subject: 'actor', parts: [plainPart(`abrió ${door.the} a mano`)], detail: 'Desde la web' }
    case 'DoorOpenCommand': {
      const delivered = typeof nv?.delivered === 'boolean' ? nv.delivered : typeof nv?.modules === 'number' ? nv.modules > 0 : true
      const source = typeof nv?.source === 'string' ? (DOOR_OPEN_SOURCES[nv.source] ?? null) : null
      const detail = delivered ? source : source ? `${source} · no llegó a ningún módulo` : 'No llegó a ningún módulo'
      return actor
        ? { subject: 'actor', parts: [plainPart(`pidió abrir ${door.the}`)], detail }
        : { subject: 'none', parts: [plainPart(`Orden de apertura ${door.of}`)], detail }
    }
    case 'DoorOpenHold': {
      const event = typeof nv?.event === 'string' ? nv.event : ''
      const text = HOLD_TEXT[event] ?? { sentence: 'Se registró una espera antes de abrir el portón', detail: null }
      const waited = formatMillis(nv?.heldMs)
      return { subject: 'none', parts: [plainPart(text.sentence)], detail: waited ? `Esperó ${waited}` : text.detail }
    }
    case 'DoorOpenRejected':
      return { subject: 'none', parts: [plainPart(`El módulo no ejecutó la orden de abrir ${door.the}`)], detail: 'La orden no se cumplió' }
    case 'Hub':
      if (log.action === 'CREATE') return { subject: 'actor', parts: named('dio de alta el módulo de acceso', label, 'dio de alta un módulo de acceso') }
      return { subject: 'actor', parts: named('actualizó el módulo de acceso', label, 'actualizó un módulo de acceso') }
    case 'HubOta':
      return { subject: 'actor', parts: named('ordenó una actualización del módulo', label, 'ordenó una actualización de un módulo') }
    case 'HubConfig':
      return { subject: 'actor', parts: named('ajustó la configuración del módulo', label, 'ajustó la configuración de un módulo') }
    case 'HubReboot':
      return { subject: 'actor', parts: named('reinició el módulo', label, 'reinició un módulo') }
    case 'HubSecretRotation':
      return { subject: 'actor', parts: named('renovó la clave de seguridad del módulo', label, 'renovó la clave de seguridad de un módulo') }
    case 'HubLinkRecovered': {
      const down = downFor(nv?.downMs)
      return { subject: 'none', parts: label ? [plainPart('El módulo '), strongPart(label), plainPart(' recuperó la conexión')] : [plainPart('Un módulo recuperó la conexión')], detail: down ? `Estuvo desconectado ${down}` : null }
    }
    case 'HubDisplacement':
      return { subject: 'none', parts: label ? [plainPart('El módulo '), strongPart(label), plainPart(' se desconectó varias veces por reconexiones')] : [plainPart('Un módulo se desconectó varias veces por reconexiones')], detail: null }
    default:
      break
  }
  if (log.action === 'VISIT_QR_VALIDATE') {
    const granted = nv?.result === 'granted'
    const reason = typeof nv?.reason === 'string' ? QR_DENIAL[nv.reason] : undefined
    return {
      subject: 'none',
      parts: [plainPart(granted ? 'El kiosco canjeó un código de visita' : 'El kiosco rechazó un código de visita')],
      detail: granted ? 'La visita pudo entrar' : (reason ?? null),
    }
  }
  return null
}

function resolvePrivacy(ctx: Context): Phrase | null {
  switch (ctx.log.action) {
    case 'DATA_EXPORT':
      return { subject: 'actor', parts: [plainPart('descargó sus datos personales')], detail: 'Solicitud de privacidad' }
    case 'DATA_ERASURE':
      return { subject: 'actor', parts: [plainPart('suprimió datos personales')], detail: 'Solicitud de privacidad' }
    case 'RETENTION_SWEEP': {
      const dry = ctx.description.includes('dry-run')
      return {
        subject: 'none',
        parts: [plainPart(dry ? 'El sistema simuló la limpieza de datos por plazo de conservación' : 'El sistema ejecutó la limpieza de datos por plazo de conservación')],
        detail: dry ? 'Prueba sin cambios' : null,
      }
    }
    default:
      return null
  }
}

const BIOMETRIC_POSE_DETAIL: Record<string, string> = {
  front: 'Toma de frente',
  left: 'Toma hacia la izquierda',
  right: 'Toma hacia la derecha',
  down: 'Toma hacia abajo',
  up: 'Toma hacia arriba',
}

function biometricPoseDetail(log: AuditLogRow): string | null {
  for (const value of [log.newValue, log.oldValue]) {
    if (isRecord(value) && typeof value.pose === 'string') return BIOMETRIC_POSE_DETAIL[value.pose] ?? null
  }
  return null
}

const FACE_REVIEW_OUTCOME_DETAIL: Record<string, string> = {
  confirmed: 'Confirmó a una persona',
  unknown: 'La marcó como no registrada',
  unusable: 'La marcó como inutilizable',
}

/** Qué decidió la revisión (sin nombres ni puntajes: la auditoría no los guarda). */
function faceReviewDetail(newValue: Record<string, unknown> | null): string | null {
  const outcome = newValue?.outcome
  return typeof outcome === 'string' ? (FACE_REVIEW_OUTCOME_DETAIL[outcome] ?? null) : null
}

function countOf(newValue: Record<string, unknown> | null, key: string): number | null {
  const value = newValue?.[key]
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

/** Cuántas tomas de cámara se sumaron (y cuántas antiguas se dejaron ir para hacer espacio). Sin nombres ni imágenes. */
function cameraLearnDetail(newValue: Record<string, unknown> | null): string | null {
  const added = countOf(newValue, 'vectorsAdded')
  if (added === null) return null
  const evicted = countOf(newValue, 'vectorsEvicted')
  const base = `Se ${added === 1 ? 'sumó' : 'sumaron'} ${plural(added, 'toma de cámara', 'tomas de cámara')}`
  return evicted !== null && evicted > 0 ? `${base} y se ${evicted === 1 ? 'reemplazó' : 'reemplazaron'} ${plural(evicted, 'antigua', 'antiguas')}` : base
}

function cameraRetractDetail(newValue: Record<string, unknown> | null): string | null {
  const removed = countOf(newValue, 'vectorsRemoved')
  return removed === null ? null : `Se ${removed === 1 ? 'retiró' : 'retiraron'} ${plural(removed, 'toma de cámara', 'tomas de cámara')}`
}

/** Resumen del trabajo de generación: personas procesadas, con versiones nuevas y con problemas. */
function derivedGenerateDetail(newValue: Record<string, unknown> | null): string | null {
  const processed = countOf(newValue, 'processed')
  if (processed === null) return null
  const generated = countOf(newValue, 'generated')
  const failed = countOf(newValue, 'failed')
  const parts = [plural(processed, 'persona revisada', 'personas revisadas')]
  if (generated !== null) parts.push(`${generated} con versiones nuevas`)
  if (failed !== null && failed > 0) parts.push(`${failed} con error`)
  return parts.join(' · ')
}

/** El texto de la descripción llega sin tildes y en minúsculas (ver `ctx.description`). */
function faceIdentificationReadPhrase(description: string): string {
  if (description.includes('metricas')) return 'consultó los resultados de la identificación facial en revisión'
  if (description.includes('duplicados')) return 'buscó rostros parecidos entre cuentas'
  // Revisión a ciegas: ver la propuesta del sistema antes de decidir, y buscar a quién confirmar (sin el término buscado).
  if (description.includes('propuesta')) return 'vio la propuesta del sistema en una identificación facial'
  if (description.includes('busqueda de personas')) return 'buscó personas para confirmar una identificación facial'
  return 'consultó los pasos con identificación facial para revisar'
}

/** Revocaciones que hace el sistema (sin actor): cada una dice por qué, sin nombres. */
const AUTOMATIC_REVOKE_PHRASES: Record<string, string> = {
  underage: 'Se revocó automáticamente una autorización de reconocimiento en el acceso: la edad registrada de la cuenta pasó a ser menor de 18 años',
  inactive: 'Se revocó automáticamente una autorización de reconocimiento en el acceso por inactividad',
  account_disabled: 'Se revocó automáticamente una autorización de reconocimiento en el acceso porque se deshabilitó la cuenta',
  erasure: 'Se revocó automáticamente una autorización de reconocimiento en el acceso por una solicitud de supresión de datos',
}

/** Nunca lleva nombres ni imágenes: el actor es quien hizo la acción y el rótulo no existe. */
function resolveBiometrics(ctx: Context): Phrase | null {
  switch (ctx.log.action) {
    case 'CONSENT_GRANT':
      return { subject: 'actor', parts: [plainPart('autorizó el reconocimiento en el acceso')] }
    case 'CONSENT_REVOKE': {
      // La administración revoca a pedido de la persona: lo dice el motivo guardado, no quién actúa.
      const reason = ctx.newValue?.revokeReason
      if (reason === 'admin_on_request') {
        return { subject: 'actor', parts: [plainPart('revocó, a pedido de la persona, su autorización de reconocimiento en el acceso')], detail: 'Se borraron todas sus tomas' }
      }
      // Al aceptar una versión nueva del texto, la anterior queda reemplazada: no es una revocación que alguien pidió.
      if (reason === 'text_changed') {
        return { subject: 'actor', parts: [plainPart('aceptó la versión actualizada de la autorización de reconocimiento en el acceso')], detail: 'La autorización anterior quedó reemplazada' }
      }
      if (ctx.actor === null && typeof reason === 'string' && Object.prototype.hasOwnProperty.call(AUTOMATIC_REVOKE_PHRASES, reason)) {
        return { subject: 'none', parts: [plainPart(AUTOMATIC_REVOKE_PHRASES[reason])], detail: 'Se borraron todas sus tomas' }
      }
      return { subject: 'actor', parts: [plainPart('revocó su autorización de reconocimiento en el acceso')], detail: 'Se borraron todas sus tomas' }
    }
    case 'FACE_ENROLL':
      return { subject: 'actor', parts: [plainPart('registró una toma de su rostro')], detail: biometricPoseDetail(ctx.log) }
    case 'FACE_DELETE':
      return { subject: 'actor', parts: [plainPart('borró una toma de su rostro')], detail: biometricPoseDetail(ctx.log) }
    case 'FACE_ENROLL_REJECTED_BURST':
      return { subject: 'actor', parts: [plainPart('acumuló muchos intentos rechazados al registrar su rostro')], detail: 'No se guardó ninguna imagen' }
    case 'FACE_IDENTIFICATION_REVIEW':
      return { subject: 'actor', parts: [plainPart('revisó una identificación facial')], detail: faceReviewDetail(ctx.newValue) }
    case 'FACE_CAMERA_LEARN':
      return ctx.actor === null
        ? { subject: 'none', parts: [plainPart('El sistema aprendió de la cámara para reconocer mejor a una persona, a partir de un paso confirmado')], detail: cameraLearnDetail(ctx.newValue) }
        : { subject: 'actor', parts: [plainPart('confirmó un paso y el sistema aprendió de la cámara para reconocer mejor a esa persona')], detail: cameraLearnDetail(ctx.newValue) }
    case 'FACE_CAMERA_RETRACT':
      return ctx.actor === null
        ? { subject: 'none', parts: [plainPart('El sistema retiró lo que había aprendido de la cámara con un paso que se corrigió')], detail: cameraRetractDetail(ctx.newValue) }
        : { subject: 'actor', parts: [plainPart('corrigió un paso y el sistema retiró lo que había aprendido de la cámara con esa confirmación')], detail: cameraRetractDetail(ctx.newValue) }
    case 'FACE_DERIVED_GENERATE':
      return { subject: 'actor', parts: [plainPart('generó versiones adicionales de las tomas registradas para reconocer mejor con la cámara')], detail: derivedGenerateDetail(ctx.newValue) }
    case 'READ':
      // La revisión de la identificación en sombra (listado, resultados o rostros parecidos): lecturas sobre FaceIdentification.
      if (ctx.log.entityType === 'FaceIdentification') return { subject: 'actor', parts: [plainPart(faceIdentificationReadPhrase(ctx.description))] }
      // El listado de administración queda como lectura sobre los consentimientos; el recorte, sobre la toma.
      if (ctx.log.entityType === 'BiometricConsent') {
        return { subject: 'actor', parts: [plainPart('consultó la lista de personas con reconocimiento en el acceso')] }
      }
      return { subject: 'actor', parts: [plainPart('consultó el recorte de una de sus tomas')] }
    default:
      return null
  }
}

/** Acciones que hoy nadie emite pero pueden estar en filas antiguas. */
const LEGACY_ACTION_PHRASES: Record<string, string> = {
  ACCOUNT_CONFIRM: 'confirmó su cuenta',
  PERMISSION_REVOKE: 'quitó un permiso',
  ROLE_ASSIGN: 'asignó un rol',
  ROLE_UNASSIGN: 'quitó un rol',
  CAMERA_LPR_ENABLE: 'activó la lectura de patentes de una cámara',
  CAMERA_LPR_DISABLE: 'desactivó la lectura de patentes de una cámara',
  CAMERA_ACTIVATE: 'activó una cámara',
  CAMERA_DEACTIVATE: 'desactivó una cámara',
  VISIT_APPROVE: 'aprobó una visita',
  VISIT_REJECT: 'rechazó una visita',
  VEHICLE_REGISTER: 'registró un vehículo',
  VEHICLE_AUTHORIZE: 'autorizó un vehículo',
  VEHICLE_REVOKE: 'quitó la autorización de un vehículo',
  FAMILY_MEMBER_ADD: 'agregó a un miembro de una familia',
  FAMILY_MEMBER_REMOVE: 'quitó a un miembro de una familia',
}

function resolveFallback(ctx: Context): Phrase {
  const { log } = ctx
  const legacy = LEGACY_ACTION_PHRASES[log.action]
  if (legacy) return { subject: 'actor', parts: [plainPart(legacy)] }
  if (log.action === 'DETECTION_CREATED' || log.action === 'DETECTION_MATCHED') {
    return { subject: 'none', parts: [plainPart(log.action === 'DETECTION_CREATED' ? 'Se registró una detección' : 'Se asoció una detección')] }
  }
  return {
    subject: 'actor',
    parts: [plainPart(`realizó una acción en ${areaFilterLabel(log.module).toLowerCase()}`)],
    detail: cleanDescription(log.description),
  }
}

/** La descripción del servidor sin el "- FAILED: …" del final (que puede traer texto técnico). */
function cleanDescription(description: string | null): string | null {
  if (description === null) return null
  const cut = description.indexOf(' - FAILED')
  const text = (cut === -1 ? description : description.slice(0, cut)).trim()
  return text === '' ? null : text
}

function resolve(ctx: Context): Phrase {
  const phrase = (() => {
    switch (ctx.log.module) {
      case 'AUTH':
        return resolveAuth(ctx)
      case 'USERS':
        return resolveUsers(ctx)
      case 'ROLES':
        if (ctx.log.action === 'PERMISSION_GRANT') return { subject: 'actor' as const, parts: named('cambió los permisos del rol', ctx.label, 'cambió los permisos de un rol') }
        return resolveCrud(ctx, { named: 'el rol', bare: 'un rol' })
      case 'PERMISSIONS':
        return resolveCrud(ctx, { named: 'el permiso', bare: 'un permiso' })
      case 'CAMERAS':
        return resolveCameras(ctx)
      case 'STREAMS':
        return ctx.log.action === 'READ' ? { subject: 'actor' as const, parts: [plainPart('vio una cámara en vivo')] } : null
      case 'DETECTIONS':
        return resolveDetections(ctx)
      case 'FAMILIES':
        return resolveFamilies(ctx)
      case 'VEHICLES':
        if (ctx.log.action === 'CREATE') return { subject: 'actor' as const, parts: named('registró el vehículo', ctx.label, 'registró un vehículo') }
        return resolveCrud(ctx, { named: 'el vehículo', bare: 'un vehículo' })
      case 'VISITS':
        return resolveVisits(ctx)
      case 'UNITS':
        return resolveCrud(ctx, { named: 'la unidad', bare: 'una unidad' })
      case 'DIGITAL_CONCIERGE':
        return resolveConcierge(ctx)
      case 'PRIVACY':
        return resolvePrivacy(ctx)
      case 'BIOMETRICS':
        return resolveBiometrics(ctx)
      default:
        return null
    }
  })()
  return phrase ?? resolveFallback(ctx)
}

const INFINITIVES: Record<string, string> = {
  inició: 'iniciar',
  cerró: 'cerrar',
  cambió: 'cambiar',
  creó: 'crear',
  eliminó: 'eliminar',
  restauró: 'restaurar',
  registró: 'registrar',
  abrió: 'abrir',
  descargó: 'descargar',
  suprimió: 'suprimir',
  actualizó: 'actualizar',
  deshabilitó: 'deshabilitar',
  habilitó: 'habilitar',
  reenvió: 'reenviar',
  consultó: 'consultar',
  buscó: 'buscar',
  exportó: 'exportar',
  vio: 'ver',
  respondió: 'responder',
  revisó: 'revisar',
  validó: 'validar',
  ordenó: 'ordenar',
  ajustó: 'ajustar',
  reinició: 'reiniciar',
  renovó: 'renovar',
  revocó: 'revocar',
  borró: 'borrar',
  restableció: 'restablecer',
  pidió: 'pedir',
  canceló: 'cancelar',
  realizó: 'realizar',
  confirmó: 'confirmar',
  quitó: 'quitar',
  asignó: 'asignar',
  activó: 'activar',
  desactivó: 'desactivar',
  aprobó: 'aprobar',
  rechazó: 'rechazar',
  autorizó: 'autorizar',
  agregó: 'agregar',
  dio: 'dar',
}

/** "cambió la cámara" → "intentó cambiar la cámara". Si el verbo no se conoce, queda como estaba. */
function attempted(parts: SentencePart[]): SentencePart[] {
  const [first, ...rest] = parts
  if (!first || first.strong) return parts
  const space = first.text.indexOf(' ')
  const verb = space === -1 ? first.text : first.text.slice(0, space)
  const infinitive = INFINITIVES[verb]
  if (!infinitive) return parts
  return [plainPart(`intentó ${infinitive}${space === -1 ? '' : first.text.slice(space)}`), ...rest]
}

export function buildAuditSentence(log: AuditLogRow): AuditSentence {
  const failed = isFailedLog(log)
  const actor = log.user?.name?.trim() ? log.user.name.trim() : null
  const label = log.entityLabel ? softenMask(log.entityLabel) : null
  const ctx: Context = {
    log,
    actor,
    label,
    description: normalize(log.description),
    newValue: isRecord(log.newValue) ? log.newValue : null,
  }
  const phrase = resolve(ctx)

  let verbParts = phrase.parts
  if (failed && phrase.subject === 'actor') verbParts = attempted(verbParts)
  const parts: SentencePart[] =
    phrase.subject === 'actor' ? [strongPart(actor ?? 'El sistema'), plainPart(' '), ...verbParts] : verbParts

  let detail = phrase.detail ?? null
  if (failed) detail = 'No se completó'
  else if (detail === null && log.action === 'UPDATE') {
    detail = summarizeDiff(buildAuditDiff({ action: log.action, entityType: log.entityType, oldValue: log.oldValue, newValue: log.newValue, description: log.description }))
  }

  return { parts, plain: parts.map((part) => part.text).join(''), detail, failed }
}
