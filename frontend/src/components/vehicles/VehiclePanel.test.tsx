import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { VEHICLE_ESCALATION_FORBIDDEN_MESSAGE } from '@/helpers/vehicleAccess'
import { renderWithProviders } from '@/test/renderWithProviders'
import { makeDetail, makePassages, OWNER_ID } from '@/test/vehicleFixtures'
import type { VehicleRoleKey } from '@/test/vehicleRoles'
import type { UpdateVehiclePayload, Vehicle, VehicleDetail, VehiclePassages } from '@/types/index'
import { useVehiclePermissions } from '@/hooks/useVehiclePermissions'
import { VehiclePanel } from './VehiclePanel'

const vehicleApi = vi.hoisted(() => ({
  getVehiclePassages: vi.fn<(id: string, limit?: number) => Promise<VehiclePassages>>(),
  updateVehicle: vi.fn<(variables: { id: string; formData: UpdateVehiclePayload }) => Promise<Vehicle>>(),
}))
vi.mock('@/api/VehicleAPI', () => vehicleApi)

const roleState = vi.hoisted(() => ({ role: 'admin' as VehicleRoleKey }))
vi.mock('@/hooks/usePermissions', async () => {
  const { permissionsFor } = await import('@/test/vehicleRoles')
  return { usePermissions: () => permissionsFor(roleState.role) }
})

const mediaState = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => mediaState.isDesktop }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

// Sábado 5 de diciembre de 2026, 18:30 (hora local).
const NOW = new Date(2026, 11, 5, 18, 30)

const onClose = vi.fn()
const onEdit = vi.fn()
const onDelete = vi.fn()

function Harness({ vehicle, viewerId }: { vehicle: VehicleDetail; viewerId: string | null }) {
  const permissions = useVehiclePermissions()
  return <VehiclePanel vehicle={vehicle} now={NOW} permissions={permissions} viewerId={viewerId} onClose={onClose} onEdit={onEdit} onDelete={onDelete} />
}

function renderPanel(vehicle: VehicleDetail = makeDetail(), role: VehicleRoleKey = 'admin') {
  roleState.role = role
  return renderWithProviders(<Harness vehicle={vehicle} viewerId={role === 'residente' ? OWNER_ID : null} />)
}

beforeEach(() => {
  vi.clearAllMocks()
  mediaState.isDesktop = true
  vehicleApi.getVehiclePassages.mockResolvedValue(makePassages())
  vehicleApi.updateVehicle.mockResolvedValue(makeDetail())
})

describe('VehiclePanel: contenido (administración)', () => {
  it('una sola superficie: patente y vehículo, frase del portón, cuatro datos y línea meta', async () => {
    renderPanel()

    const panel = screen.getByRole('complementary', { name: 'Detalle del vehículo' })
    expect(within(panel).getByRole('img', { name: 'Patente KJTR42' })).toBeInTheDocument()
    expect(within(panel).getByRole('heading', { name: 'Toyota Corolla' })).toBeInTheDocument()
    expect(within(panel).getByText('Blanco · 2021 · Auto')).toBeInTheDocument()
    expect(within(panel).getByText('El portón abre solo')).toBeInTheDocument()
    expect(within(panel).getByText('Al reconocer la patente, mientras Camila Rojas siga viviendo en el condominio.')).toBeInTheDocument()
    const facts = Object.fromEntries(
      within(panel)
        .getAllByRole('term')
        .map((term) => [term.textContent, term.nextElementSibling?.textContent]),
    )
    expect(facts).toEqual({ Propietario: 'Camila Rojas', Casa: 'Casa 14', Acceso: 'Residente', Tipo: 'Auto' })
    expect(within(panel).getByText('Registrado el 12 de marzo')).toBeInTheDocument()
  })

  it('los tres últimos pasos enlazan a su registro en Trazabilidad', async () => {
    renderPanel()

    const list = await screen.findByRole('list', { name: 'Últimos pasos' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(3)
    const links = within(list).getAllByRole('link')
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/traceability?tab=vehicles&item=a1',
      '/traceability?tab=vehicles&item=a2',
      '/traceability?tab=vehicles&item=a3',
    ])
    expect(within(rows[0]!).getByText('Entró')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('Permitido')).toBeInTheDocument()
    expect(within(rows[1]!).getByText('Salió')).toBeInTheDocument()
    expect(within(rows[2]!).getByText('Denegado')).toBeInTheDocument()
    expect(within(rows[2]!).getByText('Cámara sin identificar')).toBeInTheDocument()
  })

  it('un paso autorizado cuyo portón no se abrió se ve como "No se abrió" con su causa; uno retenido que abrió conserva su look', async () => {
    vehicleApi.getVehiclePassages.mockResolvedValue(
      makePassages({
        items: [
          { attemptId: 'b1', at: '2026-12-05T21:04:00Z', direction: 'entry', cameraName: 'Portón principal', decision: 'Permitido', reason: 'Residente - Apertura cancelada: persona en la puerta peatonal durante 30 s' },
          { attemptId: 'b2', at: '2026-12-05T11:12:00Z', direction: 'exit', cameraName: 'Portón principal', decision: 'Permitido', reason: 'Residente - Apertura retenida 4 s: persona en la puerta peatonal' },
          { attemptId: 'b3', at: '2026-12-04T01:47:00Z', direction: 'entry', cameraName: null, decision: 'Permitido', reason: 'Apertura cancelada: sin señal de la cámara de seguridad del portón' },
        ],
      }),
    )
    renderPanel()

    const rows = within(await screen.findByRole('list', { name: 'Últimos pasos' })).getAllByRole('listitem')
    expect(within(rows[0]!).getByText('No se abrió')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('Intentó entrar')).toBeInTheDocument()
    expect(within(rows[0]!).queryByText('Entró')).not.toBeInTheDocument()
    expect(within(rows[0]!).queryByText('Permitido')).not.toBeInTheDocument()
    expect(within(rows[0]!).getByText('Portón principal · Había una persona en la puerta peatonal')).toBeInTheDocument()

    expect(within(rows[1]!).getByText('Permitido')).toBeInTheDocument()
    expect(within(rows[1]!).getByText('Salió')).toBeInTheDocument()
    expect(within(rows[1]!).getByText('Portón principal · Esperó 4 s por una persona en la puerta peatonal')).toBeInTheDocument()

    expect(within(rows[2]!).getByText('No se abrió')).toBeInTheDocument()
    expect(within(rows[2]!).getByText('Cámara sin identificar · Sin señal de la cámara de seguridad del portón')).toBeInTheDocument()
  })

  it('un paso abierto por una persona con aviso conserva su look y lo aclara', async () => {
    vehicleApi.getVehiclePassages.mockResolvedValue(
      makePassages({
        items: [
          { attemptId: 'c1', at: '2026-12-05T21:04:00Z', direction: 'entry', cameraName: 'Portón principal', decision: 'Permitido', reason: 'Manual - Apertura con aviso: había una persona en la puerta peatonal' },
        ],
      }),
    )
    renderPanel()

    const rows = within(await screen.findByRole('list', { name: 'Últimos pasos' })).getAllByRole('listitem')
    expect(within(rows[0]!).getByText('Permitido')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('Entró')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('Portón principal · Se abrió con una persona en la puerta peatonal')).toBeInTheDocument()
  })

  it('"Ver en Trazabilidad" abre los pasos filtrados por esa patente', async () => {
    renderPanel()

    const link = await screen.findByRole('link', { name: /Ver en Trazabilidad/ })
    expect(link).toHaveAttribute('href', '/traceability?tab=vehicles&q=KJTR42')
  })

  it('sin pasos: lo explica y no ofrece el enlace', async () => {
    vehicleApi.getVehiclePassages.mockResolvedValue(makePassages({ items: [], last30Days: 0 }))
    renderPanel()

    expect(await screen.findByText(/Todavía no pasa por el portón/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Ver en Trazabilidad/ })).not.toBeInTheDocument()
  })

  it('si fallan los pasos, el resto del panel sigue y se puede reintentar', async () => {
    vehicleApi.getVehiclePassages.mockRejectedValueOnce(new ApiError('boom', 500)).mockResolvedValueOnce(makePassages())
    const user = userEvent.setup()
    renderPanel()

    expect(await screen.findByText('No pudimos cargar los pasos.')).toBeInTheDocument()
    expect(screen.getByText('El portón abre solo')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByRole('list', { name: 'Últimos pasos' })).toBeInTheDocument()
  })

  it('vehículo de visita con visita vigente: nombra a quien viene y enlaza a esa visita', async () => {
    const validUntil = new Date(2026, 11, 5, 22, 0).toISOString()
    renderPanel(
      makeDetail({
        accessLevel: 'visitante',
        owner: null,
        ownerId: null,
        household: null,
        hasActiveVisit: true,
        activeVisit: { id: 'visit-1', visitorName: 'María González', validUntil },
      }),
    )

    expect(screen.getByText('Abre con una visita vigente')).toBeInTheDocument()
    expect(screen.getByText('Tiene una visita vigente: María González, hasta las 22:00.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /María González/ })).toHaveAttribute('href', '/visits?visit=visit-1')
    expect(screen.getByText('Sin propietario')).toBeInTheDocument()
  })

  it('de servicio: portería decide cada ingreso', async () => {
    renderPanel(makeDetail({ accessLevel: 'servicio', owner: null, ownerId: null, household: null, vehicleType: 'camion' }))

    expect(screen.getByText('Portería decide cada ingreso')).toBeInTheDocument()
    expect(screen.getByText('El portón no abre solo: llega un aviso a portería para aprobar o rechazar.')).toBeInTheDocument()
  })

  it('residente activo sin propietario: la frase del portón dice que no abre solo', async () => {
    renderPanel(makeDetail({ accessLevel: 'residente', active: true, owner: null, ownerId: null, household: null }))

    expect(screen.getByText('No abre solo: falta el propietario')).toBeInTheDocument()
    expect(screen.getByText(/sin propietario cada pasada pide aprobación/)).toBeInTheDocument()
    expect(screen.queryByText('El portón abre solo')).not.toBeInTheDocument()
  })

  it('residente con propietario, inactivo o de otro nivel: sin aviso', async () => {
    const { rerender } = renderPanel(makeDetail({ accessLevel: 'residente', active: true }))
    expect(screen.queryByText('No abre solo: falta el propietario')).not.toBeInTheDocument()

    rerender(<Harness vehicle={makeDetail({ accessLevel: 'residente', active: false, owner: null, ownerId: null })} viewerId={null} />)
    expect(screen.queryByText('No abre solo: falta el propietario')).not.toBeInTheDocument()

    rerender(<Harness vehicle={makeDetail({ accessLevel: 'servicio', active: true, owner: null, ownerId: null })} viewerId={null} />)
    expect(screen.queryByText('No abre solo: falta el propietario')).not.toBeInTheDocument()
  })

  it('cerrar el detalle', async () => {
    const user = userEvent.setup()
    renderPanel()

    await user.click(screen.getByRole('button', { name: 'Cerrar detalle' }))

    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('VehiclePanel: acciones según los permisos reales', () => {
  it('administración: Eliminar a la izquierda; Desactivar y Editar a la derecha', async () => {
    const user = userEvent.setup()
    const vehicle = makeDetail()
    renderPanel(vehicle)

    expect(screen.getByRole('button', { name: /Eliminar/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Desactivar' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Editar/ }))
    expect(onEdit).toHaveBeenCalledWith(vehicle)
    await user.click(screen.getByRole('button', { name: /Eliminar/ }))
    expect(onDelete).toHaveBeenCalledWith(vehicle)
  })

  it('desactivar se confirma en el mismo botón y no abre una ventana', async () => {
    const user = userEvent.setup()
    renderPanel()

    await user.click(screen.getByRole('button', { name: 'Desactivar' }))
    expect(vehicleApi.updateVehicle).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Toca de nuevo para desactivar' }))

    await waitFor(() =>
      expect(vehicleApi.updateVehicle).toHaveBeenCalledWith({ id: makeDetail().id, formData: { active: false } }),
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Vehículo desactivado'))
  })

  it('inactivo, visto por administración: "Activar" es la acción principal y Eliminar sigue', async () => {
    const user = userEvent.setup()
    const vehicle = makeDetail({ active: false })
    renderPanel(vehicle)

    expect(screen.getByText('Inactivo', { selector: 'p' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Desactivar' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Eliminar/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Activar' }))

    await waitFor(() => expect(vehicleApi.updateVehicle).toHaveBeenCalledWith({ id: vehicle.id, formData: { active: true } }))
  })

  it('portería: edita y desactiva, pero no elimina (sin vehicles.delete)', async () => {
    renderPanel(makeDetail(), 'conserje')

    expect(screen.getByRole('button', { name: 'Desactivar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Editar/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Eliminar/ })).not.toBeInTheDocument()
    // Portería puede entrar a Trazabilidad.
    expect(await screen.findByRole('link', { name: /Ver en Trazabilidad/ })).toBeInTheDocument()
  })

  it('seguridad: solo lectura, sin pie de acciones', async () => {
    renderPanel(makeDetail({ accessLevel: 'servicio' }), 'seguridad')

    expect(await screen.findByRole('list', { name: 'Últimos pasos' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Eliminar|Desactivar|Activar|Editar/ })).not.toBeInTheDocument()
  })

  it('residente: elimina su vehículo activo y no ve enlaces a Trazabilidad (no puede entrar)', async () => {
    renderPanel(makeDetail(), 'residente')

    expect(screen.getByRole('button', { name: /Eliminar/ })).toBeInTheDocument()
    expect(await screen.findByRole('list', { name: 'Últimos pasos' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Trazabilidad/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Entró/ })).not.toBeInTheDocument()
    expect(screen.getByText('14 en 30 días')).toBeInTheDocument()
    // Se ve a sí mismo, no por nombre.
    expect(screen.getByText('Tú')).toBeInTheDocument()
    expect(screen.getByText('Al reconocer la patente, mientras sigas viviendo en el condominio.')).toBeInTheDocument()
  })

  it('residente con vehículo inactivo: no puede reactivarlo ni eliminarlo, y la frase explica por qué', async () => {
    renderPanel(makeDetail({ active: false }), 'residente')

    expect(screen.queryByRole('button', { name: 'Activar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Eliminar/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Editar/ })).toBeInTheDocument()
    expect(
      screen.getByText('El portón la trata como una patente desconocida. Solo la administración puede volver a activarlo.'),
    ).toBeInTheDocument()
  })

  it('un 403 al desactivar muestra el mensaje y refresca', async () => {
    vehicleApi.updateVehicle.mockRejectedValueOnce(new ApiError('Forbidden', 403))
    const user = userEvent.setup()
    const { queryClient } = renderPanel(makeDetail({ accessLevel: 'visitante' }), 'residente')
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: 'Desactivar' }))
    await user.click(screen.getByRole('button', { name: 'Toca de nuevo para desactivar' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Forbidden'))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['vehicles'] })
    expect(toastMock.error).not.toHaveBeenCalledWith(VEHICLE_ESCALATION_FORBIDDEN_MESSAGE)
  })

  it('un 403 al reactivar explica que es de la administración', async () => {
    // Un rol sin view-all no ve "Activar"; el servidor sigue siendo la autoridad si la fila quedó vieja.
    vehicleApi.updateVehicle.mockRejectedValueOnce(new ApiError('Forbidden', 403))
    const user = userEvent.setup()
    renderPanel(makeDetail({ active: false }), 'admin')

    await user.click(screen.getByRole('button', { name: 'Activar' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(VEHICLE_ESCALATION_FORBIDDEN_MESSAGE))
  })
})

describe('VehiclePanel: celular', () => {
  beforeEach(() => {
    mediaState.isDesktop = false
  })

  it('es una página completa con "Volver" y las acciones fijas abajo', async () => {
    const user = userEvent.setup()
    const vehicle = makeDetail()
    renderPanel(vehicle)

    const page = screen.getByRole('dialog')
    expect(within(page).getByRole('button', { name: /Volver/ })).toBeInTheDocument()
    expect(within(page).getByRole('img', { name: 'Patente KJTR42' })).toBeInTheDocument()
    expect(within(page).getByText('El portón abre solo')).toBeInTheDocument()
    await user.click(within(page).getByRole('button', { name: 'Eliminar el vehículo' }))
    expect(onDelete).toHaveBeenCalledWith(vehicle)
    expect(within(page).getByRole('button', { name: 'Desactivar' })).toBeInTheDocument()
    await user.click(within(page).getByRole('button', { name: /Editar/ }))
    expect(onEdit).toHaveBeenCalledWith(vehicle)
    await user.click(within(page).getByRole('button', { name: /Volver/ }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('sin permisos no hay barra de acciones', async () => {
    renderPanel(makeDetail(), 'seguridad')

    const page = screen.getByRole('dialog')
    expect(within(page).queryByRole('button', { name: /Eliminar|Desactivar|Editar/ })).not.toBeInTheDocument()
  })
})
