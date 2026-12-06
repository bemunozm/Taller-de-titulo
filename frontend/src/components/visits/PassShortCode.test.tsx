import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PassShortCode } from './PassShortCode'

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

function defineClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
})

afterEach(() => {
  vi.useRealTimers()
  Reflect.deleteProperty(navigator, 'clipboard')
})

describe('PassShortCode', () => {
  it('muestra la leyenda y el código agrupado, aunque llegue sin guion o en minúsculas', () => {
    const { rerender } = render(<PassShortCode code="K7MQ2RX9" />)
    expect(screen.getByText('O DICTA ESTE CÓDIGO')).toBeInTheDocument()
    expect(screen.getByText('K7MQ-2RX9')).toBeInTheDocument()

    rerender(<PassShortCode code="k7mq-2rx9" />)
    expect(screen.getByText('K7MQ-2RX9')).toBeInTheDocument()
  })

  it('copia el código agrupado y lo confirma en el botón y a los lectores de pantalla', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    defineClipboard(writeText)
    render(<PassShortCode code="K7MQ2RX9" />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copiar el código' }))
    })

    expect(writeText).toHaveBeenCalledWith('K7MQ-2RX9')
    expect(screen.getByRole('button', { name: 'Código copiado' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Código copiado')
  })

  it('la confirmación se va a los 2 segundos', async () => {
    defineClipboard(vi.fn().mockResolvedValue(undefined))
    render(<PassShortCode code="K7MQ2RX9" />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copiar el código' }))
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000)
    })

    expect(screen.getByRole('button', { name: 'Copiar el código' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('si el navegador no deja copiar avisa con un toast y no dice "copiado"', async () => {
    defineClipboard(vi.fn().mockRejectedValue(new DOMException('denegado', 'NotAllowedError')))
    render(<PassShortCode code="K7MQ2RX9" />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copiar el código' }))
    })

    expect(toastMock.error).toHaveBeenCalledWith('No pudimos copiar el código. Escríbelo a mano.')
    expect(screen.queryByRole('button', { name: 'Código copiado' })).not.toBeInTheDocument()
  })

  it('sin API de portapapeles también avisa, sin romperse', async () => {
    render(<PassShortCode code="K7MQ2RX9" />)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copiar el código' }))
    })

    expect(toastMock.error).toHaveBeenCalled()
  })
})
