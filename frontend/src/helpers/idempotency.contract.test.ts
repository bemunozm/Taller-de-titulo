// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { IDEMPOTENCY_EXPIRED_MESSAGE, IDEMPOTENCY_HEADER, IDEMPOTENCY_RECORD_DELETED_MESSAGE } from './idempotency'

// Contrato compartido con el backend: contracts/idempotency.json.
interface IdempotencyContract {
  header: { name: string }
  messages: { deletedRecord: string; expired: string }
}

const contractPath = [
  resolve(process.cwd(), '..', 'contracts', 'idempotency.json'),
  resolve(process.cwd(), 'contracts', 'idempotency.json'),
].find((candidate) => existsSync(candidate))
if (!contractPath) throw new Error('No se encontró contracts/idempotency.json')
const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as IdempotencyContract

describe('idempotencia (contracts/idempotency.json)', () => {
  it('la cabecera es la del contrato', () => {
    expect(IDEMPOTENCY_HEADER).toBe(contract.header.name)
  })

  it('los mensajes de conflicto son los del contrato', () => {
    expect(IDEMPOTENCY_RECORD_DELETED_MESSAGE).toBe(contract.messages.deletedRecord)
    expect(IDEMPOTENCY_EXPIRED_MESSAGE).toBe(contract.messages.expired)
  })
})
