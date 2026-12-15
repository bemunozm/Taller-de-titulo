import { render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KEYBOARD_INSET_VAR, useKeyboardAwareForm } from './useKeyboardAwareForm'

class FakeViewport extends EventTarget {
  height = 800
  offsetTop = 0
}

function Harness() {
  const formRef = useRef<HTMLFormElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  useKeyboardAwareForm(formRef, inputRef)
  return (
    <form ref={formRef}>
      <input ref={inputRef} aria-label="campo" />
    </form>
  )
}

describe('useKeyboardAwareForm', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    Object.defineProperty(window, 'visualViewport', { value: null, configurable: true })
  })

  it('con el teclado abierto da margen a la página y desplaza hasta que el botón quede visible', () => {
    const viewport = new FakeViewport()
    Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => undefined)

    const { getByLabelText, unmount } = render(<Harness />)
    getByLabelText('campo').focus()
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 400, bottom: 700 } as DOMRect)

    viewport.height = 500
    viewport.dispatchEvent(new Event('resize'))

    expect(document.documentElement.style.getPropertyValue(KEYBOARD_INSET_VAR)).toBe('300px')
    // visible hasta 500; el formulario termina en 700 (+16 de aire): faltan 216 px.
    expect(scrollBy).toHaveBeenCalledWith({ top: 216 })

    unmount()
    expect(document.documentElement.style.getPropertyValue(KEYBOARD_INSET_VAR)).toBe('')
  })

  it('sin teclado no desplaza nada', () => {
    const viewport = new FakeViewport()
    Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => undefined)

    const { getByLabelText } = render(<Harness />)
    getByLabelText('campo').focus()
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 300, bottom: 400 } as DOMRect)
    viewport.dispatchEvent(new Event('resize'))

    expect(scrollBy).not.toHaveBeenCalled()
  })
})
