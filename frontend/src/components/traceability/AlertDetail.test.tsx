import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnomalyEvent } from '@/api/DetectionsAPI'
import { renderWithProviders } from '@/test/renderWithProviders'
import { axiosError, IMAGE_ROUTE, makeAnomaly, routeGet } from '@/test/traceFixtures'
import { AlertDetail } from './AlertDetail'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const ID = '7c2e51aa-0d94-4b6f-8a10-000000000002'
const onClose = vi.fn()

function serve(alert: AnomalyEvent | Error) {
  http.get.mockImplementation(routeGet([[`/anomalies/${ID}`, () => alert], IMAGE_ROUTE]))
}

function renderDetail(canResolve: boolean) {
  return renderWithProviders(<AlertDetail id={ID} canResolve={canResolve} onClose={onClose} />)
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('AlertDetail: contenido', () => {
  it('tipo, estado y riesgo, cuándo y cuánto duró, y lo que vio la IA con su seguridad', async () => {
    serve(makeAnomaly())
    renderDetail(false)

    expect(await screen.findByRole('heading', { name: 'Intrusión en zona prohibida' })).toBeInTheDocument()
    expect(screen.getByText('Abierta')).toBeInTheDocument()
    expect(screen.getByText('Riesgo alto')).toBeInTheDocument()
    expect(screen.getByText('Sábado 5 de diciembre, 18:10 · duró 42 segundos')).toBeInTheDocument()
    expect(screen.getByText('LO QUE VIO LA IA')).toBeInTheDocument()
    expect(screen.getByText(/Una persona adulta cruzó el cerco norte/)).toBeInTheDocument()
    expect(screen.getByRole('meter', { name: 'Seguridad de la IA' })).toHaveAttribute('aria-valuenow', '86')
    expect(screen.getByText('Cerco norte', { selector: 'dd' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Ampliar la foto' })).toBeInTheDocument()
  })

  it('la duración larga se dice en minutos', async () => {
    serve(makeAnomaly({ durationSeconds: 65 }))
    renderDetail(false)

    expect(await screen.findByText(/duró 1 min 5 s/)).toBeInTheDocument()
  })

  it('mientras la IA analiza: "Analizando" y un aviso que se actualiza solo', async () => {
    serve(makeAnomaly({ aiStatus: 'pending', suspicionLevel: null, aiReasoning: null }))
    renderDetail(false)

    expect(await screen.findByText('Analizando')).toBeInTheDocument()
    expect(screen.getByText(/La IA está revisando la imagen/)).toHaveAttribute('role', 'status')
    expect(screen.queryByRole('meter')).not.toBeInTheDocument()
  })

  it('si la IA falló, "Sin evaluar" y lo explica', async () => {
    serve(makeAnomaly({ aiStatus: 'failed', suspicionLevel: null, aiReasoning: null }))
    renderDetail(false)

    expect(await screen.findByText('Sin evaluar')).toBeInTheDocument()
    expect(screen.getByText('La IA no pudo revisar este evento. Míralo tú con la foto.')).toBeInTheDocument()
  })

  it('si la IA cree que es falsa alarma, lo avisa', async () => {
    serve(makeAnomaly({ aiFalsePositive: true }))
    renderDetail(false)

    expect(await screen.findByRole('note')).toHaveTextContent('La IA cree que podría ser una falsa alarma')
  })

  it('una alerta resuelta muestra quién, cuándo y su nota', async () => {
    serve(
      makeAnomaly({
        status: 'false_alarm',
        resolvedByName: 'Jorge Muñoz',
        resolvedAt: new Date(2026, 11, 5, 18, 22).toISOString(),
        resolutionNote: 'Era el jardinero trabajando en el cerco.',
      }),
    )
    renderDetail(false)

    const resolution = await screen.findByRole('region', { name: 'Resolución' })
    expect(resolution).toHaveTextContent('Falsa alarma · Jorge Muñoz')
    expect(resolution).toHaveTextContent('Sábado 5 de diciembre, 18:22')
    expect(resolution).toHaveTextContent('Era el jardinero trabajando en el cerco.')
  })

  it('quien resolvió ya no existe: "Usuario eliminado"', async () => {
    serve(makeAnomaly({ status: 'reviewed', resolvedByName: null, resolvedAt: new Date(2026, 11, 5, 18, 22).toISOString() }))
    renderDetail(false)

    expect(await screen.findByRole('region', { name: 'Resolución' })).toHaveTextContent('Revisada · Usuario eliminado')
  })

  it('404: no existe, sin Reintentar', async () => {
    serve(axiosError(404, 'La anomalía no existe'))
    renderDetail(true)

    expect(await screen.findByRole('heading', { name: 'No encontramos este registro' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
  })
})

describe('AlertDetail: resolver según el permiso', () => {
  it('sin permiso no hay acciones, ni abierta ni resuelta', async () => {
    serve(makeAnomaly())
    const first = renderDetail(false)
    await screen.findByRole('heading', { name: 'Intrusión en zona prohibida' })
    expect(screen.queryByRole('button', { name: 'Marcar revisada' })).not.toBeInTheDocument()
    first.unmount()

    serve(makeAnomaly({ status: 'reviewed' }))
    renderDetail(false)
    await screen.findByText('Revisada', { selector: 'span' })
    expect(screen.queryByRole('button', { name: 'Volver a abrir' })).not.toBeInTheDocument()
  })

  it('abierta con permiso: Marcar revisada, Falsa alarma y Descartar', async () => {
    serve(makeAnomaly())
    renderDetail(true)

    expect(await screen.findByRole('button', { name: 'Marcar revisada' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Falsa alarma' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Descartar' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Volver a abrir' })).not.toBeInTheDocument()
  })

  it('Marcar revisada: diálogo con nota opcional, aviso de no escribir nombres, y guarda', async () => {
    const user = userEvent.setup()
    serve(makeAnomaly())
    http.patch.mockResolvedValue({ data: makeAnomaly({ status: 'reviewed', resolvedByName: 'Jorge Muñoz', resolvedAt: new Date().toISOString() }) })
    renderDetail(true)

    await user.click(await screen.findByRole('button', { name: 'Marcar revisada' }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Marcar como revisada')).toBeInTheDocument()
    expect(within(dialog).getByText('Queda en el historial con tu nombre.')).toBeInTheDocument()
    expect(within(dialog).getByText('No escribas nombres ni RUT.')).toBeInTheDocument()
    const note = within(dialog).getByRole('textbox', { name: 'Nota (opcional)' })
    expect(note).toHaveAttribute('maxlength', '500')

    await user.type(note, 'Era un vecino')
    expect(within(dialog).getByText('13/500')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Marcar revisada' }))

    await waitFor(() => expect(http.patch).toHaveBeenCalledWith(`/anomalies/${ID}/status`, { status: 'reviewed', note: 'Era un vecino' }))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Anomalía marcada como revisada'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('la nota es opcional: sin escribirla no se envía', async () => {
    const user = userEvent.setup()
    serve(makeAnomaly())
    http.patch.mockResolvedValue({ data: makeAnomaly({ status: 'dismissed' }) })
    renderDetail(true)

    await user.click(await screen.findByRole('button', { name: 'Descartar' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Descartar anomalía')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Descartar' }))

    await waitFor(() => expect(http.patch).toHaveBeenCalledWith(`/anomalies/${ID}/status`, { status: 'dismissed' }))
  })

  it('Falsa alarma tiene su propio diálogo', async () => {
    const user = userEvent.setup()
    serve(makeAnomaly())
    renderDetail(true)

    await user.click(await screen.findByRole('button', { name: 'Falsa alarma' }))

    expect(within(await screen.findByRole('dialog')).getByText('Marcar como falsa alarma')).toBeInTheDocument()
  })

  it('Volver deja todo como estaba sin guardar', async () => {
    const user = userEvent.setup()
    serve(makeAnomaly())
    renderDetail(true)

    await user.click(await screen.findByRole('button', { name: 'Marcar revisada' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Volver' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(http.patch).not.toHaveBeenCalled()
  })

  it('un fallo al guardar avisa y deja el diálogo abierto', async () => {
    const user = userEvent.setup()
    serve(makeAnomaly())
    http.patch.mockRejectedValue(axiosError(403, 'Sin permiso'))
    renderDetail(true)

    await user.click(await screen.findByRole('button', { name: 'Marcar revisada' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Marcar revisada' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Sin permiso'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('resuelta con permiso: "Volver a abrir" la reabre', async () => {
    const user = userEvent.setup()
    serve(makeAnomaly({ status: 'false_alarm', resolvedByName: 'Jorge Muñoz', resolvedAt: new Date().toISOString() }))
    http.patch.mockResolvedValue({ data: makeAnomaly({ status: 'open' }) })
    renderDetail(true)

    await user.click(await screen.findByRole('button', { name: 'Volver a abrir' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Reabrir anomalía')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Marcar revisada' })).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Reabrir' }))

    await waitFor(() => expect(http.patch).toHaveBeenCalledWith(`/anomalies/${ID}/status`, { status: 'open' }))
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith('Anomalía reabierta'))
  })
})
