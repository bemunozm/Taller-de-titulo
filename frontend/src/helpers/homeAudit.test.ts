import { describe, expect, it } from 'vitest'
import { makeAuditRow } from '@/test/auditFixtures'
import { buildChangeSentence, describeAuditActor } from './homeAudit'

const plain = (parts: ReadonlyArray<{ text: string }>) => parts.map((part) => part.text).join('')

describe('buildChangeSentence', () => {
  it('quita el sujeto (va en la segunda línea) y deja la frase de Auditoría con mayúscula', () => {
    const log = makeAuditRow({
      module: 'DIGITAL_CONCIERGE',
      action: 'CREATE',
      entityType: 'ManualAccessOpen',
      entityLabel: 'Portón vehicular',
      user: { id: 'u', name: 'Carla Rojas', email: 'c@example.com' },
      actorRoles: ['Conserje'],
    })
    expect(plain(buildChangeSentence(log).parts)).toBe('Abrió el portón a mano')
    expect(describeAuditActor(log)).toBe('Carla Rojas · Conserje')
  })

  it('sin persona la segunda línea dice "El sistema"; una frase que ya trae su sujeto no se toca', () => {
    const log = makeAuditRow({ module: 'PRIVACY', action: 'RETENTION_SWEEP', user: null, actorRoles: [] })
    expect(describeAuditActor(log)).toBe('El sistema')
    expect(plain(buildChangeSentence(log).parts)).toMatch(/^El sistema ejecutó/)
  })

  it('una frase que no empieza con el actor queda tal cual', () => {
    const log = makeAuditRow({ module: 'AUTH', action: 'LOGIN_FAILED', user: null, actorRoles: [] })
    expect(plain(buildChangeSentence(log).parts)).toMatch(/^Alguien intentó/)
  })

  it('sin rol, solo el nombre', () => {
    expect(describeAuditActor(makeAuditRow({ user: { id: 'u', name: 'Ana', email: 'a@x.cl' }, actorRoles: [] }))).toBe('Ana')
  })
})
