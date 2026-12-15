import { AxiosError, type AxiosResponse } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getNotificationPreferences, updateNotificationPreferences } from './NotificationSettingsAPI'

const http = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

function axiosError(status: number, data: unknown = {}): AxiosError {
  return new AxiosError('fallo', undefined, undefined, undefined, { status, data, statusText: '', headers: {}, config: {} } as AxiosResponse)
}

const VIEW = {
  topics: [{ id: 'visits', label: 'Visitas' }],
  events: [
    {
      key: 'visit.arrived',
      topic: 'visits',
      label: 'Llegó una visita',
      description: 'Llegó una visita que registró alguien de tu familia.',
      urgency: 'important',
      inApp: { value: true, default: true, locked: false },
      push: { value: true, default: true, available: true },
    },
  ],
  doNotDisturb: { enabled: false, from: '22:00', to: '07:00', allowUrgent: true, timeZone: 'America/Santiago', activeNow: false },
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('getNotificationPreferences', () => {
  it('lee la vista completa: temas, avisos y "No molestar"', async () => {
    http.get.mockResolvedValue({ data: VIEW })

    await expect(getNotificationPreferences()).resolves.toEqual(VIEW)
    expect(http.get).toHaveBeenCalledWith('/notifications/preferences')
  })

  it('es tolerante: descarta un aviso mal formado, rellena la descripción y la urgencia, e ignora campos nuevos', async () => {
    http.get.mockResolvedValue({
      data: {
        ...VIEW,
        campoNuevo: true,
        events: [
          { ...VIEW.events[0], description: undefined, urgency: 'rara', extra: 1 },
          { key: 'sin-canales', topic: 'visits', label: 'Roto' },
          'basura',
        ],
      },
    })

    const result = await getNotificationPreferences()

    expect(result.events).toHaveLength(1)
    expect(result.events[0]).toMatchObject({ key: 'visit.arrived', description: '', urgency: 'info' })
    expect(result).not.toHaveProperty('campoNuevo')
  })

  it('sin la sección "No molestar" la respuesta no es utilizable: error claro, no pantalla a medias', async () => {
    http.get.mockResolvedValue({ data: { topics: [], events: [] } })

    await expect(getNotificationPreferences()).rejects.toBeInstanceOf(Error)
  })

  it('un error de red dice qué falló, en español', async () => {
    http.get.mockRejectedValue(axiosError(500))

    await expect(getNotificationPreferences()).rejects.toMatchObject({
      message: 'No pudimos cargar tus preferencias de avisos.',
    })
  })
})

describe('updateNotificationPreferences', () => {
  it('manda el cambio y devuelve la vista ya actualizada', async () => {
    const updated = { ...VIEW, events: [{ ...VIEW.events[0], inApp: { value: false, default: true, locked: false } }] }
    http.put.mockResolvedValue({ data: updated })

    const result = await updateNotificationPreferences({ preferences: [{ eventKey: 'visit.arrived', inApp: false }] })

    expect(http.put).toHaveBeenCalledWith('/notifications/preferences', {
      preferences: [{ eventKey: 'visit.arrived', inApp: false }],
    })
    expect(result.events[0].inApp.value).toBe(false)
  })

  it('un 400 muestra el mensaje claro del servidor (o varios, unidos)', async () => {
    http.put.mockRejectedValue(
      axiosError(400, { message: ['El aviso "Vehículo esperando respuesta" no se puede apagar dentro de Vigilia', 'Otro detalle'] }),
    )

    await expect(updateNotificationPreferences({ preferences: [] })).rejects.toMatchObject({
      status: 400,
      message: 'El aviso "Vehículo esperando respuesta" no se puede apagar dentro de Vigilia. Otro detalle',
    })
  })

  it('sin mensaje del servidor usa uno propio', async () => {
    http.put.mockRejectedValue(axiosError(500))

    await expect(updateNotificationPreferences({ preferences: [] })).rejects.toMatchObject({
      message: 'No pudimos guardar el cambio. Inténtalo de nuevo.',
    })
  })
})
