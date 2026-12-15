import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyStaffAgenda } from '@/helpers/visitsView'
import { useNow } from '@/hooks/useNow'
import { AGENDA_NOW, makeAgendaVisit, makeAgendaVisits } from './agendaTestData'
import { VisitAgenda } from './VisitAgenda'

const permissionsState = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => permissionsState.permissions.includes(permission),
    isSuperAdmin: false,
    user: undefined,
    isLoading: false,
  }),
}))

function Agenda({ onSelect = vi.fn(), onCheck = vi.fn(), selectedId = null as string | null, visits = makeAgendaVisits() }) {
  const now = useNow(60_000)
  return (
    <VisitAgenda
      agenda={classifyStaffAgenda(visits, now)}
      now={now}
      selectedId={selectedId}
      onSelect={onSelect}
      compact={false}
      isBusy={() => false}
      onCheck={onCheck}
    />
  )
}

function rowOf(name: string): HTMLElement {
  const row = screen.getByText(name).closest('[data-agenda-row]')
  if (!(row instanceof HTMLElement)) throw new Error(`No hay fila de ${name}`)
  return row
}

/** El botón que selecciona la fila (el que usan el teclado y los lectores de pantalla). */
function selectButtonOf(name: string): HTMLElement {
  return within(rowOf(name)).getByRole('button', { name: `Ver detalle de ${name}` })
}

beforeEach(() => {
  vi.useFakeTimers({ now: AGENDA_NOW })
  permissionsState.permissions = ['visits.check-in', 'visits.check-out']
})

afterEach(() => {
  vi.useRealTimers()
})

describe('VisitAgenda', () => {
  it('secciones en orden, con conteo, y la línea de "ahora" entre "en el condominio" y "llegan hoy"', () => {
    render(<Agenda />)

    const titles = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)
    expect(titles).toEqual(['ESPERAN RESPUESTA', 'EN EL CONDOMINIO', 'LLEGAN HOY'])
    const arriving = screen.getByRole('region', { name: 'LLEGAN HOY' })
    expect(within(arriving).getByText('4')).toBeInTheDocument()

    const inside = screen.getByRole('region', { name: 'EN EL CONDOMINIO' })
    const line = screen.getByRole('separator', { name: 'Ahora, 17:42' })
    expect(inside.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(line.compareDocumentPosition(arriving) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByText('AHORA · 17:42')).toBeInTheDocument()
  })

  it('las secciones vacías no se dibujan', () => {
    render(<Agenda visits={[makeAgendaVisit({ validFrom: new Date(2026, 11, 5, 17, 0) })]} />)

    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['LLEGAN HOY'])
  })

  it('la línea de "ahora" se actualiza sola cada minuto', () => {
    render(<Agenda />)
    expect(screen.getByText('AHORA · 17:42')).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(60_000)
    })

    expect(screen.getByText('AHORA · 17:43')).toBeInTheDocument()
  })

  it('llegan hoy: ordenadas por hora; las de varios días sin hora fija dicen "Libre"', () => {
    render(<Agenda />)

    const arriving = within(screen.getByRole('region', { name: 'LLEGAN HOY' }))
    const names = arriving.getAllByText(/^(Jorge Mella|Pedro Soto|María González|Carla Muñoz)$/).map((node) => node.textContent)
    expect(names).toEqual(['Jorge Mella', 'Pedro Soto', 'María González', 'Carla Muñoz'])
    expect(within(rowOf('Jorge Mella')).getByText('Libre')).toBeInTheDocument()
    expect(within(rowOf('Jorge Mella')).getByText('hasta el vie 11')).toBeInTheDocument()
    expect(within(rowOf('Pedro Soto')).getByText('16:00')).toBeInTheDocument()
    expect(within(rowOf('Pedro Soto')).getByText('hasta 20:00')).toBeInTheDocument()
  })

  it('esperan respuesta: minutos que quedan, "Esperando al residente" y sin botón', () => {
    render(<Agenda />)

    const row = within(rowOf('Repartidor'))
    expect(row.getByText('28 min')).toBeInTheDocument()
    expect(row.getByText('para responder')).toBeInTheDocument()
    expect(row.getByText('Esperando al residente')).toBeInTheDocument()
    expect(row.getByText('Por aprobar')).toBeInTheDocument()
    expect(row.queryByRole('button', { name: /entrada|salida/i })).not.toBeInTheDocument()
    expect(row.getByRole('img', { name: 'Patente PLHS90' })).toBeInTheDocument()
  })

  it('en el condominio: hora de entrada, "entró" y "Registrar salida"', () => {
    render(<Agenda />)

    const row = within(rowOf('Ana Díaz'))
    expect(row.getByText('15:12')).toBeInTheDocument()
    expect(row.getByText('entró')).toBeInTheDocument()
    expect(row.getByRole('button', { name: 'Registrar salida' })).toBeInTheDocument()
    expect(row.getByText('En el condominio')).toBeInTheDocument()
  })

  it('destino: unidad en negrita y anfitrión; RUT bajo el nombre; "A pie" o patente', () => {
    render(<Agenda />)

    const pedro = within(rowOf('Pedro Soto'))
    expect(pedro.getByText('Casa 7').tagName).toBe('B')
    expect(pedro.getByText('Luis Pérez')).toBeInTheDocument()
    expect(pedro.getByText('9.876.543-2')).toBeInTheDocument()
    expect(pedro.getByRole('img', { name: 'Patente KJTR42' })).toBeInTheDocument()
    expect(within(rowOf('María González')).getByText('A pie')).toBeInTheDocument()
  })

  it('sin unidad muestra solo al anfitrión', () => {
    const visit = makeAgendaVisit({
      visitorName: 'Sin Casa',
      validFrom: new Date(2026, 11, 5, 17, 0),
      host: { id: '55555555-5555-4555-8555-555555555599', name: 'Solo Anfitrión' },
    })
    render(<Agenda visits={[visit]} />)

    const row = within(rowOf('Sin Casa'))
    expect(row.getByText('Solo Anfitrión')).toBeInTheDocument()
    expect(row.queryByText(/^Casa/)).not.toBeInTheDocument()
  })

  it('botón por estado y regla: entrada, "Válida desde…" si aún no corresponde', () => {
    render(<Agenda />)

    expect(within(rowOf('Pedro Soto')).getByRole('button', { name: 'Registrar entrada' })).toBeInTheDocument()
    expect(within(rowOf('Jorge Mella')).getByRole('button', { name: 'Registrar entrada' })).toBeInTheDocument()
    const maria = within(rowOf('María González'))
    expect(maria.queryByRole('button', { name: /entrada|salida/i })).not.toBeInTheDocument()
    expect(maria.getByText('Válida desde las 18:00')).toBeInTheDocument()
    expect(within(rowOf('Carla Muñoz')).getByText('Válida desde las 20:30')).toBeInTheDocument()
  })

  it('sin usos disponibles no ofrece entrada', () => {
    const visit = makeAgendaVisit({ visitorName: 'Agotada', validFrom: new Date(2026, 11, 5, 17, 0), maxUses: 2, usedCount: 2, status: 'ready' })
    render(<Agenda visits={[visit]} />)

    expect(within(rowOf('Agotada')).queryByRole('button', { name: /entrada|salida/i })).not.toBeInTheDocument()
    expect(within(rowOf('Agotada')).queryByText(/Válida desde/)).not.toBeInTheDocument()
  })

  it('el botón depende del permiso: sin check-in ni check-out no hay botones', () => {
    permissionsState.permissions = []
    render(<Agenda />)

    expect(screen.queryByRole('button', { name: /entrada|salida/i })).not.toBeInTheDocument()
    expect(screen.getByText('Válida desde las 18:00')).toBeInTheDocument()
  })

  it('solo check-in: hay entrada pero no salida', () => {
    permissionsState.permissions = ['visits.check-in']
    render(<Agenda />)

    expect(within(rowOf('Pedro Soto')).getByRole('button', { name: 'Registrar entrada' })).toBeInTheDocument()
    expect(within(rowOf('Ana Díaz')).queryByRole('button', { name: /entrada|salida/i })).not.toBeInTheDocument()
  })

  it('clic y Enter seleccionan; el botón de acción no', async () => {
    // userEvent necesita timers reales: solo se congela la fecha.
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(AGENDA_NOW)
    const onSelect = vi.fn()
    const user = userEvent.setup()
    render(<Agenda onSelect={onSelect} />)

    await user.click(screen.getByText('Pedro Soto'))
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect.mock.calls[0]?.[0]).toMatchObject({ visitorName: 'Pedro Soto' })

    selectButtonOf('Carla Muñoz').focus()
    await user.keyboard('{Enter}')
    expect(onSelect).toHaveBeenCalledTimes(2)

    await user.click(within(rowOf('Pedro Soto')).getByRole('button', { name: 'Registrar entrada' }))
    expect(onSelect).toHaveBeenCalledTimes(2)
  })

  it('la fila seleccionada tiene su botón con aria-pressed y fondo de selección', () => {
    const visits = makeAgendaVisits()
    render(<Agenda visits={visits} selectedId={visits[2]?.id ?? null} />)

    expect(selectButtonOf('Pedro Soto')).toHaveAttribute('aria-pressed', 'true')
    expect(rowOf('Pedro Soto')).toHaveClass('bg-selected')
    expect(selectButtonOf('Ana Díaz')).toHaveAttribute('aria-pressed', 'false')
  })

  it('la fila se selecciona con un botón accesible y sin anidar botones', () => {
    render(<Agenda />)

    const button = selectButtonOf('Pedro Soto')
    expect(button).toHaveAccessibleName('Ver detalle de Pedro Soto')
    expect(rowOf('Pedro Soto')).not.toHaveAttribute('role')
    expect(button.querySelector('button')).toBeNull()
    expect(button.closest('button')).toBe(button)
  })
})
