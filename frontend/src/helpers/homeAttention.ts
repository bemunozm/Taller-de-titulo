import { meetsAccessRequirement, type AccessRequirement, type AccessUser } from '@/helpers/accessRequirement'
import { HOME_ACCESS } from '@/helpers/homeAccess'
import {
  formatAgo,
  formatAgoCapitalized,
  formatCountdown,
  formatSinceMoment,
  formatSinceText,
  plural,
} from '@/helpers/homeFormat'
import { TRACEABILITY_ACCESS } from '@/navigation/navItems'
import type { AttentionItem, AttentionKind } from '@/types/home'

/**
 * Anclas de la propia página de Inicio: el portón, la puerta peatonal y el citófono no tienen una
 * pantalla propia para Administración, así que "ver el equipo" lleva a la tarjeta del estado del sistema.
 */
export const HOME_SYSTEM_ANCHOR = 'home-system'

export type AttentionTone = 'danger' | 'warning' | 'muted'

export interface AttentionView {
  /** Estable entre refrescos: para la lista. */
  key: string
  kind: AttentionKind
  title: string
  detail: string
  tone: AttentionTone
  /** `null` si la persona no tiene permiso para abrir el destino: la fila informa, no ofrece acción. */
  actionLabel: string | null
  /** Ruta de la app, o `#ancla` dentro de Inicio; `null` sin permiso. */
  to: string | null
}

const TONE_BY_SEVERITY: Record<AttentionItem['severity'], AttentionTone> = {
  critical: 'danger',
  warning: 'warning',
  info: 'muted',
}

const CAMERAS_ACCESS = HOME_ACCESS.cameras
const VISITS_ACCESS = HOME_ACCESS.visits
const USERS_ACCESS = HOME_ACCESS.users
const UNITS_ACCESS = HOME_ACCESS.units
const FAMILIES_ACCESS = HOME_ACCESS.families

interface Destination {
  to: string
  actionLabel: string
  /** Requisito de la ruta de destino; sin él, siempre disponible. */
  requires?: AccessRequirement
}

function destinationFor(item: AttentionItem): Destination {
  switch (item.kind) {
    case 'vehicle-pending':
      return {
        to: item.ref ? `/traceability/${encodeURIComponent(item.ref)}` : '/traceability',
        actionLabel: 'Responder',
        requires: TRACEABILITY_ACCESS,
      }
    case 'visit-awaiting':
      return {
        to: item.ref ? `/visits?visit=${encodeURIComponent(item.ref)}` : '/visits',
        actionLabel: 'Ver visita',
        requires: VISITS_ACCESS,
      }
    case 'access-point-offline':
    case 'intercom-offline':
      return { to: `#${HOME_SYSTEM_ANCHOR}`, actionLabel: 'Ver el estado' }
    case 'passage-no-signal':
      return { to: '/cameras', actionLabel: 'Ver cámaras', requires: CAMERAS_ACCESS }
    case 'camera-no-video':
    case 'plates-stopped':
    case 'guardian-stopped':
      return {
        to: '/cameras',
        actionLabel: isGeneralCameraFailure(item) || (!item.ref && (item.count ?? 1) > 1) ? 'Ver las cámaras' : 'Ver la cámara',
        requires: CAMERAS_ACCESS,
      }
    case 'anomalies-open':
      return { to: '/traceability?tab=alerts', actionLabel: 'Revisar', requires: TRACEABILITY_ACCESS }
    case 'accounts-not-activated':
      return { to: '/settings/users', actionLabel: 'Ver cuentas', requires: USERS_ACCESS }
    case 'units-without-family':
      return { to: '/settings/units', actionLabel: 'Ver casas', requires: UNITS_ACCESS }
    case 'families-without-unit':
      return { to: '/settings/families', actionLabel: 'Ver familias', requires: FAMILIES_ACCESS }
  }
}

/** `Portón vehicular` → `El portón vehicular`; un nombre libre queda como viene. */
function accessPointSubject(label: string | undefined): string {
  if (!label) return 'Un acceso'
  const lower = label.charAt(0).toLowerCase() + label.slice(1)
  if (/^portón/i.test(label)) return `El ${lower}`
  if (/^puerta/i.test(label)) return `La ${lower}`
  return label
}

function describeVehiclePending(item: AttentionItem, now: Date): string {
  const who = item.label ? `Patente ${item.label}` : 'Aún sin identificar'
  const where = item.unit ? `, dice ir a ${item.unit}` : ''
  let closing = ''
  if (item.expiresAt) {
    const left = formatCountdown(item.expiresAt, now)
    closing = Date.parse(item.expiresAt) <= now.getTime() ? '; ya venció' : `; se cierra en ${left}`
  }
  return `${who}${where}. Portería aún no responde${closing}.`
}

function describeVisitAwaiting(item: AttentionItem, now: Date): string {
  const who = item.label ?? 'Una visita'
  const target = item.unit ? ` busca a ${item.unit}` : ' espera en el citófono'
  const answer = item.since
    ? `Llamó ${formatAgo(item.since, now)} y la casa aún no responde.`
    : 'La casa aún no responde.'
  return `${who}${target}. ${answer}`
}

function describeAnomalies(item: AttentionItem, now: Date): string {
  if (!item.since) return item.label ? `Hay alertas en ${item.label}.` : 'Siguen sin revisar.'
  const moment = formatSinceMoment(item.since, now)
  const oldest = /^\d{2}:\d{2}$/.test(moment) ? `de las ${moment}` : `del ${moment}`
  return `La más antigua es ${oldest}${item.label ? `, en ${item.label}` : ''}.`
}

/** Falla de todas las cámaras a la vez: sin `ref` ni nombre y con la cuenta. */
function isGeneralCameraFailure(item: AttentionItem): item is AttentionItem & { count: number } {
  return item.kind === 'camera-no-video' && !item.ref && !item.label && item.count !== undefined
}

/** ` en Acceso HD`, ` en 3 cámaras` (falla general, sin cámara puntual) o nada. */
function stoppedWhere(item: AttentionItem): string {
  if (item.label) return ` en ${item.label}`
  const count = item.count ?? 0
  if (count > 1) return ` en ${count} cámaras`
  if (count === 1) return ' en una cámara'
  return ''
}

function describe(item: AttentionItem, now: Date): { title: string; detail: string } {
  const amount = item.count ?? 1
  const agoOrEmpty = item.since ? formatAgoCapitalized(item.since, now) : ''
  const prefix = agoOrEmpty ? `${agoOrEmpty}. ` : ''

  switch (item.kind) {
    case 'vehicle-pending':
      return { title: 'Un vehículo espera en el portón', detail: describeVehiclePending(item, now) }
    case 'visit-awaiting':
      return { title: 'Una visita espera respuesta de la casa', detail: describeVisitAwaiting(item, now) }
    case 'access-point-offline': {
      const since = formatSinceText(item.since, now)
      const ability = /portón/i.test(item.label ?? '')
        ? 'no se puede abrir desde Vigilia ni con la lectura de patentes'
        : 'no se puede abrir desde Vigilia'
      return {
        title: `${accessPointSubject(item.label)} no responde`,
        detail: `Sin conexión${since ? ` ${since}` : ''}. Mientras siga así, ${ability}.`,
      }
    }
    case 'passage-no-signal': {
      const since = formatSinceText(item.since, now)
      return {
        title: 'La puerta peatonal no informa si el paso está despejado',
        detail: `El sensor dejó de responder${since ? ` ${since}` : ''}.`,
      }
    }
    case 'camera-no-video':
      // Servidor de video caído: sin cámara puntual, con la cuenta de todas.
      if (isGeneralCameraFailure(item)) {
        return {
          title: 'Las cámaras no están entregando video',
          detail: `${prefix}Ninguna de las ${item.count} cámaras tiene imagen en este momento.`,
        }
      }
      return {
        title: `${item.label ?? 'Una cámara'} dejó de entregar video`,
        detail: `${prefix}La cámara está registrada, pero no llega imagen.`,
      }
    case 'plates-stopped':
    case 'guardian-stopped': {
      const plates = item.kind === 'plates-stopped'
      const where = stoppedWhere(item)
      const many = !item.label && (item.count ?? 1) > 1
      const effect = plates
        ? `Los vehículos que pasan por ${many ? 'esas cámaras' : 'esa cámara'} no se están registrando.`
        : `${many ? 'Esas cámaras no están vigilando' : 'Esa cámara no está vigilando'} movimientos sospechosos.`
      return {
        title: plates ? `Se detuvo la lectura de patentes${where}` : `Se detuvo el Guardián${where}`,
        detail: `${prefix}${effect}`,
      }
    }
    case 'intercom-offline':
      return {
        title: 'El citófono de portería está apagado',
        detail: item.since ? `Dejó de reportarse ${formatAgo(item.since, now)}.` : 'No se está reportando.',
      }
    case 'anomalies-open':
      return {
        title: `${plural(amount, 'alerta', 'alertas')} del Guardián sin revisar`,
        detail: describeAnomalies(item, now),
      }
    case 'accounts-not-activated':
      return {
        title: `${plural(amount, 'cuenta', 'cuentas')} sin activar`,
        detail:
          amount === 1
            ? 'Una persona invitada hace más de 3 días todavía no entra. Puedes reenviarle la invitación.'
            : 'Personas invitadas hace más de 3 días que todavía no entran. Puedes reenviarles la invitación.',
      }
    case 'units-without-family':
      return {
        title: `${plural(amount, 'casa', 'casas')} sin familia`,
        detail: amount === 1 ? 'Todavía no tiene una familia asignada.' : 'Todavía no tienen una familia asignada.',
      }
    case 'families-without-unit':
      return {
        title: `${plural(amount, 'familia', 'familias')} sin casa`,
        detail: amount === 1 ? 'Todavía no tiene una casa asignada.' : 'Todavía no tienen una casa asignada.',
      }
  }
}

/**
 * De un pendiente del servidor a lo que se dice y a dónde lleva. La acción solo se ofrece si la persona
 * puede abrir el destino (mismo requisito que la ruta); si no, la fila queda solo informativa.
 */
export function describeAttention(item: AttentionItem, user: AccessUser | null | undefined, now: Date): AttentionView {
  const { title, detail } = describe(item, now)
  const destination = destinationFor(item)
  const allowed = destination.requires ? meetsAccessRequirement(user, destination.requires) : !!user

  return {
    key: [item.kind, item.ref ?? '', item.label ?? '', item.since ?? ''].join('|'),
    kind: item.kind,
    title,
    detail,
    tone: TONE_BY_SEVERITY[item.severity],
    actionLabel: allowed ? destination.actionLabel : null,
    to: allowed ? destination.to : null,
  }
}
