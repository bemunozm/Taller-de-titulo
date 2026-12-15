import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { accessUser } from '@/test/accessUsers'
import { makeAttention } from '@/test/homeFixtures'
import type { AttentionItem } from '@/types/home'
import { AttentionList } from './AttentionList'

const USER = accessUser('Administrador', ['admin.dashboard', 'detections.read', 'cameras.read', 'users.read', 'users.update'])

function renderList(items: AttentionItem[], onExpire?: () => void) {
  return render(
    <MemoryRouter>
      <AttentionList items={items} user={USER} onExpire={onExpire} />
    </MemoryRouter>,
  )
}

afterEach(() => {
  vi.useRealTimers()
})

describe('AttentionList: "Ver los otros N"', () => {
  it('con 5 pendientes oculta 2 en celular y el botón los abre y los vuelve a ocultar en el lugar', async () => {
    const user = userEvent.setup()
    renderList(makeAttention())

    const rows = screen.getAllByRole('listitem')
    expect(rows.map((row) => row.className.includes('max-lg:hidden'))).toEqual([false, false, false, true, true])
    const toggle = screen.getByRole('button', { name: 'Ver los otros 2' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveAttribute('aria-controls', 'home-attention-list')

    await user.click(toggle)
    expect(screen.getByRole('button', { name: 'Ver menos' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getAllByRole('listitem').some((row) => row.className.includes('max-lg:hidden'))).toBe(false)

    await user.click(screen.getByRole('button', { name: 'Ver menos' }))
    expect(screen.getAllByRole('listitem').filter((row) => row.className.includes('max-lg:hidden'))).toHaveLength(2)
  })

  it('con 3 pendientes o menos no hay botón', () => {
    renderList(makeAttention().slice(0, 3))
    expect(screen.queryByRole('button', { name: /Ver los otros/ })).not.toBeInTheDocument()
  })

  it('la cuenta del encabezado dice cuántos pendientes hay', () => {
    renderList(makeAttention())
    expect(screen.getByLabelText('5 pendientes')).toBeInTheDocument()
  })
})

describe('AttentionList: cuenta regresiva del vehículo pendiente', () => {
  const NOW = new Date('2026-12-09T18:00:00.000Z')

  function pending(secondsLeft: number): AttentionItem[] {
    return [
      {
        kind: 'vehicle-pending',
        severity: 'critical',
        since: new Date(NOW.getTime() - 60_000).toISOString(),
        ref: 'attempt-1',
        label: 'RTKB61',
        expiresAt: new Date(NOW.getTime() + secondsLeft * 1000).toISOString(),
      },
    ]
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
  })

  it('baja segundo a segundo, al llegar a 0 dice que venció (nunca negativos) y pide refrescar una sola vez', () => {
    const onExpire = vi.fn()
    renderList(pending(3), onExpire)

    const row = () => screen.getByRole('listitem')
    expect(within(row()).getByText(/se cierra en 3 s/)).toBeInTheDocument()
    expect(onExpire).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(within(row()).getByText(/se cierra en 1 s/)).toBeInTheDocument()
    expect(onExpire).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(row().textContent).toContain('ya venció')
    expect(row().textContent).not.toMatch(/-\d/)
    expect(row().textContent).not.toContain('se cierra en')
    expect(onExpire).toHaveBeenCalledTimes(1)

    // Pasan más segundos con el mismo pendiente: no vuelve a pedir ni muestra negativos.
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(row().textContent).not.toMatch(/-\d/)
    expect(onExpire).toHaveBeenCalledTimes(1)
  })

  it('un pendiente ya vencido al llegar también pide refrescar', () => {
    const onExpire = vi.fn()
    renderList(pending(-10), onExpire)
    expect(screen.getByRole('listitem').textContent).toContain('ya venció')
    expect(onExpire).toHaveBeenCalledTimes(1)
  })
})
