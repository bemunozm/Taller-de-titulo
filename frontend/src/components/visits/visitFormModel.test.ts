import { describe, expect, it } from 'vitest'
import type { CreateVisitFormData, Visit } from '@/types/index'
import {
  applyPreset,
  buildFormDefaults,
  buildSchedule,
  buildVisitPayload,
  hasExtraDetails,
  scheduleToMaxUses,
  scheduleToRange,
  type VisitSchedule,
} from './visitFormModel'

// Sábado 5 de diciembre de 2026, 17:42 (hora local).
const NOW = new Date(2026, 11, 5, 17, 42)
const HOST_ID = '55555555-5555-4555-8555-555555555555'

function visit(overrides: Partial<Visit> = {}): Visit {
  return {
    id: '66666666-6666-4666-8666-666666666666',
    type: 'pedestrian',
    status: 'pending',
    visitorName: 'Pedro Soto',
    usedCount: 0,
    maxUses: 3,
    qrCode: 'qr-1',
    validFrom: new Date(2026, 11, 2, 9, 30),
    validUntil: new Date(2026, 11, 2, 12, 15),
    createdAt: new Date(2026, 11, 1, 10, 0),
    updatedAt: new Date(2026, 11, 1, 10, 0),
    ...overrides,
  }
}

describe('buildSchedule', () => {
  it('crear: hoy, desde la próxima media hora y una sola vez', () => {
    expect(buildSchedule({ mode: 'create' }, NOW)).toEqual({
      preset: 'today',
      startDate: '2026-12-05',
      startTime: '18:00',
      endDate: '2026-12-05',
      endTime: '22:00',
      timesTouched: false,
      usesMode: 'once',
      usesCount: '2',
    })
  })

  it('editar: carga la hora LOCAL de la visita (no la UTC)', () => {
    const schedule = buildSchedule({ mode: 'edit', visit: visit() }, NOW)

    expect(schedule).toMatchObject({
      startDate: '2026-12-02',
      startTime: '09:30',
      endDate: '2026-12-02',
      endTime: '12:15',
      usesMode: 'many',
      usesCount: '3',
    })
  })

  it('editar: ida y vuelta a ISO conserva los mismos instantes', () => {
    const original = visit()
    const range = scheduleToRange(buildSchedule({ mode: 'edit', visit: original }, NOW))

    expect(range.validFrom).toBe(original.validFrom.toISOString())
    expect(range.validUntil).toBe(original.validUntil.toISOString())
  })

  it('editar infiere el preset de las fechas guardadas', () => {
    const tomorrow = visit({ validFrom: new Date(2026, 11, 6, 10, 0), validUntil: new Date(2026, 11, 6, 12, 0) })
    const later = visit({ validFrom: new Date(2026, 11, 20, 10, 0), validUntil: new Date(2026, 11, 22, 12, 0) })

    expect(buildSchedule({ mode: 'edit', visit: tomorrow }, NOW).preset).toBe('tomorrow')
    expect(buildSchedule({ mode: 'edit', visit: later }, NOW).preset).toBe('custom')
  })

  it('invitar de nuevo: fechas de hoy y horas desde ahora, conserva los ingresos', () => {
    const schedule = buildSchedule({ mode: 'invite', visit: visit({ maxUses: null }) }, NOW)

    expect(schedule).toMatchObject({
      preset: 'today',
      startDate: '2026-12-05',
      startTime: '18:00',
      endTime: '22:00',
      usesMode: 'unlimited',
    })
  })

  it.each<[number | null | undefined, string]>([
    [1, 'once'],
    [null, 'unlimited'],
    [undefined, 'unlimited'],
    [5, 'many'],
  ])('maxUses %s -> modo %s', (maxUses, mode) => {
    expect(buildSchedule({ mode: 'edit', visit: visit({ maxUses }) }, NOW).usesMode).toBe(mode)
  })
})

describe('applyPreset', () => {
  const base = buildSchedule({ mode: 'create' }, NOW)

  it('cambia las fechas y, si nadie tocó las horas, usa las del preset', () => {
    expect(applyPreset(base, 'tomorrow', NOW)).toMatchObject({
      preset: 'tomorrow',
      startDate: '2026-12-06',
      endDate: '2026-12-06',
      startTime: '09:00',
      endTime: '20:00',
    })
  })

  it('"Fin de semana" abarca sábado y domingo', () => {
    expect(applyPreset(base, 'weekend', new Date(2026, 11, 2, 10, 0))).toMatchObject({
      startDate: '2026-12-05',
      endDate: '2026-12-06',
    })
  })

  it('si la persona ya cambió las horas, se respetan', () => {
    const touched: VisitSchedule = { ...base, startTime: '13:00', endTime: '14:00', timesTouched: true }

    expect(applyPreset(touched, 'tomorrow', NOW)).toMatchObject({ startTime: '13:00', endTime: '14:00' })
  })

  it('"Elegir fechas" no toca las fechas', () => {
    const next = applyPreset({ ...base, startDate: '2026-12-10', endDate: '2026-12-12' }, 'custom', NOW)

    expect(next).toMatchObject({ preset: 'custom', startDate: '2026-12-10', endDate: '2026-12-12' })
  })
})

describe('scheduleToRange / scheduleToMaxUses', () => {
  const base = buildSchedule({ mode: 'create' }, NOW)

  it('arma instantes ISO a partir de la fecha y hora locales', () => {
    expect(scheduleToRange(base)).toEqual({
      validFrom: new Date(2026, 11, 5, 18, 0).toISOString(),
      validUntil: new Date(2026, 11, 5, 22, 0).toISOString(),
    })
  })

  it('una hora vacía da un instante vacío (el schema lo reclama)', () => {
    expect(scheduleToRange({ ...base, startTime: '' }).validFrom).toBe('')
  })

  it('ingresos: una vez, varias o sin límite', () => {
    expect(scheduleToMaxUses({ ...base, usesMode: 'once' })).toBe(1)
    expect(scheduleToMaxUses({ ...base, usesMode: 'many', usesCount: '4' })).toBe(4)
    expect(scheduleToMaxUses({ ...base, usesMode: 'unlimited' })).toBeUndefined()
  })

  it('"Varias" sin cantidad válida da 0, nunca "sin límite" sin querer', () => {
    for (const usesCount of ['', 'abc', '0', '-2', '2.5']) {
      expect(scheduleToMaxUses({ ...base, usesMode: 'many', usesCount })).toBe(0)
    }
  })
})

describe('buildVisitPayload', () => {
  const data: CreateVisitFormData = {
    type: 'pedestrian',
    visitorName: 'Ana',
    visitorRut: '  ',
    visitorPhone: '',
    reason: ' Cumpleaños ',
    validFrom: '2026-12-05T21:00:00.000Z',
    validUntil: '2026-12-06T01:00:00.000Z',
    hostId: HOST_ID,
    maxUses: 1,
    vehiclePlate: 'ab-cd12',
    vehicleBrand: 'Toyota',
    vehicleModel: '',
    vehicleColor: 'Blanco',
  }

  it('los opcionales vacíos no viajan y el motivo se recorta', () => {
    const payload = buildVisitPayload(data, { isEditing: false, usesMode: 'once' })

    expect(payload.visitorRut).toBeUndefined()
    expect(payload.visitorPhone).toBeUndefined()
    expect(payload.reason).toBe('Cumpleaños')
    expect(payload.maxUses).toBe(1)
  })

  it('peatonal: ningún dato de vehículo', () => {
    const payload = buildVisitPayload(data, { isEditing: false, usesMode: 'once' })

    expect(payload).toMatchObject({
      vehiclePlate: undefined,
      vehicleBrand: undefined,
      vehicleModel: undefined,
      vehicleColor: undefined,
    })
  })

  it('vehicular: patente normalizada y marca/modelo/color sin vacíos', () => {
    const payload = buildVisitPayload({ ...data, type: 'vehicular' }, { isEditing: false, usesMode: 'once' })

    expect(payload).toMatchObject({
      vehiclePlate: 'ABCD12',
      vehicleBrand: 'Toyota',
      vehicleModel: undefined,
      vehicleColor: 'Blanco',
    })
  })

  it('editar: RUT, teléfono y motivo vacíos viajan como "" para que el servidor los borre', () => {
    const payload = buildVisitPayload(
      { ...data, visitorRut: '', visitorPhone: '   ', reason: '' },
      { isEditing: true, usesMode: 'once' },
    )

    expect(payload.visitorRut).toBe('')
    expect(payload.visitorPhone).toBe('')
    expect(payload.reason).toBe('')
  })

  it('editar: los opcionales con valor viajan recortados', () => {
    const payload = buildVisitPayload(
      { ...data, visitorRut: '12.345.678-5', visitorPhone: '+56911111111', reason: ' Gasfíter ' },
      { isEditing: true, usesMode: 'once' },
    )

    expect(payload).toMatchObject({ visitorRut: '12.345.678-5', visitorPhone: '+56911111111', reason: 'Gasfíter' })
  })

  it('editar: marca, modelo y color no viajan (el servidor los ignora y el formulario los bloquea)', () => {
    const payload = buildVisitPayload({ ...data, type: 'vehicular' }, { isEditing: true, usesMode: 'once' })

    expect(payload.vehiclePlate).toBe('ABCD12')
    expect(payload).toMatchObject({ vehicleBrand: undefined, vehicleModel: undefined, vehicleColor: undefined })
  })

  it('sin límite: al crear se omite; al editar viaja null para quitar el límite anterior', () => {
    expect(buildVisitPayload({ ...data, maxUses: undefined }, { isEditing: false, usesMode: 'unlimited' }).maxUses).toBeUndefined()
    expect(buildVisitPayload({ ...data, maxUses: undefined }, { isEditing: true, usesMode: 'unlimited' }).maxUses).toBeNull()
  })
})

describe('buildFormDefaults / hasExtraDetails', () => {
  const schedule = buildSchedule({ mode: 'create' }, NOW)

  it('crear: campos vacíos y el usuario actual como anfitrión', () => {
    const defaults = buildFormDefaults({ mode: 'create' }, schedule, HOST_ID)

    expect(defaults).toMatchObject({
      type: 'pedestrian',
      visitorName: '',
      hostId: HOST_ID,
      maxUses: 1,
      validFrom: new Date(2026, 11, 5, 18, 0).toISOString(),
    })
    expect(hasExtraDetails(defaults)).toBe(false)
  })

  it('editar: trae los datos de la visita, con su anfitrión y patente', () => {
    const source = visit({
      type: 'vehicular',
      visitorRut: '12.345.678-5',
      requestedPlate: 'kjtr42',
      host: { id: '77777777-7777-4777-8777-777777777777', name: 'Camila' },
    })
    const defaults = buildFormDefaults({ mode: 'edit', visit: source }, schedule, HOST_ID)

    expect(defaults).toMatchObject({
      type: 'vehicular',
      visitorName: 'Pedro Soto',
      visitorRut: '12.345.678-5',
      vehiclePlate: 'KJTR42',
      hostId: '77777777-7777-4777-8777-777777777777',
    })
    expect(hasExtraDetails(defaults)).toBe(true)
  })

  it('datos nulos del servidor se vuelven textos vacíos', () => {
    const defaults = buildFormDefaults(
      { mode: 'edit', visit: visit({ visitorRut: null, visitorPhone: null, reason: null }) },
      schedule,
      HOST_ID,
    )

    expect(defaults).toMatchObject({ visitorRut: '', visitorPhone: '', reason: '' })
  })
})
