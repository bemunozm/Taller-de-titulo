import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ShieldCheckIcon } from '@heroicons/react/24/outline'
import { OnboardingFrame, StepScaffold } from './OnboardingFrame'

const STEPS = [
  { id: 'a', title: 'Bienvenida' },
  { id: 'b', title: 'Tus datos' },
  { id: 'c', title: 'Listo' },
] as const

function renderFrame(options: { onSkip?: (() => void) | null; footerTop?: React.ReactNode; onBack?: (() => void) | null } = {}) {
  const { onSkip = vi.fn(), footerTop, onBack = vi.fn() } = options
  render(
    <OnboardingFrame stepIndex={1} stepCount={3} stepTitle="Tus datos" steps={STEPS}>
      <StepScaffold
        icon={ShieldCheckIcon}
        title="Un paso"
        primary={{ label: 'Continuar', onClick: vi.fn() }}
        onBack={onBack}
        onSkip={onSkip}
        footerTop={footerTop}
      >
        <p>{'Contenido largo '.repeat(200)}</p>
      </StepScaffold>
    </OnboardingFrame>,
  )
}

describe('Marco del asistente: el pie', () => {
  it('es una franja propia: hermano de la zona con scroll, nunca hijo de ella, ni sticky ni fixed', () => {
    renderFrame()

    const footer = document.querySelector('[data-onboarding-footer]') as HTMLElement
    const scroller = document.querySelector('[data-onboarding-scroll]') as HTMLElement
    expect(footer).toBeInTheDocument()
    expect(scroller).toBeInTheDocument()
    expect(scroller.contains(footer)).toBe(false)
    expect(footer.parentElement).toBe(scroller.parentElement)
    expect(footer.className).not.toMatch(/\b(sticky|fixed|absolute)\b/)
    // La zona con scroll es la única que se desplaza y se achica para dejar sitio al pie.
    expect(scroller.className).toMatch(/overflow-y-auto/)
    expect(scroller.className).toMatch(/min-h-0/)
    expect(footer.className).toMatch(/shrink-0/)
  })

  it('es opaco: sin transparencia ni desenfoque', () => {
    renderFrame()

    const footer = document.querySelector('[data-onboarding-footer]') as HTMLElement
    expect(footer.className).toMatch(/\bbg-surface\b/)
    expect(footer.className).not.toMatch(/backdrop-blur|bg-\S+\/\d+/)
  })

  it('Atrás, "Ahora no" y el principal van en UNA sola fila', () => {
    renderFrame()

    const footer = document.querySelector('[data-onboarding-footer]') as HTMLElement
    const back = within(footer).getByRole('button', { name: 'Atrás' })
    const skip = within(footer).getByRole('button', { name: 'Ahora no' })
    const primary = within(footer).getByRole('button', { name: 'Continuar' })
    expect(back.parentElement).toBe(skip.parentElement)
    expect(skip.parentElement).toBe(primary.parentElement)
    expect(primary.parentElement?.className).toMatch(/\bflex\b/)
    expect(primary.parentElement?.className).not.toMatch(/flex-col|flex-wrap/)
  })

  it('la zona superior del pie (la casilla de Privacidad) va dentro del pie, sobre la fila de botones', () => {
    renderFrame({ footerTop: <label>Acepto<input type="checkbox" /></label> })

    const footer = document.querySelector('[data-onboarding-footer]') as HTMLElement
    const checkbox = within(footer).getByRole('checkbox')
    const primary = within(footer).getByRole('button', { name: 'Continuar' })
    expect(checkbox.compareDocumentPosition(primary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('sin "Ahora no" ni "Atrás" el pie conserva su única fila', () => {
    renderFrame({ onSkip: null, onBack: null })

    const footer = document.querySelector('[data-onboarding-footer]') as HTMLElement
    expect(within(footer).queryByRole('button', { name: 'Ahora no' })).not.toBeInTheDocument()
    expect(within(footer).getAllByRole('button')).toHaveLength(1)
  })

  it('un botón principal con versión corta conserva el nombre accesible completo', () => {
    render(
      <OnboardingFrame stepIndex={1} stepCount={3} stepTitle="Tus datos" steps={STEPS}>
        <StepScaffold
          icon={ShieldCheckIcon}
          title="Un paso"
          primary={{ label: 'Crear mi primera visita', shortLabel: 'Crear visita', onClick: vi.fn() }}
          onBack={vi.fn()}
          onSkip={vi.fn()}
        >
          <p>Contenido</p>
        </StepScaffold>
      </OnboardingFrame>,
    )

    const footer = document.querySelector('[data-onboarding-footer]') as HTMLElement
    expect(within(footer).getByRole('button', { name: 'Crear mi primera visita' })).toBeInTheDocument()
    expect(within(footer).queryByRole('button', { name: 'Crear visita' })).not.toBeInTheDocument()
  })

  it('el título recibe el foco y los botones del pie responden', async () => {
    const onSkip = vi.fn()
    renderFrame({ onSkip })

    expect(screen.getByRole('heading', { level: 1, name: 'Un paso' })).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Ahora no' }))
    expect(onSkip).toHaveBeenCalledTimes(1)
  })
})

describe('Marco del asistente: cabecera y lista de pasos', () => {
  it('la barra de avance sigue siendo accesible y la lista lateral marca el paso actual', () => {
    renderFrame()

    expect(screen.getByRole('progressbar', { name: 'Avance de la configuración' })).toHaveAttribute('aria-valuetext', 'Paso 2 de 3: Tus datos')
    // La lista de PC repite la barra: va oculta para lectores de pantalla (no se lee dos veces).
    expect(screen.queryByRole('list', { name: /pasos/i })).not.toBeInTheDocument()
    expect(screen.getAllByText('Tus datos').length).toBeGreaterThan(0)
  })
})
