import {
  getDefaultTimes,
  getPresetDates,
  inferDatePreset,
  isoToLocalParts,
  localInputToIso,
  normalizePlate,
  type DatePreset,
} from '@/helpers/visitsView'
import type { CreateVisitFormData, UpdateVisitFormData, Visit } from '@/types/index'

/** Quién abre el formulario y con qué datos. */
export type VisitFormTarget =
  | { mode: 'create' }
  | { mode: 'edit'; visit: Visit }
  /** "Invitar de nuevo": datos de una visita anterior con fechas de hoy. */
  | { mode: 'invite'; visit: Visit }

export type VisitFormMode = VisitFormTarget['mode']

export type UsesMode = 'once' | 'many' | 'unlimited'

/**
 * Estado de los controles de fecha y de ingresos, que no son campos del schema:
 * de aquí salen `validFrom`, `validUntil` y `maxUses` (que sí valida zod).
 */
export interface VisitSchedule {
  preset: DatePreset
  startDate: string
  startTime: string
  endDate: string
  endTime: string
  /** La persona ya cambió las horas: cambiar de preset no las pisa. */
  timesTouched: boolean
  usesMode: UsesMode
  /** Texto del campo "cantidad" cuando `usesMode` es `many`. */
  usesCount: string
}

const DEFAULT_MANY_USES = '2'

export function buildSchedule(target: VisitFormTarget, now: Date): VisitSchedule {
  const base = { timesTouched: false }

  if (target.mode === 'edit') {
    const start = isoToLocalParts(target.visit.validFrom)
    const end = isoToLocalParts(target.visit.validUntil)
    const maxUses = target.visit.maxUses
    return {
      ...base,
      preset: inferDatePreset({ startDate: start.date, endDate: end.date }, now),
      startDate: start.date,
      startTime: start.time,
      endDate: end.date,
      endTime: end.time,
      timesTouched: true,
      ...usesFromMaxUses(maxUses),
    }
  }

  const dates = getPresetDates('today', now)
  const times = getDefaultTimes('today', now)
  return {
    ...base,
    preset: 'today',
    startDate: dates.startDate,
    startTime: times.startTime,
    endDate: dates.endDate,
    endTime: times.endTime,
    // Al invitar de nuevo se conserva cuántas veces podía entrar; al crear, una vez.
    ...(target.mode === 'invite' ? usesFromMaxUses(target.visit.maxUses) : usesFromMaxUses(1)),
  }
}

function usesFromMaxUses(maxUses: number | null | undefined): Pick<VisitSchedule, 'usesMode' | 'usesCount'> {
  if (maxUses === null || maxUses === undefined) return { usesMode: 'unlimited', usesCount: DEFAULT_MANY_USES }
  if (maxUses === 1) return { usesMode: 'once', usesCount: DEFAULT_MANY_USES }
  return { usesMode: 'many', usesCount: String(maxUses) }
}

/** Cambia de preset: ajusta las fechas y, si nadie tocó las horas, usa las que corresponden al preset. */
export function applyPreset(schedule: VisitSchedule, preset: DatePreset, now: Date): VisitSchedule {
  if (preset === 'custom') return { ...schedule, preset }

  const dates = getPresetDates(preset, now)
  const times = schedule.timesTouched ? null : getDefaultTimes(preset, now)
  return {
    ...schedule,
    preset,
    startDate: dates.startDate,
    endDate: dates.endDate,
    startTime: times?.startTime ?? schedule.startTime,
    endTime: times?.endTime ?? schedule.endTime,
  }
}

/** Instantes ISO de inicio y fin (vacíos si falta o es inválido algún dato). */
export function scheduleToRange(schedule: VisitSchedule): { validFrom: string; validUntil: string } {
  return {
    validFrom: localInputToIso(schedule.startDate, schedule.startTime) ?? '',
    validUntil: localInputToIso(schedule.endDate, schedule.endTime) ?? '',
  }
}

/**
 * `maxUses` del formulario: 1, la cantidad elegida o `undefined` (sin límite).
 * "Varias" sin una cantidad válida da 0, para que el schema pida corregirla en
 * lugar de dejar la visita sin límite sin querer.
 */
export function scheduleToMaxUses(schedule: VisitSchedule): number | undefined {
  switch (schedule.usesMode) {
    case 'once':
      return 1
    case 'unlimited':
      return undefined
    case 'many': {
      const count = Number(schedule.usesCount)
      return Number.isInteger(count) && count >= 1 ? count : 0
    }
  }
}

function blankToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

/**
 * Un opcional vacío: al crear no viaja; al editar viaja `''`, que el servidor
 * guarda como "sin dato" (omitirlo dejaría el valor anterior y borrar el campo
 * no tendría efecto). Solo vale para los campos que el servidor deja limpiar
 * con `''`: RUT, teléfono y motivo.
 */
function optionalText(value: string | undefined, isEditing: boolean): string | undefined {
  return blankToUndefined(value) ?? (isEditing ? '' : undefined)
}

/**
 * Cuerpo para el servidor a partir de lo ya validado. Al crear, los opcionales
 * vacíos no viajan; al editar, RUT, teléfono y motivo vacíos viajan como `''`
 * para que se borren. Los datos del vehículo solo van en visitas vehiculares, y
 * al editar NO viajan marca, modelo ni color: el servidor reutiliza el vehículo
 * ya registrado con esa patente y los ignora (el formulario los muestra de solo
 * lectura). Sin límite al editar viaja `maxUses: null` (omitirlo dejaría el
 * límite anterior).
 */
export function buildVisitPayload(
  data: CreateVisitFormData,
  options: { isEditing: boolean; usesMode: UsesMode },
): UpdateVisitFormData {
  const { isEditing } = options
  const isVehicular = data.type === 'vehicular'
  const unlimited = options.usesMode === 'unlimited'
  const sendVehicleDetails = isVehicular && !isEditing

  return {
    type: data.type,
    visitorName: data.visitorName,
    visitorRut: optionalText(data.visitorRut, isEditing),
    visitorPhone: optionalText(data.visitorPhone, isEditing),
    reason: optionalText(data.reason, isEditing),
    validFrom: data.validFrom,
    validUntil: data.validUntil,
    hostId: data.hostId,
    maxUses: unlimited ? (isEditing ? null : undefined) : data.maxUses,
    vehiclePlate: isVehicular ? normalizePlate(data.vehiclePlate ?? '') : undefined,
    vehicleBrand: sendVehicleDetails ? blankToUndefined(data.vehicleBrand) : undefined,
    vehicleModel: sendVehicleDetails ? blankToUndefined(data.vehicleModel) : undefined,
    vehicleColor: sendVehicleDetails ? blankToUndefined(data.vehicleColor) : undefined,
  }
}

export interface VisitFormDefaults {
  type: CreateVisitFormData['type']
  visitorName: string
  visitorRut: string
  visitorPhone: string
  reason: string
  validFrom: string
  validUntil: string
  hostId: string
  maxUses: number | undefined
  vehiclePlate: string
  vehicleBrand: string
  vehicleModel: string
  vehicleColor: string
}

/** Valores iniciales de los campos: vacíos al crear; los de la visita al editar o invitar de nuevo. */
export function buildFormDefaults(
  target: VisitFormTarget,
  schedule: VisitSchedule,
  currentUserId: string | undefined,
): VisitFormDefaults {
  const range = scheduleToRange(schedule)
  const maxUses = scheduleToMaxUses(schedule)

  if (target.mode === 'create') {
    return {
      type: 'pedestrian',
      visitorName: '',
      visitorRut: '',
      visitorPhone: '',
      reason: '',
      ...range,
      hostId: currentUserId ?? '',
      maxUses,
      vehiclePlate: '',
      vehicleBrand: '',
      vehicleModel: '',
      vehicleColor: '',
    }
  }

  const { visit } = target
  const plate = visit.vehicle?.plate ?? visit.requestedPlate ?? ''
  return {
    type: visit.type,
    visitorName: visit.visitorName,
    visitorRut: visit.visitorRut ?? '',
    visitorPhone: visit.visitorPhone ?? '',
    reason: visit.reason ?? '',
    ...range,
    hostId: visit.host?.id ?? currentUserId ?? '',
    maxUses,
    vehiclePlate: normalizePlate(plate),
    vehicleBrand: visit.vehicle?.brand ?? '',
    vehicleModel: visit.vehicle?.model ?? '',
    vehicleColor: visit.vehicle?.color ?? '',
  }
}

/** La sección "RUT, teléfono o motivo" parte abierta si la visita ya trae alguno de esos datos. */
export function hasExtraDetails(defaults: VisitFormDefaults): boolean {
  return [
    defaults.visitorRut,
    defaults.visitorPhone,
    defaults.reason,
    defaults.vehicleBrand,
    defaults.vehicleModel,
    defaults.vehicleColor,
  ].some((value) => value.trim() !== '')
}
