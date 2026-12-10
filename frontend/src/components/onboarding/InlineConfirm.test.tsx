import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InlineConfirm } from './InlineConfirm'

describe('InlineConfirm', () => {
  let scrollIntoView: ReturnType<typeof vi.fn>
  beforeEach(() => {
    scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView as unknown as typeof Element.prototype.scrollIntoView
  })
  afterEach(() => {
    // @ts-expect-error jsdom no trae scrollIntoView: se deja como estaba.
    delete Element.prototype.scrollIntoView
  })

  it('al aparecer el mensaje se hace visible dentro de la zona con scroll, moviendo solo lo necesario', () => {
    const { rerender } = render(<InlineConfirm message={null} />)
    expect(scrollIntoView).not.toHaveBeenCalled()

    rerender(<InlineConfirm message="Vehículo registrado" />)

    expect(screen.getByRole('status')).toHaveTextContent('Vehículo registrado')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
  })

  it('sin mensaje no se mueve nada y el contenedor sigue en el árbol para anunciar el cambio', () => {
    render(<InlineConfirm message={null} />)

    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(scrollIntoView).not.toHaveBeenCalled()
  })
})
