// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PRIVACY_POLICY_VERSION } from './privacyPolicy'

// Contrato compartido con el backend: contracts/resident-onboarding.json (`acceptPrivacy`).
interface OnboardingContract {
  onboarding: { acceptPrivacy: { body: { version: string }; rules: string } }
}

const contractPath = [
  resolve(process.cwd(), '..', 'contracts', 'resident-onboarding.json'),
  resolve(process.cwd(), 'contracts', 'resident-onboarding.json'),
].find((candidate) => existsSync(candidate))
if (!contractPath) throw new Error('No se encontró contracts/resident-onboarding.json')
const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as Record<string, unknown>

/** Busca `acceptPrivacy` sin depender de en qué sección del contrato está. */
function findAcceptPrivacy(node: unknown): { body: { version: string }; rules: string } | null {
  if (typeof node !== 'object' || node === null) return null
  const record = node as Record<string, unknown>
  if ('acceptPrivacy' in record) return record.acceptPrivacy as { body: { version: string }; rules: string }
  for (const value of Object.values(record)) {
    const found = findAcceptPrivacy(value)
    if (found) return found
  }
  return null
}

describe('versión de la política (contracts/resident-onboarding.json)', () => {
  const acceptPrivacy = findAcceptPrivacy(contract as unknown as OnboardingContract)

  it('PRIVACY_POLICY_VERSION tiene el formato que exige el backend', () => {
    expect(PRIVACY_POLICY_VERSION).toMatch(/^\d+\.\d+$/)
    expect(PRIVACY_POLICY_VERSION.length).toBeLessThanOrEqual(10)
    expect(acceptPrivacy?.body.version).toContain('\\d+\\.\\d+')
  })

  it('es la versión vigente que el contrato declara', () => {
    expect(acceptPrivacy?.rules).toContain(`hoy '${PRIVACY_POLICY_VERSION}'`)
  })
})
