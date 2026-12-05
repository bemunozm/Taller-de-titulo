import { describe, expect, it } from 'vitest'
import {
  ADMIN_DASHBOARD_PATH,
  CAMERAS_PATH,
  CAMERA_PERMISSIONS,
  LANDING_PATH,
  RESIDENT_DASHBOARD_PATH,
  homePathFor,
} from './homePath'

function userWith(...roles: Array<{ name: string; permissions?: string[] }>) {
  return {
    roles: roles.map((role) => ({
      name: role.name,
      permissions: role.permissions?.map((name) => ({ name })),
    })),
  }
}

describe('homePathFor', () => {
  it('sin sesión (null/undefined) devuelve la landing', () => {
    expect(homePathFor(null)).toBe(LANDING_PATH)
    expect(homePathFor(undefined)).toBe(LANDING_PATH)
  })

  it('quien tiene admin.dashboard (Super Administrador, Administrador, Desarrollador) va a /dashboard', () => {
    expect(homePathFor(userWith({ name: 'Super Administrador', permissions: ['admin.dashboard', 'cameras.read'] }))).toBe(
      ADMIN_DASHBOARD_PATH,
    )
    expect(homePathFor(userWith({ name: 'Administrador', permissions: ['users.read', 'admin.dashboard'] }))).toBe(
      ADMIN_DASHBOARD_PATH,
    )
    expect(homePathFor(userWith({ name: 'Desarrollador', permissions: ['admin.dashboard'] }))).toBe(ADMIN_DASHBOARD_PATH)
  })

  it('el Conserje (sin admin.dashboard, con cámaras) va a /cameras', () => {
    expect(
      homePathFor(userWith({ name: 'Conserje', permissions: ['visits.read', 'cameras.read', 'cameras.view-stream'] })),
    ).toBe(CAMERAS_PATH)
  })

  it('Seguridad también va a /cameras, con cualquiera de los permisos que exige la ruta', () => {
    for (const permission of CAMERA_PERMISSIONS) {
      expect(homePathFor(userWith({ name: 'Seguridad', permissions: [permission] }))).toBe(CAMERAS_PATH)
    }
  })

  it('el Residente va a /resident', () => {
    expect(
      homePathFor(userWith({ name: 'Residente', permissions: ['visits.read', 'vehicles.read', 'detections.read'] })),
    ).toBe(RESIDENT_DASHBOARD_PATH)
  })

  it('un usuario sin permisos, sin roles o con roles sin lista de permisos cae en /resident (nunca en la landing ni en una ruta que lo rechace)', () => {
    expect(homePathFor(userWith({ name: 'Sin permisos', permissions: [] }))).toBe(RESIDENT_DASHBOARD_PATH)
    expect(homePathFor(userWith({ name: 'Sin lista' }))).toBe(RESIDENT_DASHBOARD_PATH)
    expect(homePathFor({ roles: [] })).toBe(RESIDENT_DASHBOARD_PATH)
    expect(homePathFor({})).toBe(RESIDENT_DASHBOARD_PATH)
    expect(homePathFor({ roles: null })).toBe(RESIDENT_DASHBOARD_PATH)
  })

  it('suma los permisos de todos sus roles y admin.dashboard gana sobre cámaras', () => {
    expect(
      homePathFor(
        userWith({ name: 'Conserje', permissions: ['cameras.read'] }, { name: 'Desarrollador', permissions: ['admin.dashboard'] }),
      ),
    ).toBe(ADMIN_DASHBOARD_PATH)
  })

  it('no decide por el nombre del rol: "Administrador" sin admin.dashboard no va a /dashboard', () => {
    expect(homePathFor(userWith({ name: 'Administrador', permissions: ['users.read'] }))).toBe(RESIDENT_DASHBOARD_PATH)
  })
})
