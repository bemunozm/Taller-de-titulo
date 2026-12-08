import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DetailPanelFrame } from './DetailPanelFrame'
import { actionSize } from './panelStyles'

const mediaState = vi.hoisted(() => ({ isDesktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => mediaState.isDesktop }))

function renderFrame(props: { onClose?: () => void; autoFocus?: boolean } = {}) {
  return render(
    <DetailPanelFrame
      label="Detalle de prueba"
      recordKey="a"
      heading={<h2>Título</h2>}
      renderActions={() => <button type="button">Acción</button>}
      {...props}
    >
      <p>Cuerpo</p>
    </DetailPanelFrame>,
  )
}

beforeEach(() => {
  mediaState.isDesktop = true
})

describe('DetailPanelFrame', () => {
  it('trae botón de cerrar y toma el foco al abrir', () => {
    const onClose = vi.fn()
    renderFrame({ onClose })

    expect(screen.getByRole('button', { name: 'Cerrar detalle' })).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: 'Detalle de prueba' })).toHaveFocus()
  })

  it('sin onClose no hay botón de cerrar', () => {
    renderFrame()

    expect(screen.queryByRole('button', { name: 'Cerrar detalle' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Acción' })).toBeInTheDocument()
  })

  it('con autoFocus apagado no le quita el foco a la página', () => {
    renderFrame({ autoFocus: false })

    expect(screen.getByRole('complementary', { name: 'Detalle de prueba' })).not.toHaveFocus()
  })
})

describe('actionSize', () => {
  it('en el panel de PC crece a 44 px en pantallas táctiles; la barra del celular ya es alta', () => {
    expect(actionSize('panel')).toContain('pointer-coarse:min-h-11')
    expect(actionSize('bar')).toContain('min-h-12')
  })
})
