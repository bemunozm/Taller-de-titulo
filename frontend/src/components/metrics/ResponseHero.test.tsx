import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { responseData } from '@/test/metricsFixtures'
import { ResponseHero } from './ResponseHero'

describe('ResponseHero', () => {
  it('dentro de la meta: porcentaje con coma, frase con la meta del servidor y datos clave', () => {
    render(<ResponseHero section={{ ok: true, data: responseData() }} onRetry={vi.fn()} />)

    expect(screen.getByRole('heading', { name: '¿El portón responde a tiempo?' })).toBeInTheDocument()
    expect(screen.getByText(/96,4/)).toBeInTheDocument()
    expect(screen.getByText('de las pasadas se resolvieron en menos de 5 segundos')).toBeInTheDocument()
    expect(screen.getByText('Dentro de la meta (95 %)')).toBeInTheDocument()
    expect(screen.getByText('1,8 s')).toBeInTheDocument()
    expect(screen.getByText('11,2 s')).toBeInTheDocument()
    expect(screen.getByText('1.284')).toBeInTheDocument()
    expect(screen.queryByText(/Revisa la cámara/)).not.toBeInTheDocument()
  })

  it('muestra la más rápida, lo normal, el promedio y la más lenta en una sola fila', () => {
    render(<ResponseHero section={{ ok: true, data: responseData() }} onRetry={vi.fn()} />)
    const labels = screen.getAllByRole('term').map((term) => term.textContent)
    expect(labels).toEqual(['La más rápida', 'Lo normal', 'Promedio', 'La más lenta', 'pasadas medidas'])
    expect(screen.getByText('La más rápida').closest('div')).toHaveTextContent('0,3 s')
    expect(screen.getByText('Promedio').closest('div')).toHaveTextContent('2,4 s')
  })

  it('sin promedio ni mínimo del servidor (versión anterior) no muestra esas dos cifras ni se rompe', () => {
    render(
      <ResponseHero section={{ ok: true, data: responseData({ averageMs: undefined, fastestMs: undefined }) }} onRetry={vi.fn()} />,
    )
    expect(screen.queryByText('Promedio')).not.toBeInTheDocument()
    expect(screen.queryByText('La más rápida')).not.toBeInTheDocument()
    expect(screen.getByText('Lo normal')).toBeInTheDocument()
  })

  it('usa targetMs y targetRate del servidor, no un 5 escrito a mano', () => {
    render(<ResponseHero section={{ ok: true, data: responseData({ targetMs: 3000, targetRate: 90, complianceRate: 92 }) }} onRetry={vi.fn()} />)
    expect(screen.getByText('de las pasadas se resolvieron en menos de 3 segundos')).toBeInTheDocument()
    expect(screen.getByText('Dentro de la meta (90 %)')).toBeInTheDocument()
    expect(screen.getByText('Meta: 3 s')).toBeInTheDocument()
  })

  it('bajo la meta: estado en ámbar y la cámara que concentra las pasadas lentas', () => {
    render(
      <ResponseHero
        section={{
          ok: true,
          data: responseData({ complianceRate: 88.1, slowestCamera: { id: 'c1', name: 'Portón 1', slowCount: 120 } }),
        }}
        onRetry={vi.fn()}
      />,
    )
    expect(screen.getByText('Bajo la meta (95 %)')).toBeInTheDocument()
    expect(screen.getByText('Revisa la cámara Portón 1: concentra las pasadas lentas.')).toBeInTheDocument()
    expect(screen.queryByText(/crítico/i)).not.toBeInTheDocument()
  })

  it('bajo la meta sin cámara identificada no inventa una', () => {
    render(<ResponseHero section={{ ok: true, data: responseData({ complianceRate: 88.1 }) }} onRetry={vi.fn()} />)
    expect(screen.getByText('Bajo la meta (95 %)')).toBeInTheDocument()
    expect(screen.queryByText(/Revisa la cámara/)).not.toBeInTheDocument()
  })

  it('sin pasadas: no muestra porcentaje ni estado, solo que todavía no hay datos', () => {
    render(
      <ResponseHero
        section={{
          ok: true,
          data: responseData({
            measured: 0,
            withinTarget: 0,
            complianceRate: null,
            typicalMs: null,
            slowestMs: null,
            buckets: responseData().buckets.map((bucket) => ({ ...bucket, count: 0 })),
          }),
        }}
        onRetry={vi.fn()}
      />,
    )
    expect(screen.getByText('Todavía no hay pasadas en este período.')).toBeInTheDocument()
    expect(screen.queryByText(/%/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Dentro de la meta|Bajo la meta/)).not.toBeInTheDocument()
    expect(screen.queryByText('Meta: 5 s')).not.toBeInTheDocument()
  })

  it('histograma: 5 tramos, el de más de 5 s distinto, y la tabla para lectores de pantalla', () => {
    render(<ResponseHero section={{ ok: true, data: responseData() }} onRetry={vi.fn()} />)
    const chart = screen.getByRole('img', { name: /Cuánto tardó cada pasada/ })
    expect(chart).toHaveAccessibleName(/menos de 1 s: 412.*más de 5 s: 46.*Meta: 5 s/)
    const table = screen.getByRole('table', { name: 'Cuánto tardó cada pasada' })
    expect(within(table).getAllByRole('row')).toHaveLength(6)
    expect(within(table).getByRole('cell', { name: 'más de 5 s' })).toBeInTheDocument()
  })

  it('sección fallida: mensaje y Reintentar, sin tumbar el título', async () => {
    const onRetry = vi.fn()
    render(<ResponseHero section={{ ok: false }} onRetry={onRetry} />)
    expect(screen.getByRole('heading', { name: '¿El portón responde a tiempo?' })).toBeInTheDocument()
    expect(screen.getByText('No pudimos cargar esta parte.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})
