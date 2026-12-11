import type { BiometricEnrollment, BiometricPose, BiometricState, BiometricUserRow } from '@/types/biometrics'

/** Texto de consentimiento de las pruebas (el real lo entrega el servidor). */
export const CONSENT_TEXT = 'Autorizo el uso de mi rostro para reconocerme en el acceso del condominio.'

/** Estado del servidor tal como llega por la red (JSON), para las pruebas de API y de hooks. */
export function makeBiometricStateWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    enabled: true,
    eligible: true,
    ineligibleReason: null,
    adultDeclarationRequired: true,
    consentTextVersion: '1.0',
    consentText: CONSENT_TEXT,
    consent: null,
    enrollments: [],
    poses: ['front', 'left', 'right', 'down', 'up'],
    requiredPoses: ['front'],
    minPoses: 3,
    maxEnrollments: 8,
    enrolled: false,
    ...overrides,
  }
}

export function makeEnrollment(pose: BiometricPose, overrides: Partial<BiometricEnrollment> = {}): BiometricEnrollment {
  return { id: `enr-${pose}`, pose, quality: 0.9, createdAt: '2026-12-10T10:00:00.000Z', ...overrides }
}

/** Estado ya parseado (la forma que consumen los helpers). */
export function makeBiometricState(overrides: Partial<BiometricState> = {}): BiometricState {
  return {
    enabled: true,
    eligible: true,
    ineligibleReason: null,
    adultDeclarationRequired: true,
    consentTextVersion: '1.0',
    consentText: CONSENT_TEXT,
    consent: null,
    enrollments: [],
    poses: ['front', 'left', 'right', 'down', 'up'],
    requiredPoses: ['front'],
    minPoses: 3,
    maxEnrollments: 8,
    enrolled: false,
    ...overrides,
  }
}

export const CURRENT_CONSENT = { grantedAt: '2026-12-10T09:00:00.000Z', textVersion: '1.0', current: true } as const

/** Fila de `GET /biometrics/users` tal como llega por la red (JSON). */
export function makeBiometricUserRowWire(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    userId: 'u1',
    name: 'Ana',
    organization: { id: 'org-1', name: 'Condominio Los Aromos' },
    unit: { id: 'unit-1', identifier: 'Casa 12' },
    family: { id: 'fam-1', name: 'Familia Pérez' },
    consentGrantedAt: '2026-12-10T09:00:00Z',
    activePoses: 3,
    enrolled: true,
    ...overrides,
  }
}

/** Fila ya parseada. */
export function makeBiometricUserRow(overrides: Partial<BiometricUserRow> = {}): BiometricUserRow {
  return {
    userId: 'u1',
    name: 'Ana',
    organization: { id: 'org-1', name: 'Condominio Los Aromos' },
    unit: { id: 'unit-1', identifier: 'Casa 12' },
    family: { id: 'fam-1', name: 'Familia Pérez' },
    consentGrantedAt: '2026-12-10T09:00:00Z',
    activePoses: 3,
    enrolled: true,
    ...overrides,
  }
}
