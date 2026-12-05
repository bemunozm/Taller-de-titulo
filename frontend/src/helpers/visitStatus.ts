import type { ComponentProps } from 'react'
import type { Badge } from '@/components/ui/Badge'
import { formatDateTime } from '@/helpers/index'
import { visitStatusSchema, type VisitStatus } from '@/types/index'

/**
 * Colores que acepta `<Badge>`; derivado del componente para no desalinearse.
 * @deprecated Solo para pantallas que aún usan `<Badge>` (escáner, tabla del
 * personal, panel del residente). La UI nueva usa `VisitStatusTone`.
 */
export type VisitStatusColor = NonNullable<ComponentProps<typeof Badge>['color']>

/**
 * Significado del color de un estado: celeste lo que viene, verde quien está
 * adentro, ámbar lo que espera una decisión, rojo lo rechazado y gris lo que
 * terminó. Los tokens de cada tono viven en `VisitStatusBadge`.
 */
export type VisitStatusTone = 'accent' | 'success' | 'warning' | 'danger' | 'muted'

interface VisitStatusMeta {
  /** Etiqueta singular, para badges. */
  label: string
  /** Etiqueta plural, para filtros y contadores. */
  pluralLabel: string
  tone: VisitStatusTone
  /** @deprecated Color de `<Badge>` para los consumidores antiguos. */
  color: VisitStatusColor
}

// `Record<VisitStatus, …>` obliga a declarar aquí cualquier estado nuevo del schema.
const VISIT_STATUS_META: Record<VisitStatus, VisitStatusMeta> = {
  awaiting_approval: {
    label: 'Por aprobar',
    pluralLabel: 'Por aprobar',
    tone: 'warning',
    color: 'orange',
  },
  pending: { label: 'Esperada', pluralLabel: 'Esperadas', tone: 'accent', color: 'amber' },
  active: { label: 'En el condominio', pluralLabel: 'En el condominio', tone: 'success', color: 'lime' },
  ready: {
    label: 'Puede volver a entrar',
    pluralLabel: 'Pueden volver a entrar',
    tone: 'accent',
    color: 'cyan',
  },
  completed: { label: 'Finalizada', pluralLabel: 'Finalizadas', tone: 'muted', color: 'sky' },
  cancelled: { label: 'Cancelada', pluralLabel: 'Canceladas', tone: 'muted', color: 'zinc' },
  expired: { label: 'Vencida', pluralLabel: 'Vencidas', tone: 'muted', color: 'rose' },
  denied: { label: 'Rechazada', pluralLabel: 'Rechazadas', tone: 'danger', color: 'red' },
}

// La API no valida la respuesta con zod: un estado nuevo del backend llega tal cual.
const UNKNOWN_VISIT_STATUS_META: VisitStatusMeta = {
  label: 'Desconocido',
  pluralLabel: 'Desconocidos',
  tone: 'muted',
  color: 'zinc',
}

/** Todos los estados, en orden del ciclo de vida. */
export const VISIT_STATUSES: readonly VisitStatus[] = visitStatusSchema.options

const VISIT_STATUS_SET: ReadonlySet<string> = new Set(VISIT_STATUSES)

export function isVisitStatus(value: unknown): value is VisitStatus {
  return typeof value === 'string' && VISIT_STATUS_SET.has(value)
}

function getVisitStatusMeta(status: string | null | undefined): VisitStatusMeta {
  return isVisitStatus(status) ? VISIT_STATUS_META[status] : UNKNOWN_VISIT_STATUS_META
}

export function getVisitStatusLabel(status: string | null | undefined): string {
  return getVisitStatusMeta(status).label
}

export function getVisitStatusPluralLabel(status: string | null | undefined): string {
  return getVisitStatusMeta(status).pluralLabel
}

export function getVisitStatusTone(status: string | null | undefined): VisitStatusTone {
  return getVisitStatusMeta(status).tone
}

/** @deprecated Usa `getVisitStatusTone`; queda para los consumidores de `<Badge>`. */
export function getVisitStatusColor(status: string | null | undefined): VisitStatusColor {
  return getVisitStatusMeta(status).color
}

// Listas blancas alineadas con la máquina de estados del backend
// (docs/modulos/hardening-pre-piloto.md §3). Fuera de ellas el backend responde 409.
const CHECK_IN_STATUSES: ReadonlySet<VisitStatus> = new Set<VisitStatus>(['pending', 'ready'])
const CHECK_OUT_STATUSES: ReadonlySet<VisitStatus> = new Set<VisitStatus>(['active'])
// Solo una visita programada sin usos; una solicitud sin aprobar se rechaza, no se cancela.
const CANCELLABLE_STATUSES: ReadonlySet<VisitStatus> = new Set<VisitStatus>(['pending'])
const EDITABLE_STATUSES: ReadonlySet<VisitStatus> = new Set<VisitStatus>(['pending', 'ready'])
// Una solicitud `awaiting_approval` no tiene QR hasta que el residente la aprueba.
const QR_VISIBLE_STATUSES: ReadonlySet<VisitStatus> = new Set<VisitStatus>([
  'pending',
  'active',
  'ready',
])

export function canCheckInVisit(status: string | null | undefined): boolean {
  return isVisitStatus(status) && CHECK_IN_STATUSES.has(status)
}

export function canCheckOutVisit(status: string | null | undefined): boolean {
  return isVisitStatus(status) && CHECK_OUT_STATUSES.has(status)
}

export function canCancelVisit(status: string | null | undefined): boolean {
  return isVisitStatus(status) && CANCELLABLE_STATUSES.has(status)
}

export function canEditVisit(status: string | null | undefined): boolean {
  return isVisitStatus(status) && EDITABLE_STATUSES.has(status)
}

interface QrCandidate {
  status: string
  qrCode?: string | null
}

/** El QR solo es una credencial vigente en pending/active/ready y si existe. */
export function canShowVisitQr<T extends QrCandidate>(visit: T): visit is T & { qrCode: string } {
  return (
    isVisitStatus(visit.status) &&
    QR_VISIBLE_STATUSES.has(visit.status) &&
    typeof visit.qrCode === 'string' &&
    visit.qrCode.length > 0
  )
}

/** Aviso al crear una visita para otro: el QR no llega a quien la creó. */
export const VISIT_QR_WITHHELD_MESSAGE =
  'Visita creada. El código QR lo reciben solo el anfitrión y su familia.'

/**
 * La visita está en un estado con QR, pero el backend no lo entregó: solo el
 * anfitrión y su familia lo reciben (P5). P.ej. una visita creada por el
 * conserje para un residente.
 */
export function isVisitQrWithheld(visit: QrCandidate): boolean {
  return isVisitStatus(visit.status) && QR_VISIBLE_STATUSES.has(visit.status) && !visit.qrCode
}

interface PlateCandidate {
  vehicle?: { plate: string } | null
  /** Patente de una solicitud que aún no tiene `vehicle` (se crea al aprobar). */
  requestedPlate?: string | null
}

/** Patente a mostrar: la del vehículo asociado o, si no hay, la solicitada. */
export function getVisitPlate(visit: PlateCandidate): string | null {
  return visit.vehicle?.plate || visit.requestedPlate || null
}

/** Cuenta visitas por estado; los estados desconocidos no suman en ninguno. */
export function countVisitsByStatus(
  visits: ReadonlyArray<{ status: string }>,
): Record<VisitStatus, number> {
  const counts = Object.fromEntries(VISIT_STATUSES.map((status) => [status, 0])) as Record<
    VisitStatus,
    number
  >

  for (const visit of visits) {
    if (isVisitStatus(visit.status)) {
      counts[visit.status] += 1
    }
  }

  return counts
}

export type VisitScanSeverity = 'error' | 'warning' | 'info'

export interface VisitScanValidation {
  type: VisitScanSeverity
  message: string
  description: string
}

/** Fechas como `Date` (schema) o `string` (respuesta cruda de la API). */
type DateLike = Date | string

export interface ScannableVisit {
  status: string
  validFrom: DateLike
  validUntil: DateLike
  maxUses?: number | null
  usedCount: number
}

/** La ventana de validez ya terminó (el estado no se mira aquí). */
export function hasVisitWindowEnded(visit: Pick<ScannableVisit, 'validUntil'>, now: Date = new Date()): boolean {
  return now > new Date(visit.validUntil)
}

const NO_ACTIONS_DESCRIPTION = 'No se puede registrar entrada ni salida'

/**
 * Explica por qué una visita escaneada no admite acciones, o `null` si no hay
 * nada que advertir. El estado manda sobre la ventana de validez: una solicitud
 * sin aprobar no es válida aunque esté dentro de su horario.
 */
export function getVisitScanValidation(
  visit: ScannableVisit,
  now: Date = new Date(),
): VisitScanValidation | null {
  if (!isVisitStatus(visit.status)) {
    return {
      type: 'error',
      message: 'La visita tiene un estado desconocido',
      description: NO_ACTIONS_DESCRIPTION,
    }
  }

  switch (visit.status) {
    case 'awaiting_approval':
      return {
        type: 'warning',
        message: 'La visita aún no fue aprobada por el residente',
        description: 'El código QR no es válido hasta que el residente apruebe la solicitud',
      }
    case 'denied':
      return {
        type: 'error',
        message: 'La visita fue rechazada',
        description: NO_ACTIONS_DESCRIPTION,
      }
    case 'cancelled':
      return {
        type: 'error',
        message: 'La visita fue cancelada',
        description: NO_ACTIONS_DESCRIPTION,
      }
    case 'expired':
      return {
        type: 'error',
        message: 'La visita expiró',
        description: `Válida hasta: ${formatDateTime(visit.validUntil)}`,
      }
    case 'completed':
      return {
        type: 'info',
        message: 'La visita ya está completada',
        description: 'No se pueden realizar más acciones',
      }
    case 'active':
      // El visitante está dentro: el backend registra la salida sin mirar la
      // ventana ni los usos (con maxUses=1, usedCount=1 es lo normal aquí).
      if (now > new Date(visit.validUntil)) {
        return {
          type: 'warning',
          message: 'La visita superó su período válido',
          description: 'El visitante sigue dentro: registra su salida',
        }
      }
      return null
    case 'pending':
    case 'ready':
      break
  }

  // Desde aquí solo quedan estados que admiten check-in: ventana y usos lo condicionan.
  if (hasVisitWindowEnded(visit, now)) {
    return {
      type: 'error',
      message: 'La visita expiró',
      description: `Válida hasta: ${formatDateTime(visit.validUntil)}`,
    }
  }

  if (now < new Date(visit.validFrom)) {
    return {
      type: 'warning',
      message: 'La visita aún no es válida',
      description: `Válida desde: ${formatDateTime(visit.validFrom)}`,
    }
  }

  if (visit.maxUses !== null && visit.maxUses !== undefined && visit.usedCount >= visit.maxUses) {
    return {
      type: 'error',
      message: 'Se alcanzó el máximo de usos',
      description: `Usos: ${visit.usedCount} / ${visit.maxUses}`,
    }
  }

  return null
}

export interface VisitScanState {
  validation: VisitScanValidation | null
  canCheckIn: boolean
  canCheckOut: boolean
}

/** Qué puede hacer el guardia con una visita escaneada. */
export function getVisitScanState(visit: ScannableVisit, now: Date = new Date()): VisitScanState {
  const validation = getVisitScanValidation(visit, now)

  return {
    validation,
    // La entrada exige un estado válido y ninguna advertencia (aprobación, ventana, usos).
    canCheckIn: canCheckInVisit(visit.status) && validation === null,
    // La salida solo depende del estado, igual que en el backend.
    canCheckOut: canCheckOutVisit(visit.status),
  }
}

/**
 * Estado para mostrar: una visita `pending`/`ready`, o una solicitud
 * `awaiting_approval` sin respuesta, cuya ventana ya terminó se ve "Vencida"
 * aunque el backend todavía no la haya marcado `expired`. El resto de los
 * estados se muestra tal cual (una visita `active` fuera de horario sigue
 * adentro hasta que se registre su salida).
 */
export function getEffectiveVisitStatus(
  visit: Pick<ScannableVisit, 'status' | 'validUntil'>,
  now: Date = new Date(),
): string {
  const expirable = canCheckInVisit(visit.status) || visit.status === 'awaiting_approval'
  if (expirable && hasVisitWindowEnded(visit, now)) {
    return 'expired'
  }
  return visit.status
}

// Visitas terminadas que se pueden borrar del historial. `completed` no está:
// siempre tuvo un ingreso; `denied` tampoco: solo nace de una solicitud del
// citófono, que se conserva.
const DELETABLE_STATUSES: ReadonlySet<VisitStatus> = new Set<VisitStatus>([
  'expired',
  'cancelled',
])

/**
 * "Eliminar" solo existe para el historial: el estado EFECTIVO debe ser
 * terminal y la visita nunca debe haber registrado un ingreso (`usedCount` en
 * cero y sin `entryTime`): las entradas y salidas no dejan otro registro
 * visible que la propia visita. Las solicitudes hechas desde el citófono
 * (`requestedFromConcierge`) tampoco se eliminan: son el registro de un
 * intento de ingreso que conserjería debe seguir viendo. Una visita vigente se termina con "Cancelar
 * visita". El permiso `visits.delete` se comprueba aparte. Misma regla que
 * `isVisitDeletable` del servidor.
 */
export function canDeleteVisit(
  visit: Pick<ScannableVisit, 'status' | 'validUntil' | 'usedCount'> & {
    entryTime?: DateLike | null
    requestedFromConcierge?: boolean | null
  },
  now: Date = new Date(),
): boolean {
  if (visit.requestedFromConcierge) return false
  if (visit.usedCount > 0 || visit.entryTime) return false
  const status = getEffectiveVisitStatus(visit, now)
  return isVisitStatus(status) && DELETABLE_STATUSES.has(status)
}

/** Por qué un pase no muestra su código. */
export type VisitQrAbsence = 'withheld' | 'awaiting-approval' | 'no-longer-valid'

/**
 * Por qué falta el código de una visita, o `null` si sí se muestra: no llega a
 * quien no es de la familia, la solicitud aún no se aprueba, o la visita ya no
 * tiene un código vigente (terminada, vencida, cancelada o rechazada).
 */
export function getVisitQrAbsence(
  visit: QrCandidate & { validUntil: DateLike },
  now: Date = new Date(),
): VisitQrAbsence | null {
  if (canShowVisitQr(visit)) return null
  if (isVisitQrWithheld(visit)) return 'withheld'
  if (getEffectiveVisitStatus(visit, now) === 'awaiting_approval') return 'awaiting-approval'
  return 'no-longer-valid'
}
