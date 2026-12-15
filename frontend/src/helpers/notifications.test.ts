import { describe, expect, it } from 'vitest'
import { makeIntercomCall, makeNotification, makeVehiclePending } from '@/test/notificationFixtures'
import {
  describeWaitReason,
  messageWithoutUnit,
  readUnit,
  badgeText,
  dayLabel,
  describeAlsoReceived,
  describeNewCount,
  describeRemaining,
  describeSettled,
  describeUnread,
  destinationLabel,
  detailFacts,
  displayPlate,
  effectiveStatus,
  formatAgo,
  formatCountdown,
  groupByDay,
  hasActiveFilters,
  iconSpec,
  isActionable,
  longDayName,
  notificationDestination,
  readViewState,
  readVehiclePendingData,
  remainingMs,
  responseKind,
  shouldToastNotification,
  totalWaitMs,
  viewStateChanges,
} from './notifications'

const NOW = Date.parse('2026-12-09T18:00:00.000Z') // 15:00 en Chile (UTC-3)

describe('badgeText', () => {
  it.each([
    [0, ''],
    [-3, ''],
    [Number.NaN, ''],
    [1, '1'],
    [9, '9'],
    [10, '9+'],
    [134, '9+'],
  ])('%s -> "%s"', (count, expected) => {
    expect(badgeText(count)).toBe(expected)
  })
})

describe('textos de la campana', () => {
  it('dice cuántos sin leer y cuántos esperan respuesta', () => {
    expect(describeUnread(0, 0)).toBe('Sin avisos sin leer')
    expect(describeUnread(1, 0)).toBe('1 aviso sin leer')
    expect(describeUnread(3, 2)).toBe('3 avisos sin leer, 2 esperan tu respuesta')
    expect(describeUnread(0, 1)).toBe('Sin avisos sin leer, 1 espera tu respuesta')
  })

  it('"1 aviso nuevo" / "N avisos nuevos"', () => {
    expect(describeNewCount(1)).toBe('1 aviso nuevo')
    expect(describeNewCount(3)).toBe('3 avisos nuevos')
  })

  it('"también lo recibieron"', () => {
    expect(describeAlsoReceived(0)).toBe('Solo te llegó a ti.')
    expect(describeAlsoReceived(1)).toBe('También lo recibió 1 persona.')
    expect(describeAlsoReceived(2)).toBe('También lo recibieron 2 personas.')
  })
})

describe('cuenta regresiva', () => {
  it.each([
    [42_000, '0:42'],
    [41_100, '0:42'],
    [0, '0:00'],
    [-500, '0:00'],
    [60_000, '1:00'],
    [14 * 60_000 + 40_000, '14:40'],
    [3_725_000, '1:02:05'],
  ])('%s ms -> %s', (ms, expected) => {
    expect(formatCountdown(ms)).toBe(expected)
  })

  it('se dice con palabras para lectores de pantalla', () => {
    expect(describeRemaining(1000)).toBe('1 segundo')
    expect(describeRemaining(42_000)).toBe('42 segundos')
    expect(describeRemaining(60_000)).toBe('1 minuto')
    expect(describeRemaining(125_000)).toBe('2 minutos y 5 segundos')
  })

  it('lo que queda y la espera total salen de expiresAt y createdAt', () => {
    const item = makeVehiclePending({ createdAt: new Date(NOW - 18_000).toISOString(), expiresAt: new Date(NOW + 42_000).toISOString() })
    expect(remainingMs(item, NOW)).toBe(42_000)
    expect(totalWaitMs(item, NOW)).toBe(60_000)
    expect(remainingMs({ expiresAt: null }, NOW)).toBe(0)
    expect(remainingMs({ expiresAt: new Date(NOW - 1).toISOString() }, NOW)).toBe(0)
  })

  it('la espera total nunca es menor que lo que queda ni cero', () => {
    expect(totalWaitMs({ createdAt: new Date(NOW + 5000).toISOString(), expiresAt: new Date(NOW + 1000).toISOString() }, NOW)).toBe(1000)
    expect(totalWaitMs({ createdAt: 'x', expiresAt: null }, NOW)).toBe(1)
  })
})

describe('estado efectivo', () => {
  it('un pendiente cuya espera pasó se ve vencido sin esperar al servidor', () => {
    const item = makeVehiclePending({ expiresAt: new Date(NOW - 1000).toISOString() })
    expect(effectiveStatus(item, NOW)).toBe('expired')
    expect(isActionable(item, NOW)).toBe(false)
  })

  it('vigente y pendiente se puede responder; resuelto no', () => {
    expect(isActionable(makeVehiclePending({ expiresAt: new Date(NOW + 5000).toISOString() }), NOW)).toBe(true)
    expect(isActionable(makeVehiclePending({ status: 'resolved' }), NOW)).toBe(false)
    expect(isActionable(makeNotification(), NOW)).toBe(false)
  })
})

describe('formatAgo', () => {
  it.each([
    [18_000, 'hace 18 s'],
    [6 * 60_000, 'hace 6 min'],
    [3 * 3_600_000, 'hace 3 h'],
    [2 * 86_400_000, 'hace 2 d'],
  ])('%s ms', (ms, expected) => {
    expect(formatAgo(new Date(NOW - ms).toISOString(), NOW)).toBe(expected)
  })

  it('una fecha inválida no dice nada', () => {
    expect(formatAgo(null, NOW)).toBe('')
    expect(formatAgo('x', NOW)).toBe('')
  })
})

describe('agrupar por día (hora de Chile)', () => {
  const at = (iso: string) => makeNotification({ createdAt: iso })
  const now = new Date(NOW)

  it('Hoy, Ayer y la fecha, conservando el orden', () => {
    const groups = groupByDay(
      [
        at('2026-12-09T18:31:00.000Z'),
        at('2026-12-09T13:00:00.000Z'),
        at('2026-12-08T22:44:00.000Z'),
        at('2026-12-07T15:00:00.000Z'),
      ],
      now,
    )
    expect(groups.map((g) => [g.label, g.items.length])).toEqual([
      ['Hoy', 2],
      ['Ayer', 1],
      ['Lunes 7 de diciembre', 1],
    ])
  })

  it('la versión larga agrega la fecha', () => {
    const [today] = groupByDay([at('2026-12-09T18:31:00.000Z')], now, true)
    expect(today.label).toBe('Hoy, miércoles 9 de diciembre')
  })

  it('un aviso de las 23:30 de Chile no cae en el día siguiente en UTC', () => {
    const [group] = groupByDay([at('2026-12-09T02:30:00.000Z')], now)
    expect(group.label).toBe('Ayer')
  })

  it('nombres de día', () => {
    expect(longDayName('2026-12-09')).toBe('miércoles 9 de diciembre')
    expect(dayLabel('2026-12-01', '2026-12-09')).toBe('Martes 1 de diciembre')
  })
})

describe('destino', () => {
  it('solo rutas internas', () => {
    expect(notificationDestination({ targetPath: '/visits?visit=1' })).toBe('/visits?visit=1')
    expect(notificationDestination({ targetPath: null })).toBeNull()
    expect(notificationDestination({ targetPath: 'https://malo.cl' })).toBeNull()
    expect(notificationDestination({ targetPath: '//malo.cl' })).toBeNull()
    expect(notificationDestination({ targetPath: '/\\malo' })).toBeNull()
    expect(notificationDestination({ targetPath: '  ' })).toBeNull()
  })

  it('el botón dice a dónde lleva', () => {
    expect(destinationLabel('/visits?visit=1')).toBe('Abrir la visita')
    expect(destinationLabel('/traceability/anomalies/9')).toBe('Revisar la alerta')
    expect(destinationLabel('/traceability/9')).toBe('Ver en Trazabilidad')
    expect(destinationLabel('/cameras')).toBe('Ver cámaras')
    expect(destinationLabel('/otra')).toBe('Abrir')
  })
})

describe('icono y tipo', () => {
  it('icono y tono por evento', () => {
    expect(iconSpec({ eventKey: 'guardian.alert', topic: 'security' })).toEqual({ kind: 'shield', tone: 'danger' })
    expect(iconSpec({ eventKey: 'camera.down', topic: 'security' })).toEqual({ kind: 'camera', tone: 'warning' })
    expect(iconSpec({ eventKey: 'intercom.call', topic: 'visits' })).toEqual({ kind: 'phone', tone: 'accent' })
    expect(iconSpec({ eventKey: 'gate.manual-open', topic: 'vehicles-gate' })).toEqual({ kind: 'gate', tone: 'accent' })
    expect(iconSpec({ eventKey: 'visit.left', topic: 'visits' })).toEqual({ kind: 'person', tone: 'accent' })
  })

  it('un evento nuevo usa el icono de su tema', () => {
    expect(iconSpec({ eventKey: 'evento.nuevo', topic: 'security' }).kind).toBe('shield')
    expect(iconSpec({ eventKey: 'evento.nuevo', topic: 'account' }).kind).toBe('account')
    expect(iconSpec({ eventKey: 'evento.nuevo', topic: 'system' }).kind).toBe('system')
  })

  it('variante de la tarjeta', () => {
    expect(responseKind({ eventKey: 'vehicle.pending' })).toBe('vehicle')
    expect(responseKind({ eventKey: 'intercom.call' })).toBe('intercom')
    expect(responseKind({ eventKey: 'guardian.alert' })).toBe('guardian')
    expect(responseKind({ eventKey: 'system.test' })).toBe('generic')
  })
})

describe('datos de cada evento', () => {
  it('vehicle.pending: sin el intento no se puede responder', () => {
    expect(readVehiclePendingData(makeVehiclePending())).toEqual({
      attemptId: 'attempt-1',
      detectionId: 'det-1',
      plate: 'KJ**42',
      cameraName: 'Portón HD',
      hasFrame: true,
    })
    expect(readVehiclePendingData(makeVehiclePending({ data: {} }))).toBeNull()
  })

  it('la patente enmascarada se muestra con puntos', () => {
    expect(displayPlate('KJ**42')).toBe('KJ••42')
  })

  it('datos del detalle: solo los que vienen', () => {
    const facts = detailFacts(
      { data: { plate: 'AB**12', channel: 'kiosk', usedCount: 1, maxUses: 3, cameraName: 'Acceso HD' } },
      new Date(NOW),
    )
    expect(facts).toEqual([
      { label: 'Patente', value: 'AB••12' },
      { label: 'Cámara', value: 'Acceso HD' },
      { label: 'Cómo llegó', value: 'Con su código QR en el kiosco' },
      { label: 'Ingresos usados', value: '1 de 3' },
    ])
    expect(detailFacts({ data: {} }, new Date(NOW))).toEqual([])
  })
})

describe('describeSettled', () => {
  it('pendiente vigente: nada que decir', () => {
    expect(describeSettled(makeVehiclePending({ expiresAt: new Date(NOW + 5000).toISOString() }), NOW)).toBeNull()
  })

  it('vehículo respondido por otra persona', () => {
    const item = makeVehiclePending({
      status: 'resolved',
      resolution: 'approved',
      resolvedAt: new Date(NOW - 10_000).toISOString(),
      resolvedBy: { id: 'u-2', name: 'Pedro Soto' },
    })
    expect(describeSettled(item, NOW)).toEqual({ tone: 'success', text: 'Pedro Soto lo dejó entrar hace 10 s' })
  })

  it('vehículo rechazado o respondido por mí', () => {
    const base = makeVehiclePending({ status: 'resolved', resolvedAt: new Date(NOW - 5000).toISOString(), resolvedBy: { id: 'u-2', name: 'Pedro Soto' } })
    expect(describeSettled({ ...base, resolution: 'rejected' }, NOW)?.text).toBe('Pedro Soto lo rechazó hace 5 s')
    expect(describeSettled({ ...base, resolution: 'approved', resolvedByMe: true }, NOW)?.text).toBe('Dejaste entrar el vehículo')
    expect(describeSettled({ ...base, resolution: 'rejected', resolvedByMe: true }, NOW)?.text).toBe('Rechazaste el vehículo')
  })

  it('vencido: el portón no se abrió', () => {
    expect(describeSettled(makeVehiclePending({ status: 'expired', resolution: 'expired' }), NOW)).toEqual({
      tone: 'warning',
      text: 'Venció sin respuesta. El portón no se abrió.',
    })
    // vencido por reloj, sin esperar al servidor
    expect(describeSettled(makeVehiclePending({ expiresAt: new Date(NOW - 1).toISOString() }), NOW)?.tone).toBe('warning')
  })

  it('citófono: respondido, rechazado, vencido y terminado', () => {
    const base = makeIntercomCall({ status: 'resolved', resolvedAt: new Date(NOW - 3000).toISOString(), resolvedBy: { id: 'u', name: 'Rosa' } })
    expect(describeSettled({ ...base, resolution: 'approved' }, NOW)?.text).toBe('Rosa dejó pasar a la visita hace 3 s')
    expect(describeSettled({ ...base, resolution: 'rejected', resolvedByMe: true }, NOW)?.text).toBe('Rechazaste la visita')
    expect(describeSettled({ ...base, status: 'expired', resolution: 'expired' }, NOW)?.text).toBe('Venció sin respuesta. La visita no pudo entrar.')
    expect(describeSettled({ ...base, resolution: 'cancelled' }, NOW)?.text).toBe('La llamada terminó antes de que alguien respondiera.')
  })

  it('sin saber qué resolvió (409), no inventa que la dejó entrar', () => {
    expect(describeSettled(makeVehiclePending({ status: 'resolved', resolution: null }), NOW)?.text).toBe('Otra persona respondió.')
  })
})

describe('estado de la página en la URL', () => {
  it('lee filtro, tema, búsqueda y aviso; lo inválido se ignora', () => {
    expect(readViewState(new URLSearchParams('filter=unread&topic=security&q=portón&item=n-1'))).toEqual({
      filter: 'unread',
      topic: 'security',
      q: 'portón',
      item: 'n-1',
    })
    expect(readViewState(new URLSearchParams('filter=otro&topic=nada'))).toEqual({ filter: 'all', topic: null, q: '', item: null })
  })

  it('arma los cambios: "todos", vacío y null quitan el parámetro', () => {
    expect(viewStateChanges({ filter: 'all', topic: null, q: '  ', item: null })).toEqual({ filter: null, topic: null, q: null, item: null })
    expect(viewStateChanges({ filter: 'needs-response', topic: 'visits', q: 'ana' })).toEqual({
      filter: 'needs-response',
      topic: 'visits',
      q: 'ana',
    })
    expect(viewStateChanges({})).toEqual({})
  })

  it('hay filtros activos', () => {
    expect(hasActiveFilters({ filter: 'all', topic: null, q: '', item: null })).toBe(false)
    expect(hasActiveFilters({ filter: 'all', topic: 'visits', q: '', item: null })).toBe(true)
    expect(hasActiveFilters({ filter: 'all', topic: null, q: ' x ', item: null })).toBe(true)
    expect(hasActiveFilters({ filter: 'unread', topic: null, q: '', item: 'n' })).toBe(true)
  })
})

describe('aviso flotante', () => {
  it('solo informativos y fuera de la lista abierta', () => {
    expect(shouldToastNotification(makeNotification(), false)).toBe(true)
    expect(shouldToastNotification(makeNotification(), true)).toBe(false)
    expect(shouldToastNotification(makeVehiclePending(), false)).toBe(false)
    expect(shouldToastNotification(makeNotification({ eventKey: 'guardian.alert' }), false)).toBe(false)
  })
})

describe('unidad de los avisos de portería', () => {
  const arrived = makeNotification({
    message: 'Llegó Ana (Uso 1/3). Visita peatonal. Unidad A-303.',
    data: { unitIdentifier: 'A-303' },
  })

  it('lee la unidad y la separa del mensaje', () => {
    expect(readUnit(arrived)).toBe('A-303')
    expect(messageWithoutUnit(arrived)).toBe('Llegó Ana (Uso 1/3). Visita peatonal.')
  })

  it('sin unidad no toca el mensaje', () => {
    const plain = makeNotification({ message: 'Llegó Ana. Unidad A-303.', data: {} })
    expect(readUnit(plain)).toBeNull()
    expect(messageWithoutUnit(plain)).toBe('Llegó Ana. Unidad A-303.')
  })

  it('si el mensaje no termina con la unidad, lo deja como está', () => {
    const other = makeNotification({ message: 'Algo pasó en la casa.', data: { unitIdentifier: 'B-2' } })
    expect(messageWithoutUnit(other)).toBe('Algo pasó en la casa.')
  })

  it('el detalle la muestra como dato', () => {
    expect(detailFacts(arrived, new Date())[0]).toEqual({ label: 'Unidad', value: 'A-303' })
  })
})

describe('describeWaitReason', () => {
  it.each([
    ['Vehículo no registrado y sin visita autorizada', 'La patente no está registrada y no hay una visita autorizada.'],
    ['Vehículo de residente sin propietario activo en el condominio - requiere aprobación', 'Es un vehículo de un residente, pero su dueño ya no figura activo en el condominio.'],
    ['Vehículo inactivo - requiere aprobación', 'El vehículo está registrado, pero figura inactivo.'],
    ['Patente no autorizada', 'La patente no está registrada y no hay una visita autorizada.'],
    ['Anfitrión de la visita inactivo o fuera del condominio - requiere aprobación', 'La visita esperada tiene un anfitrión que ya no está activo en el condominio.'],
    ['Vehículo de servicio - requiere aprobación', 'Es un vehículo de servicio: alguien tiene que decidir si entra.'],
    ['Vehículo registrado sin nivel de acceso - requiere aprobación', 'El vehículo está registrado, pero no tiene un nivel de acceso definido.'],
    ['Error al validar - requiere aprobación manual', 'No pudimos validar la patente automáticamente.'],
    ['Otro motivo - Aprobado manualmente por conserje', 'Otro motivo.'],
  ])('%s', (reason, expected) => {
    expect(describeWaitReason(reason)).toBe(expected)
  })

  it('sin motivo no inventa uno', () => {
    expect(describeWaitReason(null)).toBeNull()
    expect(describeWaitReason('   ')).toBeNull()
  })
})
