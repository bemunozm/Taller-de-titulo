import { describe, expect, it } from 'vitest'
import {
  classifyResidentVisits,
  classifyStaffAgenda,
  countTodayVisits,
  formatDayAndClock,
  formatDayHeading,
  formatLongDate,
  getAgendaTime,
  getStaffRowAction,
  groupVisitsByDay,
  paginate,
  formatChileanPlate,
  formatCurrentPassCount,
  formatUnitLabel,
  formatVisitUses,
  formatVisitWindow,
  getDefaultTimes,
  getInitials,
  getPresetDates,
  getVisitPassFacts,
  inferDatePreset,
  isChileanCarPlate,
  isoToLocalParts,
  localInputToIso,
  matchesVisitSearch,
  normalizePlate,
  toDateInputValue,
  toDateTimeInputValue,
  toTimeInputValue,
  type VisitLike,
} from './visitsView'

// Sábado 5 de diciembre de 2026, 17:42 (hora local del runner).
const NOW = new Date(2026, 11, 5, 17, 42)

function visit(overrides: Partial<VisitLike> = {}): VisitLike {
  return {
    status: 'pending',
    type: 'pedestrian',
    visitorName: 'María González',
    visitorRut: '12.345.678-9',
    validFrom: new Date(2026, 11, 5, 18, 0),
    validUntil: new Date(2026, 11, 5, 23, 0),
    maxUses: 1,
    usedCount: 0,
    ...overrides,
  }
}

describe('formatVisitWindow', () => {
  it('hoy', () => {
    expect(formatVisitWindow(visit(), NOW)).toBe('Hoy, 18:00 a 23:00')
  })

  it('mañana', () => {
    const tomorrow = visit({ validFrom: new Date(2026, 11, 6, 10, 0), validUntil: new Date(2026, 11, 6, 12, 0) })
    expect(formatVisitWindow(tomorrow, NOW)).toBe('Mañana, 10:00 a 12:00')
  })

  it('ayer', () => {
    const yesterday = visit({ validFrom: new Date(2026, 11, 4, 12, 0), validUntil: new Date(2026, 11, 4, 15, 0) })
    expect(formatVisitWindow(yesterday, NOW)).toBe('Ayer, 12:00 a 15:00')
  })

  it('otro día del mismo mes lleva día y número', () => {
    const later = visit({ validFrom: new Date(2026, 11, 11, 9, 0), validUntil: new Date(2026, 11, 11, 10, 30) })
    expect(formatVisitWindow(later, NOW)).toBe('vie 11, 09:00 a 10:30')
  })

  it('otro mes agrega el mes', () => {
    const later = visit({ validFrom: new Date(2027, 0, 2, 9, 0), validUntil: new Date(2027, 0, 2, 10, 0) })
    expect(formatVisitWindow(later, NOW)).toBe('sáb 2 ene, 09:00 a 10:00')
  })

  it('varios días ya iniciada: "Hasta el viernes 11"', () => {
    const range = visit({ validFrom: new Date(2026, 11, 3, 8, 0), validUntil: new Date(2026, 11, 11, 20, 0) })
    expect(formatVisitWindow(range, NOW)).toBe('Hasta el viernes 11')
  })

  it('varios días, termina hoy o mañana', () => {
    const endsToday = visit({ validFrom: new Date(2026, 11, 3, 8, 0), validUntil: new Date(2026, 11, 5, 20, 0) })
    const endsTomorrow = visit({ validFrom: new Date(2026, 11, 3, 8, 0), validUntil: new Date(2026, 11, 6, 20, 0) })
    expect(formatVisitWindow(endsToday, NOW)).toBe('Hasta hoy, 20:00')
    expect(formatVisitWindow(endsTomorrow, NOW)).toBe('Hasta mañana, 20:00')
  })

  it('varios días muy lejanos usan el día y el mes', () => {
    const far = visit({ validFrom: new Date(2026, 11, 3, 8, 0), validUntil: new Date(2026, 11, 24, 20, 0) })
    expect(formatVisitWindow(far, NOW)).toBe('Hasta el 24 dic')
  })

  it('varios días que aún no empiezan', () => {
    const future = visit({ validFrom: new Date(2026, 11, 11, 9, 0), validUntil: new Date(2026, 11, 13, 20, 0) })
    expect(formatVisitWindow(future, NOW)).toBe('Del vie 11 al dom 13')
  })

  it('quien está adentro muestra la hora de entrada', () => {
    const inside = visit({ status: 'active', entryTime: new Date(2026, 11, 5, 15, 12) })
    expect(formatVisitWindow(inside, NOW)).toBe('Entró a las 15:12')
  })

  it('entró otro día', () => {
    const inside = visit({ status: 'active', entryTime: new Date(2026, 11, 4, 22, 5) })
    expect(formatVisitWindow(inside, NOW)).toBe('Entró ayer a las 22:05')
  })

  it('acepta fechas ISO como string', () => {
    const iso = visit({
      validFrom: new Date(2026, 11, 5, 18, 0).toISOString(),
      validUntil: new Date(2026, 11, 5, 23, 0).toISOString(),
    })
    expect(formatVisitWindow(iso, NOW)).toBe('Hoy, 18:00 a 23:00')
  })
})

describe('formatVisitUses', () => {
  it.each<[Partial<VisitLike>, string, string]>([
    [{ maxUses: 1, usedCount: 0 }, 'pending', '1 disponible'],
    [{ maxUses: 1, usedCount: 1 }, 'completed', 'Usado'],
    [{ maxUses: 3, usedCount: 2 }, 'ready', '2 de 3'],
    [{ maxUses: 3, usedCount: 0 }, 'pending', '0 de 3'],
    [{ maxUses: null, usedCount: 4 }, 'ready', 'Sin límite'],
    [{ maxUses: undefined, usedCount: 0 }, 'pending', 'Sin límite'],
    [{ maxUses: 1, usedCount: 0 }, 'expired', 'No se usó'],
    [{ maxUses: null, usedCount: 0 }, 'cancelled', 'No se usó'],
  ])('%j (%s) -> %s', (uses, status, expected) => {
    expect(formatVisitUses({ maxUses: 1, usedCount: 0, ...uses }, status)).toBe(expected)
  })
})

describe('formatChileanPlate / normalizePlate', () => {
  it.each([
    ['KJTR42', 'KJ·TR·42'],
    ['kj-tr 42', 'KJ·TR·42'],
    ['AB1234', 'AB·12·34'],
    ['AB123', 'AB123'],
    ['ABCDE12', 'ABCDE12'],
    ['', ''],
  ])('%s -> %s', (input, expected) => {
    expect(formatChileanPlate(input)).toBe(expected)
  })

  it('normalizePlate deja solo A-Z y 0-9 en mayúsculas', () => {
    expect(normalizePlate('kj·tr 42!')).toBe('KJTR42')
  })
})

describe('isChileanCarPlate', () => {
  it.each([
    ['KJTR42', true],
    ['kj-tr 42', true],
    ['AB1234', true],
    ['RWK58', false],
    ['ABC123', false],
    ['KJTR421', false],
    ['', false],
  ])('%s -> %s', (input, expected) => {
    expect(isChileanCarPlate(input)).toBe(expected)
  })
})

describe('getInitials', () => {
  it.each([
    ['María González', 'MG'],
    ['Repartidor', 'R'],
    ['  ana   maría   díaz ', 'AM'],
    ['', ''],
  ])('%j -> %j', (name, expected) => {
    expect(getInitials(name)).toBe(expected)
  })
})

describe('getVisitPassFacts', () => {
  it('peatonal esperada', () => {
    expect(getVisitPassFacts(visit(), NOW)).toEqual({
      status: 'pending',
      when: 'Hoy, 18:00 a 23:00',
      how: 'A pie',
      uses: '1 disponible',
      usesLabel: 'INGRESOS',
    })
  })

  it('vehicular con patente solicitada', () => {
    const facts = getVisitPassFacts(visit({ type: 'vehicular', requestedPlate: 'bbcl21' }), NOW)
    expect(facts.how).toBe('BB·CL·21')
  })

  it('vehicular sin patente conocida', () => {
    expect(getVisitPassFacts(visit({ type: 'vehicular' }), NOW).how).toBe('En vehículo')
  })

  it('una visita pendiente con la ventana vencida se ve vencida', () => {
    const past = visit({ validFrom: new Date(2026, 11, 5, 9, 0), validUntil: new Date(2026, 11, 5, 12, 0) })
    expect(getVisitPassFacts(past, NOW)).toMatchObject({ status: 'expired', uses: 'No se usó' })
  })

  it('quien está adentro muestra hasta cuándo puede quedarse', () => {
    const inside = visit({
      status: 'active',
      entryTime: new Date(2026, 11, 5, 15, 12),
      validUntil: new Date(2026, 11, 5, 21, 0),
      usedCount: 1,
    })
    expect(getVisitPassFacts(inside, NOW)).toMatchObject({
      status: 'active',
      when: 'Entró a las 15:12',
      uses: 'Hasta las 21:00',
      usesLabel: 'HASTA',
    })
  })
})

describe('fecha local <-> ISO', () => {
  it('toDateInputValue / toTimeInputValue / toDateTimeInputValue usan la hora local', () => {
    const date = new Date(2026, 11, 5, 9, 5)
    expect(toDateInputValue(date)).toBe('2026-12-05')
    expect(toTimeInputValue(date)).toBe('09:05')
    expect(toDateTimeInputValue(date)).toBe('2026-12-05T09:05')
  })

  it('localInputToIso interpreta la hora como local, no como UTC', () => {
    const iso = localInputToIso('2026-12-05', '18:30')
    expect(iso).toBe(new Date(2026, 11, 5, 18, 30).toISOString())
    // Si se interpretara como UTC, la hora local de vuelta no coincidiría (salvo en UTC).
    expect(isoToLocalParts(iso ?? '')).toEqual({ date: '2026-12-05', time: '18:30' })
  })

  it('acepta un datetime-local como único argumento', () => {
    expect(localInputToIso('2026-12-05T18:30')).toBe(new Date(2026, 11, 5, 18, 30).toISOString())
  })

  it('ida y vuelta de un instante ISO conserva la hora local', () => {
    const original = new Date(2026, 6, 1, 7, 45)
    const { date, time } = isoToLocalParts(original.toISOString())
    expect(localInputToIso(date, time)).toBe(original.toISOString())
  })

  it.each([
    ['', '18:00'],
    ['2026-12-05', ''],
    ['2026-13-05', '18:00'],
    ['2026-02-30', '18:00'],
    ['2026-12-05', '25:00'],
    ['hoy', '18:00'],
  ])('rechaza %j %j', (date, time) => {
    expect(localInputToIso(date, time)).toBeNull()
  })

  it('rechaza un datetime-local inválido', () => {
    expect(localInputToIso('2026-12-05 18:30')).toBeNull()
  })
})

describe('presets de fecha', () => {
  it('hoy y mañana', () => {
    expect(getPresetDates('today', NOW)).toEqual({ startDate: '2026-12-05', endDate: '2026-12-05' })
    expect(getPresetDates('tomorrow', NOW)).toEqual({ startDate: '2026-12-06', endDate: '2026-12-06' })
  })

  it('fin de semana desde el sábado: hoy y mañana', () => {
    expect(getPresetDates('weekend', NOW)).toEqual({ startDate: '2026-12-05', endDate: '2026-12-06' })
  })

  it('fin de semana desde el domingo: solo hoy', () => {
    expect(getPresetDates('weekend', new Date(2026, 11, 6, 10, 0))).toEqual({
      startDate: '2026-12-06',
      endDate: '2026-12-06',
    })
  })

  it('fin de semana entre semana: el sábado y domingo que vienen', () => {
    expect(getPresetDates('weekend', new Date(2026, 11, 2, 10, 0))).toEqual({
      startDate: '2026-12-05',
      endDate: '2026-12-06',
    })
    expect(getPresetDates('weekend', new Date(2026, 11, 4, 10, 0))).toEqual({
      startDate: '2026-12-05',
      endDate: '2026-12-06',
    })
  })

  it('"custom" parte de hoy', () => {
    expect(getPresetDates('custom', NOW)).toEqual({ startDate: '2026-12-05', endDate: '2026-12-05' })
  })

  it('inferDatePreset reconoce los presets y cae en "custom"', () => {
    expect(inferDatePreset({ startDate: '2026-12-05', endDate: '2026-12-05' }, new Date(2026, 11, 3))).toBe('custom')
    expect(inferDatePreset({ startDate: '2026-12-05', endDate: '2026-12-05' }, NOW)).toBe('today')
    expect(inferDatePreset({ startDate: '2026-12-06', endDate: '2026-12-06' }, NOW)).toBe('tomorrow')
    expect(inferDatePreset({ startDate: '2026-12-05', endDate: '2026-12-06' }, NOW)).toBe('weekend')
    expect(inferDatePreset({ startDate: '2026-12-10', endDate: '2026-12-12' }, NOW)).toBe('custom')
  })

  it('horas por defecto: hoy desde la próxima media hora por cuatro horas', () => {
    expect(getDefaultTimes('today', NOW)).toEqual({ startTime: '18:00', endTime: '22:00' })
    expect(getDefaultTimes('today', new Date(2026, 11, 5, 17, 0))).toEqual({ startTime: '17:00', endTime: '21:00' })
  })

  it('horas por defecto: no pasa de medianoche', () => {
    expect(getDefaultTimes('today', new Date(2026, 11, 5, 23, 50))).toEqual({ startTime: '23:30', endTime: '23:59' })
    expect(getDefaultTimes('today', new Date(2026, 11, 5, 21, 40))).toEqual({ startTime: '22:00', endTime: '23:59' })
  })

  it('horas por defecto de otros días', () => {
    expect(getDefaultTimes('tomorrow', NOW)).toEqual({ startTime: '09:00', endTime: '20:00' })
    expect(getDefaultTimes('weekend', NOW)).toEqual({ startTime: '09:00', endTime: '20:00' })
  })
})

describe('classifyResidentVisits', () => {
  it('separa vigentes e historial usando el estado efectivo', () => {
    const awaiting = visit({ status: 'awaiting_approval', visitorName: 'Por aprobar' })
    const active = visit({ status: 'active', visitorName: 'Adentro' })
    const ready = visit({ status: 'ready', visitorName: 'Reingreso' })
    const pending = visit({ visitorName: 'Esperada' })
    const expiredByTime = visit({
      visitorName: 'Vencida sin marcar',
      validFrom: new Date(2026, 11, 5, 9, 0),
      validUntil: new Date(2026, 11, 5, 12, 0),
    })
    const done = visit({ status: 'completed', visitorName: 'Finalizada' })
    const cancelled = visit({ status: 'cancelled', visitorName: 'Cancelada' })
    const denied = visit({ status: 'denied', visitorName: 'Rechazada' })
    const unknown = visit({ status: 'algo_nuevo', visitorName: 'Desconocida' })

    const { current, history } = classifyResidentVisits(
      [done, pending, expiredByTime, active, cancelled, awaiting, denied, ready, unknown],
      NOW,
    )

    expect(current.map((v) => v.visitorName)).toEqual(['Por aprobar', 'Adentro', 'Reingreso', 'Esperada'])
    expect(history.map((v) => v.visitorName).sort()).toEqual(
      ['Cancelada', 'Desconocida', 'Finalizada', 'Rechazada', 'Vencida sin marcar'].sort(),
    )
  })

  it('ordena las vigentes por inicio y el historial por fin más reciente', () => {
    const later = visit({ visitorName: 'Más tarde', validFrom: new Date(2026, 11, 5, 20, 0) })
    const sooner = visit({ visitorName: 'Antes', validFrom: new Date(2026, 11, 5, 18, 0) })
    const oldDone = visit({
      status: 'completed',
      visitorName: 'Vieja',
      validFrom: new Date(2026, 11, 1, 10, 0),
      validUntil: new Date(2026, 11, 1, 12, 0),
    })
    const recentDone = visit({
      status: 'completed',
      visitorName: 'Reciente',
      validFrom: new Date(2026, 11, 4, 10, 0),
      validUntil: new Date(2026, 11, 4, 12, 0),
    })

    const { current, history } = classifyResidentVisits([later, oldDone, sooner, recentDone], NOW)

    expect(current.map((v) => v.visitorName)).toEqual(['Antes', 'Más tarde'])
    expect(history.map((v) => v.visitorName)).toEqual(['Reciente', 'Vieja'])
  })

  it('una lista vacía da dos listas vacías', () => {
    expect(classifyResidentVisits([], NOW)).toEqual({ current: [], history: [] })
  })
})

describe('matchesVisitSearch', () => {
  const maria = visit({ visitorName: 'María González', visitorRut: '12.345.678-9' })
  const pedro = visit({ visitorName: 'Pedro Soto', type: 'vehicular', requestedPlate: 'KJTR42', visitorRut: null })

  it('una búsqueda vacía coincide con todo', () => {
    expect(matchesVisitSearch(maria, '')).toBe(true)
    expect(matchesVisitSearch(maria, '   ')).toBe(true)
  })

  it('por nombre, sin tildes ni mayúsculas', () => {
    expect(matchesVisitSearch(maria, 'maria')).toBe(true)
    expect(matchesVisitSearch(maria, 'GONZALEZ')).toBe(true)
    expect(matchesVisitSearch(maria, 'pedro')).toBe(false)
  })

  it('por RUT con o sin puntos y guion', () => {
    expect(matchesVisitSearch(maria, '12.345.678-9')).toBe(true)
    expect(matchesVisitSearch(maria, '12345678')).toBe(true)
    expect(matchesVisitSearch(maria, '99999')).toBe(false)
  })

  it('por patente con o sin separadores, también la solicitada', () => {
    expect(matchesVisitSearch(pedro, 'kjt')).toBe(true)
    expect(matchesVisitSearch(pedro, 'KJ·TR·42')).toBe(true)
    expect(matchesVisitSearch(pedro, 'kj tr')).toBe(true)
    expect(matchesVisitSearch(pedro, 'zzzz')).toBe(false)
  })

  it('no coincide por caracteres sueltos de puntuación', () => {
    expect(matchesVisitSearch(maria, '--')).toBe(false)
  })
})

describe('cabecera', () => {
  it('formatUnitLabel', () => {
    expect(formatUnitLabel({ identifier: 'C-12', number: '12', type: 'casa' })).toBe('Casa 12')
    expect(formatUnitLabel({ identifier: 'A-101', number: '101', type: 'Departamento' })).toBe('Depto. A-101')
    expect(formatUnitLabel({ identifier: 'Torre 2 · 305', number: '305', type: null })).toBe('Torre 2 · 305')
    expect(formatUnitLabel(null)).toBeNull()
    expect(formatUnitLabel(undefined)).toBeNull()
  })

  it('formatCurrentPassCount', () => {
    expect(formatCurrentPassCount(0)).toBe('Sin pases vigentes')
    expect(formatCurrentPassCount(1)).toBe('1 pase vigente')
    expect(formatCurrentPassCount(4)).toBe('4 pases vigentes')
  })
})

describe('agenda del personal: clasificación', () => {
  const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m)

  it('reparte en secciones y ordena cada una', () => {
    const awaiting = visit({ status: 'awaiting_approval', visitorName: 'Repartidor', validUntil: at(5, 18, 10) })
    const inside = visit({ status: 'active', visitorName: 'Adentro B', entryTime: at(5, 16, 0), validFrom: at(5, 15, 0) })
    const inside2 = visit({ status: 'active', visitorName: 'Adentro A', entryTime: at(5, 15, 12), validFrom: at(5, 15, 0) })
    const late = visit({ visitorName: 'Tarde', validFrom: at(5, 20, 30), validUntil: at(5, 23, 30) })
    const early = visit({ visitorName: 'Temprano', validFrom: at(5, 16, 0), validUntil: at(5, 20, 0) })
    const free = visit({ status: 'ready', visitorName: 'Libre', validFrom: at(2, 8, 0), validUntil: at(11, 20, 0) })
    const tomorrow = visit({ visitorName: 'Mañana', validFrom: at(6, 10, 0), validUntil: at(6, 12, 0) })
    const nextWeek = visit({ visitorName: 'Próxima', validFrom: at(9, 10, 0), validUntil: at(9, 12, 0) })
    const expired = visit({ visitorName: 'Vencida', validFrom: at(5, 9, 0), validUntil: at(5, 12, 0) })
    const done = visit({ status: 'completed', visitorName: 'Finalizada', validUntil: at(4, 12, 0) })
    const cancelled = visit({ status: 'cancelled', visitorName: 'Cancelada', validUntil: at(4, 18, 0) })

    const agenda = classifyStaffAgenda(
      [late, tomorrow, done, inside, expired, nextWeek, early, awaiting, free, inside2, cancelled],
      NOW,
    )

    expect(agenda.awaiting.map((v) => v.visitorName)).toEqual(['Repartidor'])
    expect(agenda.inside.map((v) => v.visitorName)).toEqual(['Adentro A', 'Adentro B'])
    expect(agenda.arriving.map((v) => v.visitorName)).toEqual(['Libre', 'Temprano', 'Tarde'])
    expect(agenda.upcoming.map((v) => v.visitorName)).toEqual(['Mañana', 'Próxima'])
    expect(agenda.history.map((v) => v.visitorName)).toEqual(['Vencida', 'Cancelada', 'Finalizada'])
    expect(countTodayVisits(agenda)).toBe(6)
  })

  it('getAgendaTime por sección', () => {
    const base = visit({ validFrom: at(5, 18, 0), validUntil: at(5, 23, 0) })
    expect(getAgendaTime(visit({ validUntil: at(5, 18, 10) }), 'awaiting', NOW)).toEqual({ primary: '28 min', secondary: 'para responder' })
    expect(getAgendaTime(visit({ entryTime: at(5, 15, 12) }), 'inside', NOW)).toEqual({ primary: '15:12', secondary: 'entró' })
    expect(getAgendaTime(base, 'arriving', NOW)).toEqual({ primary: '18:00', secondary: 'hasta 23:00' })
    const free = visit({ validFrom: at(2, 8, 0), validUntil: at(11, 20, 0) })
    expect(getAgendaTime(free, 'arriving', NOW)).toEqual({ primary: 'Libre', secondary: 'hasta el vie 11' })
    const multi = visit({ validFrom: at(9, 8, 0), validUntil: at(11, 20, 0) })
    expect(getAgendaTime(multi, 'upcoming', NOW)).toEqual({ primary: '08:00', secondary: 'hasta el vie 11' })
  })

  it('getStaffRowAction: entrada, salida, "válida desde" o nada', () => {
    expect(getStaffRowAction(visit({ validFrom: at(5, 17, 0) }), NOW)).toEqual({ kind: 'check-in' })
    expect(getStaffRowAction(visit({ status: 'active', usedCount: 1 }), NOW)).toEqual({ kind: 'check-out' })
    expect(getStaffRowAction(visit(), NOW)).toEqual({ kind: 'not-yet', from: at(5, 18, 0) })
    expect(getStaffRowAction(visit({ status: 'awaiting_approval' }), NOW)).toEqual({ kind: 'none' })
    expect(getStaffRowAction(visit({ status: 'completed' }), NOW)).toEqual({ kind: 'none' })
    expect(getStaffRowAction(visit({ validFrom: at(5, 17, 0), maxUses: 1, usedCount: 1 }), NOW)).toEqual({ kind: 'none' })
    expect(getStaffRowAction(visit({ validFrom: at(5, 9, 0), validUntil: at(5, 12, 0) }), NOW)).toEqual({ kind: 'none' })
  })
})

describe('agenda del personal: fechas, grupos y páginas', () => {
  it('formatLongDate / formatDayHeading / formatDayAndClock', () => {
    expect(formatLongDate(NOW)).toBe('Sábado 5 de diciembre')
    expect(formatDayHeading(NOW, NOW)).toBe('Hoy')
    expect(formatDayHeading(new Date(2026, 11, 6), NOW)).toBe('Mañana')
    expect(formatDayHeading(new Date(2026, 11, 4), NOW)).toBe('Ayer')
    expect(formatDayHeading(new Date(2026, 11, 11), NOW)).toBe('Viernes 11 de diciembre')
    expect(formatDayAndClock(new Date(2026, 11, 4, 21, 14), NOW)).toBe('Ayer a las 21:14')
    expect(formatDayAndClock(new Date(2026, 11, 11, 10, 0), NOW)).toBe('vie 11 a las 10:00')
  })

  it('groupVisitsByDay conserva el orden y agrupa por día', () => {
    const a = visit({ visitorName: 'A', validFrom: new Date(2026, 11, 6, 9, 0) })
    const b = visit({ visitorName: 'B', validFrom: new Date(2026, 11, 6, 15, 0) })
    const c = visit({ visitorName: 'C', validFrom: new Date(2026, 11, 9, 9, 0) })
    const groups = groupVisitsByDay([a, b, c], (v) => v.validFrom, NOW)
    expect(groups.map((g) => [g.heading, g.items.map((v) => v.visitorName)])).toEqual([
      ['Mañana', ['A', 'B']],
      ['Miércoles 9 de diciembre', ['C']],
    ])
  })

  it('paginate acota la página', () => {
    const items = Array.from({ length: 45 }, (_, i) => i)
    expect(paginate(items, 1).items).toHaveLength(20)
    expect(paginate(items, 3)).toMatchObject({ page: 3, pageCount: 3 })
    expect(paginate(items, 3).items).toHaveLength(5)
    expect(paginate(items, 99).page).toBe(3)
    expect(paginate([], 1)).toEqual({ items: [], page: 1, pageCount: 1 })
  })
})
