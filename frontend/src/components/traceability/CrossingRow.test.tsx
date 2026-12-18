import { screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { imageBlob } from '@/test/imageBlob'
import { renderWithProviders } from '@/test/renderWithProviders'
import { makeCrossing } from '@/test/traceFixtures'
import { CrossingDetail } from './CrossingDetail'
import { CrossingRow } from './TraceRows'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

beforeEach(() => {
  vi.clearAllMocks()
  http.get.mockResolvedValue({ data: imageBlob() })
})

describe('CrossingRow', () => {
  it('es un enlace con hora, título, cámara, sentido y la etiqueta "Sin patente", sin patente dibujada', () => {
    const crossing = makeCrossing()
    renderWithProviders(<CrossingRow crossing={crossing} rowId="crossing-1" href="/traceability?item=crossing-1" selected={false} />)

    const link = screen.getByRole('link')
    expect(link).toHaveAttribute('href', '/traceability?item=crossing-1')
    expect(link).toHaveAttribute('data-row-id', 'crossing-1')
    expect(link).toHaveTextContent('18:10')
    expect(link).toHaveTextContent('Vehículo sin patente leída')
    expect(link).toHaveTextContent('Portón HD · Entró sin que se leyera la patente')
    expect(link).toHaveTextContent('Entrada')
    expect(link).toHaveTextContent('Sin patente')
    expect(screen.queryByRole('img', { name: /Patente/ })).not.toBeInTheDocument()
  })

  it('pide el recorte del vehículo como miniatura', async () => {
    renderWithProviders(<CrossingRow crossing={makeCrossing({ id: 'k1', hasSnapshot: true })} rowId="crossing-k1" href="/x" selected={false} />)
    await vi.waitFor(() => expect(http.get).toHaveBeenCalledWith('/detections/vehicle-crossings/k1/snapshot', expect.anything()))
  })

  it('sin recorte usa el cuadro completo como miniatura', async () => {
    renderWithProviders(<CrossingRow crossing={makeCrossing({ id: 'k2', hasSnapshot: false, hasFrame: true })} rowId="crossing-k2" href="/x" selected={false} />)
    await vi.waitFor(() => expect(http.get).toHaveBeenCalledWith('/detections/vehicle-crossings/k2/frame', expect.anything()))
  })

  it('sin ninguna foto no pide nada y la fila sigue entera', () => {
    renderWithProviders(<CrossingRow crossing={makeCrossing({ hasSnapshot: false, hasFrame: false })} rowId="crossing-1" href="/x" selected />)
    expect(http.get).not.toHaveBeenCalled()
    expect(screen.getByRole('link')).toHaveAttribute('aria-current', 'true')
  })

  it('un cruce de salida dice que salió', () => {
    renderWithProviders(<CrossingRow crossing={makeCrossing({ direction: 'exit', cameraName: null })} rowId="crossing-1" href="/x" selected={false} />)
    expect(screen.getByRole('link')).toHaveTextContent('Cámara sin identificar · Salió sin que se leyera la patente')
    expect(screen.getByRole('link')).toHaveTextContent('Salida')
  })
})

describe('CrossingDetail', () => {
  it('muestra cámara, fecha, sentido, cuánto estuvo a la vista y la nota de retención', () => {
    renderWithProviders(<CrossingDetail crossing={makeCrossing()} onClose={vi.fn()} />)

    expect(screen.getByRole('heading', { name: 'Vehículo sin patente leída' })).toBeInTheDocument()
    const detail = screen.getByRole('complementary', { name: 'Detalle de un vehículo sin patente leída' })
    expect(detail).toHaveTextContent('Portón HD')
    expect(detail).toHaveTextContent('Entró')
    expect(detail).toHaveTextContent('3,0 s')
    expect(screen.getByRole('note')).toHaveTextContent('no logró leer su patente')
  })

  it('un cruce que no está en la lista dice que no lo encuentra y permite volver', () => {
    const onClose = vi.fn()
    renderWithProviders(<CrossingDetail crossing={null} onClose={onClose} />)
    expect(screen.getByText('No encontramos este registro')).toBeInTheDocument()
    screen.getByRole('button', { name: 'Volver a la lista' }).click()
    expect(onClose).toHaveBeenCalled()
  })
})
