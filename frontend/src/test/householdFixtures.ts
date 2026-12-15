import type {
  FamilyCounts,
  FamilyDetail,
  FamilyListItem,
  FamilyPage,
  UnitCounts,
  UnitDetail,
  UnitListItem,
  UnitOccupancy,
  UnitPage,
} from '@/types/index'

export const UNIT_ID = '31111111-1111-4111-8111-111111111111'
export const UNIT_B_ID = '32222222-2222-4222-8222-222222222222'
export const FAMILY_ID = '41111111-1111-4111-8111-111111111111'
export const FAMILY_B_ID = '42222222-2222-4222-8222-222222222222'
export const ORG_ID = '51111111-1111-4111-8111-111111111111'

/** Casa 14: ocupada por la familia Rojas Pérez con conserje digital. */
export function makeUnit(overrides: Partial<UnitListItem> = {}): UnitListItem {
  return {
    id: UNIT_ID,
    organizationId: ORG_ID,
    block: null,
    number: '14',
    identifier: '14',
    floor: null,
    type: 'Casa',
    active: true,
    deactivatedAt: null,
    deactivatedById: null,
    deletedAt: null,
    deletedById: null,
    createdAt: '2024-03-03T15:00:00.000Z',
    updatedAt: '2024-03-03T15:00:00.000Z',
    currentFamily: {
      id: FAMILY_ID,
      name: 'Familia Rojas Pérez',
      memberCount: 4,
      memberPreview: [
        { id: 'p1', name: 'Camila Rojas' },
        { id: 'p2', name: 'Tomás Rojas' },
        { id: 'p3', name: 'Sofía Rojas' },
        { id: 'p4', name: 'Martín Rojas' },
      ],
      digitalConciergeEnabled: true,
    },
    deactivatedBy: null,
    deletedBy: null,
    ...overrides,
  }
}

/** A-201: departamento libre, piso 2. */
export function makeAvailableUnit(overrides: Partial<UnitListItem> = {}): UnitListItem {
  return makeUnit({
    id: UNIT_B_ID,
    block: 'A',
    number: '201',
    identifier: 'A-201',
    floor: 2,
    type: 'Departamento',
    currentFamily: null,
    ...overrides,
  })
}

export function makeHistory(): UnitOccupancy[] {
  return [
    {
      id: 'h1',
      familyId: FAMILY_ID,
      familyName: 'Familia Rojas Pérez',
      familyDeleted: false,
      startedAt: '2024-03-12T15:00:00.000Z',
      endedAt: null,
    },
    {
      id: 'h2',
      familyId: FAMILY_B_ID,
      familyName: 'Familia Muñoz Ortiz',
      familyDeleted: true,
      startedAt: '2022-01-10T15:00:00.000Z',
      endedAt: '2024-02-15T15:00:00.000Z',
    },
  ]
}

export function makeUnitDetail(overrides: Partial<UnitDetail> = {}): UnitDetail {
  return { ...makeUnit(), occupancyHistory: makeHistory(), ...overrides }
}

export function makeUnitCounts(overrides: Partial<UnitCounts> = {}): UnitCounts {
  return { all: 64, occupied: 58, available: 5, inactive: 1, deleted: 2, ...overrides }
}

export function makeUnitPage(items: UnitListItem[], overrides: Partial<UnitPage> = {}): UnitPage {
  return { items, total: items.length, counts: makeUnitCounts(), page: 1, limit: 25, ...overrides }
}

/** Familia Rojas Pérez: en Casa 14, 4 personas, conserje digital encendido. */
export function makeFamily(overrides: Partial<FamilyListItem> = {}): FamilyListItem {
  return {
    id: FAMILY_ID,
    organizationId: ORG_ID,
    name: 'Familia Rojas Pérez',
    description: 'Propietarios',
    unit: { id: UNIT_ID, identifier: '14', type: 'Casa', block: null, number: '14', floor: null, active: true },
    active: true,
    digitalConciergeEnabled: true,
    deletedAt: null,
    deletedById: null,
    deletedBy: null,
    memberCount: 4,
    memberPreview: [
      { id: 'p1', name: 'Camila Rojas' },
      { id: 'p2', name: 'Tomás Rojas' },
      { id: 'p3', name: 'Sofía Rojas' },
      { id: 'p4', name: 'Martín Rojas' },
    ],
    ...overrides,
  }
}

export function makeFamilyDetail(overrides: Partial<FamilyDetail> = {}): FamilyDetail {
  const { memberCount: _memberCount, memberPreview: _memberPreview, ...family } = makeFamily()
  return {
    ...family,
    members: [
      { id: 'p1', name: 'Camila Rojas', email: 'camila.rojas@correo.cl', emailVerified: true },
      { id: 'p2', name: 'Tomás Rojas', email: 'tomas.rojas@correo.cl', emailVerified: true },
      { id: 'p3', name: 'Sofía Rojas', email: 'sofia.rojas@correo.cl', emailVerified: false, status: 'pending' },
    ],
    previousUnits: [
      { id: 'pu1', unitId: 'u9', unitIdentifier: '9', unitType: 'Casa', startedAt: '2020-02-10T15:00:00.000Z', endedAt: '2026-10-15T15:00:00.000Z' },
    ],
    unitSince: '2024-03-12T15:00:00.000Z',
    ...overrides,
  }
}

export function makeFamilyCounts(overrides: Partial<FamilyCounts> = {}): FamilyCounts {
  return { all: 58, withUnit: 56, withoutUnit: 2, inactive: 1, deleted: 3, ...overrides }
}

export function makeFamilyPage(items: FamilyListItem[], overrides: Partial<FamilyPage> = {}): FamilyPage {
  return { items, total: items.length, counts: makeFamilyCounts(), page: 1, limit: 25, ...overrides }
}
