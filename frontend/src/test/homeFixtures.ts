import type { AttentionItem, Household, ResidentHome, VehicleRow } from '@/types/home'

/** Un instante relativo a ahora, en ISO. */
export function isoAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString()
}

export function isoIn(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString()
}

/** Cinco pendientes, de más a menos grave, como los entrega el servidor. */
export function makeAttention(): AttentionItem[] {
  return [
    {
      kind: 'vehicle-pending',
      severity: 'critical',
      since: isoAgo(1),
      ref: 'attempt-1',
      label: 'RTKB61',
      unit: 'Casa 14',
      expiresAt: isoIn(40),
    },
    { kind: 'access-point-offline', severity: 'critical', since: isoAgo(40), ref: 'gate-1', label: 'Portón vehicular' },
    { kind: 'plates-stopped', severity: 'warning', since: isoAgo(12), ref: 'cam-1', label: 'Acceso HD' },
    { kind: 'anomalies-open', severity: 'warning', since: isoAgo(120), count: 2, label: 'Pasillo 2' },
    { kind: 'accounts-not-activated', severity: 'info', since: null, count: 3 },
  ]
}

export function makeHousehold(overrides: Partial<Household> = {}): Household {
  return {
    familyId: 'family-1',
    familyName: 'Familia Díaz',
    unit: 'Casa 22',
    memberCount: 4,
    members: [
      { id: 'u1', name: 'Marcela Díaz' },
      { id: 'u2', name: 'Pedro Soto' },
    ],
    canManage: true,
    ...overrides,
  }
}

/** Filas de `changes` con la forma de una fila de `GET /audit` (como viajan por la red). */
export function makeChanges(): Array<Record<string, unknown>> {
  return [
    {
      id: 'c1',
      organizationId: 'org-1',
      module: 'DIGITAL_CONCIERGE',
      action: 'CREATE',
      userId: 'u1',
      user: { id: 'u1', name: 'Carla Rojas', email: 'carla@example.com' },
      actorRoles: ['Conserje'],
      entityId: null,
      entityType: 'ManualAccessOpen',
      entityLabel: 'Portón vehicular',
      oldValue: null,
      newValue: { type: 'vehicular' },
      metadata: null,
      description: null,
      createdAt: isoAgo(5),
    },
    {
      id: 'c2',
      organizationId: 'org-1',
      module: 'CAMERAS',
      action: 'CREATE',
      userId: 'u2',
      user: { id: 'u2', name: 'Pedro Soto', email: 'pedro@example.com' },
      actorRoles: ['Administrador'],
      entityId: 'cam-3',
      entityType: 'Camera',
      entityLabel: 'Pasillo 3',
      oldValue: null,
      newValue: null,
      metadata: null,
      description: null,
      createdAt: isoAgo(60),
    },
    {
      id: 'c3',
      organizationId: 'org-1',
      module: 'AUTH',
      action: 'LOGIN',
      userId: null,
      user: null,
      actorRoles: [],
      entityId: null,
      entityType: null,
      entityLabel: null,
      oldValue: null,
      newValue: null,
      metadata: null,
      description: null,
      createdAt: isoAgo(90),
    },
  ]
}

export function makeHouseholdVehicles(): VehicleRow[] {
  return [
    { id: 'car-1', plate: 'KJTR42', label: 'Toyota Yaris', lastMovement: { at: isoAgo(30), direction: 'entry' }, away: false },
    { id: 'car-2', plate: 'LPXD18', label: 'Suzuki Swift', lastMovement: { at: isoAgo(600), direction: 'exit' }, away: true },
  ]
}

/** Estado del sistema sin ningún problema. */
export function makeCleanSystem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    video: { health: 'ok', registered: 6, total: 6 },
    plates: { health: 'ok', reading: 2, enabled: 2 },
    guardian: { health: 'ok', watching: 3, enabled: 3 },
    accessPoints: [
      { id: 'gate-1', name: 'Portón vehicular', kind: 'vehicular', connected: true, since: isoAgo(0) },
      { id: 'door-1', name: 'Puerta peatonal', kind: 'pedestrian', connected: true, since: isoAgo(0) },
    ],
    passage: 'clear',
    intercom: { connected: true, lastCallAt: isoAgo(90) },
    ...overrides,
  }
}

/** Respuesta completa de `GET /home/admin`; cada parte se puede pisar para el caso que se prueba. */
export function makeAdminHome(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    generatedAt: new Date().toISOString(),
    attention: { ok: true, data: makeAttention() },
    today: {
      ok: true,
      data: {
        passes: { total: 184, entries: 112, exits: 72, yesterdaySameTime: 150 },
        visits: { total: 23, insideNow: 5 },
        denied: { total: 3, yesterdaySameTime: 1 },
        manualOpenings: { total: 4, lastAt: isoAgo(30) },
        peak: { hour: 8, passes: 31 },
        anomalies: { total: 5, open: 2 },
        typicalStayMinutes: 80,
      },
    },
    week: {
      ok: true,
      data: [
        { date: '2026-12-03', passes: 162 },
        { date: '2026-12-04', passes: 171 },
        { date: '2026-12-05', passes: 203 },
        { date: '2026-12-06', passes: 148 },
        { date: '2026-12-07', passes: 121 },
        { date: '2026-12-08', passes: 176 },
        { date: '2026-12-09', passes: 184 },
      ],
    },
    system: {
      ok: true,
      data: {
        video: { health: 'ok', registered: 6, total: 6 },
        plates: { health: 'degraded', reading: 1, enabled: 2 },
        guardian: { health: 'ok', watching: 3, enabled: 3 },
        accessPoints: [
          { id: 'gate-1', name: 'Portón vehicular', kind: 'vehicular', connected: false, since: isoAgo(40) },
          { id: 'door-1', name: 'Puerta peatonal', kind: 'pedestrian', connected: true, since: isoAgo(0) },
        ],
        passage: 'clear',
        intercom: { connected: true, lastCallAt: isoAgo(90) },
      },
    },
    gate: {
      ok: true,
      data: {
        insideNow: 5,
        awaitingResponse: 1,
        expectedLaterToday: 9,
        nextArrival: { at: isoIn(1800), unit: 'Casa 22' },
        lastManualOpening: { at: isoAgo(30), by: 'Carla Rojas', accessPoint: 'Portón vehicular' },
      },
    },
    community: {
      ok: true,
      data: {
        units: { total: 48, withFamily: 45, withoutFamily: 3 },
        families: { total: 46, withoutUnit: 1 },
        accounts: { total: 132, notActivated: 3 },
        vehicles: { total: 87, addedThisWeek: 2 },
      },
    },
    ...overrides,
  }
}

/** Respuesta completa de `GET /home/resident`. */
export function makeResidentHome(overrides: Record<string, unknown> = {}): Record<string, unknown> & Partial<ResidentHome> {
  return {
    generatedAt: new Date().toISOString(),
    household: makeHousehold(),
    visitsToday: {
      ok: true,
      data: [
        { id: 'v1', visitorName: 'Javier Pérez', at: isoIn(120), state: 'expected', byVehicle: false, validUntil: isoIn(300), singleEntry: false },
        { id: 'v2', visitorName: 'Ana Morales', at: isoAgo(50), state: 'inside', byVehicle: true, validUntil: null, singleEntry: false },
      ],
    },
    vehicles: {
      ok: true,
      data: [
        { id: 'car-1', plate: 'KJTR42', label: 'Toyota Yaris', lastMovement: { at: isoAgo(30), direction: 'entry' }, away: false },
        { id: 'car-2', plate: 'LPXD18', label: 'Suzuki Swift', lastMovement: { at: isoAgo(600), direction: 'exit' }, away: true },
      ],
    },
    movements: {
      ok: true,
      data: [
        { id: 'm1', at: isoAgo(50), kind: 'visit-entry', subject: 'Ana Morales' },
        { id: 'm2', at: isoAgo(180), kind: 'manual-open', subject: 'Puerta peatonal', own: true },
      ],
    },
    ...overrides,
  }
}
