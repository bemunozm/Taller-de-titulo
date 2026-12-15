import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { makeNotification } from '@/test/notificationFixtures'
import { renderWithProviders } from '@/test/renderWithProviders'
import { NotificationRow } from './NotificationRow'

describe('NotificationRow', () => {
  const item = makeNotification({
    title: 'Llegó la visita',
    message: 'Llegó Ana (Uso 1/3). Visita peatonal. Unidad A-303.',
    data: { unitIdentifier: 'A-303' },
  })

  it('muestra la unidad como etiqueta y no la repite en el texto', () => {
    renderWithProviders(<NotificationRow item={item} nowMs={Date.now()} variant="panel" onOpen={vi.fn()} />)
    expect(screen.getByText('Unidad A-303')).toBeInTheDocument()
    expect(screen.getByText('Llegó Ana (Uso 1/3). Visita peatonal.')).toBeInTheDocument()
  })

  it('sin unidad no muestra etiqueta', () => {
    renderWithProviders(
      <NotificationRow item={makeNotification({ data: {} })} nowMs={Date.now()} variant="page" onOpen={vi.fn()} />,
    )
    expect(screen.queryByText(/^Unidad /)).not.toBeInTheDocument()
  })
})
