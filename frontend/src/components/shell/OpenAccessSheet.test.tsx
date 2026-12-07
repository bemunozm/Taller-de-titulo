import { AxiosError, type AxiosResponse } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ManualOpenResult, ManualOpenType } from '@/api/AccessAPI'
import type { GateSafetyStatus } from '@/api/GateSafetyAPI'
import type { CondominiumOption } from '@/types/index'
import { holdPointer } from '@/test/holdPress'
import { renderWithProviders } from '@/test/renderWithProviders'
import { getSheetPanel, swipeSheetDown } from '@/test/swipeSheet'
import { OpenAccessSheet } from './OpenAccessSheet'

const accessApi = vi.hoisted(() => ({
  manualOpen: vi.fn<(type: ManualOpenType, organizationId?: string) => Promise<ManualOpenResult>>(),
}))
vi.mock('@/api/AccessAPI', () => accessApi)

const onboardingApi = vi.hoisted(() => ({
  listCondominiums: vi.fn<() => Promise<CondominiumOption[]>>(),
}))
vi.mock('@/api/OnboardingAPI', () => onboardingApi)

const gateSafetyApi = vi.hoisted(() => ({
  getGateSafetyStatus: vi.fn<() => Promise<GateSafetyStatus>>(),
}))
vi.mock('@/api/GateSafetyAPI', () => gateSafetyApi)

const permissionsState = vi.hoisted(() => ({ permissions: [] as string[], isSuperAdmin: false }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    isSuperAdmin: permissionsState.isSuperAdmin,
    hasPermission: (permission: string) => permissionsState.permissions.includes(permission),
  }),
}))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

function httpError(status: number): AxiosError {
  return new AxiosError('fail', 'ERR_BAD_REQUEST', undefined, undefined, { status } as AxiosResponse)
}

const gate = () => screen.getByRole('button', { name: /Portón vehicular/ })
const door = () => screen.getByRole('button', { name: /Puerta peatonal/ })

function renderSheet(onClose = vi.fn()) {
  renderWithProviders(<OpenAccessSheet open onClose={onClose} />)
  return { onClose }
}

beforeEach(() => {
  vi.clearAllMocks()
  permissionsState.permissions = ['access.manual-open']
  permissionsState.isSuperAdmin = false
  onboardingApi.listCondominiums.mockResolvedValue([])
  gateSafetyApi.getGateSafetyStatus.mockResolvedValue('not-configured')
})

describe('OpenAccessSheet: puerta peatonal junto al portón', () => {
  it('ocupada: avisa y el portón pide confirmación antes de enviar', async () => {
    gateSafetyApi.getGateSafetyStatus.mockResolvedValue('occupied')
    accessApi.manualOpen.mockResolvedValue({ delivered: true, modules: 1 })
    const user = userEvent.setup()
    renderSheet()

    expect(await screen.findByRole('alert')).toHaveTextContent('Hay una persona en la puerta peatonal')
    holdPointer(gate())
    await user.click(await screen.findByRole('button', { name: 'Abrir de todos modos' }))

    await waitFor(() => expect(accessApi.manualOpen).toHaveBeenCalledTimes(1))
    expect(accessApi.manualOpen.mock.calls[0][0]).toBe('vehicular')
  })
})

describe('OpenAccessSheet', () => {
  it('muestra el título, la nota de registro y las dos aperturas con su ayuda', async () => {
    renderSheet()

    expect(await screen.findByRole('dialog', { name: 'Abrir acceso' })).toBeInTheDocument()
    expect(screen.getByText('La apertura queda registrada a tu nombre.')).toBeInTheDocument()
    expect(gate()).toHaveTextContent('Mantén presionado para abrir')
    expect(door()).toHaveTextContent('Mantén presionado para abrir')
    expect(screen.queryByLabelText('Condominio')).toBeNull()
  })

  it('no se renderiza sin el permiso de apertura', () => {
    permissionsState.permissions = ['visits.read']
    renderSheet()

    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('un toque corto no abre', async () => {
    const user = userEvent.setup()
    renderSheet()

    await user.click(await screen.findByRole('button', { name: /Portón vehicular/ }))

    expect(accessApi.manualOpen).not.toHaveBeenCalled()
  })

  it('mantener presionado abre, anuncia el resultado y entra en espera de 3 s', async () => {
    accessApi.manualOpen.mockResolvedValue({ delivered: true, modules: 1 })
    renderSheet()
    await screen.findByRole('dialog')

    holdPointer(gate())

    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Orden enviada al portón'))
    expect(accessApi.manualOpen.mock.calls[0]).toEqual(['vehicular', undefined])
    expect(gate()).toBeDisabled()
    expect(door()).toBeDisabled()
    expect(gate()).toHaveTextContent('Orden enviada. Espera un momento…')
    expect(screen.getByRole('dialog')).toHaveTextContent('Orden enviada')
    // La hoja sigue abierta y se puede cerrar.
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeEnabled()
  })

  it('con el módulo desconectado avisa y también espera', async () => {
    accessApi.manualOpen.mockResolvedValue({ delivered: false, modules: 0 })
    renderSheet()
    await screen.findByRole('dialog')

    holdPointer(door())

    await waitFor(() =>
      expect(toastMock.warning).toHaveBeenCalledWith(
        'El módulo de la puerta no está conectado. Intenta de nuevo en un momento.',
      ),
    )
    expect(door()).toHaveTextContent('Módulo no conectado. Espera un momento…')
    expect(accessApi.manualOpen.mock.calls[0][0]).toBe('pedestrian')
  })

  it('un 429 muestra el mensaje de espera y no deja la hoja en cooldown', async () => {
    accessApi.manualOpen.mockRejectedValue(httpError(429))
    renderSheet()
    await screen.findByRole('dialog')

    holdPointer(gate())

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('Espera un momento antes de volver a abrir'),
    )
    await waitFor(() => expect(gate()).toBeEnabled())
  })

  it('un 403 y un fallo genérico muestran su mensaje', async () => {
    accessApi.manualOpen.mockRejectedValueOnce(httpError(403)).mockRejectedValueOnce(httpError(500))
    renderSheet()
    await screen.findByRole('dialog')

    holdPointer(gate())
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('No tienes permiso para abrir las puertas de este condominio'),
    )
    await waitFor(() => expect(gate()).toBeEnabled())

    holdPointer(gate())
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('No se pudo enviar la orden de apertura'),
    )
  })

  it('Cancelar y Escape cierran', async () => {
    const user = userEvent.setup()
    const { onClose } = renderSheet()
    await screen.findByRole('dialog')

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(onClose).toHaveBeenCalledTimes(1)

    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})

const LOS_ALAMOS: CondominiumOption = { id: 'org-1', name: 'Los Álamos', slug: 'los-alamos' }
const SAN_LORENZO: CondominiumOption = { id: 'org-2', name: 'San Lorenzo', slug: 'san-lorenzo' }

describe('OpenAccessSheet: super-admin', () => {
  beforeEach(() => {
    permissionsState.isSuperAdmin = true
  })

  it('sin condominio elegido bloquea la apertura y explica por qué', async () => {
    onboardingApi.listCondominiums.mockResolvedValue([LOS_ALAMOS, SAN_LORENZO])
    renderSheet()

    expect(await screen.findByText('Elige un condominio para habilitar la apertura.')).toBeInTheDocument()
    expect(gate()).toBeDisabled()
    expect(door()).toBeDisabled()
  })

  it('al elegir condominio lo nombra en la hoja y envía su organizationId', async () => {
    onboardingApi.listCondominiums.mockResolvedValue([LOS_ALAMOS, SAN_LORENZO])
    accessApi.manualOpen.mockResolvedValue({ delivered: true, modules: 1 })
    const user = userEvent.setup()
    renderSheet()

    await screen.findByRole('option', { name: 'San Lorenzo' })
    await user.selectOptions(screen.getByLabelText('Condominio'), 'org-2')
    expect(screen.getByText('San Lorenzo. La apertura queda registrada a tu nombre.')).toBeInTheDocument()

    holdPointer(door())

    await waitFor(() => expect(accessApi.manualOpen).toHaveBeenCalledTimes(1))
    expect(accessApi.manualOpen.mock.calls[0]).toEqual(['pedestrian', 'org-2'])
  })

  it('un 400 descarta la selección y recarga la lista', async () => {
    onboardingApi.listCondominiums.mockResolvedValue([LOS_ALAMOS, SAN_LORENZO])
    accessApi.manualOpen.mockRejectedValue(httpError(400))
    const user = userEvent.setup()
    renderSheet()

    await screen.findByRole('option', { name: 'San Lorenzo' })
    await user.selectOptions(screen.getByLabelText('Condominio'), 'org-2')
    holdPointer(gate())

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('El condominio seleccionado no existe. Elige otro de la lista'),
    )
    await waitFor(() => expect(screen.getByLabelText('Condominio')).toHaveValue(''))
    expect(onboardingApi.listCondominiums).toHaveBeenCalledTimes(2)
  })
})

describe('OpenAccessSheet: celular', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('es una hoja inferior que se cierra deslizándola hacia abajo', async () => {
    const { onClose } = renderSheet()
    const dialog = await screen.findByRole('dialog', { name: 'Abrir acceso' })
    expect(dialog.querySelector('[data-layout]')).toHaveAttribute('data-layout', 'mobile')

    swipeSheetDown(dialog)

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('mantener presionado un botón no inicia el arrastre de la hoja', async () => {
    const { onClose } = renderSheet()
    const panel = getSheetPanel(await screen.findByRole('dialog'))

    fireEvent.pointerDown(gate(), { pointerId: 1, pointerType: 'touch', button: 0, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(gate(), { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 400 })
    fireEvent.pointerUp(gate(), { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 400 })

    expect(panel.style.transform).toBe('')
    expect(onClose).not.toHaveBeenCalled()
  })
})
