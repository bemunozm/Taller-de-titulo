/**
 * "Qué cambió" de un registro de auditoría: compara la instantánea de ANTES con la de DESPUÉS
 * y la traduce a campos y valores en español. Reglas:
 *  - solo se muestran los campos que cambiaron;
 *  - un dato protegido (`[REDACTED]`) se dice "Dato protegido", nunca como texto técnico;
 *  - un id sin nombre no es un valor para una persona: se omite (queda en "Datos técnicos");
 *  - una clave ausente significa "no se capturó", no "vacío": no se compara.
 */

export interface DiffCell {
  text: string
  /** Dato que el servidor protegió: se muestra con candado, no como texto. */
  protected?: boolean
  /** No tenía valor. */
  empty?: boolean
}

export interface DiffRow {
  key: string
  label: string
  before: DiffCell | null
  after: DiffCell | null
  /** Solo en listas: qué se agregó y qué se quitó. */
  list?: { added: string[]; removed: string[]; protectedCount: number }
  /** Frase corta del cambio ("Encendió la lectura de patentes"). */
  summary: string
}

export type AuditDiff =
  | { mode: 'none' }
  /** Cambió algo que no se pudo comparar (p. ej. el dibujo de las zonas): se dice con una frase. */
  | { mode: 'note'; text: string }
  | { mode: 'unchanged' }
  /** Registro nuevo: solo valores nuevos ("Quedó así"). */
  | { mode: 'created'; rows: DiffRow[] }
  /** Eliminación: solo valores anteriores ("Lo que había"). */
  | { mode: 'deleted'; rows: DiffRow[] }
  /** Cambio sin valor anterior registrado: se dice y se muestran los valores nuevos. */
  | { mode: 'no-before'; rows: DiffRow[] }
  | { mode: 'edit'; rows: DiffRow[] }

import { ANOMALY_STATUSES } from '@/types/anomaly'
import { alertStatusLabel } from './alertLabels'
import { permissionLabelByName } from './permissionCatalog'

export const PROTECTED_VALUE = '[REDACTED]'
const PROTECTED_TEXT = 'Dato protegido'
const EMPTY_TEXT = 'Sin dato'
const MAX_TEXT_LENGTH = 200
const MAX_LIST_PREVIEW = 6

type FieldKind = 'text' | 'bool' | 'date' | 'enum' | 'number' | 'list' | 'tags' | 'ref' | 'defaults' | 'omit'

interface FieldDef {
  label: string
  kind: FieldKind
  /** Booleanos: cómo se lee cada valor ("Encendida" / "Apagada"). */
  on?: string
  off?: string
  /** Booleanos: la frase corta del cambio al encender y al apagar. */
  verbOn?: string
  verbOff?: string
  values?: Record<string, string>
  /** `ref`: clave del texto que identifica el objeto relacionado. */
  refKey?: string
  /**
   * `list`: cada elemento se identifica y se compara por este texto (p. ej. el nombre técnico de un permiso)
   * y se muestra con su frase llana.
   */
  itemLabel?: (item: string) => string
}

type Dictionary = Readonly<Record<string, FieldDef>>

const STATUS_VISIT: Record<string, string> = {
  awaiting_approval: 'Esperando al residente',
  pending: 'Programada',
  active: 'Dentro',
  ready: 'Puede volver a entrar',
  completed: 'Terminada',
  cancelled: 'Cancelada',
  expired: 'Vencida',
  denied: 'Rechazada',
}

const ANOMALY_STATUS_TEXT: Record<string, string> = Object.fromEntries(
  ANOMALY_STATUSES.map((status) => [status, alertStatusLabel(status).label]),
)

const DICTIONARIES: Readonly<Record<string, Dictionary>> = {
  Camera: {
    name: { label: 'Nombre', kind: 'text' },
    location: { label: 'Ubicación', kind: 'text' },
    mountPath: { label: 'Nombre en el servidor de video', kind: 'text' },
    active: { label: 'Estado', kind: 'bool', on: 'Activa', off: 'Inactiva', verbOn: 'Activó la cámara', verbOff: 'Desactivó la cámara' },
    enableLpr: {
      label: 'Lectura de patentes',
      kind: 'bool',
      on: 'Encendida',
      off: 'Apagada',
      verbOn: 'Encendió la lectura de patentes',
      verbOff: 'Apagó la lectura de patentes',
    },
    enableGuardian: { label: 'Guardián', kind: 'bool', on: 'Encendido', off: 'Apagado', verbOn: 'Encendió el Guardián', verbOff: 'Apagó el Guardián' },
    registeredInMediamtx: { label: 'Registrada en el servidor de video', kind: 'bool' },
    roles: { label: 'Roles con acceso', kind: 'list' },
    zoneCount: { label: 'Zonas de detección', kind: 'number' },
    zoneTypes: {
      label: 'Tipos de zona',
      kind: 'tags',
      values: { intrusion: 'Intrusión', loitering: 'Merodeo', crowd: 'Aglomeración', line: 'Línea' },
    },
    hasPassageLine: { label: 'Línea de paso', kind: 'bool', on: 'Dibujada', off: 'Sin línea', verbOn: 'Dibujó la línea de paso', verbOff: 'Quitó la línea de paso' },
    passageLineExitSide: { label: 'Lado de salida', kind: 'enum', values: { left: 'Izquierda', right: 'Derecha' } },
    lprSettings: { label: 'Ajustes del lector de patentes', kind: 'defaults' },
    'lprSettings.action': { label: 'Qué hace con una patente', kind: 'text' },
    'lprSettings.direction': { label: 'Dirección del paso', kind: 'text' },
    'lprSettings.detectorImgsz': { label: 'Tamaño de análisis', kind: 'number' },
    'lprSettings.sampleFps': { label: 'Lecturas por segundo', kind: 'number' },
    'lprSettings.confirmReads': { label: 'Lecturas para confirmar', kind: 'number' },
    'lprSettings.plateRotationDeg': { label: 'Giro de la patente (grados)', kind: 'number' },
    'lprSettings.emitOn': { label: 'Cuándo registra la patente', kind: 'enum', values: { read: 'Al leerla', lineCrossing: 'Solo al cruzar la línea' } },
    'lprSettings.countsTraffic': { label: 'Cuenta los vehículos del acceso', kind: 'bool', on: 'Sí', off: 'No' },
    'lprSettings.zoneCount': { label: 'Zonas del lector', kind: 'number' },
    'lprSettings.hasDirectionLine': { label: 'Línea de dirección', kind: 'bool', on: 'Dibujada', off: 'Sin línea' },
    'lprSettings.directionLineExitSide': { label: 'Lado de salida de la línea', kind: 'enum', values: { left: 'Izquierda', right: 'Derecha' } },
    'lprSettings.crop.minWidth': { label: 'Ancho mínimo de la patente', kind: 'number' },
    'lprSettings.crop.maxWidth': { label: 'Ancho máximo de la patente', kind: 'number' },
    'lprSettings.crop.minRatio': { label: 'Proporción mínima de la patente', kind: 'number' },
    'lprSettings.crop.maxRatio': { label: 'Proporción máxima de la patente', kind: 'number' },
  },
  Hub: {
    type: { label: 'Tipo', kind: 'text' },
    location: { label: 'Ubicación', kind: 'text' },
    description: { label: 'Descripción', kind: 'text' },
    accessType: { label: 'Acceso que controla', kind: 'enum', values: { vehicular: 'Portón', pedestrian: 'Puerta peatonal' } },
    active: { label: 'Estado', kind: 'bool', on: 'Activo', off: 'Inactivo', verbOn: 'Activó el módulo', verbOff: 'Desactivó el módulo' },
  },
  AnomalyEvent: {
    status: { label: 'Estado', kind: 'enum', values: ANOMALY_STATUS_TEXT },
    previousStatus: { label: 'Estado anterior', kind: 'enum', values: ANOMALY_STATUS_TEXT },
  },
  Role: {
    name: { label: 'Nombre', kind: 'text' },
    description: { label: 'Descripción', kind: 'text' },
    permissions: { label: 'Permisos', kind: 'list', itemLabel: permissionLabelByName },
    isSystem: { label: 'Rol del sistema', kind: 'bool' },
  },
  Permission: {
    name: { label: 'Nombre', kind: 'text' },
    description: { label: 'Descripción', kind: 'text' },
    module: { label: 'Módulo', kind: 'text' },
    action: { label: 'Acción', kind: 'text' },
  },
  Family: {
    active: { label: 'Estado', kind: 'bool', on: 'Activa', off: 'Inactiva', verbOn: 'Activó la familia', verbOff: 'Desactivó la familia' },
    digitalConciergeEnabled: {
      label: 'Conserje digital',
      kind: 'bool',
      on: 'Activado',
      off: 'Desactivado',
      verbOn: 'Activó el conserje digital',
      verbOff: 'Desactivó el conserje digital',
    },
    deletedAt: { label: 'Eliminada el', kind: 'date' },
    unit: { label: 'Unidad', kind: 'ref', refKey: 'identifier' },
    memberCount: { label: 'Miembros', kind: 'number' },
  },
  User: {
    status: {
      label: 'Estado de la cuenta',
      kind: 'enum',
      values: { active: 'Activa', pending: 'Pendiente de activar', disabled: 'Deshabilitada', anonymized: 'Anonimizada' },
    },
    email: { label: 'Correo', kind: 'text' },
    rut: { label: 'RUT', kind: 'text' },
    phone: { label: 'Teléfono', kind: 'text' },
    emailVerified: { label: 'Correo verificado', kind: 'bool' },
    activatedAt: { label: 'Activada el', kind: 'date' },
    deletedAt: { label: 'Deshabilitada el', kind: 'date' },
    roles: { label: 'Roles', kind: 'list' },
    hasProfilePicture: { label: 'Foto de perfil', kind: 'bool', on: 'Con foto', off: 'Sin foto' },
  },
  Vehicle: {
    plate: { label: 'Patente', kind: 'text' },
    brand: { label: 'Marca', kind: 'text' },
    model: { label: 'Modelo', kind: 'text' },
    color: { label: 'Color', kind: 'text' },
    year: { label: 'Año', kind: 'text' },
    vehicleType: {
      label: 'Tipo de vehículo',
      kind: 'enum',
      values: { auto: 'Auto', camioneta: 'Camioneta', moto: 'Moto', camion: 'Camión', otro: 'Otro' },
    },
    accessLevel: {
      label: 'Nivel de acceso',
      kind: 'enum',
      values: { residente: 'Residente', visitante: 'Visitante', servicio: 'Servicio' },
    },
    active: { label: 'Estado', kind: 'bool', on: 'Activo', off: 'Inactivo', verbOn: 'Activó el vehículo', verbOff: 'Desactivó el vehículo' },
  },
  Visit: {
    type: { label: 'Tipo de visita', kind: 'enum', values: { vehicular: 'En vehículo', pedestrian: 'A pie' } },
    status: { label: 'Estado', kind: 'enum', values: STATUS_VISIT },
    validFrom: { label: 'Válida desde', kind: 'date' },
    validUntil: { label: 'Válida hasta', kind: 'date' },
    maxUses: { label: 'Usos permitidos', kind: 'number' },
    usedCount: { label: 'Usos', kind: 'number' },
    entryTime: { label: 'Ingresó', kind: 'date' },
    exitTime: { label: 'Salió', kind: 'date' },
    requestedFromConcierge: { label: 'Pedida desde el citófono', kind: 'bool' },
    requestedPlate: { label: 'Patente informada', kind: 'text' },
    deletedAt: { label: 'Eliminada el', kind: 'date' },
    unitIdentifier: { label: 'Unidad', kind: 'text' },
  },
  Unit: {
    block: { label: 'Torre o bloque', kind: 'text' },
    number: { label: 'Número', kind: 'text' },
    identifier: { label: 'Unidad', kind: 'text' },
    floor: { label: 'Piso', kind: 'number' },
    type: { label: 'Tipo', kind: 'text' },
    active: { label: 'Estado', kind: 'bool', on: 'Activa', off: 'Desactivada', verbOn: 'Activó la unidad', verbOff: 'Desactivó la unidad' },
    deactivatedAt: { label: 'Desactivada el', kind: 'date' },
  },
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Claves que son identificadores internos (`id`, `hostId`, `organizationId`…): nunca un valor para una persona. */
export function isIdentifierKey(key: string): boolean {
  return key === 'id' || key.endsWith('Id') || key.endsWith('Ids')
}

/** "enableLpr" → "Enable lpr": el respaldo para un campo que el diccionario no conoce. */
export function humanizeKey(key: string): string {
  const words = key
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const MONTHS_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** "8 dic 2026, 15:28" en hora local; `null` si no es una fecha. */
export function formatAuditDateTime(value: string): string | null {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return `${date.getDate()} ${MONTHS_SHORT[date.getMonth()]} ${date.getFullYear()}, ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function truncate(text: string): string {
  return text.length > MAX_TEXT_LENGTH ? `${text.slice(0, MAX_TEXT_LENGTH)}…` : text
}

/** Los asteriscos del enmascarado se leen como puntos: "AB**12" → "AB••12". */
export function softenMask(text: string): string {
  return text.replace(/\*+/g, (run) => '•'.repeat(run.length))
}

const PROTECTED_CELL: DiffCell = { text: PROTECTED_TEXT, protected: true }
const EMPTY_CELL: DiffCell = { text: EMPTY_TEXT, empty: true }

function formatScalar(def: FieldDef | undefined, value: unknown): DiffCell | null {
  if (value === PROTECTED_VALUE) return PROTECTED_CELL
  if (value === null) return EMPTY_CELL
  if (typeof value === 'boolean') {
    return { text: value ? (def?.on ?? 'Sí') : (def?.off ?? 'No') }
  }
  if (typeof value === 'number') return { text: value.toLocaleString('es-CL') }
  if (typeof value === 'string') {
    if (value === '') return EMPTY_CELL
    if (def?.kind === 'enum') return { text: def.values?.[value] ?? humanizeKey(value) }
    if (def?.kind === 'date') return { text: formatAuditDateTime(value) ?? truncate(value) }
    if (UUID_LIKE.test(value)) return null
    return { text: truncate(softenMask(value)) }
  }
  return null
}

function formatRef(def: FieldDef, value: unknown): DiffCell | null {
  if (value === null) return EMPTY_CELL
  if (!isRecord(value)) return null
  const named = def.refKey ? value[def.refKey] : undefined
  if (named === PROTECTED_VALUE) return PROTECTED_CELL
  return typeof named === 'string' && named !== '' ? { text: truncate(named) } : null
}

interface ListItem {
  key: string
  label: string | null
  protectedItem: boolean
}

function listItems(value: unknown, itemLabel?: (item: string) => string): ListItem[] | null {
  if (!Array.isArray(value)) return null
  const items: ListItem[] = []
  const show = (text: string) => (itemLabel ? itemLabel(text) : text)
  for (const item of value) {
    if (typeof item === 'string') {
      items.push({ key: item, label: item === PROTECTED_VALUE ? null : show(item), protectedItem: item === PROTECTED_VALUE })
    } else if (isRecord(item)) {
      const name = typeof item.name === 'string' ? item.name : null
      const id = typeof item.id === 'string' ? item.id : null
      items.push({
        // Con `itemLabel` el nombre identifica al elemento: así una fila antigua (objetos) y una nueva (textos) se comparan igual.
        key: (itemLabel ? name : null) ?? id ?? name ?? JSON.stringify(item),
        label: name !== null && name !== PROTECTED_VALUE ? show(name) : null,
        protectedItem: name === PROTECTED_VALUE,
      })
    }
  }
  return items
}

function previewList(items: ReadonlyArray<ListItem>): DiffCell {
  if (items.length === 0) return { text: 'Ninguno', empty: true }
  const names = items.flatMap((item) => (item.label ? [item.label] : []))
  const hidden = items.length - names.length
  const shown = names.slice(0, MAX_LIST_PREVIEW)
  const rest = names.length - shown.length
  const parts = [...shown]
  if (rest > 0) parts.push(`y ${rest} más`)
  if (hidden > 0) parts.push(`${hidden} ${hidden === 1 ? 'dato protegido' : 'datos protegidos'}`)
  return { text: parts.join(', ') || PROTECTED_TEXT, protected: names.length === 0 }
}

/** Orden estable de las claves de un objeto, para compararlo sin que importe cómo vino. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

function describeListChange(label: string, added: number, removed: number): string {
  const parts: string[] = []
  if (added > 0) parts.push(`agregó ${added}`)
  if (removed > 0) parts.push(`quitó ${removed}`)
  const text = parts.join(', ')
  return `${text.charAt(0).toUpperCase()}${text.slice(1)} en ${label.toLowerCase()}`
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1)
}

interface FieldRead {
  key: string
  def: FieldDef | undefined
  label: string
}

function readField(dictionary: Dictionary | undefined, key: string): FieldRead | null {
  const def = dictionary?.[key]
  if (def?.kind === 'omit') return null
  if (!def && isIdentifierKey(key)) return null
  return { key, def, label: def?.label ?? humanizeKey(key) }
}

/** Claves a mostrar: primero las del diccionario (en su orden) y después el resto, alfabéticamente. */
function orderedKeys(dictionary: Dictionary | undefined, keys: ReadonlyArray<string>): string[] {
  const known = dictionary ? Object.keys(dictionary).filter((key) => keys.includes(key)) : []
  const rest = keys.filter((key) => !known.includes(key)).sort()
  return [...known, ...rest]
}

function cellFor(field: FieldRead, value: unknown): DiffCell | null {
  if (field.def?.kind === 'ref') return formatRef(field.def, value)
  if (field.def?.kind === 'defaults') {
    if (value === null) return { text: 'Valores por defecto' }
    return isRecord(value) ? { text: 'Personalizados' } : null
  }
  if (field.def?.kind === 'tags') {
    if (!Array.isArray(value)) return null
    const names = value.flatMap((item) => (typeof item === 'string' ? [field.def?.values?.[item] ?? humanizeKey(item)] : []))
    return names.length === 0 ? { text: 'Ninguna', empty: true } : { text: names.join(', ') }
  }
  if (field.def?.kind === 'list') {
    const items = listItems(value, field.def.itemLabel)
    return items ? previewList(items) : null
  }
  return formatScalar(field.def, value)
}

function singleSummary(field: FieldRead, before: DiffCell | null, after: DiffCell | null, afterValue: unknown): string {
  if (typeof afterValue === 'boolean' && field.def?.kind === 'bool') {
    const verb = afterValue ? field.def.verbOn : field.def.verbOff
    if (verb) return verb
  }
  if (after && !after.protected && !after.empty && before) return `${field.label}: ${lowerFirst(after.text)}`
  return `Cambió ${field.label.toLowerCase()}`
}

function buildEditRows(dictionary: Dictionary | undefined, before: Record<string, unknown>, after: Record<string, unknown>): DiffRow[] {
  const rows: DiffRow[] = []
  const shared = Object.keys(after).filter((key) => key in before)
  for (const key of orderedKeys(dictionary, shared)) {
    const field = readField(dictionary, key)
    if (!field) continue
    if (canonical(before[key]) === canonical(after[key])) continue

    if (field.def?.kind === 'list') {
      const beforeItems = listItems(before[key], field.def.itemLabel)
      const afterItems = listItems(after[key], field.def.itemLabel)
      if (!beforeItems || !afterItems) continue
      const beforeKeys = new Set(beforeItems.map((item) => item.key))
      const afterKeys = new Set(afterItems.map((item) => item.key))
      const addedItems = afterItems.filter((item) => !beforeKeys.has(item.key))
      const removedItems = beforeItems.filter((item) => !afterKeys.has(item.key))
      if (addedItems.length === 0 && removedItems.length === 0) continue
      const names = (items: ReadonlyArray<ListItem>) => items.flatMap((item) => (item.label ? [item.label] : []))
      rows.push({
        key,
        label: field.label,
        before: null,
        after: null,
        list: {
          added: names(addedItems),
          removed: names(removedItems),
          protectedCount: [...addedItems, ...removedItems].filter((item) => !item.label).length,
        },
        summary: describeListChange(field.label, addedItems.length, removedItems.length),
      })
      continue
    }

    const beforeCell = cellFor(field, before[key])
    const afterCell = cellFor(field, after[key])
    // Un valor que no se puede mostrar (objeto, id sin nombre): queda en los datos técnicos.
    if (!beforeCell || !afterCell) continue
    rows.push({ key, label: field.label, before: beforeCell, after: afterCell, summary: singleSummary(field, beforeCell, afterCell, after[key]) })
  }
  return rows
}

/** Filas con un solo lado (registro nuevo, eliminación o cambio sin "antes"): solo lo que el diccionario conoce. */
function buildOneSidedRows(dictionary: Dictionary | undefined, source: Record<string, unknown>, side: 'before' | 'after'): DiffRow[] {
  if (!dictionary) return []
  const rows: DiffRow[] = []
  for (const key of orderedKeys(dictionary, Object.keys(source))) {
    if (!(key in dictionary)) continue
    const field = readField(dictionary, key)
    if (!field) continue
    const cell = cellFor(field, source[key])
    if (!cell) continue
    // Un campo vacío en un registro nuevo no aporta ("Sin dato" por cada columna sin usar).
    if (cell.empty && side === 'after') continue
    rows.push({
      key,
      label: field.label,
      before: side === 'before' ? cell : null,
      after: side === 'after' ? cell : null,
      summary: `${field.label}: ${lowerFirst(cell.text)}`,
    })
  }
  return rows
}

interface DiffInput {
  action: string
  entityType: string | null
  oldValue: unknown
  newValue: unknown
  description?: string | null
}

function hasKeys(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).length > 0
}

/** Aplana los ajustes del lector de patentes cuando ambos lados los traen como objeto. */
function flattenLprSettings(before: Record<string, unknown>, after: Record<string, unknown>): [Record<string, unknown>, Record<string, unknown>] {
  if (!isRecord(before.lprSettings) || !isRecord(after.lprSettings)) return [before, after]
  const spread = (source: Record<string, unknown>): Record<string, unknown> => {
    const { lprSettings, ...rest } = source
    const flat: Record<string, unknown> = { ...rest }
    if (isRecord(lprSettings)) {
      for (const [key, value] of Object.entries(lprSettings)) {
        if (key === 'crop' && isRecord(value)) {
          for (const [cropKey, cropValue] of Object.entries(value)) flat[`lprSettings.crop.${cropKey}`] = cropValue
        } else {
          flat[`lprSettings.${key}`] = value
        }
      }
    }
    return flat
  }
  return [spread(before), spread(after)]
}

function withoutAccents(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

export function buildAuditDiff({ action, entityType, oldValue, newValue, description }: DiffInput): AuditDiff {
  const dictionary = entityType ? DICTIONARIES[entityType] : undefined
  let before: unknown = oldValue
  let after: unknown = newValue

  // Módulo de acceso: el cambio viaja como `{ hubId, changes }` en ambos lados.
  if (entityType === 'Hub' && isRecord(before) && isRecord(after) && isRecord(before.changes) && isRecord(after.changes)) {
    before = before.changes
    after = after.changes
  }
  // Revisar una anomalía: no hay "antes", pero la respuesta ya trae el estado anterior.
  if (entityType === 'AnomalyEvent' && !hasKeys(before) && isRecord(after) && typeof after.previousStatus === 'string' && 'status' in after) {
    before = { status: after.previousStatus }
    after = { status: after.status }
  }
  if (hasKeys(before) && hasKeys(after)) [before, after] = flattenLprSettings(before, after)

  const oldRecord = hasKeys(before) ? before : null
  const newRecord = hasKeys(after) ? after : null

  if (oldRecord && newRecord) {
    const rows = buildEditRows(dictionary, oldRecord, newRecord)
    if (rows.length > 0) return { mode: 'edit', rows }
    // Las zonas se guardan sin puntos: si solo cambió el dibujo, cantidad y tipos salen iguales.
    if (description && withoutAccents(description).includes('zona')) return { mode: 'note', text: 'Se modificó el dibujo de las zonas.' }
    // Restaurar un rol deja el mismo contenido: lo que cambió es que estaba eliminado.
    if (entityType === 'Role' && description && withoutAccents(description).includes('restaurad')) {
      return { mode: 'note', text: 'El rol volvió a estar disponible con el mismo nombre y los mismos permisos.' }
    }
    return { mode: 'unchanged' }
  }
  if (newRecord) {
    const rows = buildOneSidedRows(dictionary, newRecord, 'after')
    if (action === 'CREATE') return rows.length === 0 ? { mode: 'none' } : { mode: 'created', rows }
    if (action === 'UPDATE' || action === 'PERMISSION_GRANT') return dictionary || rows.length > 0 ? { mode: 'no-before', rows } : { mode: 'none' }
    return { mode: 'none' }
  }
  if (oldRecord && action === 'DELETE') {
    const rows = buildOneSidedRows(dictionary, oldRecord, 'before')
    return rows.length === 0 ? { mode: 'none' } : { mode: 'deleted', rows }
  }
  return { mode: 'none' }
}

/**
 * Frase corta de lo que cambió, para la segunda línea de la lista:
 * "Encendió la lectura de patentes", "Cambió nombre y ubicación", "Agregó 4 en permisos".
 */
export function summarizeDiff(diff: AuditDiff): string | null {
  if (diff.mode !== 'edit') return null
  const { rows } = diff
  if (rows.length === 1) return rows[0].summary
  const labels = rows.map((row) => row.label.toLowerCase())
  if (labels.length <= 3) {
    const last = labels[labels.length - 1]
    return `Cambió ${labels.slice(0, -1).join(', ')} y ${last}`
  }
  return `Cambió ${labels.slice(0, 2).join(', ')} y ${plural(labels.length - 2, 'campo más', 'campos más')}`
}
