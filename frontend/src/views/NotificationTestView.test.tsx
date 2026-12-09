import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { renderWithProviders } from '@/test/renderWithProviders'
import { webSocketService } from '@/services/WebSocketService'
import { NotificationTestView } from './NotificationTestView'

const api = vi.hoisted(() => ({ sendTestNotification: vi.fn() }))
vi.mock('@/api/NotificationsAPI', () => api)
// El hook de conexión importa el cliente HTTP, que lee la URL de la API del entorno (no existe en CI).
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('NotificationTestView', () => {
  it('manda un aviso informativo de prueba a la propia cuenta', async () => {
    api.sendTestNotification.mockResolvedValue(undefined)
    const user = userEvent.setup()
    renderWithProviders(<NotificationTestView />)

    await user.click(screen.getByRole('button', { name: 'Enviar un aviso' }))

    await waitFor(() => expect(api.sendTestNotification).toHaveBeenCalledWith({ requiresAction: false }))
    expect(await screen.findByText('Listo, el aviso de prueba va en camino.')).toBeInTheDocument()
  })

  it('también uno que pide respuesta', async () => {
    api.sendTestNotification.mockResolvedValue(undefined)
    const user = userEvent.setup()
    renderWithProviders(<NotificationTestView />)

    await user.click(screen.getByRole('button', { name: 'Enviar un aviso que pide respuesta' }))

    await waitFor(() => expect(api.sendTestNotification).toHaveBeenCalledWith({ requiresAction: true }))
  })

  it('si el servidor lo rechaza (permiso o límite), muestra el motivo', async () => {
    api.sendTestNotification.mockRejectedValue(new ApiError('Tu cuenta no puede enviar avisos de prueba.', 403))
    const user = userEvent.setup()
    renderWithProviders(<NotificationTestView />)

    await user.click(screen.getByRole('button', { name: 'Enviar un aviso' }))

    expect(await screen.findByText('Tu cuenta no puede enviar avisos de prueba.')).toBeInTheDocument()
  })

  it('lleva a la lista de avisos', () => {
    renderWithProviders(<NotificationTestView />)
    expect(screen.getByRole('link', { name: 'Ver mis avisos' })).toHaveAttribute('href', '/notifications')
  })

  it('muestra si la conexión en vivo está activa', () => {
    vi.spyOn(webSocketService, 'getStatus').mockReturnValue('connected')
    renderWithProviders(<NotificationTestView />)
    expect(screen.getByText('Conectado: los avisos te llegan en vivo.')).toBeInTheDocument()
  })

  it('y avisa cuando no la hay', () => {
    vi.spyOn(webSocketService, 'getStatus').mockReturnValue('reconnecting')
    renderWithProviders(<NotificationTestView />)
    expect(screen.getByText('Sin conexión en vivo: los avisos se actualizan cada minuto.')).toBeInTheDocument()
  })
})
