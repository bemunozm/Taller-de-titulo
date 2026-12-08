import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { MyFamilyCard } from '@/components/resident-dashboard/MyFamilyCard'
import { renderWithProviders } from '@/test/renderWithProviders'

const FAMILY = { id: '11111111-1111-4111-8111-111111111111', name: 'Familia Rojas', active: true }

describe('MyFamilyCard (Residente)', () => {
  it('lista al miembro { id, name } sin línea de email vacía', () => {
    renderWithProviders(<MyFamilyCard family={FAMILY} members={[{ id: '22222222-2222-4222-8222-222222222222', name: 'Rosa Rojas' }]} />)

    const name = screen.getByText('Rosa Rojas')
    expect(name.parentElement?.querySelectorAll('p')).toHaveLength(1)
  })
})
