import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { getVisitPassFacts, type VisitLike } from '@/helpers/visitsView'
import { LicensePlate } from './LicensePlate'
import { VisitPass } from './VisitPass'
import { VisitStatusBadge } from './VisitStatusBadge'
import { VisitorAvatar } from './VisitorAvatar'

const NOW = new Date(2026, 11, 5, 17, 42)

function visit(overrides: Partial<VisitLike> = {}): VisitLike {
  return {
    status: 'pending',
    type: 'pedestrian',
    visitorName: 'María González',
    validFrom: new Date(2026, 11, 5, 18, 0),
    validUntil: new Date(2026, 11, 5, 23, 0),
    maxUses: 1,
    usedCount: 0,
    ...overrides,
  }
}

function renderPass(overrides: Partial<VisitLike> = {}, props: Partial<React.ComponentProps<typeof VisitPass>> = {}) {
  const source = visit(overrides)
  const facts = getVisitPassFacts(source, NOW)
  return render(
    <VisitPass
      name={source.visitorName}
      status={facts.status}
      when={facts.when}
      how={facts.how}
      uses={facts.uses}
      usesLabel={facts.usesLabel}
      {...props}
    />,
  )
}

describe('VisitPass', () => {
  it('es un artículo nombrado por el visitante y lista los tres datos con sus etiquetas', () => {
    renderPass({}, { footer: <button type="button">Compartir código</button> })

    const pass = screen.getByRole('article', { name: 'María González' })
    expect(within(pass).getByText('PASE DE VISITA')).toBeInTheDocument()
    expect(within(pass).getByText('Esperada')).toBeInTheDocument()

    const terms = within(pass)
      .getAllByRole('term')
      .map((term) => term.textContent)
    expect(terms).toEqual(['CUÁNDO', 'LLEGA', 'INGRESOS'])
    expect(within(pass).getByText('Hoy, 18:00 a 23:00')).toBeInTheDocument()
    expect(within(pass).getByText('A pie')).toBeInTheDocument()
    expect(within(pass).getByText('1 disponible')).toBeInTheDocument()
    expect(within(pass).getByRole('button', { name: 'Compartir código' })).toBeInTheDocument()
  })

  it('vehicular: LLEGA muestra la patente con separadores', () => {
    renderPass({ type: 'vehicular', requestedPlate: 'bbcl21', maxUses: 3, usedCount: 2, status: 'ready' })

    expect(screen.getByText('BB·CL·21')).toBeInTheDocument()
    expect(screen.getByText('2 de 3')).toBeInTheDocument()
    expect(screen.getByText('Puede volver a entrar')).toBeInTheDocument()
  })

  it('en el condominio: muestra la hora de entrada y hasta cuándo puede quedarse', () => {
    renderPass({
      status: 'active',
      entryTime: new Date(2026, 11, 5, 15, 12),
      validUntil: new Date(2026, 11, 5, 21, 0),
      usedCount: 1,
    })

    expect(screen.getByText('En el condominio')).toBeInTheDocument()
    expect(screen.getByText('Entró a las 15:12')).toBeInTheDocument()
    expect(screen.getByText('HASTA')).toBeInTheDocument()
    expect(screen.getByText('Hasta las 21:00')).toBeInTheDocument()
  })

  it('con la ventana vencida se ve "Vencida" y "No se usó"', () => {
    renderPass({ validFrom: new Date(2026, 11, 4, 12, 0), validUntil: new Date(2026, 11, 4, 15, 0) })

    expect(screen.getByText('Vencida')).toBeInTheDocument()
    expect(screen.getByText('Ayer, 12:00 a 15:00')).toBeInTheDocument()
    expect(screen.getByText('No se usó')).toBeInTheDocument()
  })

  it('atenuado para el historial', () => {
    renderPass({}, { dimmed: true })

    expect(screen.getByRole('article')).toHaveClass('opacity-60')
  })

  it('sin pie no dibuja la línea perforada', () => {
    const { container } = renderPass()

    expect(container.querySelector('.border-dashed')).toBeNull()
  })

  it('con pie dibuja la línea perforada con muescas del color de fondo indicado', () => {
    const { container } = renderPass({}, { footer: <p>Pie</p>, notchColor: 'rgb(1, 2, 3)' })

    const cut = container.querySelector('.border-dashed')
    expect(cut).not.toBeNull()
    expect(cut).toHaveAttribute('aria-hidden', 'true')
    const notches = cut?.querySelectorAll('span') ?? []
    expect(notches).toHaveLength(2)
    notches.forEach((notch) => expect(notch).toHaveStyle({ backgroundColor: 'rgb(1, 2, 3)' }))
  })

  it('tamaño preview: una línea de resumen y sin pie', () => {
    renderPass({}, { size: 'preview', label: 'ASÍ QUEDA EL PASE', footer: <p>No se muestra</p> })

    expect(screen.getByText('ASÍ QUEDA EL PASE')).toBeInTheDocument()
    expect(screen.getByText('Hoy, 18:00 a 23:00 · A pie · 1 disponible')).toBeInTheDocument()
    expect(screen.queryByText('No se muestra')).not.toBeInTheDocument()
    expect(screen.queryByRole('term')).not.toBeInTheDocument()
  })

  it('acepta una etiqueta propia (solicitud del citófono)', () => {
    renderPass({}, { label: 'SOLICITUD DESDE EL CITÓFONO' })

    expect(screen.getByText('SOLICITUD DESDE EL CITÓFONO')).toBeInTheDocument()
  })
})

describe('VisitStatusBadge', () => {
  it.each([
    ['awaiting_approval', 'Por aprobar'],
    ['pending', 'Esperada'],
    ['active', 'En el condominio'],
    ['ready', 'Puede volver a entrar'],
    ['completed', 'Finalizada'],
    ['expired', 'Vencida'],
    ['cancelled', 'Cancelada'],
    ['denied', 'Rechazada'],
  ])('%s -> %s', (status, label) => {
    render(<VisitStatusBadge status={status} />)

    expect(screen.getByText(label)).toBeInTheDocument()
  })

  it('el tono cambia con el estado, sin colores de Tailwind fijos', () => {
    const { rerender } = render(<VisitStatusBadge status="active" />)
    expect(screen.getByText('En el condominio')).toHaveClass('text-success')

    rerender(<VisitStatusBadge status="awaiting_approval" />)
    expect(screen.getByText('Por aprobar')).toHaveClass('text-warning')

    rerender(<VisitStatusBadge status="denied" />)
    expect(screen.getByText('Rechazada')).toHaveClass('text-danger')

    rerender(<VisitStatusBadge status="expired" />)
    expect(screen.getByText('Vencida')).toHaveClass('text-fg-muted')
  })

  it('sobre el pase es translúcido y con punto de color', () => {
    const { container } = render(<VisitStatusBadge status="active" variant="onPass" />)

    const badge = screen.getByText('En el condominio')
    expect(badge).toHaveClass('bg-white/13', 'text-white')
    expect(container.querySelector('[aria-hidden="true"]')).toHaveClass('bg-pass-tone-success')
  })

  it('un estado desconocido se ve neutro', () => {
    render(<VisitStatusBadge status="algo_nuevo" />)

    expect(screen.getByText('Desconocido')).toBeInTheDocument()
  })
})

describe('LicensePlate / VisitorAvatar', () => {
  it('la patente se dibuja con separadores y se anuncia sin ellos', () => {
    render(<LicensePlate plate="kjtr42" />)

    const plate = screen.getByRole('img', { name: 'Patente KJTR42' })
    expect(plate).toHaveTextContent('KJ·TR·42')
    expect(plate).toHaveTextContent('CHILE')
  })

  it('el avatar muestra iniciales y es decorativo', () => {
    const { container } = render(<VisitorAvatar name="Ana María Díaz" />)

    expect(container.firstElementChild).toHaveTextContent('AM')
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true')
  })
})
