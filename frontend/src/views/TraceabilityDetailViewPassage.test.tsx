import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import type { AccessAttempt, AttemptPassage } from '@/api/DetectionsAPI'
import { imageBlob } from '@/test/imageBlob'
import { renderWithProviders } from '@/test/renderWithProviders'
import TraceabilityDetailView from './TraceabilityDetailView'

const detectionsApi = vi.hoisted(() => ({ listAccessAttempts: vi.fn<() => Promise<AccessAttempt[]>>() }))
vi.mock('@/api/DetectionsAPI', () => detectionsApi)
const cameraApi = vi.hoisted(() => ({ listCameras: vi.fn() }))
vi.mock('@/api/CameraAPI', () => cameraApi)
vi.mock('@/api/PendingDetectionsAPI', () => ({
  respondToPendingDetection: vi.fn(),
  isPendingAlreadyRespondedError: () => false,
}))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

const mediaApi = vi.hoisted(() => ({ fetchImageBlob: vi.fn<(path: string) => Promise<Blob>>() }))
vi.mock('@/api/MediaAPI', () => mediaApi)

const PASSAGE: AttemptPassage = {
  id: 'pas-1',
  direction: 'exit',
  directionSource: 'line',
  firstSeenAt: '2026-10-21T12:00:00.000Z',
  lastSeenAt: '2026-10-21T12:00:07.000Z',
  sightingCount: 2,
  sightings: [
    {
      detectionId: 'det-2',
      cameraId: 'cam-b',
      at: '2026-10-21T12:00:07.000Z',
      direction: 'unknown',
      directionSource: 'none',
      hasCrop: true,
      hasFrame: false,
    },
    {
      detectionId: 'det-1',
      cameraId: 'cam-a',
      at: '2026-10-21T12:00:00.000Z',
      direction: 'exit',
      directionSource: 'line',
      hasCrop: false,
      hasFrame: true,
    },
  ],
}

function makeAttempt(passage: AttemptPassage | null | undefined, method = 'Patente - Registro'): AccessAttempt {
  return {
    id: 'att-1',
    decision: 'Registrado',
    method,
    createdAt: '2026-10-21T12:00:00.000Z',
    detection: { id: 'det-1', cameraId: 'cam-a', plate: 'ZZZZ99', createdAt: '2026-10-21T12:00:00.000Z' },
    ...(passage === undefined ? {} : { passage }),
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

beforeEach(() => {
  vi.clearAllMocks()
  mediaApi.fetchImageBlob.mockResolvedValue(imageBlob())
  cameraApi.listCameras.mockResolvedValue([
    { id: 'cam-a', name: 'Portón HD' },
    { id: 'cam-b', name: 'Estacionamiento 03' },
  ])
})

describe('TraceabilityDetailView: pasada', () => {
  it('muestra la dirección de la pasada y su fuente en lenguaje humano', async () => {
    renderDetail(makeAttempt(PASSAGE))

    const direction = await screen.findByText('Dirección')
    const details = direction.nextElementSibling as HTMLElement
    expect(details).toHaveTextContent('Salida')
    expect(details).toHaveTextContent('cruce de línea')
  })

  it.each([
    ['camera', 'cámara de entrada/salida'],
    ['motion', 'movimiento'],
    ['width', 'tamaño de la patente'],
  ] as const)('fuente %s se muestra como "%s"', async (source, label) => {
    renderDetail(makeAttempt({ ...PASSAGE, directionSource: source }))

    const details = (await screen.findByText('Dirección')).nextElementSibling as HTMLElement
    expect(details).toHaveTextContent(label)
  })

  it('lista cada cámara que vio el paso con su nombre, hora, dirección e imagen', async () => {
    renderDetail(makeAttempt(PASSAGE))

    const section = await screen.findByRole('region', { name: 'Cámaras que vieron este paso' })
    const items = within(section).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    // Orden cronológico: primero Portón HD (12:00:00), luego Estacionamiento 03.
    expect(items[0]).toHaveTextContent('Portón HD')
    expect(items[0]).toHaveTextContent('Salida')
    expect(items[0]).toHaveTextContent('cruce de línea')
    expect(await within(items[0]!).findByAltText('Cuadro completo capturado por la cámara')).toHaveAttribute(
      'src',
      expect.stringMatching(/^blob:/),
    )
    expect(items[1]).toHaveTextContent('Estacionamiento 03')
    expect(await within(items[1]!).findByAltText('Recorte de la patente')).toHaveAttribute(
      'src',
      expect.stringMatching(/^blob:/),
    )
    // Cada avistamiento pide solo la imagen que su flag declara, por el id de SU detección.
    expect(mediaApi.fetchImageBlob.mock.calls.map(([path]) => path).sort()).toEqual([
      '/detections/plates/det-1/frame',
      '/detections/plates/det-2/crop',
    ])
  })

  it('un avistamiento sin imágenes muestra el mensaje vacío y no pide nada', async () => {
    const passage: AttemptPassage = {
      ...PASSAGE,
      sightings: [{ ...PASSAGE.sightings[0]!, hasCrop: false, hasFrame: false }],
    }
    renderDetail(makeAttempt(passage))

    const section = await screen.findByRole('region', { name: 'Cámaras que vieron este paso' })
    expect(within(section).getByText('Sin imagen de esta cámara')).toBeInTheDocument()
    expect(mediaApi.fetchImageBlob).not.toHaveBeenCalled()
  })

  it('si la cámara no está en la lista muestra su id', async () => {
    cameraApi.listCameras.mockResolvedValue([])
    renderDetail(makeAttempt(PASSAGE))

    const section = await screen.findByRole('region', { name: 'Cámaras que vieron este paso' })
    expect(within(section).getByText('cam-b')).toBeInTheDocument()
  })

  it('pasada con dirección sin determinar no repite "sin determinar"', async () => {
    renderDetail(makeAttempt({ ...PASSAGE, direction: 'unknown', directionSource: 'none' }))

    const details = (await screen.findByText('Dirección')).nextElementSibling as HTMLElement
    expect(details.textContent).toBe('Sin determinar')
  })

  it.each([
    ['sin la clave passage (datos antiguos)', undefined],
    ['passage null', null],
  ])('%s: sin sección de cámaras y la dirección sale del método', async (_name, passage) => {
    renderDetail(makeAttempt(passage, 'Patente - Entrada'))

    const details = (await screen.findByText('Dirección')).nextElementSibling as HTMLElement
    expect(details).toHaveTextContent('Entrada')
    expect(screen.queryByRole('region', { name: 'Cámaras que vieron este paso' })).not.toBeInTheDocument()
  })
})
