import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from '@/components/ThemeProvider'
import { THEME_STORAGE_KEY } from '@/helpers/theme'
import { ThemePicker } from './ThemePicker'

function renderPicker(variant?: 'compact' | 'labeled') {
  return render(
    <ThemeProvider>
      <ThemePicker variant={variant} />
    </ThemeProvider>,
  )
}

describe('ThemePicker', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    document.documentElement.className = ''
    document.documentElement.style.colorScheme = ''
  })

  it('es un grupo de opciones con Claro, Oscuro y Según el equipo, y el equipo marcado por defecto', () => {
    renderPicker()

    expect(screen.getByRole('radiogroup', { name: 'Tema' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Claro' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('radio', { name: 'Oscuro' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('radio', { name: 'Según el equipo' })).toHaveAttribute('aria-checked', 'true')
  })

  it('elegir Oscuro aplica la clase dark y guarda la preferencia', async () => {
    renderPicker()

    await userEvent.click(screen.getByRole('radio', { name: 'Oscuro' }))

    expect(screen.getByRole('radio', { name: 'Oscuro' })).toHaveAttribute('aria-checked', 'true')
    expect(document.documentElement).toHaveClass('dark')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
  })

  it('con el teclado: Tab entra a la opción elegida y las flechas cambian y mueven el foco', async () => {
    const user = userEvent.setup()
    renderPicker()

    await user.tab()
    expect(screen.getByRole('radio', { name: 'Según el equipo' })).toHaveFocus()

    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('radio', { name: 'Oscuro' })).toHaveFocus()
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')

    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('radio', { name: 'Claro' })).toHaveFocus()
    expect(document.documentElement).not.toHaveClass('dark')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')

    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('radio', { name: 'Según el equipo' })).toHaveFocus()
    await user.keyboard('{Home}')
    expect(screen.getByRole('radio', { name: 'Claro' })).toHaveFocus()
  })

  it('solo la opción elegida entra en el orden de Tab', () => {
    renderPicker()

    expect(screen.getByRole('radio', { name: 'Claro' })).toHaveAttribute('tabindex', '-1')
    expect(screen.getByRole('radio', { name: 'Según el equipo' })).toHaveAttribute('tabindex', '0')
  })

  it('la variante con etiquetas muestra Claro, Oscuro y Sistema', () => {
    renderPicker('labeled')

    expect(screen.getByRole('radio', { name: 'Sistema' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: 'Claro' })).toHaveTextContent('Claro')
  })
})
