import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useLocation, useNavigate } from 'react-router-dom'
import type { RealtimeSession } from '@/services/WebSocketService'
import { notificationKeys } from '@/helpers/notificationsCache'
import { makeNotification, makeVehiclePending } from '@/test/notificationFixtures'
import { ApiError } from '@/helpers/httpErrors'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { NotificationItem } from '@/types/notifications'
import { notificationPanel } from '@/components/notifications/responseDialogStore'
import { RealtimeConnection } from './RealtimeConnection'

interface FakeUser {
  id: string
  name: string
}

const authState = vi.hoisted(() => ({
  user: undefined as FakeUser | undefined,
  isError: false,
  error: null as unknown,
}))
const useAuthMock = vi.hoisted(() => vi.fn(() => ({ data: authState.user, isError: authState.isError, error: authState.error })))
vi.mock('@/hooks/useAuth', () => ({ useAuth: useAuthMock }))

const authApiMock = vi.hoisted(() => ({ getUser: vi.fn() }))
vi.mock('@/api/AuthAPI', () => authApiMock)

const socketState = vi.hoisted(() => ({
  notificationHandlers: new Set<(payload: unknown) => void>(),
  updatedHandlers: new Set<(payload: unknown) => void>(),
  counterHandlers: new Set<(payload: unknown) => void>(),
  statusListeners: new Set<() => void>(),
  status: 'connected' as string,
}))
const pushSessionMock = vi.hoisted(() => ({ releaseDeviceAfterSessionEnded: vi.fn() }))
vi.mock('@/services/pushDeviceSession', () => pushSessionMock)
const webSocketServiceMock = vi.hoisted(() => ({
  connect: vi.fn<(session: RealtimeSession) => void>(),
  disconnect: vi.fn(),
  onNotification: vi.fn((handler: (payload: unknown) => void) => {
    socketState.notificationHandlers.add(handler)
    return () => {
      socketState.notificationHandlers.delete(handler)
    }
  }),
  onNotificationUpdated: vi.fn((handler: (payload: unknown) => void) => {
    socketState.updatedHandlers.add(handler)
    return () => {
      socketState.updatedHandlers.delete(handler)
    }
  }),
  onNotificationCounters: vi.fn((handler: (payload: unknown) => void) => {
    socketState.counterHandlers.add(handler)
    return () => {
      socketState.counterHandlers.delete(handler)
    }
  }),
  onStatusChange: vi.fn((listener: () => void) => {
    socketState.statusListeners.add(listener)
    return () => {
      socketState.statusListeners.delete(listener)
    }
  }),
  getStatus: vi.fn(() => socketState.status),
}))
const toastMock = vi.hoisted(() => ({ showNotificationToast: vi.fn<(item: NotificationItem, onOpen: (item: NotificationItem) => void) => void>() }))
vi.mock('@/services/notificationToast', () => toastMock)
vi.mock('@/services/WebSocketService', () => ({ webSocketService: webSocketServiceMock }))

const USER = { id: 'user-1', name: 'Ana' }

function GoToKiosk() {
  const navigate = useNavigate()
  return (
    <button type="button" onClick={() => navigate('/digital-concierge')}>
      Ir al kiosko
    </button>
  )
}

function Where() {
  const { pathname, search } = useLocation()
  return <p data-testid="where">{pathname + search}</p>
}

function lastSession(): RealtimeSession {
  const session = webSocketServiceMock.connect.mock.lastCall?.[0]
  if (!session) {
    throw new Error('connect() no fue llamado')
  }
  return session
}

beforeEach(() => {
  vi.clearAllMocks()
  socketState.notificationHandlers.clear()
  socketState.updatedHandlers.clear()
  socketState.counterHandlers.clear()
  notificationPanel.setOpen(false)
  socketState.statusListeners.clear()
  socketState.status = 'connected'
  pushSessionMock.releaseDeviceAfterSessionEnded.mockResolvedValue(undefined)
  authState.user = undefined
  authState.isError = false
  authState.error = null
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('RealtimeConnection: ciclo de vida del socket', () => {
  it('sin usuario no conecta', () => {
    renderWithProviders(<RealtimeConnection />)

    expect(webSocketServiceMock.connect).not.toHaveBeenCalled()
    expect(webSocketServiceMock.disconnect).toHaveBeenCalled()
  })

  it('con un usuario autenticado conecta un socket a su nombre', () => {
    authState.user = USER

    renderWithProviders(<RealtimeConnection />)

    expect(webSocketServiceMock.connect).toHaveBeenCalledTimes(1)
    expect(lastSession().userId).toBe('user-1')
  })

  it('en el kiosko no conecta ni consulta la sesión humana', () => {
    authState.user = USER

    renderWithProviders(<RealtimeConnection />, { route: '/digital-concierge' })

    expect(useAuthMock).not.toHaveBeenCalled()
    expect(webSocketServiceMock.connect).not.toHaveBeenCalled()
    expect(webSocketServiceMock.disconnect).toHaveBeenCalled()
  })

  it('al navegar de la app al kiosko desconecta y deja de escuchar notificaciones', async () => {
    authState.user = USER
    const user = userEvent.setup()
    renderWithProviders(
      <>
        <RealtimeConnection />
        <GoToKiosk />
      </>,
    )
    expect(webSocketServiceMock.connect).toHaveBeenCalledTimes(1)
    webSocketServiceMock.disconnect.mockClear()

    await user.click(screen.getByRole('button', { name: 'Ir al kiosko' }))

    expect(webSocketServiceMock.disconnect).toHaveBeenCalledTimes(1)
    expect(socketState.notificationHandlers.size).toBe(0)
  })

  it('si la sesión cae (error al leer el usuario) desconecta', () => {
    authState.user = USER
    authState.isError = true

    renderWithProviders(<RealtimeConnection />)

    expect(webSocketServiceMock.connect).not.toHaveBeenCalled()
    expect(webSocketServiceMock.disconnect).toHaveBeenCalled()
  })

  it('logout desconecta y un nuevo login vuelve a conectar', () => {
    authState.user = USER
    const { rerender } = renderWithProviders(<RealtimeConnection />)
    webSocketServiceMock.disconnect.mockClear()

    authState.user = undefined
    rerender(<RealtimeConnection />)
    expect(webSocketServiceMock.disconnect).toHaveBeenCalledTimes(1)

    authState.user = { id: 'user-2', name: 'Luis' }
    rerender(<RealtimeConnection />)
    expect(webSocketServiceMock.connect).toHaveBeenCalledTimes(2)
    expect(lastSession().userId).toBe('user-2')
  })

  it('un re-render con el mismo usuario no vuelve a conectar', () => {
    authState.user = USER
    const { rerender } = renderWithProviders(<RealtimeConnection />)

    authState.user = { ...USER }
    rerender(<RealtimeConnection />)

    expect(webSocketServiceMock.connect).toHaveBeenCalledTimes(1)
  })
})

describe('RealtimeConnection: baja del equipo cuando la sesión terminó', () => {
  const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

  it('un 401 al leer el usuario da de baja este equipo por prueba de posesión', async () => {
    authState.isError = true
    authState.error = new ApiError('Sin sesión', 401)

    renderWithProviders(<RealtimeConnection />)
    await vi.waitFor(() => expect(pushSessionMock.releaseDeviceAfterSessionEnded).toHaveBeenCalledTimes(1))
  })

  it('un 403 (permisos) o un fallo de red no cuentan como sesión terminada', async () => {
    authState.isError = true
    authState.error = new ApiError('Prohibido', 403)
    const { rerender } = renderWithProviders(<RealtimeConnection />)
    authState.error = new ApiError('Sin red', null)
    rerender(<RealtimeConnection />)
    await flush()

    expect(pushSessionMock.releaseDeviceAfterSessionEnded).not.toHaveBeenCalled()
  })

  it('cuando el socket informa que la sesión terminó, también da de baja el equipo', async () => {
    authState.user = USER
    renderWithProviders(<RealtimeConnection />)
    await flush()
    expect(pushSessionMock.releaseDeviceAfterSessionEnded).not.toHaveBeenCalled()

    socketState.status = 'session-ended'
    act(() => socketState.statusListeners.forEach((listener) => listener()))

    await vi.waitFor(() => expect(pushSessionMock.releaseDeviceAfterSessionEnded).toHaveBeenCalledTimes(1))
  })

  it('no se dispara dos veces aunque lleguen el cierre del socket y el 401', async () => {
    authState.user = USER
    const { rerender } = renderWithProviders(<RealtimeConnection />)
    socketState.status = 'session-ended'
    act(() => socketState.statusListeners.forEach((listener) => listener()))
    authState.user = undefined
    authState.isError = true
    authState.error = new ApiError('Sin sesión', 401)
    rerender(<RealtimeConnection />)
    await flush()

    expect(pushSessionMock.releaseDeviceAfterSessionEnded).toHaveBeenCalledTimes(1)
  })

  it('un cierre de sesión normal (sin error) no la dispara: el cierre ya da de baja el equipo', async () => {
    authState.user = USER
    const { rerender } = renderWithProviders(<RealtimeConnection />)
    authState.user = undefined
    rerender(<RealtimeConnection />)
    await flush()

    expect(pushSessionMock.releaseDeviceAfterSessionEnded).not.toHaveBeenCalled()
  })

  it('en el kiosko no hace nada', async () => {
    authState.isError = true
    authState.error = new ApiError('Sin sesión', 401)

    renderWithProviders(<RealtimeConnection />, { route: '/digital-concierge' })
    await flush()

    expect(pushSessionMock.releaseDeviceAfterSessionEnded).not.toHaveBeenCalled()
  })

  it('un fallo de la baja no rompe nada ni bloquea', async () => {
    pushSessionMock.releaseDeviceAfterSessionEnded.mockRejectedValue(new Error('sin red'))
    authState.isError = true
    authState.error = new ApiError('Sin sesión', 401)

    expect(() => renderWithProviders(<RealtimeConnection />)).not.toThrow()
    await vi.waitFor(() => expect(pushSessionMock.releaseDeviceAfterSessionEnded).toHaveBeenCalled())
  })
})

describe('RealtimeConnection: revalidación de la sesión', () => {
  it.each([
    ['la sesión sigue siendo del mismo usuario', () => Promise.resolve(USER), true],
    ['la sesión es de otro usuario', () => Promise.resolve({ id: 'user-2', name: 'Luis' }), false],
    ['la sesión ya no existe (401)', () => Promise.reject(new Error('Unauthorized')), false],
  ] as const)('%s', async (_case, getUser, expected) => {
    authState.user = USER
    authApiMock.getUser.mockImplementation(getUser)
    renderWithProviders(<RealtimeConnection />)

    await expect(lastSession().verifySession()).resolves.toBe(expected)
    expect(authApiMock.getUser).toHaveBeenCalledTimes(1)
  })
})

describe('RealtimeConnection: avisos', () => {
  function emit(payload: unknown) {
    act(() => {
      socketState.notificationHandlers.forEach((handler) => handler(payload))
    })
  }

  it('es el único suscriptor de los tres eventos de avisos y los suelta al salir', () => {
    authState.user = USER
    const { unmount } = renderWithProviders(<RealtimeConnection />)

    expect(socketState.notificationHandlers.size).toBe(1)
    expect(socketState.updatedHandlers.size).toBe(1)
    expect(socketState.counterHandlers.size).toBe(1)
    unmount()
    expect(socketState.notificationHandlers.size + socketState.updatedHandlers.size + socketState.counterHandlers.size).toBe(0)
  })

  it('un aviso informativo nuevo muestra el aviso flotante, una vez, y si no llegan los contadores del servidor los pide', () => {
    vi.useFakeTimers()
    try {
      authState.user = USER
      const { queryClient } = renderWithProviders(<RealtimeConnection />)
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
      const summaryRequests = () =>
        invalidate.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(notificationKeys.summary('user-1')))

      emit(makeNotification({ id: 'n-1', title: 'Llegó la visita' }))

      expect(toastMock.showNotificationToast).toHaveBeenCalledTimes(1)
      expect(toastMock.showNotificationToast.mock.calls[0][0]).toMatchObject({ id: 'n-1', title: 'Llegó la visita' })
      expect(summaryRequests()).toHaveLength(0)
      act(() => {
        vi.advanceTimersByTime(2500)
      })
      expect(summaryRequests()).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('tocar el aviso flotante abre ese aviso', () => {
    authState.user = USER
    renderWithProviders(
      <>
        <RealtimeConnection />
        <Where />
      </>,
    )
    emit(makeNotification({ id: 'n-7' }))

    act(() => {
      toastMock.showNotificationToast.mock.calls[0][1](makeNotification({ id: 'n-7' }))
    })

    expect(screen.getByTestId('where')).toHaveTextContent('/notifications?item=n-7')
  })

  it('lo que pide respuesta no suma un aviso flotante: ya tiene su pop-up', () => {
    authState.user = USER
    renderWithProviders(<RealtimeConnection />)
    emit(makeVehiclePending())
    expect(toastMock.showNotificationToast).not.toHaveBeenCalled()
  })

  it('la alerta del Guardián tampoco: ya tiene su propio aviso', () => {
    authState.user = USER
    renderWithProviders(<RealtimeConnection />)
    emit(makeNotification({ eventKey: 'guardian.alert', topic: 'security' }))
    expect(toastMock.showNotificationToast).not.toHaveBeenCalled()
  })

  it('no repite el aviso si la persona ya está mirando la lista', () => {
    authState.user = USER
    renderWithProviders(<RealtimeConnection />, { route: '/notifications' })
    emit(makeNotification())
    expect(toastMock.showNotificationToast).not.toHaveBeenCalled()
  })

  it('ni con el panel de avisos abierto', () => {
    authState.user = USER
    renderWithProviders(<RealtimeConnection />)
    notificationPanel.setOpen(true)
    emit(makeNotification())
    expect(toastMock.showNotificationToast).not.toHaveBeenCalled()
  })

  it('ya no usa la notificación del navegador aunque el permiso esté concedido (eso lo hace el service worker)', () => {
    const created: string[] = []
    class FakeNotification {
      static permission: NotificationPermission = 'granted'
      constructor(title: string) {
        created.push(title)
      }
    }
    vi.stubGlobal('Notification', FakeNotification)
    authState.user = USER
    renderWithProviders(<RealtimeConnection />)

    emit(makeNotification({ title: 'Visita en portería' }))

    expect(created).toEqual([])
  })

  it('sin usuario no se suscribe', () => {
    renderWithProviders(<RealtimeConnection />)

    expect(socketState.notificationHandlers.size).toBe(0)
  })
})
