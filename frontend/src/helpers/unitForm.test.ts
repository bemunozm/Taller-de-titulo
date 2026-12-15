import { describe, expect, it } from 'vitest'
import { makeUnit } from '@/test/householdFixtures'
import {
  bulkUnitsFormSchema,
  EMPTY_BULK_FORM,
  EMPTY_UNIT_FORM,
  parseFloor,
  previewBulk,
  previewIdentifier,
  RANGE_ORDER_MESSAGE,
  RANGE_SIZE_MESSAGE,
  toBulkPayload,
  toCreateUnitPayload,
  toUpdateUnitPayload,
  unitFormSchema,
  unitToFormValues,
} from './unitForm'

function issues(result: { success: boolean; error?: { issues: Array<{ path: Array<string | number>; message: string }> } }) {
  return result.success ? [] : (result.error?.issues ?? []).map((issue) => `${issue.path.join('.')}: ${issue.message}`)
}

describe('unitFormSchema (límites del contrato)', () => {
  const valid = { ...EMPTY_UNIT_FORM, number: '305' }

  it('acepta un número solo', () => {
    expect(unitFormSchema.safeParse(valid).success).toBe(true)
  })

  it('el número es obligatorio', () => {
    expect(issues(unitFormSchema.safeParse({ ...valid, number: '   ' }))).toContain('number: Escribe el número de la unidad.')
  })

  it('número hasta 16 caracteres: 16 pasa y 17 no', () => {
    expect(unitFormSchema.safeParse({ ...valid, number: '1'.repeat(16) }).success).toBe(true)
    expect(issues(unitFormSchema.safeParse({ ...valid, number: '1'.repeat(17) }))).toContain('number: El número admite hasta 16 caracteres.')
  })

  it('bloque hasta 16 caracteres', () => {
    expect(unitFormSchema.safeParse({ ...valid, block: 'B'.repeat(16) }).success).toBe(true)
    expect(issues(unitFormSchema.safeParse({ ...valid, block: 'B'.repeat(17) }))).toContain('block: El bloque admite hasta 16 caracteres.')
  })

  it('tipo hasta 50 caracteres', () => {
    expect(unitFormSchema.safeParse({ ...valid, type: 'T'.repeat(50) }).success).toBe(true)
    expect(unitFormSchema.safeParse({ ...valid, type: 'T'.repeat(51) }).success).toBe(false)
  })

  it('piso entero entre -20 y 200, vacío permitido', () => {
    for (const floor of ['', '0', '-1', '-20', '200', ' 3 ']) {
      expect(unitFormSchema.safeParse({ ...valid, floor }).success).toBe(true)
    }
    expect(issues(unitFormSchema.safeParse({ ...valid, floor: '-21' }))).toContain('floor: El piso debe estar entre -20 y 200.')
    expect(issues(unitFormSchema.safeParse({ ...valid, floor: '201' }))).toContain('floor: El piso debe estar entre -20 y 200.')
    expect(issues(unitFormSchema.safeParse({ ...valid, floor: '1.5' }))).toContain('floor: El piso debe ser un número entero.')
    expect(issues(unitFormSchema.safeParse({ ...valid, floor: 'abc' }))).toContain('floor: El piso debe ser un número entero.')
  })
})

describe('parseFloor', () => {
  it('vacío es null, un entero se convierte y lo demás es NaN', () => {
    expect(parseFloor('')).toBeNull()
    expect(parseFloor('-1')).toBe(-1)
    expect(parseFloor('0')).toBe(0)
    expect(Number.isNaN(parseFloor('1.5'))).toBe(true)
  })
})

describe('payloads de unidad', () => {
  it('crear: lo vacío no se envía y el piso negativo sí', () => {
    expect(toCreateUnitPayload({ ...EMPTY_UNIT_FORM, number: ' 12 ', block: ' b ', floor: '-1', type: 'Bodega' })).toEqual({
      number: '12',
      block: 'b',
      floor: -1,
      type: 'Bodega',
    })
    expect(toCreateUnitPayload({ ...EMPTY_UNIT_FORM, number: '7' })).toEqual({ number: '7' })
  })

  it('crear: el condominio solo viaja si se indica', () => {
    expect(toCreateUnitPayload({ ...EMPTY_UNIT_FORM, number: '7' }, 'org-1')).toEqual({ number: '7', organizationId: 'org-1' })
  })

  it('editar: un campo vacío se envía null para que el servidor lo quite y nunca viaja organizationId', () => {
    const payload = toUpdateUnitPayload({ ...EMPTY_UNIT_FORM, number: '14', organizationId: 'org-1' })
    expect(payload).toEqual({ number: '14', block: null, floor: null, type: null })
    expect('organizationId' in payload).toBe(false)
  })

  it('el formulario de edición parte de los valores de la unidad (el piso 0 no se pierde)', () => {
    expect(unitToFormValues(makeUnit({ floor: 0, block: 'A', number: '101', type: 'Departamento' }))).toEqual({
      type: 'Departamento',
      block: 'A',
      number: '101',
      floor: '0',
      organizationId: '',
    })
  })

  it('vista previa del identificador', () => {
    expect(previewIdentifier({ block: 'a', number: '305' })).toBe('A-305')
    expect(previewIdentifier({ block: 'a', number: '' })).toBe('')
  })
})

describe('Crear varias', () => {
  const valid = { ...EMPTY_BULK_FORM, numberFrom: '101', numberTo: '112' }

  it('acepta un rango válido', () => {
    expect(bulkUnitsFormSchema.safeParse(valid).success).toBe(true)
  })

  it('desde y hasta son obligatorios', () => {
    const found = issues(bulkUnitsFormSchema.safeParse(EMPTY_BULK_FORM))
    expect(found).toContain('numberFrom: Escribe el número inicial.')
    expect(found).toContain('numberTo: Escribe el número final.')
  })

  it('cada extremo es un entero entre 1 y 999.999', () => {
    expect(bulkUnitsFormSchema.safeParse({ ...valid, numberFrom: '999000', numberTo: '999999' }).success).toBe(true)
    expect(issues(bulkUnitsFormSchema.safeParse({ ...valid, numberTo: '1000000' }))).toContain('numberTo: Usa un número entero entre 1 y 999.999.')
    expect(issues(bulkUnitsFormSchema.safeParse({ ...valid, numberFrom: '0' }))).toContain('numberFrom: Usa un número entero entre 1 y 999.999.')
    expect(issues(bulkUnitsFormSchema.safeParse({ ...valid, numberFrom: '1.5' }))).toContain('numberFrom: Usa un número entero entre 1 y 999.999.')
  })

  it('el inicial no puede ser mayor que el final', () => {
    expect(issues(bulkUnitsFormSchema.safeParse({ ...valid, numberFrom: '20', numberTo: '10' }))).toContain(`numberFrom: ${RANGE_ORDER_MESSAGE}`)
  })

  it('el rango no puede exceder 1.000 unidades: 1.000 pasa y 1.001 no', () => {
    expect(bulkUnitsFormSchema.safeParse({ ...valid, numberFrom: '1', numberTo: '1000' }).success).toBe(true)
    expect(issues(bulkUnitsFormSchema.safeParse({ ...valid, numberFrom: '1', numberTo: '1001' }))).toContain(`numberTo: ${RANGE_SIZE_MESSAGE}`)
  })

  it('bloque 16, tipo 50 y piso -20..200 como en una sola unidad', () => {
    expect(bulkUnitsFormSchema.safeParse({ ...valid, block: 'B'.repeat(17) }).success).toBe(false)
    expect(bulkUnitsFormSchema.safeParse({ ...valid, type: 'T'.repeat(51) }).success).toBe(false)
    expect(bulkUnitsFormSchema.safeParse({ ...valid, floor: '-21' }).success).toBe(false)
  })

  it('el payload conserva el interruptor "activas" y el condominio', () => {
    expect(toBulkPayload({ ...valid, block: 'b', floor: '-1', type: 'Bodega', active: false }, 'org-1')).toEqual({
      numberFrom: 101,
      numberTo: 112,
      active: false,
      block: 'b',
      floor: -1,
      type: 'Bodega',
      organizationId: 'org-1',
    })
    expect(toBulkPayload(valid)).toEqual({ numberFrom: 101, numberTo: 112, active: true })
  })

  it('vista previa: cuántas se crean y los primeros identificadores', () => {
    const preview = previewBulk({ block: 'b', numberFrom: '101', numberTo: '112' })
    expect(preview.count).toBe(12)
    expect(preview.samples).toEqual(['B-101', 'B-102', 'B-103', 'B-104', 'B-105', 'B-106', 'B-107', 'B-108'])
  })

  it('vista previa: tolera campos a medio llenar y avisa rangos imposibles', () => {
    expect(previewBulk({ block: '', numberFrom: '1', numberTo: '' }).count).toBe(0)
    expect(previewBulk({ block: '', numberFrom: '5', numberTo: '2' })).toMatchObject({ count: 0, inverted: true })
    expect(previewBulk({ block: '', numberFrom: '1', numberTo: '1001' })).toMatchObject({ count: 0, tooLarge: true })
    expect(previewBulk({ block: '', numberFrom: '1', numberTo: '1000' }).count).toBe(1000)
  })
})
