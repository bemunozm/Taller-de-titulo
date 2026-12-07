import type { VehicleDetail, VehiclePassages, VehicleStats, VehicleView } from '@/types/index'

export const VEHICLE_ID = '33333333-3333-4333-8333-333333333333'
export const OWNER_ID = '11111111-1111-4111-8111-111111111111'

/** Vehículo de la lista: residente activo de Camila Rojas, casa 14, que entró hoy. */
export function makeVehicle(overrides: Partial<VehicleView> = {}): VehicleView {
  return {
    id: VEHICLE_ID,
    plate: 'KJTR42',
    brand: 'Toyota',
    model: 'Corolla',
    color: 'Blanco',
    year: 2021,
    vehicleType: 'auto',
    accessLevel: 'residente',
    active: true,
    createdAt: new Date('2026-03-12T15:00:00Z'),
    updatedAt: new Date('2026-03-12T15:00:00Z'),
    ownerId: OWNER_ID,
    owner: { id: OWNER_ID, name: 'Camila Rojas' },
    lastPassage: { at: '2026-12-05T21:04:00Z', direction: 'entry' },
    household: 'Casa 14',
    hasActiveVisit: false,
    ...overrides,
  }
}

export function makeDetail(overrides: Partial<VehicleDetail> = {}): VehicleDetail {
  return { ...makeVehicle(), activeVisit: null, ...overrides }
}

export function makeStats(overrides: Partial<VehicleStats> = {}): VehicleStats {
  return { total: 48, residents: 38, visits: 6, service: 4, inactive: 3, ...overrides }
}

export function makePassages(overrides: Partial<VehiclePassages> = {}): VehiclePassages {
  return {
    items: [
      { attemptId: 'a1', at: '2026-12-05T21:04:00Z', direction: 'entry', cameraName: 'Portón principal', decision: 'Permitido', reason: null },
      { attemptId: 'a2', at: '2026-12-05T11:12:00Z', direction: 'exit', cameraName: 'Portón principal', decision: 'Permitido', reason: null },
      { attemptId: 'a3', at: '2026-12-04T01:47:00Z', direction: 'entry', cameraName: null, decision: 'Denegado', reason: null },
    ],
    last30Days: 14,
    ...overrides,
  }
}
