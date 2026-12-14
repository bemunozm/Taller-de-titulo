import type { Family } from '../../families/entities/family.entity';
import { householdFieldsOf, User } from './user.entity';

function userWith(family: Family | null | undefined, id = 'u1'): User {
  const user = new User();
  user.id = id;
  user.name = 'Ana';
  user.email = 'ana@x.cl';
  user.emailVerified = true;
  if (family !== undefined) {
    user.family = family;
  }
  return user;
}

describe('User: familyId e isHouseholdHead', () => {
  it('titular: isHouseholdHead=true y familyId', () => {
    expect(
      householdFieldsOf(userWith({ id: 'f1', headUserId: 'u1' } as Family)),
    ).toEqual({ familyId: 'f1', isHouseholdHead: true });
  });

  it('miembro de una familia con otro titular o sin titular: false', () => {
    expect(
      householdFieldsOf(userWith({ id: 'f1', headUserId: 'otro' } as Family)),
    ).toEqual({ familyId: 'f1', isHouseholdHead: false });
    expect(
      householdFieldsOf(userWith({ id: 'f1', headUserId: null } as Family)),
    ).toEqual({ familyId: 'f1', isHouseholdHead: false });
  });

  it('sin familia: familyId null e isHouseholdHead false', () => {
    expect(householdFieldsOf(userWith(null))).toEqual({
      familyId: null,
      isHouseholdHead: false,
    });
  });

  it('relación no cargada (o cargada sin headUserId): no afirma si es titular', () => {
    expect(householdFieldsOf(userWith(undefined))).toEqual({});
    expect(householdFieldsOf(userWith({ id: 'f1' } as Family))).toEqual({
      familyId: 'f1',
    });
  });

  it('toJSON (lo que sale en GET /auth/user) incluye los campos del onboarding y del hogar', () => {
    const user = userWith({ id: 'f1', headUserId: 'u1' } as Family);
    user.onboardingCompletedAt = null;
    user.privacyPolicyAcceptedVersion = '1.0';
    user.privacyPolicyAcceptedAt = new Date('2026-12-01T00:00:00.000Z');
    user.termsAcceptedVersion = '1.0';
    user.termsAcceptedAt = new Date('2026-12-02T00:00:00.000Z');

    const json = JSON.parse(JSON.stringify(user)) as Record<string, unknown>;

    expect(json).toMatchObject({
      onboardingCompletedAt: null,
      privacyPolicyAcceptedVersion: '1.0',
      privacyPolicyAcceptedAt: '2026-12-01T00:00:00.000Z',
      termsAcceptedVersion: '1.0',
      termsAcceptedAt: '2026-12-02T00:00:00.000Z',
      isHouseholdHead: true,
      familyId: 'f1',
    });
  });

  it('los campos del onboarding, política y términos salen SIEMPRE, con null explícito aunque la entidad no los traiga', () => {
    const json = JSON.parse(JSON.stringify(userWith(null))) as Record<
      string,
      unknown
    >;

    expect(json.onboardingCompletedAt).toBeNull();
    expect(json.privacyPolicyAcceptedVersion).toBeNull();
    expect(json.privacyPolicyAcceptedAt).toBeNull();
    expect(json.termsAcceptedVersion).toBeNull();
    expect(json.termsAcceptedAt).toBeNull();
    expect('onboardingCompletedAt' in json).toBe(true);
  });
});
