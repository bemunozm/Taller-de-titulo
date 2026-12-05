import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation } from 'react-router-dom'
import type { AnomalyEvent } from '@/api/DetectionsAPI'
import { ApiError } from '@/helpers/httpErrors'
import { imageBlob } from '@/test/imageBlob'
import { renderWithProviders } from '@/test/renderWithProviders'
import AnomalyDetailView from './AnomalyDetailView'

const detectionsApi = vi.hoisted(() => ({
  getAnomaly: vi.fn<(id: string) => Promise<AnomalyEvent>>(),
  updateAnomalyStatus: vi.fn<(id: string, status: string, note?: string) => Promise<AnomalyEvent>>(),
}))
vi.mock('@/api/DetectionsAPI', () => detectionsApi)

const permissionsState = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    userPermissions: permissionsState.permissions,
    hasPermission: (permission: string) => permissionsState.permissions.includes(permission),
  }),
}))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const cameraApi = vi.hoisted(() => ({ listCameras: vi.fn() }))
vi.mock('@/api/CameraAPI', () => cameraApi)

const downloadHelper = vi.hoisted(() => ({ saveBlobAsFile: vi.fn() }))
vi.mock('@/helpers/download', () => downloadHelper)

const mediaApi = vi.hoisted(() => ({ fetchImageBlob: vi.fn<(path: string) => Promise<Blob>>() }))
vi.mock('@/api/MediaAPI', () => mediaApi)

const ID = '11111111-1111-4111-8111-111111111111'

const FULL: AnomalyEvent = {
  id: ID,
  cameraId: 'cam-uuid-1',
  anomalyType: 'intrusion',
  confidence: 0.92,
  hasSnapshot: true,
  durationSeconds: 65,
  trackId: 7,
  suspicionLevel: 'HIGH',
  aiReasoning: 'Persona trepando el cerco perimetral',
  timestamp: '2026-10-08T12:00:00.000Z',
  status: 'open',
}

function LocationProbe() {
  const location = useLocation()
  return <span data-testid="location">{location.pathname + location.search}</span>
}

function renderDetail(path = `/traceability/anomalies/${ID}`) {
  return renderWithProviders(
    <>
      <Routes>
        <Route path="/traceability/anomalies/:id" element={<AnomalyDetailView />} />
        <Route path="*" element={<p>Otra pantalla</p>} />
      </Routes>
      <LocationProbe />
    </>,
    { route: path },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  permissionsState.permissions = []
  cameraApi.listCameras.mockResolvedValue([{ id: 'cam-uuid-1', name: 'Portón principal' }])
  mediaApi.fetchImageBlob.mockResolvedValue(imageBlob())
})

describe('AnomalyDetailView', () => {
  it('con datos completos muestra evidencia, cámara, tipo, riesgo, análisis y datos técnicos', async () => {
    detectionsApi.getAnomaly.mockResolvedValue(FULL)
    renderDetail()

    expect(await screen.findByRole('heading', { level: 1, name: 'Intrusión en zona prohibida' })).toBeInTheDocument()
    expect(detectionsApi.getAnomaly).toHaveBeenCalledWith(ID)

    // La foto se pide a su endpoint (no viene en el JSON) y se muestra desde un object URL.
    const image = await screen.findByRole('img')
    expect(image).toHaveAttribute('src', expect.stringMatching(/^blob:/))
    expect(mediaApi.fetchImageBlob).toHaveBeenCalledTimes(1)
    expect(mediaApi.fetchImageBlob.mock.calls[0]?.[0]).toBe(`/anomalies/${ID}/snapshot`)
    await waitFor(() =>
      expect(screen.getByRole('img')).toHaveAccessibleName('Captura de la anomalía en Portón principal'),
    )

    expect(screen.getByText('Riesgo Alta')).toBeInTheDocument()
    expect(screen.getByText('Persona trepando el cerco perimetral')).toBeInTheDocument()
    expect(screen.getByText('92%')).toBeInTheDocument()
    expect(screen.getByText('1 min 5 s')).toBeInTheDocument()
    expect(screen.getByText(ID)).toBeInTheDocument()
    expect(screen.getByText('7')).toBeInTheDocument()
  })

  it('sin imagen ni evaluación: lo dice y no rompe', async () => {
    detectionsApi.getAnomaly.mockResolvedValue({
      ...FULL,
      hasSnapshot: false,
      suspicionLevel: null,
      aiReasoning: null,
      durationSeconds: null,
      trackId: null,
    })
    renderDetail()

    expect(await screen.findByText(/No hay imagen disponible/)).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    // El flag dice que no hay foto: no se pide.
    expect(mediaApi.fetchImageBlob).not.toHaveBeenCalled()
    expect(screen.getByText('Sin evaluación disponible')).toBeInTheDocument()
    expect(screen.getAllByText('Sin evaluar').length).toBeGreaterThan(0)
  })

  it('si el listado de cámaras falla, muestra el identificador de la cámara', async () => {
    cameraApi.listCameras.mockRejectedValue(new Error('403'))
    detectionsApi.getAnomaly.mockResolvedValue(FULL)
    renderDetail()

    await screen.findByRole('heading', { level: 1 })
    await waitFor(() => expect(screen.getAllByText('cam-uuid-1').length).toBeGreaterThan(0))
  })

  it('mientras carga muestra un estado de carga accesible', () => {
    detectionsApi.getAnomaly.mockReturnValue(new Promise(() => undefined))
    renderDetail()

    expect(screen.getByRole('status', { name: 'Cargando anomalía' })).toBeInTheDocument()
  })

  it('404: estado de error claro, sin reintentar, y vuelve a la pestaña de anomalías', async () => {
    detectionsApi.getAnomaly.mockRejectedValue(new ApiError('La anomalía no existe o no pertenece a tu condominio', 404))
    const user = userEvent.setup()
    renderDetail()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Anomalía no encontrada')
    expect(alert).toHaveTextContent('La anomalía no existe o no pertenece a tu condominio')
    expect(screen.queryByRole('button', { name: /Reintentar/ })).not.toBeInTheDocument()
    expect(detectionsApi.getAnomaly).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: /Volver a Trazabilidad/ }))
    expect(screen.getByTestId('location')).toHaveTextContent('/traceability?tab=anomalies')
  })

  it('403: indica falta de permiso', async () => {
    detectionsApi.getAnomaly.mockRejectedValue(new ApiError('No tienes permiso para ver la anomalía', 403))
    renderDetail()

    expect(await screen.findByRole('alert')).toHaveTextContent('Sin acceso a esta anomalía')
  })

  it('error de red: permite reintentar', async () => {
    detectionsApi.getAnomaly.mockRejectedValueOnce(new ApiError('No se pudo cargar la anomalía', null))
    detectionsApi.getAnomaly.mockResolvedValueOnce(FULL)
    const user = userEvent.setup()
    renderDetail()

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo cargar la anomalía')
    await user.click(screen.getByRole('button', { name: /Reintentar/ }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Intrusión en zona prohibida' })).toBeInTheDocument()
  })

  it('si la foto no se puede cargar, lo dice y permite reintentar sin romper el detalle', async () => {
    mediaApi.fetchImageBlob.mockRejectedValueOnce(new ApiError('No se pudo cargar la imagen', 500))
    detectionsApi.getAnomaly.mockResolvedValue(FULL)
    const user = userEvent.setup()
    renderDetail()

    expect(await screen.findByText('No se pudo cargar la imagen.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Intrusión en zona prohibida' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByRole('img')).toHaveAttribute('src', expect.stringMatching(/^blob:/))
  })

  it('"Descargar JSON" guarda los metadatos (la foto no viaja en el JSON)', async () => {
    detectionsApi.getAnomaly.mockResolvedValue(FULL)
    const user = userEvent.setup()
    renderDetail()

    await user.click(await screen.findByRole('button', { name: /Descargar JSON/ }))

    expect(downloadHelper.saveBlobAsFile).toHaveBeenCalledTimes(1)
    const [blob, filename] = downloadHelper.saveBlobAsFile.mock.calls[0] as [Blob, string]
    expect(filename).toBe(`anomaly-${ID}-meta.json`)
    const text = await blob.text()
    expect(text).toContain(ID)
    expect(text).not.toContain('base64')
  })
})
