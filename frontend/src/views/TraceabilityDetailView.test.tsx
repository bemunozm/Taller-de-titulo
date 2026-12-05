import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import type { AccessAttempt } from '@/api/DetectionsAPI'
import { ApiError } from '@/helpers/httpErrors'
import { imageBlob } from '@/test/imageBlob'
import { renderWithProviders } from '@/test/renderWithProviders'
import TraceabilityDetailView from './TraceabilityDetailView'

const detectionsApi = vi.hoisted(() => ({ listAccessAttempts: vi.fn<() => Promise<AccessAttempt[]>>() }))
vi.mock('@/api/DetectionsAPI', () => detectionsApi)
vi.mock('@/api/CameraAPI', () => ({ listCameras: async () => [] }))
vi.mock('@/api/PendingDetectionsAPI', () => ({
  respondToPendingDetection: vi.fn(),
  isPendingAlreadyRespondedError: () => false,
}))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

const mediaApi = vi.hoisted(() => ({ fetchImageBlob: vi.fn<(path: string) => Promise<Blob>>() }))
vi.mock('@/api/MediaAPI', () => mediaApi)

const downloadHelper = vi.hoisted(() => ({ saveBlobAsFile: vi.fn() }))
vi.mock('@/helpers/download', () => downloadHelper)

const FRAME_ALT = 'Cuadro completo capturado por la cámara'
const CROP_ALT = 'Recorte de la patente'

function makeAttempt(detection: { hasCrop?: boolean; hasFrame?: boolean; meta?: Record<string, unknown> }): AccessAttempt {
  return {
    id: 'att-1',
    decision: 'Registrado',
    method: 'Patente - Entrada',
    createdAt: '2026-10-20T12:00:00.000Z',
    detection: { id: 'det-1', cameraId: 'cam-1', plate: 'ZZZZ99', createdAt: '2026-10-20T12:00:00.000Z', ...detection },
  }
}

function renderDetail(attempt: AccessAttempt) {
  detectionsApi.listAccessAttempts.mockResolvedValue([attempt])
  return renderWithProviders(
    <Routes>
      <Route path="/t/:id" element={<TraceabilityDetailView />} />
    </Routes>,
    { route: '/t/att-1' },
  )
}

function requestedPaths(): string[] {
  return mediaApi.fetchImageBlob.mock.calls.map(([path]) => path)
}

beforeEach(() => {
  vi.clearAllMocks()
  mediaApi.fetchImageBlob.mockResolvedValue(imageBlob())
})

describe('TraceabilityDetailView: imagen capturada', () => {
  it('solo recorte: pide únicamente /crop y muestra el recorte', async () => {
    renderDetail(makeAttempt({ hasCrop: true }))

    const crop = await screen.findByAltText(CROP_ALT)
    expect(crop).toHaveAttribute('src', expect.stringMatching(/^blob:/))
    expect(screen.queryByAltText(FRAME_ALT)).not.toBeInTheDocument()
    expect(requestedPaths()).toEqual(['/detections/plates/det-1/crop'])
    expect(screen.getByText('Disponible')).toBeInTheDocument()
  })

  it('solo cuadro completo: pide únicamente /frame, ampliable y descargable', async () => {
    const user = userEvent.setup()
    renderDetail(makeAttempt({ hasFrame: true }))

    const frame = await screen.findByAltText(FRAME_ALT)
    expect(frame).toHaveAttribute('src', expect.stringMatching(/^blob:/))
    expect(screen.queryByAltText(CROP_ALT)).not.toBeInTheDocument()
    expect(requestedPaths()).toEqual(['/detections/plates/det-1/frame'])

    await user.click(screen.getByRole('button', { name: `Ampliar imagen: ${FRAME_ALT}` }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: /Descargar/ }))

    expect(downloadHelper.saveBlobAsFile).toHaveBeenCalledTimes(1)
    expect(downloadHelper.saveBlobAsFile.mock.calls[0]?.[1]).toBe('patente-det-1-cuadro.jpg')
    // Ampliar y descargar reutilizan los bytes ya cargados: no hay una segunda petición.
    expect(mediaApi.fetchImageBlob).toHaveBeenCalledTimes(1)
  })

  it('ambas: muestra cuadro completo y recorte', async () => {
    renderDetail(makeAttempt({ hasFrame: true, hasCrop: true }))

    expect(await screen.findByAltText(FRAME_ALT)).toBeInTheDocument()
    expect(await screen.findByAltText(CROP_ALT)).toBeInTheDocument()
    expect(screen.getByText('Recorte de la patente')).toBeInTheDocument()
    expect(requestedPaths().sort()).toEqual(['/detections/plates/det-1/crop', '/detections/plates/det-1/frame'])
  })

  it('sin flags: "No disponible", sin imágenes y sin ninguna petición', async () => {
    renderDetail(makeAttempt({}))

    expect(await screen.findByText('No hay imagen disponible')).toBeInTheDocument()
    expect(screen.getByText('No disponible')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(mediaApi.fetchImageBlob).not.toHaveBeenCalled()
  })

  it('un backend sin actualizar (ruta y base64 antiguos, sin flags) no muestra ni pide nada', async () => {
    renderDetail(
      makeAttempt({
        ...({ full_frame_path: 'https://cdn.example.cl/frames/001.jpg' } as object),
        meta: { snapshot_jpeg_b64: '/9j/4AAQSkZJRgABAQAAAQABAAD/' },
      }),
    )

    expect(await screen.findByText('No hay imagen disponible')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(mediaApi.fetchImageBlob).not.toHaveBeenCalled()
  })

  it('si el cuadro ya no existe (404) lo explica sin romper el detalle', async () => {
    mediaApi.fetchImageBlob.mockRejectedValue(new ApiError('La imagen ya no está disponible', 404))
    renderDetail(makeAttempt({ hasFrame: true }))

    expect(await screen.findByText('La imagen ya no está disponible.')).toBeInTheDocument()
    await waitFor(() => expect(screen.getAllByText(/ZZZZ99/).length).toBeGreaterThan(0))
  })
})
