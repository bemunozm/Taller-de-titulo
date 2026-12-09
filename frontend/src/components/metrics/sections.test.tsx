import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '@/test/renderWithProviders'
import { hourlyCells, overviewFixture } from '@/test/metricsFixtures'
import { AlertsSection } from './AlertsSection'
import { CamerasSection } from './CamerasSection'
import { DailyMovementSection } from './DailyMovementSection'
import { HourlyHeatmapSection } from './HourlyHeatmapSection'
import { OutcomesSection } from './OutcomesSection'
import { VisitsSection } from './VisitsSection'

const overview = overviewFixture()

function expectFailedSection(onRetry: ReturnType<typeof vi.fn>) {
  expect(screen.getByText('No pudimos cargar esta parte.')).toBeInTheDocument()
  return userEvent.click(screen.getByRole('button', { name: 'Reintentar' })).then(() => {
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
}

describe('OutcomesSection', () => {
  it('con datos: los cuatro números y la barra con su resumen', () => {
    renderWithProviders(<OutcomesSection section={overview.outcomes} onRetry={vi.fn()} />)
    expect(screen.getByText('De 1.284 pasadas')).toBeInTheDocument()
    for (const [label, value] of [
      ['Abrió solo', '1.012'],
      ['Esperó aprobación', '143'],
      ['No se abrió', '97'],
      ['Venció sin respuesta', '32'],
    ]) {
      expect(screen.getByText(label).closest('div')).toHaveTextContent(value)
    }
    expect(screen.getByRole('img', { name: /Abrió solo: 1\.012 \(79 %\)/ })).toBeInTheDocument()
  })

  it('muestra bajo cada categoría su tiempo típico y aclara que esperar aprobación es hasta avisar a conserjería', () => {
    renderWithProviders(<OutcomesSection section={overview.outcomes} onRetry={vi.fn()} />)
    expect(screen.getByText('Abrió solo').closest('div')).toHaveTextContent('lo normal 1,6 s')
    const waited = screen.getByText('Esperó aprobación').closest('div')
    expect(waited).toHaveTextContent('lo normal 2,1 s')
    expect(waited).toHaveTextContent('Tiempo hasta avisar a conserjería, no hasta que alguien respondió.')
    expect(waited).not.toHaveTextContent(/aprobó en/i)
  })

  it('una categoría sin tiempo medido no muestra "lo normal"', () => {
    renderWithProviders(
      <OutcomesSection
        section={{
          ok: true,
          data: { openedAlone: 10, waitedApproval: 0, notOpened: 0, expired: 0, total: 10, typicalMs: { openedAlone: null, waitedApproval: null, notOpened: null, expired: null } },
        }}
        onRetry={vi.fn()}
      />,
    )
    expect(screen.queryByText(/lo normal/)).not.toBeInTheDocument()
  })

  it('conserva los ceros de cada categoría pero no dibuja segmentos vacíos', () => {
    renderWithProviders(
      <OutcomesSection
        section={{ ok: true, data: { openedAlone: 10, waitedApproval: 0, notOpened: 0, expired: 0, total: 10 } }}
        onRetry={vi.fn()}
      />,
    )
    expect(screen.getByText('Esperó aprobación').closest('div')).toHaveTextContent('0')
    expect(screen.getByRole('img').children).toHaveLength(1)
  })

  it('sin pasadas: texto propio, sin ceros', () => {
    renderWithProviders(
      <OutcomesSection section={{ ok: true, data: { openedAlone: 0, waitedApproval: 0, notOpened: 0, expired: 0, total: 0 } }} onRetry={vi.fn()} />,
    )
    expect(screen.getByText('Sin pasadas con decisión de acceso en este período.')).toBeInTheDocument()
  })

  it('fallida: reintenta', async () => {
    const onRetry = vi.fn()
    renderWithProviders(<OutcomesSection section={{ ok: false }} onRetry={onRetry} />)
    await expectFailedSection(onRetry)
  })
})

describe('DailyMovementSection', () => {
  it('muestra por defecto el último día, sin correr la fecha, y la tabla completa para lectores de pantalla', () => {
    renderWithProviders(<DailyMovementSection section={overview.daily} periodLabel="Últimos 30 días" onRetry={vi.fn()} />)
    // El último día del fixture (sáb 5 dic) no tiene movimiento.
    expect(screen.getByText('sáb 5 dic')).toBeInTheDocument()
    const table = screen.getByRole('table')
    expect(within(table).getByText('viernes 4 de diciembre')).toBeInTheDocument()
    expect(within(table).getAllByRole('row')).toHaveLength(4)
    expect(screen.getByRole('img', { name: /En total 131 vehículos y 70 personas a pie/ })).toBeInTheDocument()
  })

  it('el detalle de un día se recorre con el teclado (flechas, Inicio y Fin)', async () => {
    renderWithProviders(<DailyMovementSection section={overview.daily} periodLabel="Últimos 30 días" onRetry={vi.fn()} />)
    const slider = screen.getByRole('slider')
    slider.focus()
    expect(slider).toHaveAttribute('aria-valuenow', '3')
    await userEvent.keyboard('{ArrowLeft}')
    expect(slider).toHaveAttribute('aria-valuenow', '2')
    expect(slider).toHaveAttribute('aria-valuetext', 'viernes 4 de diciembre: 71 vehículos y 40 a pie')
    expect(screen.getByText('vie 4 dic')).toBeInTheDocument()
    expect(screen.getByText('71 vehículos · 40 a pie')).toBeInTheDocument()
    await userEvent.keyboard('{Home}')
    expect(slider).toHaveAttribute('aria-valuenow', '1')
    await userEvent.keyboard('{End}')
    expect(slider).toHaveAttribute('aria-valuenow', '3')
  })

  it('al tocar el gráfico elige el día bajo el dedo', () => {
    renderWithProviders(<DailyMovementSection section={overview.daily} periodLabel="Últimos 30 días" onRetry={vi.fn()} />)
    const slider = screen.getByRole('slider')
    slider.getBoundingClientRect = () => ({ left: 0, right: 300, width: 300, top: 0, bottom: 100, height: 100, x: 0, y: 0, toJSON: () => ({}) })
    fireEvent.pointerDown(slider, { clientX: 150, pointerType: 'touch' })
    expect(slider).toHaveAttribute('aria-valuenow', '2')
    expect(screen.getByText('vie 4 dic')).toBeInTheDocument()
  })

  it('sin movimiento y fallida', async () => {
    const onRetry = vi.fn()
    const { unmount } = renderWithProviders(
      <DailyMovementSection section={{ ok: true, data: [{ date: '2026-12-04', vehicles: 0, pedestrians: 0 }] }} periodLabel="Hoy" onRetry={onRetry} />,
    )
    expect(screen.getByText('Sin movimiento en este período.')).toBeInTheDocument()
    unmount()
    renderWithProviders(<DailyMovementSection section={{ ok: false }} periodLabel="Hoy" onRetry={onRetry} />)
    await expectFailedSection(onRetry)
  })
})

describe('HourlyHeatmapSection', () => {
  it('dice la hora punta y entrega las 168 celdas como tabla para lectores de pantalla', () => {
    renderWithProviders(<HourlyHeatmapSection section={overview.hourly} onRetry={vi.fn()} />)
    expect(screen.getByText('Punta: 08:00 a 09:00')).toBeInTheDocument()
    const table = screen.getByRole('table')
    expect(within(table).getAllByRole('row')).toHaveLength(8)
    expect(within(table).getAllByRole('columnheader')).toHaveLength(25)
    expect(screen.getAllByRole('img', { name: /Punta: 08:00 a 09:00/ })).toHaveLength(2)
  })

  it('la punta de las 23 h cierra a las 00:00', () => {
    renderWithProviders(
      <HourlyHeatmapSection section={{ ok: true, data: [{ weekday: 1, hour: 23, count: 4 }], peak: { hourFrom: 23, hourTo: 24 } }} onRetry={vi.fn()} />,
    )
    expect(screen.getByText('Punta: 23:00 a 00:00')).toBeInTheDocument()
  })

  it('sin movimiento o fallida', async () => {
    const onRetry = vi.fn()
    const { unmount } = renderWithProviders(
      <HourlyHeatmapSection
        section={{ ok: true, data: hourlyCells().map((cell) => ({ ...cell, count: 0 })), peak: null }}
        onRetry={onRetry}
      />,
    )
    expect(screen.getByText('Sin movimiento en este período.')).toBeInTheDocument()
    unmount()
    renderWithProviders(<HourlyHeatmapSection section={{ ok: false }} onRetry={onRetry} />)
    await expectFailedSection(onRetry)
  })
})

describe('CamerasSection', () => {
  it('lista las cámaras con su cuenta y marca la apagada', () => {
    renderWithProviders(<CamerasSection section={overview.cameras} onRetry={vi.fn()} />)
    const items = within(screen.getByRole('list', { name: 'Pasadas por cámara' })).getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(items[0]).toHaveTextContent('Portón 1')
    expect(items[0]).toHaveTextContent('842')
    expect(items[2]).toHaveTextContent('Estac 02')
    expect(items[2]).toHaveTextContent('Apagada')
    expect(within(items[2]).queryByText('0')).not.toBeInTheDocument()
  })

  it('una cámara activa sin pasadas muestra su 0', () => {
    renderWithProviders(<CamerasSection section={{ ok: true, data: [{ id: 'c1', name: 'Portón 1', active: true, count: 0 }] }} onRetry={vi.fn()} />)
    expect(screen.getByRole('listitem')).toHaveTextContent('0')
    expect(screen.queryByText('Apagada')).not.toBeInTheDocument()
  })

  it('sin cámaras y fallida', async () => {
    const onRetry = vi.fn()
    const { unmount } = renderWithProviders(<CamerasSection section={{ ok: true, data: [] }} onRetry={onRetry} />)
    expect(screen.getByText('No hay cámaras para mostrar.')).toBeInTheDocument()
    unmount()
    renderWithProviders(<CamerasSection section={{ ok: false }} onRetry={onRetry} />)
    await expectFailedSection(onRetry)
  })
})

describe('VisitsSection', () => {
  it('total, estadía típica y porcentajes en vehículo y a pie', () => {
    renderWithProviders(<VisitsSection section={overview.visits} onRetry={vi.fn()} />)
    expect(screen.getByText('214')).toBeInTheDocument()
    expect(screen.getByText('1 h 40 min')).toBeInTheDocument()
    expect(screen.getByText('61 %')).toBeInTheDocument()
    expect(screen.getByText('39 %')).toBeInTheDocument()
  })

  it('sin visita con salida no muestra estadía', () => {
    renderWithProviders(<VisitsSection section={{ ok: true, data: { total: 1, vehicular: 1, pedestrian: 0, typicalStayMinutes: null } }} onRetry={vi.fn()} />)
    expect(screen.getByText('visita')).toBeInTheDocument()
    expect(screen.queryByText(/estadía típica/)).not.toBeInTheDocument()
  })

  it('sin visitas y fallida', async () => {
    const onRetry = vi.fn()
    const { unmount } = renderWithProviders(
      <VisitsSection section={{ ok: true, data: { total: 0, vehicular: 0, pedestrian: 0, typicalStayMinutes: null } }} onRetry={onRetry} />,
    )
    expect(screen.getByText('Sin visitas en este período.')).toBeInTheDocument()
    unmount()
    renderWithProviders(<VisitsSection section={{ ok: false }} onRetry={onRetry} />)
    await expectFailedSection(onRetry)
  })
})

describe('AlertsSection', () => {
  it('total, revisadas, abiertas y el enlace a las alertas del mismo período', () => {
    renderWithProviders(
      <AlertsSection section={overview.alerts} alertsHref="/traceability?tab=alerts&range=30days" onRetry={vi.fn()} />,
    )
    expect(screen.getByText('18')).toBeInTheDocument()
    expect(screen.getByText('15 revisadas')).toBeInTheDocument()
    expect(screen.getByText('3 abiertas')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Ver alertas' })).toHaveAttribute('href', '/traceability?tab=alerts&range=30days')
  })

  it('sin alertas y fallida', async () => {
    const onRetry = vi.fn()
    const { unmount } = renderWithProviders(
      <AlertsSection section={{ ok: true, data: { total: 0, reviewed: 0, open: 0 } }} alertsHref="/x" onRetry={onRetry} />,
    )
    expect(screen.getByText('Sin alertas en este período.')).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    unmount()
    renderWithProviders(<AlertsSection section={{ ok: false }} alertsHref="/x" onRetry={onRetry} />)
    await expectFailedSection(onRetry)
  })
})
