import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { gateResponseData, plateReadRateData } from '@/test/metricsFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import { GateResponseSection } from './GateResponseSection'
import { PlateReadSection } from './PlateReadSection'

const PERIOD = 'Últimos 7 días'

function renderPlateRead(section: Parameters<typeof PlateReadSection>[0]['section'], overrides: Partial<Parameters<typeof PlateReadSection>[0]> = {}) {
  const onExport = vi.fn()
  const onRetry = vi.fn()
  renderWithProviders(<PlateReadSection section={section} periodLabel={PERIOD} exporting={false} onExport={onExport} onRetry={onRetry} {...overrides} />)
  return { onExport, onRetry }
}

function renderGate(section: Parameters<typeof GateResponseSection>[0]['section'], overrides: Partial<Parameters<typeof GateResponseSection>[0]> = {}) {
  const onExport = vi.fn()
  const onRetry = vi.fn()
  renderWithProviders(<GateResponseSection section={section} periodLabel={PERIOD} exporting={false} onExport={onExport} onRetry={onRetry} {...overrides} />)
  return { onExport, onRetry }
}

describe('PlateReadSection', () => {
  it('con datos: el porcentaje de día contra la meta de 80 %, el de noche al lado y la franja horaria visible', () => {
    renderPlateRead({ ok: true, data: plateReadRateData() })

    expect(screen.getByRole('heading', { name: 'Lectura de patentes' })).toBeInTheDocument()
    const day = screen.getByRole('heading', { name: 'De día · 07:00 a 20:00' }).closest('div') as HTMLElement
    expect(day).toHaveTextContent('85,0')
    expect(day).toHaveTextContent('68 de 80 vehículos')
    expect(day).toHaveTextContent('Cumple la meta (80 %)')
    expect(within(day).getByRole('img', { name: /85,0 % de los vehículos con la patente leída\. Meta: 80 %/ })).toBeInTheDocument()

    const night = screen.getByRole('heading', { name: 'De noche · 20:00 a 07:00' }).closest('div') as HTMLElement
    expect(night).toHaveTextContent('80,0')
    expect(night).toHaveTextContent('16 de 20 vehículos')
    expect(night).not.toHaveTextContent('meta')
  })

  it('bajo la meta lo dice con palabras y no solo con color', () => {
    renderPlateRead({
      ok: true,
      data: plateReadRateData({ daytime: { crossings: 80, read: 56, unread: 24, readRate: 70, meetsTarget: false } }),
    })
    expect(screen.getByText(/Bajo la meta \(80/)).toBeInTheDocument()
  })

  it('cuenta cómo se leyó cada vehículo y cuántos quedaron sin leer', () => {
    renderPlateRead({ ok: true, data: plateReadRateData() })
    expect(screen.getByText(/100 vehículos/).closest('p')).toHaveTextContent(
      '100 vehículos en total: 70 con la patente leída por la misma cámara, 14 por otra cámara y 16 sin leer.',
    )
  })

  it('el mapa tiene 7 x 24 celdas en la tabla accesible y marca la franja diurna', () => {
    renderPlateRead({ ok: true, data: plateReadRateData() })

    const table = screen.getByRole('table', { name: /vehículos con patente leída por día de la semana y hora/ })
    expect(within(table).getAllByRole('row')).toHaveLength(8)
    expect(within(table).getAllByRole('columnheader')).toHaveLength(25)
    expect(within(table).getAllByText('sin vehículos').length).toBeGreaterThan(0)
    expect(within(table).getAllByText('3 de 4').length).toBe(7)
    expect(screen.getAllByText('De día').length).toBeGreaterThan(0)
  })

  it('desglosa por la cámara que leyó la patente', () => {
    renderPlateRead({ ok: true, data: plateReadRateData() })
    const list = screen.getByRole('list', { name: 'Patentes leídas por cámara' })
    const items = within(list).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('Portón 1')
    expect(items[0]).toHaveTextContent('70')
    expect(items[1]).toHaveTextContent('Acceso HD')
  })

  it('la serie por día deja a la vista la tabla con el porcentaje de día y deja "–" si no hubo vehículos', async () => {
    renderPlateRead({ ok: true, data: plateReadRateData() })
    await userEvent.click(screen.getByText('Ver la tabla día por día'))
    const table = screen.getByRole('table', { name: 'Lectura de patentes: tabla por día' })
    const rows = within(table).getAllByRole('row')
    expect(rows[1]).toHaveTextContent('3 dic')
    expect(rows[1]).toHaveTextContent('87,5 %')
    expect(rows[3]).toHaveTextContent('5 dic')
    expect(rows[3]).toHaveTextContent('–')
  })

  it('sin cámara de conteo explica cómo activarla, sin porcentajes', () => {
    renderPlateRead({ ok: true, data: plateReadRateData({ countingCameras: [], totals: { crossings: 0, read: 0, unread: 0, readRate: null, bySelf: 0, byOtherCamera: 0 } }) })
    expect(screen.getByText(/Aún no hay cruces contados: activa la cámara de conteo/)).toBeInTheDocument()
    expect(screen.getByText(/Cuenta los vehículos del acceso/)).toBeInTheDocument()
    expect(screen.queryByText('Cumple la meta')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Exportar/ })).not.toBeInTheDocument()
  })

  it('con cámara de conteo pero sin vehículos en el período lo dice sin ceros', () => {
    renderPlateRead({
      ok: true,
      data: plateReadRateData({
        totals: { crossings: 0, read: 0, unread: 0, readRate: null, bySelf: 0, byOtherCamera: 0 },
        daytime: { crossings: 0, read: 0, unread: 0, readRate: null, meetsTarget: null },
        nighttime: { crossings: 0, read: 0, unread: 0, readRate: null },
      }),
    })
    expect(screen.getByText('Todavía no hay vehículos contados en este período.')).toBeInTheDocument()
  })

  it('sin vehículos de día no hay meta que evaluar', () => {
    renderPlateRead({
      ok: true,
      data: plateReadRateData({ daytime: { crossings: 0, read: 0, unread: 0, readRate: null, meetsTarget: null } }),
    })
    expect(screen.getByText('Sin vehículos de día en este período.')).toBeInTheDocument()
    expect(screen.queryByText(/Cumple la meta/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Bajo la meta \(80/)).not.toBeInTheDocument()
  })

  it('exportar avisa a quien la usa y se desactiva mientras exporta', async () => {
    const { onExport } = renderPlateRead({ ok: true, data: plateReadRateData() })
    await userEvent.click(screen.getByRole('button', { name: 'Exportar lectura de patentes' }))
    expect(onExport).toHaveBeenCalledTimes(1)
  })

  it('exportando el botón queda ocupado', () => {
    renderPlateRead({ ok: true, data: plateReadRateData() }, { exporting: true })
    expect(screen.getByRole('button', { name: 'Exportar lectura de patentes' })).toBeDisabled()
  })

  it('si la sección falló ofrece reintentar y no rompe', async () => {
    const { onRetry } = renderPlateRead({ ok: false })
    expect(screen.getByText('No pudimos cargar esta parte.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})

const region = (name: string) => screen.getByRole('region', { name })

/** Lo que manda un servidor sin actualizar: solo la medida desde la aparición. */
function oldServerGateData() {
  const { daytime, nighttime, sinceCrossing, ...old } = gateResponseData()
  void daytime
  void nighttime
  void sinceCrossing
  return old
}

describe('GateResponseSection', () => {
  it('muestra las dos medidas a la vista, primero la que parte en el cruce de la línea', () => {
    renderGate({ ok: true, data: gateResponseData() })

    const headings = screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)
    expect(headings).toEqual(['Desde que cruza la línea', 'Desde que aparece en cámara'])
    expect(screen.getByText(/Las dos terminan cuando el portón confirma que abrió/)).toBeInTheDocument()

    const crossing = region('Desde que cruza la línea')
    expect(within(crossing).getByText('Lo normal (mediana)').closest('div')).toHaveTextContent('0,9 s')
    expect(within(crossing).getByText('El 95 % tardó menos de').closest('div')).toHaveTextContent('3,1 s')
    expect(within(crossing).getByText('Abrió en menos de 5 s').closest('div')).toHaveTextContent('97,4 %')
    expect(within(crossing).getByText('Abrió en menos de 5 s').closest('div')).toHaveTextContent('Meta 95 % · dentro de la meta')
    expect(within(crossing).getByText('Aperturas medidas').closest('div')).toHaveTextContent('38Aperturas medidas2 sin cruce registrado')
  })

  it('cada medida se desglosa de día y de noche con la franja del servidor', () => {
    renderGate({ ok: true, data: gateResponseData() }, { band: plateReadRateData().band })

    const rows = (name: string) => within(within(region(name)).getByRole('table', { name: `${name}: de día y de noche` })).getAllByRole('row')
    const crossing = rows('Desde que cruza la línea')
    expect(crossing[1]).toHaveTextContent('De día07:00 a 20:00330,8 s100,0 %')
    expect(crossing[2]).toHaveTextContent('De noche20:00 a 07:0052,7 s80,0 %')
    const appear = rows('Desde que aparece en cámara')
    expect(appear[1]).toHaveTextContent('De día07:00 a 20:00342,9 s97,1 %')
    expect(appear[2]).toHaveTextContent('De noche20:00 a 07:0064,4 s66,7 %')
  })

  it('sin la franja del servidor dice solo día y noche; una franja vacía muestra "–"', () => {
    const data = gateResponseData({ nighttime: { n: 0, medianMs: null, withinTarget: 0, withinTargetPct: null } })
    renderGate({ ok: true, data })

    const table = screen.getByRole('table', { name: 'Desde que aparece en cámara: de día y de noche' })
    expect(within(table).getByRole('rowheader', { name: 'De día' })).toBeInTheDocument()
    expect(within(table).getAllByRole('row')[2]).toHaveTextContent('De noche0––')
  })

  it('sin cruces registrados lo dice y conserva el recorrido completo', () => {
    const empty = { n: 0, medianMs: null, withinTarget: 0, withinTargetPct: null }
    renderGate({
      ok: true,
      data: gateResponseData({
        sinceCrossing: { ...empty, p95Ms: null, averageMs: null, withoutCrossing: 40, daytime: empty, nighttime: empty },
      }),
    })

    const crossing = region('Desde que cruza la línea')
    expect(crossing).toHaveTextContent('Todavía no hay aperturas con el cruce de la línea registrado en este período. Hay 40 sin cruce registrado.')
    expect(within(crossing).queryByRole('table')).not.toBeInTheDocument()
    expect(within(region('Desde que aparece en cámara')).getByText('Lo normal (mediana)').closest('div')).toHaveTextContent('3,1 s')
  })

  it('con un servidor sin actualizar se ve solo el recorrido completo, como antes', () => {
    renderGate({ ok: true, data: oldServerGateData() })

    expect(screen.queryByRole('heading', { name: 'Desde que cruza la línea' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Desde que aparece en cámara' })).not.toBeInTheDocument()
    expect(screen.queryByRole('table', { name: /de día y de noche/ })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: '¿En qué se va el tiempo?' })).toBeInTheDocument()
    expect(screen.getByText('Lo normal (mediana)').closest('div')).toHaveTextContent('3,1 s')
  })

  it('con datos: mediana, p95, porcentaje en meta y cantidad medida', () => {
    renderGate({ ok: true, data: gateResponseData() })

    expect(screen.getByRole('heading', { name: 'Respuesta del portón' })).toBeInTheDocument()
    const stats = within(region('Desde que aparece en cámara')).getByText('Lo normal (mediana)').closest('dl') as HTMLElement
    expect(stats).toHaveTextContent('3,1 s')
    expect(within(stats).getByText('El 95 % tardó menos de').closest('div')).toHaveTextContent('5,2 s')
    expect(within(stats).getByText('Abrió en menos de 5 s').closest('div')).toHaveTextContent('92,5 %')
    expect(within(stats).getByText('Abrió en menos de 5 s').closest('div')).toHaveTextContent('Meta 95 % · bajo la meta')
    expect(within(stats).getByText('Aperturas medidas').closest('div')).toHaveTextContent('40')
    expect(within(stats).getByText('Aperturas medidas').closest('div')).toHaveTextContent('2 sin el tiempo completo')
  })

  it('la barra apilada y la leyenda usan los nombres claros de cada tramo, en orden', () => {
    renderGate({ ok: true, data: gateResponseData() })

    const list = screen.getByRole('list', { name: 'Tramos de la respuesta del portón' })
    const labels = within(list).getAllByRole('listitem').map((item) => item.querySelector('span span')?.textContent)
    expect(labels).toEqual(['Aparición → primera lectura', 'Lectura → cruce', 'Decisión', 'Interlock y orden', 'Confirmación del portón'])
    const first = within(list).getAllByRole('listitem')[0]
    expect(first).toHaveTextContent('1,0 s')
    expect(first).toHaveTextContent('mediana 0,9 s')
    const bar = screen.getByRole('img', { name: /Promedio de 3,3 s partido en tramos/ })
    expect(bar).toHaveAccessibleName(/Aparición → primera lectura 1,0 s; Lectura → cruce 1,3 s; Decisión 0,5 s; Interlock y orden menos de 0,1 s; Confirmación del portón 0,5 s/)
    expect(bar.children).toHaveLength(5)
  })

  it('dentro de la meta lo dice distinto', () => {
    renderGate({ ok: true, data: gateResponseData({ withinTargetPct: 97.1 }) })
    expect(within(region('Desde que aparece en cámara')).getByText('Meta 95 % · dentro de la meta')).toBeInTheDocument()
  })

  it('sin aperturas medidas dice que todavía no hay y avisa las que quedaron sin tiempo', () => {
    renderGate({
      ok: true,
      data: gateResponseData({
        n: 0,
        medianMs: null,
        p95Ms: null,
        averageMs: null,
        withinTarget: 0,
        withinTargetPct: null,
        excluded: 3,
        stages: gateResponseData().stages.map((stage) => ({ ...stage, medianMs: null, p95Ms: null, averageMs: null })),
        total: { key: 'appear_to_confirm', medianMs: null, p95Ms: null, averageMs: null },
      }),
    })
    expect(screen.getByText(/Todavía no hay aperturas automáticas medidas en este período\./)).toHaveTextContent('3 aperturas quedaron sin el tiempo completo')
    expect(screen.queryByRole('list', { name: 'Tramos de la respuesta del portón' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Exportar/ })).not.toBeInTheDocument()
  })

  it('exportar llama al manejador', async () => {
    const { onExport } = renderGate({ ok: true, data: gateResponseData() })
    await userEvent.click(screen.getByRole('button', { name: 'Exportar respuesta del portón' }))
    expect(onExport).toHaveBeenCalledTimes(1)
  })

  it('si la sección falló ofrece reintentar', async () => {
    const { onRetry } = renderGate({ ok: false })
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})
