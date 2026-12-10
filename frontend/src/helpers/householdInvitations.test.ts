import { describe, expect, it } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { makeInvitation } from '@/test/onboardingFixtures'
import {
  describeOccupancy,
  describeApproveError,
  describeOwnInvitation,
  formatInvitationDate,
  invitationErrorMeansStale,
  splitOwnInvitations,
} from './householdInvitations'
import { DEFAULT_INVITATION_STATUS, isRequestsSection, readInvitationStatus } from './invitationFilters'

describe('describeOwnInvitation', () => {
  it('cuenta en español en qué quedó cada solicitud', () => {
    expect(describeOwnInvitation({ status: 'pending', rejectionReason: null }).detail).toBe('Esperando aprobación de la administración')
    expect(describeOwnInvitation({ status: 'approved', rejectionReason: null }).detail).toBe('Aprobada: le enviamos un correo para activar su cuenta')
    expect(describeOwnInvitation({ status: 'rejected', rejectionReason: 'Ya tiene cuenta en otro hogar' })).toMatchObject({
      label: 'Rechazada',
      detail: 'Rechazada: Ya tiene cuenta en otro hogar',
      tone: 'danger',
    })
    expect(describeOwnInvitation({ status: 'rejected', rejectionReason: '  ' }).detail).toBe('Rechazada por la administración')
    expect(describeOwnInvitation({ status: 'cancelled', rejectionReason: null }).label).toBe('Cancelada')
    expect(describeOwnInvitation({ status: 'expired', rejectionReason: null })).toMatchObject({ label: 'Vencida', tone: 'muted' })
  })
})

describe('splitOwnInvitations', () => {
  it('separa las pendientes (la más antigua primero) de las resueltas (la más reciente primero)', () => {
    const { pending, resolved } = splitOwnInvitations([
      makeInvitation({ id: 'p2', createdAt: '2026-12-08T10:00:00Z' }),
      makeInvitation({ id: 'p1', createdAt: '2026-12-01T10:00:00Z' }),
      makeInvitation({ id: 'r1', status: 'approved', createdAt: '2026-11-01T10:00:00Z', decidedAt: '2026-11-02T10:00:00Z' }),
      makeInvitation({ id: 'r2', status: 'rejected', createdAt: '2026-11-10T10:00:00Z', decidedAt: '2026-11-11T10:00:00Z' }),
    ])
    expect(pending.map((invitation) => invitation.id)).toEqual(['p1', 'p2'])
    expect(resolved.map((invitation) => invitation.id)).toEqual(['r2', 'r1'])
  })
})

describe('formatInvitationDate', () => {
  it('da el día en hora de Chile y tolera fechas ilegibles', () => {
    expect(formatInvitationDate('2026-12-09T15:00:00Z')).toBe('9 dic 2026')
    expect(formatInvitationDate('nada')).toBeNull()
    expect(formatInvitationDate(null)).toBeNull()
  })
})

describe('describeApproveError', () => {
  it('el 409 con campo dice cuál existe y que se puede rechazar', () => {
    expect(describeApproveError(new ApiError('x', 409, 'rut'))).toMatch(/^Ya existe una cuenta con ese RUT\./)
    expect(describeApproveError(new ApiError('x', 409, 'email'))).toMatch(/con ese correo/)
    expect(describeApproveError(new ApiError('x', 409, 'phone'))).toMatch(/con ese teléfono/)
  })

  it('el 409 sin campo es que ya no está pendiente; 400 y 403 usan el mensaje del servidor', () => {
    expect(describeApproveError(new ApiError('Esa solicitud ya no está pendiente.', 409))).toBe(
      'Esa solicitud ya no está pendiente. Si sigue en la lista, puedes rechazarla.',
    )
    expect(describeApproveError(new ApiError('El hogar ya está lleno.', 400))).toBe('El hogar ya está lleno.')
    expect(describeApproveError(new ApiError('Sin permiso para asignar ese rol.', 403))).toBe('Sin permiso para asignar ese rol.')
    expect(describeApproveError(new Error('red'))).toBe('No pudimos aprobar la solicitud. Inténtalo de nuevo.')
  })

  it('un 404 o un 409 sin campo piden volver a leer la lista', () => {
    expect(invitationErrorMeansStale(new ApiError('x', 404))).toBe(true)
    expect(invitationErrorMeansStale(new ApiError('x', 409))).toBe(true)
    expect(invitationErrorMeansStale(new ApiError('x', 409, 'rut'))).toBe(false)
    expect(invitationErrorMeansStale(new ApiError('x', 400))).toBe(false)
  })
})

describe('filtros de la URL de solicitudes', () => {
  it('por defecto las pendientes; un estado válido o "all" se respeta; uno inválido cae al defecto', () => {
    expect(readInvitationStatus(new URLSearchParams(''))).toBe(DEFAULT_INVITATION_STATUS)
    expect(readInvitationStatus(new URLSearchParams('inv=approved'))).toBe('approved')
    expect(readInvitationStatus(new URLSearchParams('inv=all'))).toBe('all')
    expect(readInvitationStatus(new URLSearchParams('inv=cualquiera'))).toBe('pending')
  })

  it('el enlace de una notificación (?invitation=) abre la sección aunque no traiga section', () => {
    expect(isRequestsSection(new URLSearchParams('invitation=abc'))).toBe(true)
    expect(isRequestsSection(new URLSearchParams('section=requests'))).toBe(true)
    expect(isRequestsSection(new URLSearchParams('family=abc'))).toBe(false)
  })
})

describe('describeOccupancy', () => {
  // currentMembers = vigentes + pendientes (así lo cuenta el servidor): aquí 3 personas y K pendientes.
  const hogar = (pendingInvitations: number) => ({ currentMembers: 3 + pendingInvitations, maxMembers: 10, pendingInvitations })

  it('solicitud pendiente, única pendiente: "más esta solicitud"', () => {
    expect(describeOccupancy(hogar(1), 'pending')).toBe('3 de 10 personas, más esta solicitud')
  })

  it('solicitud pendiente con varias pendientes: las cuenta e indica que incluye esta', () => {
    expect(describeOccupancy(hogar(3), 'pending')).toBe('3 de 10 personas, más 3 solicitudes pendientes (incluida esta)')
  })

  it('solicitud ya resuelta sin pendientes: solo las personas', () => {
    expect(describeOccupancy(hogar(0), 'approved')).toBe('3 de 10 personas')
  })

  it('solicitud ya resuelta con pendientes en el hogar: las dice aparte, en singular o plural', () => {
    expect(describeOccupancy(hogar(1), 'rejected')).toBe('3 de 10 personas, más 1 solicitud pendiente')
    expect(describeOccupancy(hogar(2), 'cancelled')).toBe('3 de 10 personas, más 2 solicitudes pendientes')
  })
})
