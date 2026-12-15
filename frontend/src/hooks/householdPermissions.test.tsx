import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { HouseholdRoleKey } from '@/test/householdRoles'
import { useFamilyPermissions } from './useFamilyPermissions'
import { useUnitPermissions } from './useUnitPermissions'

const roleState = vi.hoisted(() => ({ role: 'admin' as HouseholdRoleKey }))
vi.mock('@/hooks/usePermissions', async () => {
  const { householdPermissionsFor } = await import('@/test/householdRoles')
  return { usePermissions: () => householdPermissionsFor(roleState.role) }
})

function unitsAs(role: HouseholdRoleKey) {
  roleState.role = role
  return renderHook(() => useUnitPermissions()).result.current
}

function familiesAs(role: HouseholdRoleKey) {
  roleState.role = role
  return renderHook(() => useFamilyPermissions()).result.current
}

describe('useUnitPermissions (permiso → endpoint del contrato)', () => {
  it('Administrador: todo', () => {
    expect(unitsAs('admin')).toEqual({
      canRead: true,
      canCreate: true,
      canUpdate: true,
      canDelete: true,
      canViewAvailable: true,
      canViewAll: true,
      isSuperAdmin: false,
    })
  })

  it('Desarrollador: todos los units.*', () => {
    expect(unitsAs('desarrollador')).toMatchObject({ canCreate: true, canUpdate: true, canDelete: true, canViewAll: true })
  })

  it('Conserje y Seguridad: leen y ven todo, no cambian nada', () => {
    for (const role of ['conserje', 'seguridad'] as const) {
      expect(unitsAs(role)).toMatchObject({ canRead: true, canCreate: false, canUpdate: false, canDelete: false, canViewAll: true })
    }
    expect(unitsAs('conserje').canViewAvailable).toBe(true)
    expect(unitsAs('seguridad').canViewAvailable).toBe(false)
  })

  it('Residente: lee solo la suya y no ve todo el condominio', () => {
    expect(unitsAs('residente')).toMatchObject({ canRead: true, canViewAll: false, canCreate: false, canUpdate: false, canDelete: false })
  })

  it('Super administrador ve todo el condominio aunque no tenga el permiso explícito', () => {
    expect(unitsAs('superadmin')).toMatchObject({ isSuperAdmin: true, canViewAll: true })
  })
})

describe('useFamilyPermissions (permiso → endpoint del contrato)', () => {
  it('Administrador: todo', () => {
    expect(familiesAs('admin')).toMatchObject({
      canRead: true,
      canCreate: true,
      canUpdate: true,
      canDelete: true,
      canAddMember: true,
      canRemoveMember: true,
      canViewAvailableUnits: true,
      canOpenUnits: true,
      canSeeContacts: true,
      canViewAll: true,
    })
  })

  it('Desarrollador: crea y edita, pero no elimina ni maneja miembros', () => {
    expect(familiesAs('desarrollador')).toMatchObject({
      canCreate: true,
      canUpdate: true,
      canDelete: false,
      canAddMember: false,
      canRemoveMember: false,
    })
  })

  it('Conserje y Seguridad: solo leen', () => {
    for (const role of ['conserje', 'seguridad'] as const) {
      expect(familiesAs(role)).toMatchObject({
        canRead: true,
        canCreate: false,
        canUpdate: false,
        canDelete: false,
        canAddMember: false,
        canRemoveMember: false,
        canSeeContacts: false,
        canViewAll: true,
      })
    }
  })

  it('Residente: lee la suya, sin ver todo ni abrir unidades', () => {
    expect(familiesAs('residente')).toMatchObject({ canRead: true, canViewAll: false, canOpenUnits: false, canUpdate: false })
  })
})
