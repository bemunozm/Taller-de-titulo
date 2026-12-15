import { describe, expect, it } from 'vitest'
import { meetsAccessRequirement } from '@/helpers/accessRequirement'
import { accessUser } from '@/test/accessUsers'
import { SETTINGS_MODULES } from './settingsModules'

describe('Configuración › Acceso por QR', () => {
  const module = SETTINGS_MODULES.find((entry) => entry.id === 'virtual-access')

  it('existe, en Seguridad, y apunta a su ruta', () => {
    expect(module).toMatchObject({ group: 'security', href: '/settings/virtual-access', title: 'Acceso por QR' })
  })

  it('se ve con digital-concierge.virtual-access y no solo con digital-concierge.manage', () => {
    expect(module).toBeDefined()
    const requires = module!.requires
    expect(meetsAccessRequirement(accessUser('Administrador', ['digital-concierge.virtual-access']), requires)).toBe(true)
    expect(meetsAccessRequirement(accessUser('Conserje', ['digital-concierge.manage', 'digital-concierge.access']), requires)).toBe(false)
  })
})
