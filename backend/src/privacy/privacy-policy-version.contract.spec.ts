import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CURRENT_PRIVACY_POLICY_VERSION } from './privacy-policy-version';
import { CURRENT_TERMS_VERSION } from './terms-version';

/**
 * La versión vigente de la política de privacidad vive en DOS lugares que
 * deben decir lo mismo: el backend (`CURRENT_PRIVACY_POLICY_VERSION`, la única
 * que `POST /auth/onboarding/accept-privacy` acepta) y el frontend
 * (`PRIVACY_POLICY_VERSION`, la que muestra). Si difieren, nadie puede aceptar
 * la política. El contrato compartido (`contracts/resident-onboarding.json`) la
 * declara; el frontend la compara en su propio test y este archivo compara la
 * del backend (y, si el repo trae el frontend, la del frontend directamente).
 */
function findFromRepoRoot(...segments: string[]): string | null {
  let dir = __dirname;
  for (;;) {
    const candidate = join(dir, ...segments);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

interface OnboardingContract {
  onboarding: {
    privacyPolicyVersion: string;
    termsVersion: string;
    acceptPrivacy: { rules: string };
  };
}

describe('versión de la política de privacidad (contracts/resident-onboarding.json)', () => {
  const contractPath = findFromRepoRoot(
    'contracts',
    'resident-onboarding.json',
  );
  if (!contractPath) {
    throw new Error('No se encontró contracts/resident-onboarding.json');
  }
  const contract = JSON.parse(
    readFileSync(contractPath, 'utf8'),
  ) as OnboardingContract;

  it('CURRENT_PRIVACY_POLICY_VERSION coincide con la del contrato', () => {
    expect(contract.onboarding.privacyPolicyVersion).toBe(
      CURRENT_PRIVACY_POLICY_VERSION,
    );
  });

  it('CURRENT_TERMS_VERSION coincide con la del contrato (onboarding.termsVersion)', () => {
    expect(contract.onboarding.termsVersion).toBe(CURRENT_TERMS_VERSION);
  });

  it('el texto del contrato (acceptPrivacy.rules) cita las mismas versiones', () => {
    expect(contract.onboarding.acceptPrivacy.rules).toContain(
      `hoy '${CURRENT_PRIVACY_POLICY_VERSION}'`,
    );
    expect(contract.onboarding.acceptPrivacy.rules).toContain(
      `hoy '${CURRENT_TERMS_VERSION}'`,
    );
  });

  it('coincide con PRIVACY_POLICY_VERSION del frontend (si el repo lo trae)', () => {
    const frontendFile = findFromRepoRoot(
      'frontend',
      'src',
      'helpers',
      'privacyPolicy.ts',
    );
    if (!frontendFile) {
      return; // backend solo: lo cubre el contrato
    }
    const match =
      /export const PRIVACY_POLICY_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(
        readFileSync(frontendFile, 'utf8'),
      );
    expect(match?.[1]).toBe(CURRENT_PRIVACY_POLICY_VERSION);
  });
});
