import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DetailShell } from './DetailShell'

function stubViewport(isDesktop: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: isDesktop,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  )
}

function renderShell(onClose = vi.fn()) {
  render(
    <DetailShell
      label="Detalle de prueba"
      onClose={onClose}
      evidence={<div>Foto</div>}
      lead={<h2>Encabezado</h2>}
      actions={<button type="button">Aprobar</button>}
    >
      <p>Cuerpo</p>
    </DetailShell>,
  )
  return onClose
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('DetailShell en PC (≥ 1024 px)', () => {
  it('es un panel con nombre, sin botón Volver, y el foco pasa a él al abrir', () => {
    stubViewport(true)
    renderShell()

    const panel = screen.getByRole('complementary', { name: 'Detalle de prueba' })
    expect(panel).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Volver' })).not.toBeInTheDocument()
    expect(screen.getByText('Foto')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Aprobar' })).toBeInTheDocument()
  })

  it('el botón cerrar tiene nombre y llama a onClose', async () => {
    stubViewport(true)
    const onClose = renderShell()

    await userEvent.click(screen.getByRole('button', { name: 'Cerrar detalle' }))

    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('DetailShell en celular', () => {
  it('es una página completa (diálogo) con botón Volver y las acciones en una barra aparte', () => {
    stubViewport(false)
    renderShell()

    const dialog = screen.getByRole('dialog', { name: 'Detalle de prueba' })
    expect(dialog).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Volver' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cerrar detalle' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Aprobar' })).toBeInTheDocument()
    expect(screen.getByText('Encabezado')).toBeInTheDocument()
  })

  it('Volver y Escape cierran', async () => {
    stubViewport(false)
    const user = userEvent.setup()
    const onClose = renderShell()

    await user.click(screen.getByRole('button', { name: 'Volver' }))
    await user.keyboard('{Escape}')

    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
