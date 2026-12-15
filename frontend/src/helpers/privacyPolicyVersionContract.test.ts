// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TERMS_VERSION } from '@/legal/legalVersions'
import { PRIVACY_POLICY_VERSION } from './privacyPolicy'

// Contrato compartido con el backend: contracts/resident-onboarding.json (`onboarding`).
interface OnboardingContract {
  onboarding: {
    privacyPolicyVersion: string
    termsVersion: string
    acceptPrivacy: { body: { version: string; termsVersion: string }; rules: string }
  }
}

const contractPath = [
  resolve(process.cwd(), '..', 'contracts', 'resident-onboarding.json'),
  resolve(process.cwd(), 'contracts', 'resident-onboarding.json'),
].find((candidate) => existsSync(candidate))
if (!contractPath) throw new Error('No se encontró contracts/resident-onboarding.json')
const { onboarding } = JSON.parse(readFileSync(contractPath, 'utf8')) as OnboardingContract

describe('versiones legales (contracts/resident-onboarding.json)', () => {
  it('PRIVACY_POLICY_VERSION y TERMS_VERSION tienen el formato que exige el backend', () => {
    for (const version of [PRIVACY_POLICY_VERSION, TERMS_VERSION]) {
      expect(version).toMatch(/^\d+\.\d+$/)
      expect(version.length).toBeLessThanOrEqual(10)
    }
    expect(onboarding.acceptPrivacy.body.version).toContain('\\d+\\.\\d+')
    expect(onboarding.acceptPrivacy.body.termsVersion).toContain('\\d+\\.\\d+')
  })

  it('la política es la versión vigente que el contrato declara', () => {
    expect(PRIVACY_POLICY_VERSION).toBe(onboarding.privacyPolicyVersion)
    expect(onboarding.acceptPrivacy.rules).toContain(`hoy '${PRIVACY_POLICY_VERSION}'`)
  })

  it('los términos de uso son la versión vigente que el contrato declara', () => {
    expect(TERMS_VERSION).toBe(onboarding.termsVersion)
  })
})
