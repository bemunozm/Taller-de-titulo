import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { UsersRedirect } from './UsersRedirect'

function Destination() {
  const { pathname, search } = useLocation()
  return <p>{`${pathname}${search}`}</p>
}

describe('UsersRedirect', () => {
  it('/users lleva a /settings/users y conserva el estado de la URL', () => {
    render(
      <MemoryRouter initialEntries={['/users?user=abc&status=pending']}>
        <Routes>
          <Route path="/users" element={<UsersRedirect />} />
          <Route path="/settings/users" element={<Destination />} />
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.getByText('/settings/users?user=abc&status=pending')).toBeInTheDocument()
  })
})
