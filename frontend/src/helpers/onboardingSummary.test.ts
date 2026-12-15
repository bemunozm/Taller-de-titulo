import { describe, expect, it } from 'vitest'
import { PRIVACY_POLICY_VERSION } from '@/helpers/privacyPolicy'
import { TERMS_VERSION } from '@/legal/legalVersions'
import { makeHousehold, makeInvitation, makeMember } from '@/test/onboardingFixtures'
import { buildOnboardingSummary } from './onboardingSummary'

const HEAD = makeMember({ id: 'u1', name: 'Camila', email: null, isHead: true })
const HOUSEHOLD = makeHousehold({
  headUserId: 'u1',
  canInvite: true,
  members: [HEAD, makeMember({ id: 'u2', name: 'Pedro', email: null, status: 'pending', isHead: false })],
})

const row = (rows: ReturnType<typeof buildOnboardingSummary>, id: string) => rows.find((candidate) => candidate.id === id)

describe('buildOnboardingSummary', () => {
  const user = { phone: '+56912345678', hasProfilePicture: true, isHouseholdHead: true, privacyPolicyAcceptedVersion: PRIVACY_POLICY_VERSION, termsAcceptedVersion: TERMS_VERSION }

  it('con todo hecho no deja pendientes', () => {
    const rows = buildOnboardingSummary({ user, vehicleCount: 2, visitCount: 1, household: HOUSEHOLD, device: { installed: true, notifications: 'active' } })
    expect(rows.every((candidate) => candidate.done)).toBe(true)
    expect(row(rows, 'household')?.detail).toBe('1 persona más en tu hogar.')
  })

  it('lo no hecho queda pendiente y apunta al paso donde se completa', () => {
    const rows = buildOnboardingSummary({
      user: { ...user, phone: null, privacyPolicyAcceptedVersion: null },
      vehicleCount: 0,
      visitCount: 0,
      household: makeHousehold({ headUserId: 'u1', members: [HEAD] }),
      device: { installed: false, notifications: 'pending' },
    })
    expect(rows.filter((candidate) => !candidate.done).map((candidate) => [candidate.id, candidate.fixStep])).toEqual([
      ['privacy', 'privacy'],
      ['profile', 'profile'],
      ['device', 'device'],
      ['vehicles', 'vehicles'],
      ['household', 'household'],
      ['visits', 'visits'],
    ])
  })

  it('quien no es titular no tiene nada pendiente en el hogar; sin hogar no hay paso que completar', () => {
    expect(row(buildOnboardingSummary({ user: { ...user, isHouseholdHead: false }, vehicleCount: 1, visitCount: 1, household: HOUSEHOLD }), 'household')).toMatchObject({
      done: true,
      detail: 'Eres parte de Familia Rojas.',
    })
    expect(row(buildOnboardingSummary({ user, vehicleCount: 1, visitCount: 1, household: null }), 'household')).toMatchObject({ done: false, fixStep: null })
  })

  it('una solicitud pendiente cuenta como hogar avanzado y se dice que espera aprobación', () => {
    const household = makeHousehold({ headUserId: 'u1', members: [HEAD], invitations: [makeInvitation()] })
    expect(row(buildOnboardingSummary({ user, vehicleCount: 1, visitCount: 1, household }), 'household')).toMatchObject({
      done: true,
      detail: '1 solicitud esperando aprobación.',
    })
    const both = makeHousehold({ headUserId: 'u1', members: HOUSEHOLD.members, invitations: [makeInvitation(), makeInvitation({ id: 'inv-2' })] })
    expect(row(buildOnboardingSummary({ user, vehicleCount: 1, visitCount: 1, household: both }), 'household')?.detail).toBe('1 persona más en tu hogar y 2 solicitudes esperando aprobación.')
  })

  it('un familiar deshabilitado no cuenta como persona invitada', () => {
    const household = makeHousehold({ headUserId: 'u1', members: [HEAD, makeMember({ id: 'u3', name: 'Luz', status: 'disabled', isHead: false })] })
    expect(row(buildOnboardingSummary({ user, vehicleCount: 1, visitCount: 1, household }), 'household')).toMatchObject({ done: false, detail: 'Aún no invitas a nadie.' })
  })

  it('si una consulta falló no afirma nada falso', () => {
    const rows = buildOnboardingSummary({ user, vehicleCount: undefined, visitCount: undefined, household: undefined })
    expect(row(rows, 'vehicles')).toMatchObject({ done: false, detail: 'No pudimos revisarlos ahora.' })
    expect(row(rows, 'household')?.detail).toBe('No pudimos revisarlo ahora.')
  })

  it('la política vigente es la que informa el servidor', () => {
    const rows = buildOnboardingSummary({
      user: { ...user, currentPrivacyPolicyVersion: '7.0' },
      vehicleCount: 1,
      visitCount: 1,
      household: HOUSEHOLD,
    })
    expect(row(rows, 'privacy')).toMatchObject({ done: false, detail: 'Falta aceptar la política de privacidad y los términos de uso.' })
  })

  it('si solo faltan los términos de uso, la privacidad sigue pendiente', () => {
    const rows = buildOnboardingSummary({ user: { ...user, termsAcceptedVersion: null, currentTermsVersion: TERMS_VERSION }, vehicleCount: 1, visitCount: 1, household: HOUSEHOLD })
    expect(row(rows, 'privacy')).toMatchObject({ done: false, fixStep: 'privacy' })
  })

  describe('fila de instalación y avisos (según lo que dice el navegador)', () => {
    const device = (signals: Parameters<typeof buildOnboardingSummary>[0]['device']) =>
      row(buildOnboardingSummary({ user, vehicleCount: 1, visitCount: 1, household: HOUSEHOLD, device: signals }), 'device')

    it('sin señales del equipo no agrega la fila', () => {
      expect(row(buildOnboardingSummary({ user, vehicleCount: 1, visitCount: 1, household: HOUSEHOLD }), 'device')).toBeUndefined()
    })

    it('avisos activos: listo, con o sin app instalada', () => {
      expect(device({ installed: true, notifications: 'active' })).toMatchObject({ done: true, detail: 'Vigilia está instalada y los avisos están activos.' })
      expect(device({ installed: false, notifications: 'active' })).toMatchObject({ done: true, detail: 'Los avisos están activos en este equipo.' })
    })

    it('avisos por activar: pendiente y apunta al paso', () => {
      expect(device({ installed: false, notifications: 'pending' })).toMatchObject({ done: false, fixStep: 'device', detail: 'Falta instalar Vigilia y activar los avisos.' })
      expect(device({ installed: true, notifications: 'pending' })).toMatchObject({ done: false, detail: 'Vigilia está instalada, falta activar los avisos.' })
    })

    it('avisos no disponibles en el equipo: no cuenta como pendiente', () => {
      expect(device({ installed: false, notifications: 'unavailable' })).toMatchObject({
        done: true,
        unavailable: true,
        fixStep: null,
        detail: 'Los avisos no están disponibles en este equipo.',
      })
    })
  })
})
