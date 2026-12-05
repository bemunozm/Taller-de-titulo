import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation } from 'react-router-dom'
import type { PedestrianPassage } from '@/api/PedestrianPassagesAPI'
import { ApiError } from '@/helpers/httpErrors'
import { renderWithProviders } from '@/test/renderWithProviders'
import { PedestrianPassageDetailView } from './PedestrianPassageDetailView'

const passagesApi = vi.hoisted(() => ({
  getPedestrianPassage: vi.fn<(id: string) => Promise<PedestrianPassage>>(),
}))
vi.mock('@/api/PedestrianPassagesAPI', () => passagesApi)

const ID = '11111111-1111-4111-8111-111111111111'
const SNAPSHOT_B64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/'

const PASSAGE: PedestrianPassage = {
  id: ID,
  cameraId: 'cam-uuid',
  cameraName: 'Acceso HD',
  direction: 'entry',
  crossedAt: '2026-12-04T23:40:00.000Z',
  snapshotJpegB64: SNAPSHOT_B64,
}

function LocationProbe() {
  const location = useLocation()
  return <p data-testid="location">{`${location.pathname}${location.search}`}</p>
}

function renderDetail() {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/traceability/people/:id" element={<PedestrianPassageDetailView />} />
        <Route path="/traceability" element={<p>Trazabilidad</p>} />
      </Routes>
      <LocationProbe />
    </>,
    { route: `/traceability/people/${ID}` },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('PedestrianPassageDetailView', () => {
  it('muestra la foto, la dirección, la cámara y la hora', async () => {
    passagesApi.getPedestrianPassage.mockResolvedValue(PASSAGE)
    renderDetail()

    const image = await screen.findByRole('img', { name: /Una persona entró al condominio por Acceso HD/ })
    expect(image).toHaveAttribute('src', `data:image/jpeg;base64,${SNAPSHOT_B64}`)
    expect(screen.getByRole('heading', { level: 1, name: 'Una persona entró al condominio' })).toBeInTheDocument()
    expect(screen.getAllByText('Entró').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Acceso HD').length).toBeGreaterThan(0)
    expect(passagesApi.getPedestrianPassage).toHaveBeenCalledWith(ID)
  })

  it('una salida se rotula como tal', async () => {
    passagesApi.getPedestrianPassage.mockResolvedValue({ ...PASSAGE, direction: 'exit' })
    renderDetail()

    expect(await screen.findByRole('heading', { level: 1, name: 'Una persona salió del condominio' })).toBeInTheDocument()
    expect(screen.getAllByText('Salió').length).toBeGreaterThan(0)
  })

  it('sin foto (eliminada a los 30 días o no tomada) lo explica en vez de dejar un hueco', async () => {
    passagesApi.getPedestrianPassage.mockResolvedValue({ ...PASSAGE, snapshotJpegB64: null })
    renderDetail()

    expect(await screen.findByText('No hay foto disponible')).toBeInTheDocument()
    expect(screen.getByText(/La foto se elimina a los 30 días/)).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  it('una foto que no es base64 válido tampoco rompe la vista', async () => {
    passagesApi.getPedestrianPassage.mockResolvedValue({ ...PASSAGE, snapshotJpegB64: 'esto no es base64 !!' })
    renderDetail()

    expect(await screen.findByText('No hay foto disponible')).toBeInTheDocument()
  })

  it('sin nombre de cámara usa su identificador', async () => {
    passagesApi.getPedestrianPassage.mockResolvedValue({ ...PASSAGE, cameraName: null })
    renderDetail()

    expect((await screen.findAllByText('cam-uuid')).length).toBeGreaterThan(0)
  })

  it('404: avisa que no existe, sin botón de reintentar, y vuelve a la pestaña Personas', async () => {
    passagesApi.getPedestrianPassage.mockRejectedValue(
      new ApiError('El registro no existe o no pertenece a tu condominio', 404),
    )
    const user = userEvent.setup()
    renderDetail()

    expect(await screen.findByRole('alert')).toHaveTextContent('Registro no encontrado')
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Volver a Trazabilidad/ }))
    expect(screen.getByTestId('location')).toHaveTextContent('/traceability?tab=people')
  })

  it('403: dice que no hay acceso', async () => {
    passagesApi.getPedestrianPassage.mockRejectedValue(new ApiError('No tienes permiso para ver el registro', 403))
    renderDetail()

    expect(await screen.findByRole('alert')).toHaveTextContent('Sin acceso a este registro')
  })

  it('error de red: permite reintentar', async () => {
    passagesApi.getPedestrianPassage.mockRejectedValueOnce(new ApiError('Sin conexión', null))
    passagesApi.getPedestrianPassage.mockResolvedValueOnce(PASSAGE)
    const user = userEvent.setup()
    renderDetail()

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo cargar el registro')
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Una persona entró al condominio' })).toBeInTheDocument()
  })
})
