import { AxiosError, type AxiosResponse } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ManualOpenResult, ManualOpenType } from '@/api/AccessAPI'
import { renderWithProviders } from '@/test/renderWithProviders'
import { ManualOpenCard } from './ManualOpenCard'

const accessApi = vi.hoisted(() => ({
  manualOpen: vi.fn<(type: ManualOpenType) => Promise<ManualOpenResult>>(),
}))
vi.mock('@/api/AccessAPI', () => accessApi)

const permissionsState = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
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
      expect(toastMock.warning).toHaveBeenCalledWith('El módulo de la puerta no está conectado'),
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
