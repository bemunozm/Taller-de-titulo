import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { createTestQueryClient } from '@/test/renderWithProviders'
import type { NotificationPreferences } from '@/types/notificationSettings'
import { useNotificationPreferences } from './useNotificationPreferences'

const api = vi.hoisted(() => ({
  getNotificationPreferences: vi.fn(),
  updateNotificationPreferences: vi.fn(),
}))
vi.mock('@/api/NotificationSettingsAPI', () => api)
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'user-1' } }) }))

function makeView(): NotificationPreferences {
  return {
    topics: [{ id: 'visits', label: 'Visitas' }],
    events: [
      {
        key: 'visit.arrived',
        topic: 'visits',
        label: 'Llegó una visita',
        description: '',
        urgency: 'important',
        inApp: { value: true, default: true, locked: false },
        push: { value: true, default: true, available: true },
      },
      {
        key: 'visit.left',
        topic: 'visits',
        label: 'Salió una visita',
        description: '',
        urgency: 'info',
        inApp: { value: true, default: true, locked: false },
        push: { value: false, default: false, available: false },
      },
    ],
    doNotDisturb: { enabled: false, from: '22:00', to: '07:00', allowUrgent: true, timeZone: 'America/Santiago', activeNow: false },
  }
}

/** Una respuesta que el test resuelve cuando quiere. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function setup() {
  const queryClient = createTestQueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  return renderHook(() => useNotificationPreferences(), { wrapper })
}

const inApp = (view: NotificationPreferences | undefined, key: string) => view?.events.find((event) => event.key === key)?.inApp.value
const push = (view: NotificationPreferences | undefined, key: string) => view?.events.find((event) => event.key === key)?.push.value

beforeEach(() => {
  vi.clearAllMocks()
  api.getNotificationPreferences.mockResolvedValue(makeView())
})

describe('useNotificationPreferences', () => {
  it('carga las preferencias de la persona', async () => {
    const { result } = setup()

    await waitFor(() => expect(result.current.preferences).toBeDefined())
    expect(result.current.preferences?.events).toHaveLength(2)
    expect(result.current.saveState.status).toBe('idle')
  })

  it('un error de carga se informa (sin datos) y se puede reintentar', async () => {
    api.getNotificationPreferences.mockRejectedValueOnce(new ApiError('No pudimos cargar tus preferencias de avisos.', 500))
    const { result } = setup()

    await waitFor(() => expect(result.current.query.isError).toBe(true))
    expect(result.current.preferences).toBeUndefined()

    act(() => result.current.query.refetch())
    await waitFor(() => expect(result.current.preferences).toBeDefined())
  })

  it('actualización optimista: el interruptor cambia al instante, antes de que responda el servidor', async () => {
    const response = deferred<NotificationPreferences>()
    api.updateNotificationPreferences.mockReturnValue(response.promise)
    const { result } = setup()
    await waitFor(() => expect(result.current.preferences).toBeDefined())

    act(() => result.current.setChannel('visit.arrived', 'inApp', false))

    await waitFor(() => expect(inApp(result.current.preferences, 'visit.arrived')).toBe(false))
    expect(result.current.saveState.status).toBe('saving')
    expect(api.updateNotificationPreferences).toHaveBeenCalledWith({ preferences: [{ eventKey: 'visit.arrived', inApp: false }] })

    const saved = makeView()
    saved.events[0].inApp.value = false
    await act(async () => response.resolve(saved))

    await waitFor(() => expect(result.current.saveState.status).toBe('saved'))
    expect(inApp(result.current.preferences, 'visit.arrived')).toBe(false)
  })

  it('el canal "con la app cerrada" manda { push }, sin tocar el otro canal', async () => {
    api.updateNotificationPreferences.mockImplementation(async () => makeView())
    const { result } = setup()
    await waitFor(() => expect(result.current.preferences).toBeDefined())

    act(() => result.current.setChannel('visit.arrived', 'push', false))

    await waitFor(() =>
      expect(api.updateNotificationPreferences).toHaveBeenCalledWith({ preferences: [{ eventKey: 'visit.arrived', push: false }] }),
    )
  })

  it('si el servidor lo rechaza, revierte lo que cambió y avisa con el mensaje del servidor', async () => {
    api.updateNotificationPreferences.mockRejectedValue(
      new ApiError('El aviso "Llegó una visita" no se puede apagar dentro de Vigilia', 400),
    )
    const { result } = setup()
    await waitFor(() => expect(result.current.preferences).toBeDefined())

    act(() => result.current.setChannel('visit.arrived', 'inApp', false))

    await waitFor(() => expect(result.current.saveState.status).toBe('error'))
    expect(result.current.saveState.message).toBe(
      'No se guardó el cambio. El aviso "Llegó una visita" no se puede apagar dentro de Vigilia',
    )
    expect(inApp(result.current.preferences, 'visit.arrived')).toBe(true)
  })

  it('un error de red también revierte, con un mensaje propio', async () => {
    api.updateNotificationPreferences.mockRejectedValue(new Error('Network Error'))
    const { result } = setup()
    await waitFor(() => expect(result.current.preferences).toBeDefined())

    act(() => result.current.setChannel('visit.arrived', 'push', false))

    await waitFor(() => expect(result.current.saveState.status).toBe('error'))
    expect(result.current.saveState.message).toBe('No se guardó el cambio. No pudimos guardar el cambio.')
    expect(push(result.current.preferences, 'visit.arrived')).toBe(true)
  })

  it('al fallar uno, solo se revierte ese: otro cambio hecho antes sigue aplicado', async () => {
    const first = deferred<NotificationPreferences>()
    const second = deferred<NotificationPreferences>()
    api.updateNotificationPreferences.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { result } = setup()
    await waitFor(() => expect(result.current.preferences).toBeDefined())

    act(() => {
      result.current.setChannel('visit.arrived', 'inApp', false)
      result.current.setChannel('visit.left', 'inApp', false)
    })
    await waitFor(() => expect(inApp(result.current.preferences, 'visit.left')).toBe(false))

    const afterFirst = makeView()
    afterFirst.events[0].inApp.value = false
    // Tras el fallo se vuelve a leer lo guardado: el servidor ya tiene el primer cambio.
    api.getNotificationPreferences.mockResolvedValue(afterFirst)
    await act(async () => first.resolve(afterFirst))
    await act(async () => second.reject(new ApiError('Falló', 400)))

    await waitFor(() => expect(result.current.saveState.status).toBe('error'))
    expect(inApp(result.current.preferences, 'visit.arrived')).toBe(false)
    expect(inApp(result.current.preferences, 'visit.left')).toBe(true)
  })

  it('los guardados corren de a uno: el segundo no sale hasta que responde el primero', async () => {
    const first = deferred<NotificationPreferences>()
    api.updateNotificationPreferences.mockReturnValueOnce(first.promise).mockImplementation(async () => makeView())
    const { result } = setup()
    await waitFor(() => expect(result.current.preferences).toBeDefined())

    act(() => {
      result.current.setChannel('visit.arrived', 'inApp', false)
      result.current.setChannel('visit.left', 'inApp', false)
    })
    await waitFor(() => expect(api.updateNotificationPreferences).toHaveBeenCalledTimes(1))
    expect(api.updateNotificationPreferences).toHaveBeenCalledTimes(1)

    await act(async () => first.resolve(makeView()))

    await waitFor(() => expect(api.updateNotificationPreferences).toHaveBeenCalledTimes(2))
  })

  it('"No molestar" manda el bloque completo (activo, desde, hasta, urgente) y se refleja al instante', async () => {
    api.updateNotificationPreferences.mockImplementation(async () => {
      const saved = makeView()
      saved.doNotDisturb = { ...saved.doNotDisturb, enabled: true, from: '23:00', to: '06:30', allowUrgent: false }
      return saved
    })
    const { result } = setup()
    await waitFor(() => expect(result.current.preferences).toBeDefined())

    act(() => result.current.setDoNotDisturb({ enabled: true, from: '23:00', to: '06:30', allowUrgent: false }))

    await waitFor(() => expect(result.current.preferences?.doNotDisturb).toMatchObject({ enabled: true, from: '23:00', to: '06:30', allowUrgent: false }))
    expect(api.updateNotificationPreferences).toHaveBeenCalledWith({
      doNotDisturb: { enabled: true, from: '23:00', to: '06:30', allowUrgent: false },
    })
    // Lo que no cambió conserva su valor (zona horaria incluida).
    expect(result.current.preferences?.doNotDisturb.timeZone).toBe('America/Santiago')
  })

  it('"No molestar" rechazado revierte al valor anterior', async () => {
    api.updateNotificationPreferences.mockRejectedValue(new ApiError('"No molestar" necesita un horario con inicio y término distintos', 400))
    const { result } = setup()
    await waitFor(() => expect(result.current.preferences).toBeDefined())

    act(() => result.current.setDoNotDisturb({ enabled: true, from: '22:00', to: '07:00', allowUrgent: true }))

    await waitFor(() => expect(result.current.saveState.status).toBe('error'))
    expect(result.current.preferences?.doNotDisturb.enabled).toBe(false)
  })

  it('"Guardado" desaparece solo tras unos segundos', async () => {
    api.updateNotificationPreferences.mockImplementation(async () => makeView())
    const { result } = setup()
    await waitFor(() => expect(result.current.preferences).toBeDefined())

    act(() => result.current.setChannel('visit.arrived', 'inApp', false))
    await waitFor(() => expect(result.current.saveState.status).toBe('saved'))

    await waitFor(() => expect(result.current.saveState.status).toBe('idle'), { timeout: 4000 })
  })
})
