import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { EntranceCamerasSection } from './EntranceCamerasSection'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const ACCESS = 'c0000000-0000-4000-8000-000000000001'
const EXTERIOR = 'c0000000-0000-4000-8000-000000000002'
const SUR = 'c0000000-0000-4000-8000-000000000003'
const KIOSK = 'h0000000-0000-4000-8000-000000000001'

function overview(cameraIds: string[] = [EXTERIOR]) {
  return {
    kiosks: [{ id: KIOSK, type: 'virtual-kiosk', location: 'Acceso virtual (QR impreso)', active: true, cameraIds }],
    cameras: [
      { id: ACCESS, name: 'Acceso' },
      { id: EXTERIOR, name: 'Exterior' },
      { id: SUR, name: 'Exterior Sur' },
    ],
  }
}

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <EntranceCamerasSection />
    </QueryClientProvider>,
  )
}

function orderedNames(): string[] {
  const list = screen.getByRole('list', { name: /en orden/ })
  return within(list)
    .getAllByRole('listitem')
    .map((item) => item.querySelector('.truncate')?.textContent ?? '')
}

beforeEach(() => {
  apiMock.get.mockResolvedValue({ data: overview() })
  apiMock.put.mockImplementation((_url: string, body: { cameraIds: string[] }) =>
    Promise.resolve({ data: { ...overview().kiosks[0], cameraIds: body.cameraIds } }),
  )
})

describe('EntranceCamerasSection', () => {
  it('muestra las cámaras elegidas del kiosco en orden', async () => {
    renderSection()
    expect(await screen.findByText('QR impreso del acceso')).toBeInTheDocument()
    expect(orderedNames()).toEqual(['Exterior'])
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled()
  })

  it('agregar, ordenar y quitar; guarda la lista en ese orden', async () => {
    renderSection()
    const select = await screen.findByLabelText('Agregar cámara')
    fireEvent.change(select, { target: { value: ACCESS } })
    fireEvent.change(select, { target: { value: SUR } })
    expect(orderedNames()).toEqual(['Exterior', 'Acceso', 'Exterior Sur'])

    fireEvent.click(screen.getByRole('button', { name: 'Subir Acceso' }))
    expect(orderedNames()).toEqual(['Acceso', 'Exterior', 'Exterior Sur'])
    fireEvent.click(screen.getByRole('button', { name: 'Quitar Exterior Sur' }))
    fireEvent.change(select, { target: { value: SUR } })
    expect(orderedNames()).toEqual(['Acceso', 'Exterior', 'Exterior Sur'])

    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() =>
      expect(apiMock.put).toHaveBeenCalledWith(`/concierge/entrance-cameras/${KIOSK}`, { cameraIds: [ACCESS, EXTERIOR, SUR] }),
    )
  })

  it('advierte que cualquier residente que conteste una llamada de ese kiosco verá las cámaras', async () => {
    renderSection()
    expect(await screen.findByText(/Cualquier residente que conteste una llamada de ese kiosco podrá ver estas cámaras/)).toBeVisible()
  })

  it('las ya elegidas no se ofrecen otra vez', async () => {
    renderSection()
    const select = await screen.findByLabelText('Agregar cámara')
    const options = within(select).getAllByRole('option').map((option) => option.textContent)
    expect(options).toEqual(['Agregar cámara…', 'Acceso', 'Exterior Sur'])
  })

  it('sin cámaras avisa que la llamada será solo de audio', async () => {
    apiMock.get.mockResolvedValue({ data: overview([]) })
    renderSection()
    expect(await screen.findByText(/solo de audio/)).toBeInTheDocument()
  })

  it('sin kioscos lo explica', async () => {
    apiMock.get.mockResolvedValue({ data: { kiosks: [], cameras: [] } })
    renderSection()
    expect(await screen.findByText(/Aún no hay un kiosco/)).toBeInTheDocument()
  })

  it('Descartar vuelve a lo guardado', async () => {
    renderSection()
    const select = await screen.findByLabelText('Agregar cámara')
    fireEvent.change(select, { target: { value: ACCESS } })
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }))
    expect(orderedNames()).toEqual(['Exterior'])
  })
})
