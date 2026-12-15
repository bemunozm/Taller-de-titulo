import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User, Visit } from '@/types/index'
import type { NotificationItem } from '@/types/notifications'
import { makeIntercomCall } from '@/test/notificationFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import { ResidentVisits, type ResidentVisitsProps } from './ResidentVisits'

// The real axios instance reads VITE_API_URL at import time, which CI does not define.
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }))
vi.mock('./ArrivalRequestCard', () => ({ ArrivalRequestCard: () => null }))

const permissionsState = vi.hoisted(() => ({
  permissions: [] as string[],
  user: undefined as User | undefined,
}))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => permissionsState.permissions.includes(permission),
    isSuperAdmin: false,
    user: permissionsState.user,
    isLoading: false,
  }),
}))

const notificationsState = vi.hoisted(() => ({ notifications: [] as NotificationItem[] }))
vi.mock('@/hooks/useNotifications', () => ({
  usePendingResponses: () => ({ items: notificationsState.notifications }),
}))

const imageMock = vi.hoisted(() => ({
  svgToPngBlob: vi.fn<(svg: SVGSVGElement, size?: number, shortCode?: string) => Promise<Blob>>(),
}))
vi.mock('./visitQrImage', () => imageMock)
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

const HOUR = 60 * 60 * 1000

function makeVisit(overrides: Partial<Visit> = {}): Visit {
  const now = Date.now()
  return {
    id: '11111111-1111-4111-8111-111111111111',
    type: 'pedestrian',
    status: 'pending',
    visitorName: 'María González',
    visitorRut: '12.345.678-9',
    usedCount: 0,
    maxUses: 1,
    qrCode: 'qr-credencial-1',
    validFrom: new Date(now + HOUR),
    validUntil: new Date(now + 5 * HOUR),
    createdAt: new Date(now - HOUR),
    updatedAt: new Date(now - HOUR),
    ...overrides,
  }
}

function handlers() {
  return {
    onRetry: vi.fn(),
    onCreate: vi.fn(),
    onOpenPass: vi.fn(),
    onEdit: vi.fn(),
    onCancel: vi.fn(),
    onDelete: vi.fn(),
    onInviteAgain: vi.fn(),
  }
}

function renderResident(visits: Visit[], props: Partial<ResidentVisitsProps> = {}) {
  const fns = handlers()
  renderWithProviders(<ResidentVisits visits={visits} isLoading={false} isError={false} {...fns} {...props} />)
  return fns
}

beforeEach(() => {
  permissionsState.permissions = []
  permissionsState.user = undefined
  notificationsState.notifications = []
  imageMock.svgToPngBlob.mockReset()
  imageMock.svgToPngBlob.mockResolvedValue(new Blob(['png'], { type: 'image/png' }))
})

afterEach(() => {
  Reflect.deleteProperty(navigator, 'share')
  Reflect.deleteProperty(navigator, 'canShare')
})

describe('ResidentVisits: compartir desde la tarjeta', () => {
  function stubWebShare() {
    const share = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'share', { value: share, configurable: true, writable: true })
    Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true, writable: true })
    return share
  }

  it('comparte la imagen con el código bajo el QR y el código en el texto', async () => {
    const share = stubWebShare()
    const user = userEvent.setup()
    renderResident([makeVisit({ shortCode: 'K7MQ2RX9' })])

    await user.click(screen.getByRole('button', { name: 'Compartir código' }))

    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    expect(imageMock.svgToPngBlob).toHaveBeenCalledTimes(1)
    expect(imageMock.svgToPngBlob.mock.calls[0]?.[2]).toBe('K7MQ-2RX9')
    const payload = share.mock.calls[0]?.[0] as { text: string }
    expect(payload.text).toBe('Pase de visita para María González. Muéstralo en la entrada. Código: K7MQ-2RX9')
  })

  it('sin código corto en la visita comparte solo el QR, como antes', async () => {
    const share = stubWebShare()
    const user = userEvent.setup()
    renderResident([makeVisit({ shortCode: null })])

    await user.click(screen.getByRole('button', { name: 'Compartir código' }))

    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    expect(imageMock.svgToPngBlob.mock.calls[0]?.[2]).toBeUndefined()
    const payload = share.mock.calls[0]?.[0] as { text: string }
    expect(payload.text).toBe('Pase de visita para María González. Muéstralo en la entrada.')
  })
})

describe('ResidentVisits: acción principal por estado', () => {
  it('esperada sin entradas y con código: miniatura del QR, "Compartir código" y menú', () => {
    renderResident([makeVisit()])

    const pass = screen.getByRole('article', { name: 'María González' })
    expect(within(pass).getByRole('button', { name: 'Compartir código' })).toBeInTheDocument()
    expect(within(pass).queryByRole('button', { name: 'Ver código' })).not.toBeInTheDocument()
    expect(within(pass).getByText('Esperada')).toBeInTheDocument()
    expect(pass.querySelector('svg[role="img"]')).not.toBeNull()
  })

  it('con reingreso: "Ver código" abre el pase', async () => {
    const visit = makeVisit({ status: 'ready', usedCount: 1, maxUses: 3 })
    const user = userEvent.setup()
    const fns = renderResident([visit])

    await user.click(screen.getByRole('button', { name: 'Ver código' }))

    expect(fns.onOpenPass).toHaveBeenCalledWith(visit)
    expect(screen.queryByRole('button', { name: 'Compartir código' })).not.toBeInTheDocument()
  })

  it('en el condominio: "Ver código"', () => {
    renderResident([makeVisit({ status: 'active', usedCount: 1, entryTime: new Date() })])

    expect(screen.getByRole('button', { name: 'Ver código' })).toBeInTheDocument()
    expect(screen.getByText('En el condominio')).toBeInTheDocument()
  })

  it('sin código (creada para otro): explica quién lo recibe y no ofrece compartir', () => {
    renderResident([makeVisit({ qrCode: null })])

    expect(screen.getByText('El código lo reciben solo el anfitrión y su familia.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Compartir código' })).not.toBeInTheDocument()
  })

  it('por aprobar: sin acciones, espera la respuesta del residente', () => {
    renderResident([makeVisit({ status: 'awaiting_approval', qrCode: null })])

    expect(screen.getByText('Por aprobar')).toBeInTheDocument()
    expect(screen.getByText('Esperando tu respuesta.')).toBeInTheDocument()
  })

  it('historial: "Invitar de nuevo" para finalizada, vencida, cancelada y rechazada', async () => {
    const past = { validFrom: new Date(Date.now() - 6 * HOUR), validUntil: new Date(Date.now() - 2 * HOUR) }
    const visits = [
      makeVisit({ id: 'a1111111-1111-4111-8111-111111111111', visitorName: 'Finalizada Uno', status: 'completed', usedCount: 1, ...past }),
      makeVisit({ id: 'b1111111-1111-4111-8111-111111111111', visitorName: 'Vencida Dos', status: 'pending', ...past }),
      makeVisit({ id: 'c1111111-1111-4111-8111-111111111111', visitorName: 'Cancelada Tres', status: 'cancelled', ...past }),
      makeVisit({ id: 'd1111111-1111-4111-8111-111111111111', visitorName: 'Rechazada Cuatro', status: 'denied', qrCode: null, ...past }),
    ]
    const user = userEvent.setup()
    const fns = renderResident(visits)

    expect(screen.getByRole('button', { name: 'Vigentes (0)' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Historial' }))

    for (const name of ['Finalizada Uno', 'Vencida Dos', 'Cancelada Tres', 'Rechazada Cuatro']) {
      const pass = screen.getByRole('article', { name })
      expect(within(pass).getByRole('button', { name: 'Invitar de nuevo' })).toBeInTheDocument()
      expect(pass).toHaveClass('opacity-60')
    }
    expect(screen.getByText('Vencida')).toBeInTheDocument()

    const vencida = screen.getByRole('article', { name: 'Vencida Dos' })
    await user.click(within(vencida).getByRole('button', { name: 'Invitar de nuevo' }))
    expect(fns.onInviteAgain).toHaveBeenCalledWith(visits[1])
  })

  it('las vigentes van primero y el contador de "Vigentes" las cuenta', () => {
    renderResident([
      makeVisit({ id: 'e1111111-1111-4111-8111-111111111111', visitorName: 'Esperada', status: 'pending' }),
      makeVisit({ id: 'f1111111-1111-4111-8111-111111111111', visitorName: 'Adentro', status: 'active', usedCount: 1 }),
      makeVisit({ id: '01111111-1111-4111-8111-111111111111', visitorName: 'Terminada', status: 'completed', usedCount: 1 }),
    ])

    expect(screen.getByRole('button', { name: 'Vigentes (2)' })).toBeInTheDocument()
    const names = screen.getAllByRole('article').map((article) => article.getAttribute('aria-labelledby'))
    expect(names).toHaveLength(2)
    expect(screen.queryByRole('article', { name: 'Terminada' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'Adentro',
      'Esperada',
    ])
  })
})

describe('ResidentVisits: menú por permisos y estado', () => {
  async function openMenu(name: string) {
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: `Más acciones de ${name}` }))
    return user
  }

  it('visits.update: Editar y Cancelar visita en una esperada; sin Eliminar', async () => {
    permissionsState.permissions = ['visits.update']
    const visit = makeVisit()
    const fns = renderResident([visit])

    const user = await openMenu('María González')

    expect(await screen.findByRole('menuitem', { name: 'Editar' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Cancelar visita' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Eliminar' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('menuitem', { name: 'Cancelar visita' }))
    expect(fns.onCancel).toHaveBeenCalledWith(visit)
  })

  it('con reingreso se puede editar pero no cancelar', async () => {
    permissionsState.permissions = ['visits.update']
    renderResident([makeVisit({ status: 'ready', usedCount: 1, maxUses: 3 })])

    await openMenu('María González')

    expect(await screen.findByRole('menuitem', { name: 'Editar' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Cancelar visita' })).not.toBeInTheDocument()
  })

  it('visits.delete: una finalizada (con ingresos) no ofrece Eliminar', async () => {
    permissionsState.permissions = ['visits.delete']
    renderResident([makeVisit({ status: 'completed', usedCount: 1, entryTime: new Date(Date.now() - 3 * HOUR) })])
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Historial' }))

    expect(screen.queryByRole('button', { name: 'Más acciones de María González' })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Eliminar' })).not.toBeInTheDocument()
  })

  it('visits.delete: Eliminar en el historial (cancelada, sin ingresos)', async () => {
    permissionsState.permissions = ['visits.delete']
    const visit = makeVisit({ status: 'cancelled' })
    const fns = renderResident([visit])
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Historial' }))

    await user.click(screen.getByRole('button', { name: 'Más acciones de María González' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Eliminar' }))

    expect(fns.onDelete).toHaveBeenCalledWith(visit)
    expect(screen.queryByRole('menuitem', { name: 'Editar' })).not.toBeInTheDocument()
  })

  it('un pase vigente nunca ofrece Eliminar, ni con todos los permisos: la vía es Cancelar visita', async () => {
    permissionsState.permissions = ['visits.delete', 'visits.update']
    renderResident([makeVisit()])

    await openMenu('María González')

    expect(await screen.findByRole('menuitem', { name: 'Cancelar visita' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Eliminar' })).not.toBeInTheDocument()
  })

  it('un pase vigente con solo visits.delete no tiene menú', () => {
    permissionsState.permissions = ['visits.delete']
    renderResident([makeVisit(), makeVisit({ id: '99999999-1111-4111-8111-111111111111', visitorName: 'Reingreso', status: 'ready', usedCount: 1, maxUses: 3 })])

    expect(screen.queryByRole('button', { name: /Más acciones/ })).not.toBeInTheDocument()
  })

  it('una visita pendiente con la ventana vencida ya es historial y sí se puede eliminar', async () => {
    permissionsState.permissions = ['visits.delete']
    const visit = makeVisit({
      validFrom: new Date(Date.now() - 6 * HOUR),
      validUntil: new Date(Date.now() - 2 * HOUR),
    })
    const fns = renderResident([visit])
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Historial' }))

    await user.click(screen.getByRole('button', { name: 'Más acciones de María González' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Eliminar' }))

    expect(fns.onDelete).toHaveBeenCalledWith(visit)
  })

  it('sin permisos no hay menú', () => {
    renderResident([makeVisit()])

    expect(screen.queryByRole('button', { name: /Más acciones/ })).not.toBeInTheDocument()
  })

  it('quien está adentro no se puede eliminar ni cancelar', () => {
    permissionsState.permissions = ['visits.delete', 'visits.update']
    renderResident([makeVisit({ status: 'active', usedCount: 1 })])

    expect(screen.queryByRole('button', { name: /Más acciones/ })).not.toBeInTheDocument()
  })

  it('el menú no depende del rol: solo de los permisos', () => {
    // Un usuario sin rol "Residente" con visits.update ve el mismo menú.
    permissionsState.permissions = ['visits.update']
    permissionsState.user = undefined
    renderResident([makeVisit()])

    expect(screen.getByRole('button', { name: 'Más acciones de María González' })).toBeInTheDocument()
  })
})

describe('ResidentVisits: cabecera', () => {
  it('"Nueva visita" solo con visits.create', async () => {
    const user = userEvent.setup()
    const { unmount } = renderWithProviders(
      <ResidentVisits visits={[makeVisit()]} isLoading={false} isError={false} {...handlers()} />,
    )
    expect(screen.queryByRole('button', { name: 'Nueva visita' })).not.toBeInTheDocument()
    unmount()

    permissionsState.permissions = ['visits.create']
    const fns = renderResident([makeVisit()])
    await user.click(screen.getByRole('button', { name: 'Nueva visita' }))

    expect(fns.onCreate).toHaveBeenCalledTimes(1)
  })

  it('subtítulo con la unidad del usuario y el conteo de pases vigentes', () => {
    permissionsState.user = {
      id: '55555555-5555-4555-8555-555555555555',
      name: 'Camila Rojas',
      family: {
        id: '66666666-6666-4666-8666-666666666666',
        name: 'Familia Rojas',
        active: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        unit: { id: '77777777-7777-4777-8777-777777777777', identifier: 'C-12', number: '12', type: 'casa' },
      },
    } as unknown as User
    renderResident([makeVisit(), makeVisit({ id: '22222222-2222-4222-8222-222222222222', visitorName: 'Otra' })])

    expect(screen.getByText('Casa 12 · 2 pases vigentes')).toBeInTheDocument()
  })

  it('sin dato de unidad: solo el conteo', () => {
    renderResident([makeVisit()])

    expect(screen.getByText('1 pase vigente')).toBeInTheDocument()
  })

  it('el título es un h1 "Visitas"', () => {
    renderResident([makeVisit()])

    expect(screen.getByRole('heading', { level: 1, name: 'Visitas' })).toBeInTheDocument()
  })
})

describe('ResidentVisits: estados de página', () => {
  it('vacío: invita a crear la primera visita', async () => {
    permissionsState.permissions = ['visits.create']
    const user = userEvent.setup()
    const fns = renderResident([])

    expect(screen.getByRole('heading', { name: 'Aún no tienes visitas' })).toBeInTheDocument()
    expect(screen.getByText('Crea un pase y compártelo para que entren sin esperar.')).toBeInTheDocument()
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()

    const buttons = screen.getAllByRole('button', { name: 'Nueva visita' })
    await user.click(buttons[buttons.length - 1] as HTMLElement)
    expect(fns.onCreate).toHaveBeenCalled()
  })

  it('cargando: siluetas, sin texto de vacío ni de error', () => {
    renderResident([], { isLoading: true })

    expect(screen.getByRole('status')).toHaveTextContent('Cargando visitas')
    expect(screen.queryByText('Aún no tienes visitas')).not.toBeInTheDocument()
  })

  it('error: mensaje propio con Reintentar, distinto de "sin visitas"', async () => {
    const user = userEvent.setup()
    const fns = renderResident([], { isError: true })

    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos cargar las visitas')
    expect(screen.queryByText('Aún no tienes visitas')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(fns.onRetry).toHaveBeenCalledTimes(1)
  })

  it('búsqueda sin resultados: lo dice y "Limpiar búsqueda" la borra', async () => {
    const user = userEvent.setup()
    renderResident([makeVisit({ type: 'vehicular', requestedPlate: 'KJTR42' })])

    await user.type(screen.getByRole('searchbox', { name: 'Buscar visita' }), 'zzz')

    expect(screen.getByRole('heading', { name: 'Ninguna visita coincide con "zzz"' })).toBeInTheDocument()
    expect(screen.queryByRole('article')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }))

    expect(screen.getByRole('searchbox', { name: 'Buscar visita' })).toHaveValue('')
    expect(screen.getByRole('article', { name: 'María González' })).toBeInTheDocument()
  })

  it('busca por patente sin separadores y por nombre sin tildes', async () => {
    const user = userEvent.setup()
    renderResident([
      makeVisit({ type: 'vehicular', requestedPlate: 'KJTR42' }),
      makeVisit({ id: '33333333-3333-4333-8333-333333333333', visitorName: 'Álvaro Peña' }),
    ])
    const search = screen.getByRole('searchbox', { name: 'Buscar visita' })

    await user.type(search, 'kjt')
    expect(screen.getByRole('article', { name: 'María González' })).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: 'Álvaro Peña' })).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'alvaro')
    expect(screen.getByRole('article', { name: 'Álvaro Peña' })).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: 'María González' })).not.toBeInTheDocument()
  })

  it('sin pases vigentes pero con historial lo explica', () => {
    renderResident([
      makeVisit({
        status: 'completed',
        usedCount: 1,
        validFrom: new Date(Date.now() - 6 * HOUR),
        validUntil: new Date(Date.now() - 2 * HOUR),
      }),
    ])

    expect(screen.getByRole('heading', { name: 'No tienes pases vigentes' })).toBeInTheDocument()
  })
})

describe('ResidentVisits: solicitud del citófono', () => {
  it('la visita "por aprobar" de la solicitud en curso no se repite como pase', () => {
    const requestVisit = makeVisit({ id: '99999999-9999-4999-8999-999999999999', status: 'awaiting_approval', qrCode: null })
    notificationsState.notifications = [
      makeIntercomCall(
        { id: 'notif-1', expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString() },
        { visitId: requestVisit.id },
      ),
    ]

    renderResident([requestVisit, makeVisit()])

    expect(screen.queryByRole('article', { name: 'María González' })).toBeInTheDocument()
    expect(screen.getAllByRole('article')).toHaveLength(1)
  })
})
