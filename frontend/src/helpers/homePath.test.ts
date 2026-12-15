import { describe, expect, it } from 'vitest'
import {
  ADMIN_DASHBOARD_PATH,
  CAMERAS_PATH,
  CAMERA_PERMISSIONS,
  LOGIN_PATH,
  RESIDENT_DASHBOARD_PATH,
  ONBOARDING_PATH,
  VIEW_ALL_PERMISSION,
  homePathFor,
  needsOnboarding,
  needsPolicyAcceptance,
  isPolicyBlocking,
  policyAcceptanceMode,
} from './homePath'

function userWith(...roles: Array<{ name: string; permissions?: string[] }>) {
  return {
    roles: roles.map((role) => ({
      name: role.name,
      permissions: role.permissions?.map((name) => ({ name })),
    })),
  }
}

/** Los permisos reales del seed (default-roles.constant.ts), sin los que no influyen en el destino. */
const SEED = {
  administrador: ['admin.dashboard', VIEW_ALL_PERMISSION, 'cameras.read', 'cameras.view-stream', 'streams.read', 'visits.read'],
  conserje: [VIEW_ALL_PERMISSION, 'cameras.read', 'cameras.view-stream', 'streams.read', 'visits.read'],
  seguridad: [VIEW_ALL_PERMISSION, 'cameras.read', 'cameras.view-stream', 'streams.read'],
  residente: ['cameras.read', 'cameras.view-stream', 'streams.read', 'visits.read', 'vehicles.read'],
}

describe('homePathFor', () => {
  it('sin sesión (null/undefined) devuelve el inicio de sesión', () => {
    expect(homePathFor(null)).toBe('/auth/login')
    expect(homePathFor(undefined)).toBe(LOGIN_PATH)
  })

  it('quien tiene admin.dashboard va a /dashboard, con o sin cámaras', () => {
    expect(homePathFor(userWith({ name: 'Super Administrador', permissions: ['admin.dashboard', 'cameras.read'] }))).toBe(
      ADMIN_DASHBOARD_PATH,
    )
    expect(homePathFor(userWith({ name: 'Administrador', permissions: SEED.administrador }))).toBe(ADMIN_DASHBOARD_PATH)
    expect(homePathFor(userWith({ name: 'Desarrollador', permissions: ['admin.dashboard'] }))).toBe(ADMIN_DASHBOARD_PATH)
  })

  it('Conserje y Seguridad (ven todo el condominio, con cámaras) entran por /cameras', () => {
    expect(homePathFor(userWith({ name: 'Conserje', permissions: SEED.conserje }))).toBe(CAMERAS_PATH)
    expect(homePathFor(userWith({ name: 'Seguridad', permissions: SEED.seguridad }))).toBe(CAMERAS_PATH)
    for (const permission of CAMERA_PERMISSIONS) {
      expect(homePathFor(userWith({ name: 'Seguridad', permissions: [VIEW_ALL_PERMISSION, permission] }))).toBe(CAMERAS_PATH)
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
    'digital-concierge.access', VIEW_ALL_PERMISSION,
  ]
  const SECURITY_ROLE = [
    VIEW_ALL_PERMISSION, 'cameras.read', 'cameras.view-stream', 'streams.read', 'detections.read', 'visits.read', 'visits.check-in',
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

  it('el Residente del seed (permisos de cámaras, sin vista de todo) va a /resident, tenga o no familia', () => {
    // `family` ya no interviene: sin casa asignada también entra por Inicio y ve "Aún no tienes una casa asignada".
    expect(homePathFor(userWith({ name: 'Residente', permissions: SEED.residente }))).toBe(RESIDENT_DASHBOARD_PATH)
  })

  it('un usuario sin permisos, sin roles o con roles sin lista de permisos cae en /resident (nunca en el login)', () => {
    expect(homePathFor(userWith({ name: 'Sin permisos', permissions: [] }))).toBe(RESIDENT_DASHBOARD_PATH)
    expect(homePathFor(userWith({ name: 'Sin lista' }))).toBe(RESIDENT_DASHBOARD_PATH)
    expect(homePathFor({ roles: [] })).toBe(RESIDENT_DASHBOARD_PATH)
    expect(homePathFor({})).toBe(RESIDENT_DASHBOARD_PATH)
    expect(homePathFor({ roles: null })).toBe(RESIDENT_DASHBOARD_PATH)
  })

  it('con vista de todo pero sin cámaras ni dashboard también cae en /resident', () => {
    expect(homePathFor(userWith({ name: 'Auditor', permissions: [VIEW_ALL_PERMISSION, 'visits.read'] }))).toBe(
      RESIDENT_DASHBOARD_PATH,
    )
  })

  it('suma los permisos de todos sus roles y admin.dashboard gana sobre lo demás', () => {
    expect(
      homePathFor(
        userWith({ name: 'Conserje', permissions: SEED.conserje }, { name: 'Desarrollador', permissions: ['admin.dashboard'] }),
      ),
    ).toBe(ADMIN_DASHBOARD_PATH)
    expect(
      homePathFor(userWith({ name: 'Residente', permissions: SEED.residente }, { name: 'Seguridad', permissions: SEED.seguridad })),
    ).toBe(CAMERAS_PATH)
  })

  it('no decide por el nombre del rol: "Administrador" sin admin.dashboard no va a /dashboard y un "Residente" con vista de todo va a /cameras', () => {
    expect(homePathFor(userWith({ name: 'Administrador', permissions: ['users.read'] }))).toBe(RESIDENT_DASHBOARD_PATH)
    expect(homePathFor(userWith({ name: 'Residente', permissions: [...SEED.residente, VIEW_ALL_PERMISSION] }))).toBe(CAMERAS_PATH)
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
    const concierge = { ...userWith({ name: 'Conserje', permissions: [VIEW_ALL_PERMISSION, 'cameras.read'] }), onboardingCompletedAt: null }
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

describe('policyAcceptanceMode / isPolicyBlocking', () => {
  const pending = { onboardingCompletedAt: '2026-12-01T00:00:00Z', privacyPolicyAcceptedVersion: '4.0', currentPrivacyPolicyVersion: '5.0' }
  const resident = userWith({ name: 'Residente', permissions: SEED.residente })
  const roleLess = userWith()

  it('sin sesión o sin nada pendiente: none', () => {
    expect(policyAcceptanceMode(null)).toBe('none')
    expect(policyAcceptanceMode(undefined)).toBe('none')
    expect(policyAcceptanceMode({ ...resident, ...pending, privacyPolicyAcceptedVersion: '5.0' })).toBe('none')
    expect(policyAcceptanceMode({ ...userWith({ name: 'Conserje', permissions: SEED.conserje }), ...pending, privacyPolicyAcceptedVersion: '5.0' })).toBe('none')
  })

  it('el residente (destino natural /resident) con la política pendiente queda bloqueado, también quien no tiene permisos', () => {
    expect(policyAcceptanceMode({ ...resident, ...pending })).toBe('blocking')
    expect(policyAcceptanceMode({ ...roleLess, ...pending })).toBe('blocking')
    expect(isPolicyBlocking({ ...resident, ...pending })).toBe(true)
  })

  it('el personal (administrador, conserje, seguridad) solo recibe un aviso: nunca se bloquea', () => {
    for (const permissions of [SEED.administrador, SEED.conserje, SEED.seguridad]) {
      const staff = userWith({ name: 'Personal', permissions })
      expect(policyAcceptanceMode({ ...staff, ...pending })).toBe('notice')
      expect(isPolicyBlocking({ ...staff, ...pending })).toBe(false)
    }
  })

  it('quien nunca aceptó también es aviso (personal) o bloqueo (residente), según su destino', () => {
    expect(policyAcceptanceMode({ ...userWith({ name: 'Conserje', permissions: SEED.conserje }), ...pending, privacyPolicyAcceptedVersion: null })).toBe('notice')
    expect(policyAcceptanceMode({ ...resident, ...pending, privacyPolicyAcceptedVersion: null })).toBe('blocking')
  })

  it('el residente con el asistente pendiente no tiene nada que aceptar aparte (lo hace en el paso Privacidad)', () => {
    expect(policyAcceptanceMode({ ...resident, ...pending, onboardingCompletedAt: null })).toBe('none')
  })

  it('si el servidor no informa la versión vigente no se avisa ni se bloquea', () => {
    expect(policyAcceptanceMode({ ...resident, ...pending, currentPrivacyPolicyVersion: undefined })).toBe('none')
  })
})

describe('needsPolicyAcceptance', () => {
  const resident = userWith({ name: 'Residente', permissions: SEED.residente })
  const staff = userWith({ name: 'Conserje', permissions: SEED.conserje })

  it('sin sesión no pide nada', () => {
    expect(needsPolicyAcceptance(null)).toBe(false)
    expect(needsPolicyAcceptance(undefined)).toBe(false)
  })

  it('quien aceptó una versión anterior debe aceptar la vigente', () => {
    expect(needsPolicyAcceptance({ ...resident, onboardingCompletedAt: '2026-12-01T00:00:00Z', privacyPolicyAcceptedVersion: '4.0', currentPrivacyPolicyVersion: '5.0' })).toBe(true)
  })

  it('quien nunca aceptó (versión nula) también, si no es un residente con el asistente pendiente', () => {
    expect(needsPolicyAcceptance({ ...staff, onboardingCompletedAt: null, privacyPolicyAcceptedVersion: null, currentPrivacyPolicyVersion: '5.0' })).toBe(true)
    expect(needsPolicyAcceptance({ ...resident, onboardingCompletedAt: '2026-12-01T00:00:00Z', privacyPolicyAcceptedVersion: null, currentPrivacyPolicyVersion: '5.0' })).toBe(true)
  })

  it('quien ya aceptó la vigente no debe nada', () => {
    expect(needsPolicyAcceptance({ ...resident, onboardingCompletedAt: '2026-12-01T00:00:00Z', privacyPolicyAcceptedVersion: '5.0', currentPrivacyPolicyVersion: '5.0' })).toBe(false)
  })

  it('si falta la versión vigente en la sesión (respuesta vieja o incompleta) no bloquea a nadie', () => {
    expect(needsPolicyAcceptance({ ...resident, onboardingCompletedAt: '2026-12-01T00:00:00Z', privacyPolicyAcceptedVersion: '4.0' })).toBe(false)
    expect(needsPolicyAcceptance({ ...resident, onboardingCompletedAt: '2026-12-01T00:00:00Z', privacyPolicyAcceptedVersion: '4.0', currentPrivacyPolicyVersion: '' })).toBe(false)
  })

  it('si el servidor no informa lo aceptado tampoco bloquea', () => {
    expect(needsPolicyAcceptance({ ...resident, onboardingCompletedAt: '2026-12-01T00:00:00Z', currentPrivacyPolicyVersion: '5.0' })).toBe(false)
  })

  describe('términos de uso', () => {
    const done = { ...resident, onboardingCompletedAt: '2026-12-01T00:00:00Z', privacyPolicyAcceptedVersion: '6.0', currentPrivacyPolicyVersion: '6.0' }

    it('con la política al día pero los términos sin aceptar o en otra versión, hay que aceptar', () => {
      expect(needsPolicyAcceptance({ ...done, termsAcceptedVersion: null, currentTermsVersion: '1.0' })).toBe(true)
      expect(needsPolicyAcceptance({ ...done, termsAcceptedVersion: '1.0', currentTermsVersion: '2.0' })).toBe(true)
    })

    it('con política y términos al día no se pide nada', () => {
      expect(needsPolicyAcceptance({ ...done, termsAcceptedVersion: '1.0', currentTermsVersion: '1.0' })).toBe(false)
    })

    it('si la política está desactualizada se pide aunque los términos estén al día', () => {
      expect(needsPolicyAcceptance({ ...done, privacyPolicyAcceptedVersion: '5.0', termsAcceptedVersion: '1.0', currentTermsVersion: '1.0' })).toBe(true)
    })

    it('misma tolerancia que la política: sin versión vigente o sin lo aceptado informado, no bloquea', () => {
      expect(needsPolicyAcceptance({ ...done, termsAcceptedVersion: null })).toBe(false)
      expect(needsPolicyAcceptance({ ...done, termsAcceptedVersion: null, currentTermsVersion: '' })).toBe(false)
      expect(needsPolicyAcceptance({ ...done, currentTermsVersion: '1.0' })).toBe(false)
    })

    it('backend anterior: sin ninguno de los campos de términos no se bloquea', () => {
      expect(needsPolicyAcceptance({ ...done })).toBe(false)
      expect(needsPolicyAcceptance({ ...done, termsAcceptedVersion: undefined, currentTermsVersion: undefined })).toBe(false)
    })

    it('la política sin informar (undefined) y los términos desactualizados sí piden aceptar', () => {
      const termsOutdated = { ...resident, onboardingCompletedAt: '2026-12-01T00:00:00Z', termsAcceptedVersion: '0.9', currentTermsVersion: '1.0' }
      expect(needsPolicyAcceptance({ ...termsOutdated, privacyPolicyAcceptedVersion: undefined, currentPrivacyPolicyVersion: undefined })).toBe(true)
    })

    it('el residente con el asistente pendiente los acepta en su paso: no se le pide aparte', () => {
      expect(needsPolicyAcceptance({ ...done, onboardingCompletedAt: null, termsAcceptedVersion: null, currentTermsVersion: '1.0' })).toBe(false)
    })

    it('el personal con los términos pendientes solo ve el aviso (nunca se le redirige)', () => {
      expect(policyAcceptanceMode({ ...staff, onboardingCompletedAt: null, privacyPolicyAcceptedVersion: '6.0', currentPrivacyPolicyVersion: '6.0', termsAcceptedVersion: null, currentTermsVersion: '1.0' })).toBe('notice')
      expect(isPolicyBlocking({ ...done, termsAcceptedVersion: null, currentTermsVersion: '1.0' })).toBe(true)
    })
  })

  it('el residente con el asistente pendiente la acepta en el paso Privacidad: no se le pide aparte', () => {
    expect(needsPolicyAcceptance({ ...resident, onboardingCompletedAt: null, privacyPolicyAcceptedVersion: '4.0', currentPrivacyPolicyVersion: '5.0' })).toBe(false)
    expect(needsPolicyAcceptance({ ...resident, onboardingCompletedAt: null, privacyPolicyAcceptedVersion: null, currentPrivacyPolicyVersion: '5.0' })).toBe(false)
  })
})
