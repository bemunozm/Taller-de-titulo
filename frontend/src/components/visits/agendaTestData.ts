import type { Visit } from '@/types/index'

/** Sábado 5 de diciembre de 2026, 17:42 (hora local): el "ahora" de las pruebas de la agenda. */
export const AGENDA_NOW = new Date(2026, 11, 5, 17, 42)

const at = (day: number, hours: number, minutes = 0) => new Date(2026, 11, day, hours, minutes)

let counter = 0

export function makeAgendaVisit(overrides: Partial<Visit> = {}): Visit {
  counter += 1
  const suffix = String(counter).padStart(12, '0')
  return {
    id: `aaaaaaaa-aaaa-4aaa-8aaa-${suffix}`,
    type: 'pedestrian',
    status: 'pending',
    visitorName: 'María González',
    visitorRut: '12.345.678-9',
    usedCount: 0,
    maxUses: 1,
    qrCode: null,
    validFrom: at(5, 18, 0),
    validUntil: at(5, 23, 0),
    createdAt: at(4, 21, 14),
    updatedAt: at(4, 21, 14),
    ...overrides,
  }
}

const unit = (number: string) => ({
  id: `bbbbbbbb-bbbb-4bbb-8bbb-${number.padStart(12, '0')}`,
  identifier: `C-${number}`,
  number,
  type: 'casa',
  active: true,
  createdAt: at(1, 0),
  updatedAt: at(1, 0),
})

function family(number: string) {
  return {
    id: `cccccccc-cccc-4ccc-8ccc-${number.padStart(12, '0')}`,
    name: `Familia ${number}`,
    active: true,
    createdAt: at(1, 0),
    updatedAt: at(1, 0),
    unit: unit(number),
  }
}

/** Una agenda variada: una visita por cada sección y regla. */
export function makeAgendaVisits(): Visit[] {
  return [
    makeAgendaVisit({
      visitorName: 'Repartidor',
      status: 'awaiting_approval',
      type: 'vehicular',
      requestedPlate: 'PLHS90',
      visitorRut: null,
      validFrom: at(5, 17, 40),
      validUntil: at(5, 18, 10),
      host: { id: '55555555-5555-4555-8555-555555555501', name: 'Diego Araya' },
      family: family('18'),
    }),
    makeAgendaVisit({
      visitorName: 'Ana Díaz',
      visitorRut: '15.222.333-4',
      status: 'active',
      usedCount: 1,
      entryTime: at(5, 15, 12),
      validFrom: at(5, 15, 0),
      validUntil: at(5, 21, 0),
      host: { id: '55555555-5555-4555-8555-555555555502', name: 'Rosa Fuentes' },
      family: family('3'),
    }),
    makeAgendaVisit({
      visitorName: 'Pedro Soto',
      visitorRut: '9.876.543-2',
      type: 'vehicular',
      requestedPlate: 'KJTR42',
      validFrom: at(5, 16, 0),
      validUntil: at(5, 20, 0),
      host: { id: '55555555-5555-4555-8555-555555555503', name: 'Luis Pérez' },
      family: family('7'),
    }),
    makeAgendaVisit({
      visitorName: 'María González',
      validFrom: at(5, 18, 0),
      validUntil: at(5, 23, 0),
      host: { id: '55555555-5555-4555-8555-555555555504', name: 'Camila Rojas' },
      family: family('12'),
    }),
    makeAgendaVisit({
      visitorName: 'Carla Muñoz',
      visitorRut: '18.111.222-3',
      validFrom: at(5, 20, 30),
      validUntil: at(5, 23, 30),
      host: { id: '55555555-5555-4555-8555-555555555504', name: 'Camila Rojas' },
      family: family('12'),
    }),
    makeAgendaVisit({
      visitorName: 'Jorge Mella',
      visitorRut: null,
      reason: 'Gasfíter',
      status: 'ready',
      usedCount: 1,
      maxUses: 3,
      type: 'vehicular',
      requestedPlate: 'BBCL21',
      validFrom: at(3, 8, 0),
      validUntil: at(11, 20, 0),
      host: { id: '55555555-5555-4555-8555-555555555505', name: 'Paula Vidal' },
      family: family('31'),
    }),
    makeAgendaVisit({
      visitorName: 'Luis Lunes',
      validFrom: at(7, 10, 0),
      validUntil: at(7, 12, 0),
    }),
    makeAgendaVisit({
      visitorName: 'Vieja Finalizada',
      status: 'completed',
      usedCount: 1,
      validFrom: at(4, 12, 0),
      validUntil: at(4, 15, 0),
    }),
  ]
}
