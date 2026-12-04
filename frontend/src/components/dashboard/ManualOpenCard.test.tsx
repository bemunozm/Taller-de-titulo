import { AxiosError, type AxiosResponse } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ManualOpenResult, ManualOpenType } from '@/api/AccessAPI'
import type { CondominiumOption } from '@/types/index'
import { renderWithProviders } from '@/test/renderWithProviders'
import { ManualOpenCard } from './ManualOpenCard'

const accessApi = vi.hoisted(() => ({
  manualOpen: vi.fn<(type: ManualOpenType, organizationId?: string) => Promise<ManualOpenResult>>(),
}))
vi.mock('@/api/AccessAPI', () => accessApi)

const onboardingApi = vi.hoisted(() => ({
  listCondominiums: vi.fn<() => Promise<CondominiumOption[]>>(),
}))
vi.mock('@/api/OnboardingAPI', () => onboardingApi)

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

beforeEach(() => {
  vi.clearAllMocks()
  permissionsState.permissions = ['access.manual-open']
  permissionsState.isSuperAdmin = false
  onboardingApi.listCondominiums.mockResolvedValue([])
})

describe('ManualOpenCard', () => {
  it('no se renderiza sin el permiso access.manual-open', () => {
    permissionsState.permissions = ['admin.dashboard']
    renderWithProviders(<ManualOpenCard />)
    expect(screen.queryByText('Apertura manual')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Abrir portón' })).toBeNull()
  })

  it('confirma y abre la puerta peatonal con type pedestrian', async () => {
    accessApi.manualOpen.mockResolvedValue({ delivered: true, modules: 1 })
    const user = userEvent.setup()
    renderWithProviders(<ManualOpenCard />)

    await user.click(screen.getByRole('button', { name: 'Abrir puerta peatonal' }))
    expect(await screen.findByText('¿Abrir la puerta peatonal ahora?')).toBeTruthy()
    expect(accessApi.manualOpen).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Abrir ahora' }))

    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Orden enviada a la puerta'))
    expect(accessApi.manualOpen.mock.calls[0][0]).toBe('pedestrian')
    // Cooldown tras el éxito: ambos botones deshabilitados.
    expect((screen.getByRole('button', { name: 'Abrir portón' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('abre el portón con type vehicular y cancelar no llama a la API', async () => {
    accessApi.manualOpen.mockResolvedValue({ delivered: true, modules: 1 })
    const user = userEvent.setup()
    renderWithProviders(<ManualOpenCard />)

    await user.click(screen.getByRole('button', { name: 'Abrir portón' }))
    await user.click(await screen.findByRole('button', { name: 'Cancelar' }))
    expect(accessApi.manualOpen).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Abrir portón' }))
    await user.click(await screen.findByRole('button', { name: 'Abrir ahora' }))
    await waitFor(() => expect(accessApi.manualOpen).toHaveBeenCalledTimes(1))
    expect(accessApi.manualOpen.mock.calls[0][0]).toBe('vehicular')
  })

  it('avisa con warning si delivered es false', async () => {
    accessApi.manualOpen.mockResolvedValue({ delivered: false, modules: 0 })
    const user = userEvent.setup()
    renderWithProviders(<ManualOpenCard />)

    await user.click(screen.getByRole('button', { name: 'Abrir portón' }))
    await user.click(await screen.findByRole('button', { name: 'Abrir ahora' }))

    await waitFor(() =>
      expect(toastMock.warning).toHaveBeenCalledWith(
        'El módulo del portón no está conectado. Intenta de nuevo en un momento.',
      ),
    )
    expect(toastMock.success).not.toHaveBeenCalled()
  })

  it('muestra el mensaje de espera ante un 429', async () => {
    accessApi.manualOpen.mockRejectedValue(httpError(429))
    const user = userEvent.setup()
    renderWithProviders(<ManualOpenCard />)

    await user.click(screen.getByRole('button', { name: 'Abrir portón' }))
    await user.click(await screen.findByRole('button', { name: 'Abrir ahora' }))

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('Espera un momento antes de volver a abrir'),
    )
    // Sin éxito no hay cooldown: se puede reintentar.
    expect((screen.getByRole('button', { name: 'Abrir portón' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('muestra un error genérico ante otros fallos', async () => {
    accessApi.manualOpen.mockRejectedValue(httpError(500))
    const user = userEvent.setup()
    renderWithProviders(<ManualOpenCard />)

    await user.click(screen.getByRole('button', { name: 'Abrir puerta peatonal' }))
    await user.click(await screen.findByRole('button', { name: 'Abrir ahora' }))

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('No se pudo enviar la orden de apertura'),
    )
  })
})

const LOS_ALAMOS: CondominiumOption = { id: 'org-1', name: 'Los Álamos', slug: 'los-alamos' }
const SAN_LORENZO: CondominiumOption = { id: 'org-2', name: 'San Lorenzo', slug: 'san-lorenzo' }

describe('ManualOpenCard: usuario normal', () => {
  it('no muestra el selector, no pide la lista y no envía organizationId', async () => {
    accessApi.manualOpen.mockResolvedValue({ delivered: true, modules: 1 })
    const user = userEvent.setup()
    renderWithProviders(<ManualOpenCard />)

    expect(screen.queryByLabelText('Condominio')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Abrir portón' }))
    await user.click(await screen.findByRole('button', { name: 'Abrir ahora' }))

    await waitFor(() => expect(accessApi.manualOpen).toHaveBeenCalledTimes(1))
    expect(accessApi.manualOpen.mock.calls[0]).toEqual(['vehicular', undefined])
    expect(onboardingApi.listCondominiums).not.toHaveBeenCalled()
  })
})

describe('ManualOpenCard: super-admin', () => {
  beforeEach(() => {
    permissionsState.isSuperAdmin = true
  })

  it('sin selección deshabilita ambos botones y explica por qué', async () => {
    onboardingApi.listCondominiums.mockResolvedValue([LOS_ALAMOS, SAN_LORENZO])
    renderWithProviders(<ManualOpenCard />)

    const select = await screen.findByLabelText('Condominio')
    expect(select).toHaveValue('')
    expect(await screen.findByText('Elige un condominio para habilitar la apertura.')).toBeTruthy()
    const vehicular = screen.getByRole('button', { name: 'Abrir portón' })
    const pedestrian = screen.getByRole('button', { name: 'Abrir puerta peatonal' })
    expect((vehicular as HTMLButtonElement).disabled).toBe(true)
    expect((pedestrian as HTMLButtonElement).disabled).toBe(true)
    expect(vehicular.getAttribute('aria-describedby')).toBe('manual-open-condominium-hint')
  })

  it('con un condominio elegido envía organizationId y lo muestra al confirmar', async () => {
    onboardingApi.listCondominiums.mockResolvedValue([LOS_ALAMOS, SAN_LORENZO])
    accessApi.manualOpen.mockResolvedValue({ delivered: true, modules: 1 })
    const user = userEvent.setup()
    renderWithProviders(<ManualOpenCard />)

    await screen.findByRole('option', { name: 'San Lorenzo' })
    await user.selectOptions(screen.getByLabelText('Condominio'), 'org-2')
    await user.click(screen.getByRole('button', { name: 'Abrir puerta peatonal' }))
    expect(await screen.findByText('San Lorenzo', { selector: 'strong' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Abrir ahora' }))

    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Orden enviada a la puerta'))
    expect(accessApi.manualOpen.mock.calls[0]).toEqual(['pedestrian', 'org-2'])
  })

  it('con un solo condominio lo preselecciona y habilita los botones', async () => {
    onboardingApi.listCondominiums.mockResolvedValue([LOS_ALAMOS])
    accessApi.manualOpen.mockResolvedValue({ delivered: true, modules: 1 })
    const user = userEvent.setup()
    renderWithProviders(<ManualOpenCard />)

    await waitFor(() => expect(screen.getByLabelText('Condominio')).toHaveValue('org-1'))
    await user.click(screen.getByRole('button', { name: 'Abrir portón' }))
    await user.click(await screen.findByRole('button', { name: 'Abrir ahora' }))

    await waitFor(() => expect(accessApi.manualOpen).toHaveBeenCalledTimes(1))
    expect(accessApi.manualOpen.mock.calls[0]).toEqual(['vehicular', 'org-1'])
  })

  it('con la lista vacía avisa y mantiene los botones deshabilitados', async () => {
    onboardingApi.listCondominiums.mockResolvedValue([])
    renderWithProviders(<ManualOpenCard />)

    expect(await screen.findByText(/No hay condominios registrados/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Abrir portón' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('si la lista falla muestra el error, deshabilita los botones y permite reintentar', async () => {
    onboardingApi.listCondominiums.mockRejectedValueOnce(new Error('boom'))
    const user = userEvent.setup()
    renderWithProviders(<ManualOpenCard />)

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron cargar los condominios')
    expect((screen.getByRole('button', { name: 'Abrir portón' }) as HTMLButtonElement).disabled).toBe(true)

    onboardingApi.listCondominiums.mockResolvedValue([LOS_ALAMOS, SAN_LORENZO])
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByRole('option', { name: 'Los Álamos' })).toBeTruthy()
  })

  it('un 403 muestra el mensaje de permisos', async () => {
    onboardingApi.listCondominiums.mockResolvedValue([LOS_ALAMOS])
    accessApi.manualOpen.mockRejectedValue(httpError(403))
    const user = userEvent.setup()
    renderWithProviders(<ManualOpenCard />)

    await waitFor(() => expect(screen.getByLabelText('Condominio')).toHaveValue('org-1'))
    await user.click(screen.getByRole('button', { name: 'Abrir portón' }))
    await user.click(await screen.findByRole('button', { name: 'Abrir ahora' }))

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('No tienes permiso para abrir las puertas de este condominio'),
    )
  })

  it('un 400 descarta la selección, recarga la lista y pide elegir otro condominio', async () => {
    onboardingApi.listCondominiums.mockResolvedValue([LOS_ALAMOS, SAN_LORENZO])
    accessApi.manualOpen.mockRejectedValue(httpError(400))
    const user = userEvent.setup()
    renderWithProviders(<ManualOpenCard />)

    await screen.findByRole('option', { name: 'San Lorenzo' })
    await user.selectOptions(screen.getByLabelText('Condominio'), 'org-2')
    await user.click(screen.getByRole('button', { name: 'Abrir portón' }))
    await user.click(await screen.findByRole('button', { name: 'Abrir ahora' }))

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('El condominio seleccionado no existe. Elige otro de la lista'),
    )
    await waitFor(() => expect(screen.getByLabelText('Condominio')).toHaveValue(''))
    expect(onboardingApi.listCondominiums).toHaveBeenCalledTimes(2)
  })

  it('mantiene el mensaje del 429 y el error genérico', async () => {
    onboardingApi.listCondominiums.mockResolvedValue([LOS_ALAMOS])
    accessApi.manualOpen.mockRejectedValueOnce(httpError(429)).mockRejectedValueOnce(httpError(500))
    const user = userEvent.setup()
    renderWithProviders(<ManualOpenCard />)

    await waitFor(() => expect(screen.getByLabelText('Condominio')).toHaveValue('org-1'))
    await user.click(screen.getByRole('button', { name: 'Abrir portón' }))
    await user.click(await screen.findByRole('button', { name: 'Abrir ahora' }))
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('Espera un momento antes de volver a abrir'),
    )

    await user.click(screen.getByRole('button', { name: 'Abrir portón' }))
    await user.click(await screen.findByRole('button', { name: 'Abrir ahora' }))
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith('No se pudo enviar la orden de apertura'),
    )
  })
})
