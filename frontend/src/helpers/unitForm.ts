import { z } from 'zod'
import { buildUnitIdentifier } from '@/helpers/unitDisplay'
import type { CreateBulkUnitsPayload, CreateUnitPayload, Unit, UpdateUnitPayload } from '@/types/index'

/** Límites del servidor (contrato de unidades): el formulario valida exactamente lo mismo. */
export const UNIT_LIMITS = {
  block: 16,
  number: 16,
  type: 50,
  floorMin: -20,
  floorMax: 200,
  bulkNumberMax: 999_999,
  bulkRangeMax: 1000,
} as const

/** Tipos que se guardan hoy (texto libre en el servidor): no se renombran. */
export const UNIT_TYPE_OPTIONS: ReadonlyArray<string> = [
  'Departamento',
  'Casa',
  'Local Comercial',
  'Bodega',
  'Estacionamiento',
  'Oficina',
]

export const NUMBER_REQUIRED_MESSAGE = 'Escribe el número de la unidad.'

const INTEGER = /^-?\d+$/

/** `null` = sin piso; `NaN` = texto que no es un entero. */
export function parseFloor(text: string): number | null {
  const clean = text.trim()
  if (clean === '') return null
  return INTEGER.test(clean) ? Number(clean) : Number.NaN
}

function floorField() {
  return z
    .string()
    .trim()
    .superRefine((value, context) => {
      const floor = parseFloor(value)
      if (floor === null) return
      if (Number.isNaN(floor)) {
        context.addIssue({ code: 'custom', message: 'El piso debe ser un número entero.' })
      } else if (floor < UNIT_LIMITS.floorMin || floor > UNIT_LIMITS.floorMax) {
        context.addIssue({
          code: 'custom',
          message: `El piso debe estar entre ${UNIT_LIMITS.floorMin} y ${UNIT_LIMITS.floorMax}.`,
        })
      }
    })
}

const blockField = z.string().trim().max(UNIT_LIMITS.block, `El bloque admite hasta ${UNIT_LIMITS.block} caracteres.`)
const typeField = z.string().trim().max(UNIT_LIMITS.type, `El tipo admite hasta ${UNIT_LIMITS.type} caracteres.`)

export const unitFormSchema = z.object({
  type: typeField,
  block: blockField,
  number: z
    .string()
    .trim()
    .min(1, NUMBER_REQUIRED_MESSAGE)
    .max(UNIT_LIMITS.number, `El número admite hasta ${UNIT_LIMITS.number} caracteres.`),
  floor: floorField(),
  /** Solo el super administrador al crear. */
  organizationId: z.string().optional(),
})

export type UnitFormValues = z.infer<typeof unitFormSchema>

export const EMPTY_UNIT_FORM: UnitFormValues = { type: '', block: '', number: '', floor: '', organizationId: '' }

export function unitToFormValues(unit: Unit): UnitFormValues {
  return {
    type: unit.type ?? '',
    block: unit.block ?? '',
    number: unit.number,
    floor: unit.floor === null || unit.floor === undefined ? '' : String(unit.floor),
    organizationId: '',
  }
}

/** Cuerpo de `POST /units`: lo vacío no se envía. */
export function toCreateUnitPayload(values: UnitFormValues, organizationId?: string): CreateUnitPayload {
  const payload: CreateUnitPayload = { number: values.number.trim() }
  const block = values.block.trim()
  const floor = parseFloor(values.floor)
  const type = values.type.trim()
  if (block) payload.block = block
  if (floor !== null && !Number.isNaN(floor)) payload.floor = floor
  if (type) payload.type = type
  if (organizationId) payload.organizationId = organizationId
  return payload
}

/** Cuerpo de `PATCH /units/:id`: un campo vacío se envía como `null` para que el servidor lo quite. */
export function toUpdateUnitPayload(values: UnitFormValues): UpdateUnitPayload {
  const floor = parseFloor(values.floor)
  return {
    number: values.number.trim(),
    block: values.block.trim() || null,
    floor: floor === null || Number.isNaN(floor) ? null : floor,
    type: values.type.trim() || null,
  }
}

/** "A-305": lo que marcarán las visitas con los valores escritos hasta ahora ("" si aún no hay número). */
export function previewIdentifier(values: Pick<UnitFormValues, 'block' | 'number'>): string {
  return values.number.trim() ? buildUnitIdentifier(values.block, values.number) : ''
}

// ---------------------------------------------------------------------------------------------
// Crear varias
// ---------------------------------------------------------------------------------------------

const RANGE_BOUND_MESSAGE = `Usa un número entero entre 1 y ${UNIT_LIMITS.bulkNumberMax.toLocaleString('es-CL')}.`

function boundField(requiredMessage: string) {
  return z
    .string()
    .trim()
    .min(1, requiredMessage)
    .superRefine((value, context) => {
      if (value === '') return
      const number = INTEGER.test(value) ? Number(value) : Number.NaN
      if (Number.isNaN(number) || number < 1 || number > UNIT_LIMITS.bulkNumberMax) {
        context.addIssue({ code: 'custom', message: RANGE_BOUND_MESSAGE })
      }
    })
}

export const RANGE_ORDER_MESSAGE = 'El número inicial debe ser menor o igual al final.'
export const RANGE_SIZE_MESSAGE = `El rango no puede exceder ${UNIT_LIMITS.bulkRangeMax.toLocaleString('es-CL')} unidades.`

export const bulkUnitsFormSchema = z
  .object({
    type: typeField,
    block: blockField,
    numberFrom: boundField('Escribe el número inicial.'),
    numberTo: boundField('Escribe el número final.'),
    floor: floorField(),
    active: z.boolean(),
    organizationId: z.string().optional(),
  })
  .superRefine((values, context) => {
    const from = Number(values.numberFrom)
    const to = Number(values.numberTo)
    if (!INTEGER.test(values.numberFrom) || !INTEGER.test(values.numberTo)) return
    if (from > to) {
      context.addIssue({ code: 'custom', path: ['numberFrom'], message: RANGE_ORDER_MESSAGE })
    } else if (to - from + 1 > UNIT_LIMITS.bulkRangeMax) {
      context.addIssue({ code: 'custom', path: ['numberTo'], message: RANGE_SIZE_MESSAGE })
    }
  })

export type BulkUnitsFormValues = z.infer<typeof bulkUnitsFormSchema>

export const EMPTY_BULK_FORM: BulkUnitsFormValues = {
  type: '',
  block: '',
  numberFrom: '',
  numberTo: '',
  floor: '',
  active: true,
  organizationId: '',
}

export function toBulkPayload(values: BulkUnitsFormValues, organizationId?: string): CreateBulkUnitsPayload {
  const payload: CreateBulkUnitsPayload = {
    numberFrom: Number(values.numberFrom),
    numberTo: Number(values.numberTo),
    active: values.active,
  }
  const block = values.block.trim()
  const floor = parseFloor(values.floor)
  const type = values.type.trim()
  if (block) payload.block = block
  if (floor !== null && !Number.isNaN(floor)) payload.floor = floor
  if (type) payload.type = type
  if (organizationId) payload.organizationId = organizationId
  return payload
}

export interface BulkPreview {
  /** Cuántas se crearían; 0 si el rango aún no es válido. */
  count: number
  /** Los primeros identificadores. */
  samples: string[]
  /** El rango se pasa del máximo de una vez. */
  tooLarge: boolean
  /** El número inicial es mayor que el final. */
  inverted: boolean
}

/** Vista previa del rango mientras se escribe (tolera campos a medio llenar). */
export function previewBulk(values: Pick<BulkUnitsFormValues, 'block' | 'numberFrom' | 'numberTo'>, sampleSize = 8): BulkPreview {
  const empty: BulkPreview = { count: 0, samples: [], tooLarge: false, inverted: false }
  if (!INTEGER.test(values.numberFrom.trim()) || !INTEGER.test(values.numberTo.trim())) return empty
  const from = Number(values.numberFrom)
  const to = Number(values.numberTo)
  if (from < 1 || to < 1 || from > UNIT_LIMITS.bulkNumberMax || to > UNIT_LIMITS.bulkNumberMax) return empty
  if (from > to) return { ...empty, inverted: true }
  const count = to - from + 1
  if (count > UNIT_LIMITS.bulkRangeMax) return { ...empty, tooLarge: true }
  const samples: string[] = []
  for (let number = from; number <= Math.min(to, from + sampleSize - 1); number += 1) {
    samples.push(buildUnitIdentifier(values.block, String(number)))
  }
  return { count, samples, tooLarge: false, inverted: false }
}
