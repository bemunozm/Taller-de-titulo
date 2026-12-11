import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PedestrianPassage } from '@/types/pedestrianPassage'
import { renderWithProviders } from '@/test/renderWithProviders'
import { axiosError, IMAGE_ROUTE, makePassage, routeGet } from '@/test/traceFixtures'
import { PersonDetail } from './PersonDetail'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

const ID = '19be7730-55c1-4e02-8a10-000000000003'
const onClose = vi.fn()

function serve(passage: PedestrianPassage | Error) {
  http.get.mockImplementation(routeGet([[`/pedestrian-passages/${ID}`, () => passage], IMAGE_ROUTE]))
}

function renderDetail() {
  return renderWithProviders(<PersonDetail id={ID} onClose={onClose} />)
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('PersonDetail', () => {
  it('"Entró": la cámara, el momento exacto y cómo se supo, sin acciones', async () => {
    serve(makePassage())
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'Entró' })).toBeInTheDocument()
    expect(screen.getByText('Acceso peatonal', { selector: 'dd' })).toBeInTheDocument()
    expect(screen.getByText('Sábado 5 de diciembre, 18:06:31')).toBeInTheDocument()
    expect(screen.getByText('Cruzó la línea de paso hacia adentro')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Aprobar|Rechazar|Marcar/ })).not.toBeInTheDocument()
  })

  it('"Salió" cruza la línea hacia afuera', async () => {
    serve(makePassage({ direction: 'exit' }))
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'Salió' })).toBeInTheDocument()
    expect(screen.getByText('Cruzó la línea de paso hacia afuera')).toBeInTheDocument()
  })

  it('aclara que ahí no se muestra quién es la persona y cuánto se conserva', async () => {
    serve(makePassage())
    renderDetail()

    const note = await screen.findByRole('note')
    expect(note).toHaveTextContent('Aquí no se muestra quién es la persona')
    expect(note).toHaveTextContent('La foto se borra a los 30 días y el registro a los 90')
  })

  it('la foto se puede ampliar y los datos técnicos están plegados', async () => {
    serve(makePassage())
    renderDetail()

    expect(await screen.findByRole('button', { name: 'Ampliar la foto' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Datos técnicos' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('sin foto (nunca hubo) lo explica', async () => {
    serve(makePassage({ hasSnapshot: false }))
    renderDetail()

    expect(await screen.findByText(/Este registro no tiene foto/)).toBeInTheDocument()
  })

  it('un registro viejo sin foto dice que se borró por la retención', async () => {
    serve(makePassage({ hasSnapshot: false, crossedAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString() }))
    renderDetail()

    expect(await screen.findByText(/La foto se borró a los 30 días/)).toBeInTheDocument()
  })

  it('con rostro: lo muestra junto a la foto, ampliable, y la nota lo incluye en la retención', async () => {
    serve(makePassage({ hasFace: true, faceQuality: 0.8 }))
    renderDetail()

    const section = await screen.findByRole('region', { name: 'Mejor captura del rostro' })
    expect(await within(section).findByRole('button', { name: 'Ampliar el rostro' })).toBeInTheDocument()
    expect(http.get).toHaveBeenCalledWith(`/pedestrian-passages/${ID}/face`, expect.anything())
    expect(screen.getByRole('button', { name: 'Ampliar la foto' })).toBeInTheDocument()
    expect(screen.getByRole('note')).toHaveTextContent('La foto y el rostro se borran a los 30 días y el registro a los 90')
    expect(screen.getByRole('note')).toHaveTextContent('Aquí no se muestra quién es la persona')
    // La nota del recorte vale igual con la comparación apagada o encendida: no afirma ni niega nada sobre identificar.
    expect(within(section).getByText(/Se borra a los 30 días, igual que la foto del paso\. Aquí no se muestra quién es la persona\./)).toBeInTheDocument()
    expect(screen.queryByText(/no se usa para identificar/)).not.toBeInTheDocument()
  })

  it('sin rostro: el detalle queda como siempre, sin hueco ni petición del rostro', async () => {
    serve(makePassage({ hasFace: false }))
    renderDetail()

    await screen.findByRole('heading', { name: 'Entró' })
    expect(screen.queryByRole('region', { name: 'Mejor captura del rostro' })).not.toBeInTheDocument()
    expect(http.get.mock.calls.some(([url]) => String(url).endsWith('/face'))).toBe(false)
    expect(screen.getByRole('note')).toHaveTextContent('La foto se borra a los 30 días y el registro a los 90')
  })

  it('el error al cargar el rostro no rompe el detalle y se puede reintentar', async () => {
    const user = userEvent.setup()
    http.get.mockImplementation(
      routeGet([
        [`/pedestrian-passages/${ID}`, () => makePassage({ hasFace: true })],
        [/\/face$/, () => axiosError(500, 'Falló')],
        IMAGE_ROUTE,
      ]),
    )
    renderDetail()

    const section = await screen.findByRole('region', { name: 'Mejor captura del rostro' })
    expect(await within(section).findByText('No pudimos cargar el rostro.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Entró' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ampliar la foto' })).toBeInTheDocument()

    http.get.mockImplementation(routeGet([[`/pedestrian-passages/${ID}`, () => makePassage({ hasFace: true })], IMAGE_ROUTE]))
    await user.click(within(section).getByRole('button', { name: 'Reintentar' }))

    expect(await within(section).findByRole('button', { name: 'Ampliar el rostro' })).toBeInTheDocument()
  })

  it('rostro ya borrado (404): lo dice sin romper el detalle', async () => {
    http.get.mockImplementation(
      routeGet([
        [`/pedestrian-passages/${ID}`, () => makePassage({ hasFace: true })],
        [/\/face$/, () => axiosError(404, 'No existe')],
        IMAGE_ROUTE,
      ]),
    )
    renderDetail()

    const section = await screen.findByRole('region', { name: 'Mejor captura del rostro' })
    expect(await within(section).findByText(/El recorte ya no está disponible/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Entró' })).toBeInTheDocument()
  })

  it('el botón cerrar avisa a quien lo abrió', async () => {
    const user = userEvent.setup()
    serve(makePassage())
    renderDetail()

    await screen.findByRole('heading', { name: 'Entró' })
    await user.click(screen.getByRole('button', { name: 'Cerrar detalle' }))

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('404: no encontrado, sin Reintentar', async () => {
    serve(axiosError(404, 'No existe'))
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'No encontramos este registro' })).toBeInTheDocument()
  })

  it('403: sin acceso', async () => {
    serve(axiosError(403, 'Prohibido'))
    renderDetail()

    expect(await screen.findByRole('heading', { name: 'No tienes acceso a este registro' })).toBeInTheDocument()
  })
})
