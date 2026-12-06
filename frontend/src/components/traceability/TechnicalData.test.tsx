import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TechnicalDataModel } from '@/helpers/technicalData'
import { TechnicalData } from './TechnicalData'

const download = vi.hoisted(() => ({ saveBlobAsFile: vi.fn() }))
vi.mock('@/helpers/download', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/helpers/download')>()),
  saveBlobAsFile: download.saveBlobAsFile,
}))

const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const MODEL: TechnicalDataModel = {
  rows: [
    { label: 'Registro', value: 'a41f09c2-7be3-4d1a', mono: true, copy: true },
    { label: 'Lectura sin corregir', value: 'KJTR42', mono: true, copy: true },
    { label: 'Seguridad de la detección', value: '97 %' },
  ],
  json: '{\n  "id": "a41f09c2"\n}',
  filename: 'vehiculo-a41f09c2',
}

beforeEach(() => {
  vi.clearAllMocks()
})

/** user-event instala su propio portapapeles al crearse: el espía va después. */
function setup() {
  const user = userEvent.setup()
  const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
  return { user, writeText }
}

describe('TechnicalData', () => {
  it('plegado por defecto: una línea con "Datos técnicos" y "Descargar"', () => {
    render(<TechnicalData model={MODEL} />)

    expect(screen.getByRole('button', { name: 'Datos técnicos' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: 'Descargar' })).toBeInTheDocument()
    expect(screen.queryByText('Seguridad de la detección')).not.toBeInTheDocument()
  })

  it('abierto: cada dato con su nombre y unidad; el registro completo queda detrás de un botón', async () => {
    const user = userEvent.setup()
    render(<TechnicalData model={MODEL} />)

    await user.click(screen.getByRole('button', { name: 'Datos técnicos' }))

    expect(screen.getByRole('button', { name: 'Datos técnicos' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Seguridad de la detección')).toBeInTheDocument()
    expect(screen.getByText('97 %')).toBeInTheDocument()
    expect(screen.queryByText(/"id": "a41f09c2"/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Ver el registro completo' }))
    expect(screen.getByLabelText('Registro completo')).toHaveTextContent('"id": "a41f09c2"')
  })

  it('cada botón de copiar dice qué copia y confirma al copiar', async () => {
    const { user, writeText } = setup()
    render(<TechnicalData model={MODEL} />)
    await user.click(screen.getByRole('button', { name: 'Datos técnicos' }))

    const copyRecordId = screen.getByRole('button', { name: 'Copiar registro' })
    expect(screen.getByRole('button', { name: 'Copiar lectura sin corregir' })).toBeInTheDocument()

    await user.click(copyRecordId)

    expect(writeText).toHaveBeenCalledWith('a41f09c2-7be3-4d1a')
    expect(await screen.findByRole('status')).toHaveTextContent('Copiado al portapapeles')
  })

  it('copia el registro completo en JSON', async () => {
    const { user, writeText } = setup()
    render(<TechnicalData model={MODEL} />)
    await user.click(screen.getByRole('button', { name: 'Datos técnicos' }))
    await user.click(screen.getByRole('button', { name: 'Ver el registro completo' }))

    await user.click(screen.getByRole('button', { name: 'Copiar el registro completo' }))

    expect(writeText).toHaveBeenCalledWith(MODEL.json)
    expect(within(screen.getByRole('button', { name: 'Copiar el registro completo' })).getByText('Copiado')).toBeInTheDocument()
  })

  it('si el navegador impide copiar, avisa', async () => {
    const { user, writeText } = setup()
    writeText.mockRejectedValue(new Error('denegado'))
    render(<TechnicalData model={MODEL} />)
    await user.click(screen.getByRole('button', { name: 'Datos técnicos' }))

    await user.click(screen.getByRole('button', { name: 'Copiar registro' }))

    expect(toastMock.error).toHaveBeenCalledWith(expect.stringContaining('No se pudo copiar'))
  })

  it('descargar baja el registro como archivo, sin abrir el panel', async () => {
    const user = userEvent.setup()
    render(<TechnicalData model={MODEL} />)

    await user.click(screen.getByRole('button', { name: 'Descargar' }))

    expect(download.saveBlobAsFile).toHaveBeenCalledTimes(1)
    const [blob, name] = download.saveBlobAsFile.mock.calls[0] as [Blob, string]
    expect(name).toBe('vehiculo-a41f09c2.json')
    expect(blob.type).toBe('application/json')
  })
})
