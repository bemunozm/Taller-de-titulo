import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SegmentedControl, type SegmentedControlOption } from './SegmentedControl'

type Layout = 'single' | 'grid'

const OPTIONS: ReadonlyArray<SegmentedControlOption<Layout>> = [
  { value: 'single', label: 'Una cámara' },
  { value: 'grid', label: 'Mosaico' },
]

function Harness({ onChange }: { onChange?: (value: Layout) => void }) {
  const [value, setValue] = useState<Layout>('single')
  return (
    <SegmentedControl
      aria-label="Modo de visualización"
      options={OPTIONS}
      value={value}
      onChange={(next) => {
        setValue(next)
        onChange?.(next)
      }}
    />
  )
}

describe('SegmentedControl', () => {
  it('expone un grupo con nombre y marca la opción activa con aria-pressed', () => {
    render(<Harness />)

    expect(screen.getByRole('group', { name: 'Modo de visualización' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Una cámara' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Mosaico' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('cambia la selección al hacer clic y avisa el nuevo valor', async () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)

    await userEvent.click(screen.getByRole('button', { name: 'Mosaico' }))

    expect(onChange).toHaveBeenCalledWith('grid')
    expect(screen.getByRole('button', { name: 'Mosaico' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Una cámara' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('se opera con teclado: Tab recorre las opciones y Enter selecciona', async () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)

    await userEvent.tab()
    expect(screen.getByRole('button', { name: 'Una cámara' })).toHaveFocus()
    await userEvent.tab()
    expect(screen.getByRole('button', { name: 'Mosaico' })).toHaveFocus()
    await userEvent.keyboard('{Enter}')

    expect(onChange).toHaveBeenCalledWith('grid')
  })

  it('oculta el icono decorativo a los lectores de pantalla', () => {
    function Icon(props: React.SVGProps<SVGSVGElement>) {
      return <svg data-testid="icon" {...props} />
    }
    render(
      <SegmentedControl
        aria-label="Tema"
        options={[{ value: 'a', label: 'A', icon: Icon }]}
        value="a"
        onChange={() => undefined}
      />,
    )

    expect(screen.getByTestId('icon')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByRole('button', { name: 'A' })).toBeInTheDocument()
  })
})
