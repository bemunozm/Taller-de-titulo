import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { VisitorApp } from './VisitorApp'
import { ACCESS_GONE_MESSAGE } from '@/helpers/visitorMessages'

// Sin `VITE_API_URL` (CI) el cliente real no se puede cargar; sin token tampoco debe llamarse.
const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

describe('VisitorApp: ruta sin token', () => {
  it.each(['/acceso', '/acceso/'])('%s muestra el acceso no disponible, sin abrir sesión', (path) => {
    window.history.pushState({}, '', path)
    render(<VisitorApp />)
    expect(screen.getByText(ACCESS_GONE_MESSAGE.title)).toBeInTheDocument()
    expect(apiMock.post).not.toHaveBeenCalled()
    expect(apiMock.get).not.toHaveBeenCalled()
  })
})
