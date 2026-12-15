import { PRIVACY_POLICY_VERSION } from '@/helpers/privacyPolicy'
import { TERMS_VERSION } from '@/legal/legalVersions'
import type { Household, HouseholdInvitation, HouseholdMember } from '@/types/household'
import type { User } from '@/types/index'
import type { AdminInvitation } from '@/types/householdInvitations'

export const ME_ID = '11111111-1111-4111-8111-111111111111'
export const HEAD_ID = '22222222-2222-4222-8222-222222222222'
export const FAMILY_ID = '33333333-3333-4333-8333-333333333333'

/** La sesión de un residente que aún no termina la configuración guiada. */
export function makeSessionUser(overrides: Partial<User> = {}): User {
  return {
    id: ME_ID,
    name: 'Ana Rojas',
    rut: '11.111.111-1',
    email: 'ana@example.com',
    phone: null,
    age: null,
    hasProfilePicture: false,
    emailVerified: true,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    deletedAt: null,
    onboardingCompletedAt: null,
    privacyPolicyAcceptedVersion: null,
    privacyPolicyAcceptedAt: null,
    termsAcceptedVersion: null,
    termsAcceptedAt: null,
    currentTermsVersion: TERMS_VERSION,
    isHouseholdHead: false,
    familyId: FAMILY_ID,
    ...overrides,
  }
}

export function acceptedPrivacy(overrides: Partial<User> = {}): User {
  return makeSessionUser({
    privacyPolicyAcceptedVersion: PRIVACY_POLICY_VERSION,
    privacyPolicyAcceptedAt: '2026-12-09T10:00:00.000Z',
    termsAcceptedVersion: TERMS_VERSION,
    termsAcceptedAt: '2026-12-09T10:00:00.000Z',
    ...overrides,
  })
}

export function makeMember(overrides: Partial<HouseholdMember> = {}): HouseholdMember {
  return { id: HEAD_ID, name: 'Camila Rojas', email: 'camila@example.com', status: 'active', isHead: true, ...overrides }
}

/**
 * El hogar de `GET /families/mine`. `currentMembers` y `pendingInvitations` se derivan de lo que se pase (como
 * hace el servidor: miembros no deshabilitados + solicitudes pendientes) salvo que se indiquen a mano.
 */
export function makeHousehold(overrides: Partial<Household> = {}): Household {
  const members = overrides.members ?? [makeMember(), makeMember({ id: ME_ID, name: 'Ana Rojas', email: 'ana@example.com', isHead: false })]
  const invitations = overrides.invitations ?? []
  const pendingInvitations = overrides.pendingInvitations ?? invitations.filter((invitation) => invitation.status === 'pending').length
  return {
    id: FAMILY_ID,
    name: 'Familia Rojas',
    unit: { identifier: 'Casa 14' },
    headUserId: HEAD_ID,
    canInvite: false,
    maxMembers: 4,
    ...overrides,
    members,
    invitations,
    pendingInvitations,
    currentMembers: overrides.currentMembers ?? members.filter((member) => member.status !== 'disabled').length + pendingInvitations,
  }
}

export function makeInvitation(overrides: Partial<HouseholdInvitation> = {}): HouseholdInvitation {
  return {
    id: 'inv-1',
    name: 'Pedro Rojas',
    email: 'pedro@example.com',
    status: 'pending',
    createdAt: '2026-12-08T15:00:00.000Z',
    decidedAt: null,
    rejectionReason: null,
    ...overrides,
  }
}

/** Una solicitud tal como la ve la administración (`GET /families/invitations`). */
export function makeAdminInvitation(overrides: Partial<AdminInvitation> = {}): AdminInvitation {
  return {
    id: 'inv-1',
    family: { id: FAMILY_ID, name: 'Familia Rojas', unit: { id: 'un-1', identifier: 'Casa 14' } },
    requestedBy: { id: HEAD_ID, name: 'Camila Rojas' },
    rut: '12.345.678-5',
    name: 'Pedro Rojas',
    email: 'pedro@correo.cl',
    phone: '+56912345678',
    age: 34,
    status: 'pending',
    createdAt: '2026-12-08T15:00:00.000Z',
    decidedAt: null,
    decidedBy: null,
    rejectionReason: null,
    createdUserId: null,
    household: null,
    ...overrides,
  }
}
