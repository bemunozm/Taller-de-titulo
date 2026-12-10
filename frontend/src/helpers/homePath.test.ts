import { describe, expect, it } from 'vitest'
import {
  ADMIN_DASHBOARD_PATH,
  CAMERAS_PATH,
  CAMERA_PERMISSIONS,
  LANDING_PATH,
  RESIDENT_DASHBOARD_PATH,
  ONBOARDING_PATH,
  homePathFor,
  needsOnboarding,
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

  // Permisos reales de los roles por defecto (backend/src/common/constants/default-roles.constant.ts).
  const RESIDENT_ROLE = [
    'cameras.read', 'cameras.view-stream', 'streams.read', 'users.profile', 'users.update-profile',
    'users.change-password', 'visits.create', 'visits.read', 'visits.update', 'visits.delete', 'vehicles.create',
    'vehicles.read', 'vehicles.update', 'vehicles.delete', 'families.read', 'families.invite-own-member',
    'units.read', 'notifications.read', 'notifications.mark-read', 'notifications.delete', 'detections.read',
  ]
  const CONCIERGE_ROLE = [
    'visits.create', 'visits.read', 'visits.check-in', 'visits.check-out', 'visits.validate-qr', 'vehicles.read',
    'families.read', 'cameras.read', 'cameras.view-stream', 'streams.read', 'detections.read',
    'digital-concierge.access',
  ]
  const SECURITY_ROLE = [
    'cameras.read', 'cameras.view-stream', 'streams.read', 'detections.read', 'visits.read', 'visits.check-in',
    'visits.check-out', 'visits.validate-qr', 'vehicles.read', 'families.read', 'digital-concierge.access',
  ]

  it('el Residente real (que también puede ver cámaras) va a /resident, no a /cameras', () => {
    expect(homePathFor(userWith({ name: 'Residente', permissions: RESIDENT_ROLE }))).toBe(RESIDENT_DASHBOARD_PATH)
  })

  it('el Residente real sin onboarding va a /welcome', () => {
    const user = { ...userWith({ name: 'Residente', permissions: RESIDENT_ROLE }), onboardingCompletedAt: null }
    expect(needsOnboarding(user)).toBe(true)
    expect(homePathFor(user)).toBe(ONBOARDING_PATH)
  })

  it('Conserje y Seguridad reales van a /cameras y nunca al onboarding', () => {
    for (const permissions of [CONCIERGE_ROLE, SECURITY_ROLE]) {
      const user = { ...userWith({ name: 'Portería', permissions }), onboardingCompletedAt: null }
      expect(homePathFor(user)).toBe(CAMERAS_PATH)
      expect(needsOnboarding(user)).toBe(false)
    }
  })

  it('quien es de portería y además vive en el condominio va a /cameras', () => {
    const user = userWith(
      { name: 'Conserje', permissions: CONCIERGE_ROLE },
      { name: 'Residente', permissions: RESIDENT_ROLE },
    )
    expect(homePathFor(user)).toBe(CAMERAS_PATH)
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

describe('onboarding del residente', () => {
  const resident = (onboardingCompletedAt: string | null | undefined) => ({ ...userWith({ name: 'Residente', permissions: ['visits.read'] }), onboardingCompletedAt })

  it('un residente con el onboarding pendiente (null) va a /welcome', () => {
    expect(homePathFor(resident(null))).toBe(ONBOARDING_PATH)
    expect(needsOnboarding(resident(null))).toBe(true)
  })

  it('con el onboarding terminado va a su panel', () => {
    expect(homePathFor(resident('2026-12-09T10:00:00.000Z'))).toBe(RESIDENT_DASHBOARD_PATH)
    expect(needsOnboarding(resident('2026-12-09T10:00:00.000Z'))).toBe(false)
  })

  it('un backend antiguo (campo ausente) no manda a nadie a /welcome', () => {
    expect(homePathFor(resident(undefined))).toBe(RESIDENT_DASHBOARD_PATH)
    expect(needsOnboarding(resident(undefined))).toBe(false)
  })

  it('el resto de roles no se ve afectado aunque su onboarding figure pendiente', () => {
    const admin = { ...userWith({ name: 'Administrador', permissions: ['admin.dashboard'] }), onboardingCompletedAt: null }
    const concierge = { ...userWith({ name: 'Conserje', permissions: ['cameras.read'] }), onboardingCompletedAt: null }
    expect(homePathFor(admin)).toBe(ADMIN_DASHBOARD_PATH)
    expect(homePathFor(concierge)).toBe(CAMERAS_PATH)
    expect(needsOnboarding(admin)).toBe(false)
    expect(needsOnboarding(concierge)).toBe(false)
  })

  it('sin sesión no hay onboarding', () => {
    expect(needsOnboarding(null)).toBe(false)
    expect(needsOnboarding(undefined)).toBe(false)
  })
})
