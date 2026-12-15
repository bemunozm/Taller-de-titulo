import { chileDayKey, addDaysToKey, formatChileClock } from '@/helpers/chileTime'
import {
  NOTIFICATION_TOPICS,
  type NotificationItem,
  type NotificationStatus,
  type NotificationTopic,
} from '@/types/notifications'

export const TOPIC_LABELS: Readonly<Record<NotificationTopic, string>> = {
  visits: 'Visitas',
  'vehicles-gate': 'Vehículos y portón',
  security: 'Seguridad',
  account: 'Cuenta',
  system: 'Sistema',
}

export type NotificationFilter = 'all' | 'unread' | 'needs-response'

/** Vista de preferencias ("Qué me avisan"). */
export const NOTIFICATION_SETTINGS_PATH = '/profile/notifications'

/** Ancho del panel de avisos en PC (440 px) más su margen: hasta aquí, desde la derecha, es del panel. */
export const NOTIFICATION_PANEL_CLEARANCE = 'calc(440px + 1.5rem)'

export const RETENTION_NOTE = 'Los avisos se guardan 90 días.'

/** Desde aquí la barra de la cuenta regresiva pasa a ámbar. */
export const URGENT_REMAINING_MS = 15_000

// ---------------------------------------------------------------- insignia

/** Texto de la insignia de la campana: vacío sin avisos, `1`…`9` y `9+`. */
export function badgeText(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return ''
  return count > 9 ? '9+' : String(Math.floor(count))
}

export function describeUnread(unread: number, pendingResponses: number): string {
  const parts: string[] = []
  parts.push(unread === 0 ? 'Sin avisos sin leer' : unread === 1 ? '1 aviso sin leer' : `${unread} avisos sin leer`)
  if (pendingResponses > 0) {
    parts.push(pendingResponses === 1 ? '1 espera tu respuesta' : `${pendingResponses} esperan tu respuesta`)
  }
  return parts.join(', ')
}

export function describeNewCount(count: number): string {
  return count === 1 ? '1 aviso nuevo' : `${count} avisos nuevos`
}

// ---------------------------------------------------------- estado y tiempo

function parseMs(iso: string | null): number | null {
  if (!iso) return null
  const value = Date.parse(iso)
  return Number.isNaN(value) ? null : value
}

/** Un aviso que sigue pendiente pero cuya espera ya pasó se ve como vencido sin esperar al servidor. */
export function effectiveStatus(item: NotificationItem, nowMs: number): NotificationStatus | null {
  if (item.status !== 'pending') return item.status
  const expires = parseMs(item.expiresAt)
  return expires !== null && expires <= nowMs ? 'expired' : 'pending'
}

/** Pide respuesta, sigue pendiente y no venció. */
export function isActionable(item: NotificationItem, nowMs: number): boolean {
  return item.needsResponse && effectiveStatus(item, nowMs) === 'pending'
}

export function remainingMs(item: Pick<NotificationItem, 'expiresAt'>, nowMs: number): number {
  const expires = parseMs(item.expiresAt)
  return expires === null ? 0 : Math.max(0, expires - nowMs)
}

/** Duración total de la espera (para la barra); nunca menor que lo que queda. */
export function totalWaitMs(item: Pick<NotificationItem, 'expiresAt' | 'createdAt'>, nowMs: number): number {
  const expires = parseMs(item.expiresAt)
  const created = parseMs(item.createdAt)
  const total = expires !== null && created !== null ? expires - created : 0
  return Math.max(total, remainingMs(item, nowMs), 1)
}

/** `0:42`, `14:40` o `1:02:10`. */
export function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const pad = (value: number) => String(value).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`
}

/** Cuenta regresiva dicha con palabras, para lectores de pantalla. */
export function describeRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000))
  if (totalSeconds < 60) return `${totalSeconds} ${totalSeconds === 1 ? 'segundo' : 'segundos'}`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  const minutesText = `${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}`
  return seconds === 0 ? minutesText : `${minutesText} y ${seconds} ${seconds === 1 ? 'segundo' : 'segundos'}`
}

/** `hace 18 s`, `hace 6 min`, `hace 3 h`, `hace 2 d`. */
export function formatAgo(iso: string | null, nowMs: number): string {
  const time = parseMs(iso)
  if (time === null) return ''
  const seconds = Math.max(0, Math.floor((nowMs - time) / 1000))
  if (seconds < 60) return `hace ${seconds} s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `hace ${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `hace ${hours} h`
  return `hace ${Math.floor(hours / 24)} d`
}

// ------------------------------------------------------------ agrupar por día

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
const MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
]

/** `miércoles 9 de diciembre`. */
export function longDayName(dayKey: string): string {
  const [year, month, day] = dayKey.split('-').map(Number)
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  return `${WEEKDAYS[weekday]} ${day} de ${MONTHS[month - 1]}`
}

/** `Hoy`, `Ayer` o la fecha; con `long`, además la fecha (`Hoy, miércoles 9 de diciembre`). */
export function dayLabel(dayKey: string, todayKey: string, long = false): string {
  if (dayKey === todayKey) return long ? `Hoy, ${longDayName(dayKey)}` : 'Hoy'
  if (dayKey === addDaysToKey(todayKey, -1)) return long ? `Ayer, ${longDayName(dayKey)}` : 'Ayer'
  const name = longDayName(dayKey)
  return name.charAt(0).toUpperCase() + name.slice(1)
}

export interface DayGroup {
  key: string
  label: string
  items: NotificationItem[]
}

/** Agrupa por día de Chile conservando el orden recibido (del más nuevo al más antiguo). */
export function groupByDay(items: ReadonlyArray<NotificationItem>, now: Date, long = false): DayGroup[] {
  const todayKey = chileDayKey(now)
  const groups: DayGroup[] = []
  for (const item of items) {
    const key = chileDayKey(new Date(item.createdAt))
    const last = groups[groups.length - 1]
    if (last && last.key === key) {
      last.items.push(item)
    } else {
      groups.push({ key, label: dayLabel(key, todayKey, long), items: [item] })
    }
  }
  return groups
}

export function formatItemClock(item: Pick<NotificationItem, 'createdAt'>, nowMs: number): string {
  const created = Date.parse(item.createdAt)
  if (nowMs - created >= 0 && nowMs - created < 60_000) return 'ahora'
  return formatChileClock(item.createdAt)
}

/** `Hoy, 15:31` o `Ayer, 19:44` o `martes 8 de diciembre, 19:44`. */
export function formatItemMoment(item: Pick<NotificationItem, 'createdAt'>, now: Date): string {
  const key = chileDayKey(new Date(item.createdAt))
  return `${dayLabel(key, chileDayKey(now))}, ${formatChileClock(item.createdAt)}`
}

// -------------------------------------------------------------------- destino

/** Ruta interna segura a la que lleva el aviso; `null` si no tiene o no es interna. */
export function notificationDestination(item: Pick<NotificationItem, 'targetPath'>): string | null {
  const path = item.targetPath?.trim()
  if (!path || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return null
  return path
}

/** Nombre del botón que lleva al destino, según la ruta. */
export function destinationLabel(path: string): string {
  if (path.startsWith('/visits')) return 'Abrir la visita'
  if (path.startsWith('/traceability/anomalies')) return 'Revisar la alerta'
  if (path.startsWith('/traceability')) return 'Ver en Trazabilidad'
  if (path.startsWith('/vehicles')) return 'Ver vehículos'
  if (path.startsWith('/cameras')) return 'Ver cámaras'
  if (path.startsWith('/settings/audit')) return 'Ver el registro'
  if (path.startsWith('/settings/logs')) return 'Ver los registros'
  if (path.startsWith('/my-profile')) return 'Ver mi perfil'
  return 'Abrir'
}

// ------------------------------------------------------------- tipo de aviso

export type ResponseKind = 'vehicle' | 'intercom' | 'guardian' | 'generic'

export function responseKind(item: Pick<NotificationItem, 'eventKey'>): ResponseKind {
  switch (item.eventKey) {
    case 'vehicle.pending':
      return 'vehicle'
    case 'intercom.call':
      return 'intercom'
    case 'guardian.alert':
      return 'guardian'
    default:
      return 'generic'
  }
}

export type IconKind = 'person' | 'phone' | 'vehicle' | 'gate' | 'camera' | 'shield' | 'account' | 'system' | 'agent'
export type IconTone = 'accent' | 'warning' | 'danger'

export interface IconSpec {
  kind: IconKind
  tone: IconTone
}

/** Icono y tono de un aviso según su evento (y su tema si el evento es nuevo). */
export function iconSpec(item: Pick<NotificationItem, 'eventKey' | 'topic'>): IconSpec {
  const key = item.eventKey
  if (key === 'guardian.alert') return { kind: 'shield', tone: 'danger' }
  if (key === 'vehicle.unauthorized') return { kind: 'vehicle', tone: 'danger' }
  if (key === 'camera.down') return { kind: 'camera', tone: 'warning' }
  if (key === 'gate-module.offline' || key === 'gate.not-opened' || key === 'kiosk.codes-blocked') {
    return { kind: 'gate', tone: 'warning' }
  }
  if (key === 'system.errors') return { kind: 'system', tone: 'danger' }
  if (key.startsWith('intercom.')) return { kind: 'phone', tone: 'accent' }
  if (key.startsWith('gate.')) return { kind: 'gate', tone: 'accent' }
  if (key.startsWith('agent.')) return { kind: 'agent', tone: 'accent' }
  if (key.startsWith('visit.')) return { kind: 'person', tone: 'accent' }
  if (key.startsWith('vehicle.') || key.startsWith('plate.')) return { kind: 'vehicle', tone: 'accent' }
  if (key.startsWith('account.') || key.startsWith('family.')) return { kind: 'account', tone: 'accent' }
  switch (item.topic) {
    case 'visits':
      return { kind: 'person', tone: 'accent' }
    case 'vehicles-gate':
      return { kind: 'vehicle', tone: 'accent' }
    case 'security':
      return { kind: 'shield', tone: 'danger' }
    case 'account':
      return { kind: 'account', tone: 'accent' }
    default:
      return { kind: 'system', tone: 'accent' }
  }
}

// ------------------------------------------------------- datos de cada evento

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

export interface VehiclePendingData {
  attemptId: string
  detectionId: string | null
  plate: string | null
  cameraName: string | null
  hasFrame: boolean
}

/** Datos de un `vehicle.pending`; `null` si falta el intento (no se puede responder). */
export function readVehiclePendingData(item: Pick<NotificationItem, 'data'>): VehiclePendingData | null {
  const attemptId = readString(item.data.attemptId)
  if (!attemptId) return null
  return {
    attemptId,
    detectionId: readString(item.data.detectionId),
    plate: readString(item.data.plate),
    cameraName: readString(item.data.cameraName),
    hasFrame: item.data.hasFrame === true,
  }
}

/** La unidad (casa) de un aviso de portería, si la trae (`data.unitIdentifier`). */
export function readUnit(item: Pick<NotificationItem, 'data'>): string | null {
  return readString(item.data.unitIdentifier)
}

/** El mensaje sin el cierre " Unidad A-303." (la unidad se muestra aparte, como etiqueta). */
export function messageWithoutUnit(item: Pick<NotificationItem, 'message' | 'data'>): string {
  const unit = readUnit(item)
  if (!unit) return item.message
  const suffix = ` Unidad ${unit}.`
  return item.message.endsWith(suffix) ? item.message.slice(0, -suffix.length) : item.message
}

/** La patente llega enmascarada (`AB**12`): se muestra con puntos (`AB••12`). */
export function displayPlate(plate: string): string {
  return plate.replace(/\*/g, '•')
}

export interface SettledText {
  tone: 'success' | 'muted' | 'warning'
  text: string
}

/**
 * El motivo por el que un vehículo espera respuesta, dicho con palabras llanas. El servidor manda
 * frases técnicas (p. ej. "Vehículo no registrado y sin visita autorizada"); una vez respondido le
 * agrega la respuesta al final, y eso no se muestra aquí.
 */
export function describeWaitReason(reason: string | null | undefined): string | null {
  const text = reason?.trim()
  if (!text) return null
  const lower = text.toLowerCase()
  if (lower.includes('no registrado') || lower.includes('patente no autorizada')) {
    return 'La patente no está registrada y no hay una visita autorizada.'
  }
  if (lower.includes('anfitri')) return 'La visita esperada tiene un anfitrión que ya no está activo en el condominio.'
  if (lower.includes('sin nivel de acceso')) return 'El vehículo está registrado, pero no tiene un nivel de acceso definido.'
  if (lower.includes('de servicio')) return 'Es un vehículo de servicio: alguien tiene que decidir si entra.'
  if (lower.includes('error al validar')) return 'No pudimos validar la patente automáticamente.'
  if (lower.includes('sin propietario')) return 'Es un vehículo de un residente, pero su dueño ya no figura activo en el condominio.'
  if (lower.includes('inactivo')) return 'El vehículo está registrado, pero figura inactivo.'
  const sentence = text.split(' - ')[0].trim()
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`
}

/** Qué pasó con un aviso que ya no espera respuesta; `null` si sigue pendiente. */
export function describeSettled(item: NotificationItem, nowMs: number): SettledText | null {
  const status = effectiveStatus(item, nowMs)
  if (status === null || status === 'pending') return null
  const kind = responseKind(item)

  if (status === 'expired' || item.resolution === 'expired') {
    if (kind === 'vehicle') return { tone: 'warning', text: 'Venció sin respuesta. El portón no se abrió.' }
    if (kind === 'intercom') return { tone: 'warning', text: 'Venció sin respuesta. La visita no pudo entrar.' }
    return { tone: 'warning', text: 'Venció sin respuesta.' }
  }

  if (item.resolution === 'cancelled') {
    return {
      tone: 'muted',
      text: kind === 'intercom' ? 'La llamada terminó antes de que alguien respondiera.' : 'Ya no hace falta responder.',
    }
  }

  if (item.resolution === null) {
    const name = item.resolvedByMe ? null : (item.resolvedBy?.name.trim() || 'Otra persona')
    return { tone: 'muted', text: name === null ? 'Ya respondiste.' : `${name} respondió.` }
  }

  const ago = formatAgo(item.resolvedAt, nowMs)
  const suffix = ago ? ` ${ago}` : ''
  const who = item.resolvedByMe ? null : (item.resolvedBy?.name.trim() || 'Otra persona')
  const approved = item.resolution !== 'rejected'

  if (kind === 'intercom') {
    if (who === null) return { tone: approved ? 'success' : 'muted', text: approved ? 'Dejaste pasar a la visita' : 'Rechazaste la visita' }
    return { tone: approved ? 'success' : 'muted', text: `${who} ${approved ? 'dejó pasar a la visita' : 'rechazó la visita'}${suffix}` }
  }
  if (kind === 'vehicle') {
    if (who === null) return { tone: approved ? 'success' : 'muted', text: approved ? 'Dejaste entrar el vehículo' : 'Rechazaste el vehículo' }
    return { tone: approved ? 'success' : 'muted', text: `${who} ${approved ? 'lo dejó entrar' : 'lo rechazó'}${suffix}` }
  }
  return { tone: 'muted', text: who === null ? 'Ya respondiste.' : `${who} respondió${suffix}` }
}

// ------------------------------------------------------------ estado en la URL

export interface NotificationsViewState {
  filter: NotificationFilter
  topic: NotificationTopic | null
  q: string
  item: string | null
}

export function readViewState(params: URLSearchParams): NotificationsViewState {
  const rawFilter = params.get('filter')
  const filter: NotificationFilter = rawFilter === 'unread' || rawFilter === 'needs-response' ? rawFilter : 'all'
  const rawTopic = params.get('topic')
  const topic = NOTIFICATION_TOPICS.find((candidate) => candidate === rawTopic) ?? null
  return {
    filter,
    topic,
    q: (params.get('q') ?? '').slice(0, 100),
    item: params.get('item')?.trim() || null,
  }
}

/** Cambios de URL para un estado nuevo (`null` quita el parámetro). */
export function viewStateChanges(next: Partial<NotificationsViewState>): Record<string, string | null> {
  const changes: Record<string, string | null> = {}
  if ('filter' in next) changes.filter = next.filter === 'all' || next.filter === undefined ? null : next.filter
  if ('topic' in next) changes.topic = next.topic ?? null
  if ('q' in next) changes.q = next.q?.trim() ? next.q : null
  if ('item' in next) changes.item = next.item ?? null
  return changes
}

export function hasActiveFilters(state: NotificationsViewState): boolean {
  return state.filter !== 'all' || state.topic !== null || state.q.trim() !== ''
}

// ------------------------------------------------------------ datos del detalle

export interface DetailFact {
  label: string
  value: string
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Datos sueltos del aviso que vale la pena mostrar en el detalle (solo los que vienen). */
export function detailFacts(item: Pick<NotificationItem, 'data'>, now: Date): DetailFact[] {
  const facts: DetailFact[] = []
  const unit = readUnit(item)
  if (unit) facts.push({ label: 'Unidad', value: unit })
  const plate = readString(item.data.plate)
  if (plate) facts.push({ label: 'Patente', value: displayPlate(plate) })
  const camera = readString(item.data.cameraName)
  if (camera) facts.push({ label: 'Cámara', value: camera })
  if (item.data.channel === 'kiosk') facts.push({ label: 'Cómo llegó', value: 'Con su código QR en el kiosco' })
  const used = readNumber(item.data.usedCount)
  const max = readNumber(item.data.maxUses)
  if (used !== null && max !== null) facts.push({ label: 'Ingresos usados', value: `${used} de ${max}` })
  const until = readString(item.data.validUntil)
  if (until && !Number.isNaN(Date.parse(until))) {
    facts.push({ label: 'Válida hasta', value: formatItemMoment({ createdAt: until }, now) })
  }
  return facts
}

/** "También lo recibieron 2 personas." */
export function describeAlsoReceived(count: number): string {
  if (count <= 0) return 'Solo te llegó a ti.'
  return count === 1 ? 'También lo recibió 1 persona.' : `También lo recibieron ${count} personas.`
}

/**
 * ¿Merece un aviso flotante? Solo los informativos: lo que pide respuesta ya tiene su pop-up y las
 * alertas del Guardián su propio aviso. Tampoco se repite si la persona ya está mirando la lista.
 */
export function shouldToastNotification(item: NotificationItem, isLookingAtList: boolean): boolean {
  if (isLookingAtList) return false
  if (item.needsResponse) return false
  if (item.eventKey === 'guardian.alert') return false
  return true
}
