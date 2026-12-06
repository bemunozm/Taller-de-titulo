import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { imageBlob } from '@/test/imageBlob'
import { renderWithProviders } from '@/test/renderWithProviders'
import { axiosError } from '@/test/traceFixtures'
import { EvidenceStage } from './EvidenceStage'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

const RECENT = new Date().toISOString()
const OLD = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString()

function renderStage(props: Partial<Parameters<typeof EvidenceStage>[0]> = {}) {
  return renderWithProviders(
    <EvidenceStage
      path="/detections/plates/d1/frame"
      cameraName="Portón principal"
      alt="Foto del vehículo con la patente KJTR42"
      recordedAt={RECENT}
      downloadName="vehiculo-a41f09c2"
      {...props}
    />,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  http.get.mockResolvedValue({ data: imageBlob() })
})

describe('EvidenceStage: los seis estados', () => {
  it('cargando: una silueta con aviso accesible, sin texto en pantalla', async () => {
    http.get.mockReturnValue(new Promise(() => undefined))
    renderStage()

    const status = await screen.findByRole('status')
    expect(status).toHaveAttribute('aria-busy', 'true')
    expect(status).toHaveTextContent('Cargando la foto')
    expect(status).toHaveAttribute('data-state', 'loading')
  })

  it('disponible: la foto con el chip de la cámara y el botón de ampliar', async () => {
    renderStage()

    expect(await screen.findByRole('img', { name: 'Foto del vehículo con la patente KJTR42' })).toBeInTheDocument()
    expect(screen.getByText('Portón principal')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ampliar la foto' })).toBeInTheDocument()
  })

  it('disponible con recorte: el recorte de la patente va como inserto', async () => {
    renderStage({ cropPath: '/detections/plates/d1/crop', cropLabel: 'KJTR42' })

    expect(await screen.findByRole('img', { name: 'Recorte de la patente KJTR42' })).toBeInTheDocument()
    expect(screen.getByText('RECORTE')).toBeInTheDocument()
    expect(http.get).toHaveBeenCalledWith('/detections/plates/d1/crop', expect.anything())
  })

  it('nunca hubo foto: no pide nada y lo explica', () => {
    renderStage({ path: null })

    expect(screen.getByText(/Este registro no tiene foto/)).toBeInTheDocument()
    expect(screen.getByText(/La cámara no alcanzó a guardar la imagen/)).toBeInTheDocument()
    expect(http.get).not.toHaveBeenCalled()
  })

  it('borrada por la retención: un registro de más de 30 días sin foto', () => {
    renderStage({ path: null, recordedAt: OLD })

    expect(screen.getByText(/La foto se borró a los 30 días/)).toBeInTheDocument()
    expect(screen.getByText(/El registro se conserva hasta los 90/)).toBeInTheDocument()
    expect(http.get).not.toHaveBeenCalled()
  })

  it('un 404 de la foto también cuenta como borrada', async () => {
    http.get.mockRejectedValue(axiosError(404, 'Imagen no encontrada'))
    renderStage()

    expect(await screen.findByText(/La foto ya no está disponible/)).toBeInTheDocument()
  })

  it('error: avisa y "Reintentar" repite solo la petición de la imagen', async () => {
    const user = userEvent.setup()
    http.get.mockRejectedValueOnce(axiosError(500, 'Error interno')).mockResolvedValue({ data: imageBlob() })
    renderStage()

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar la foto.')
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('img', { name: /Foto del vehículo/ })).toBeInTheDocument()
    expect(http.get).toHaveBeenCalledTimes(2)
  })

  it('en grande: ampliar abre el visor con descarga y se cierra', async () => {
    const user = userEvent.setup()
    renderStage()

    await user.click(await screen.findByRole('button', { name: 'Ampliar la foto' }))

    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Foto del vehículo con la patente KJTR42')
    expect(screen.getByRole('button', { name: 'Descargar' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})
