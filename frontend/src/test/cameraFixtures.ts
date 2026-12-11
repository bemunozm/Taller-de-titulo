import type { CameraStatusEntry } from '@/api/CameraAPI'
import type { Camera } from '@/types/index'

export const CAMERA_ID = '11111111-1111-4111-8111-111111111111'
export const OTHER_CAMERA_ID = '22222222-2222-4222-8222-222222222222'
export const ROLE_ADMIN = '33333333-3333-4333-8333-333333333333'
export const ROLE_PORTERIA = '44444444-4444-4444-8444-444444444444'

const ZONE = [
  { x: 0.1, y: 0.1 },
  { x: 0.9, y: 0.1 },
  { x: 0.9, y: 0.9 },
]

export function makeCamera(overrides: Partial<Camera> = {}): Camera {
  return {
    id: CAMERA_ID,
    name: 'Portón principal',
    location: 'Acceso vehicular',
    mountPath: 'porton-principal',
    active: true,
    registeredInMediamtx: true,
    enableLpr: false,
    enableGuardian: false,
    guardianZones: [],
    guardianPassageLine: null,
    guardianFaceMode: 'off',
    lprSettings: null,
    roles: [{ id: ROLE_ADMIN, name: 'Administrador' }],
    ...overrides,
  }
}

export function zoneOf(type: 'intrusion' | 'loitering' | 'gate-safety') {
  return type === 'loitering' ? { points: ZONE, type, loiterSeconds: 20 } : { points: ZONE, type }
}

export const PASSAGE_LINE = { from: { x: 0.2, y: 0.7 }, to: { x: 0.85, y: 0.75 }, exitSide: 'left' as const }

export function makeEntry(overrides: Partial<CameraStatusEntry> = {}): CameraStatusEntry {
  return {
    id: CAMERA_ID,
    state: 'working',
    video: { registered: true, ready: null },
    plates: { enabled: false, worker: null },
    guardian: { enabled: false, worker: null },
    ...overrides,
  }
}

/** Permisos de cámaras que usa la suite según el caso. */
export const ALL_CAMERA_PERMISSIONS = ['cameras.read', 'cameras.create', 'cameras.update', 'cameras.delete', 'cameras.enable-ia']

export interface PermissionsState {
  permissions: string[]
  isSuperAdmin: boolean
  isLoading?: boolean
}

export function permissionsStub(state: PermissionsState) {
  return {
    hasPermission: (permission: string) => state.permissions.includes(permission),
    hasAnyPermission: (...permissions: string[]) => permissions.some((permission) => state.permissions.includes(permission)),
    isSuperAdmin: state.isSuperAdmin,
    user: undefined,
    isLoading: state.isLoading ?? false,
  }
}
