import { screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Las dos entradas se reemplazan por marcadores: aquí solo importa CUÁL carga `main.tsx` según la ruta.
vi.mock('./VisitorApp', () => ({ VisitorApp: () => <div data-testid="entry">visitor</div> }))
vi.mock('./AppRoot', () => ({ AppRoot: () => <div data-testid="entry">app</div> }))

describe('main: entrada según la ruta', () => {
  beforeEach(() => {
    vi.resetModules()
    document.body.innerHTML = '<div id="root"></div>'
  })

  it.each([
    ['/acceso/tok_AbC-123', 'visitor'],
    ['/acceso/tok_AbC-123/', 'visitor'],
    ['/acceso/', 'visitor'],
    ['/acceso', 'visitor'],
    ['/acceso-admin', 'app'],
    ['/accesos', 'app'],
    ['/', 'app'],
    ['/digital-concierge', 'app'],
    ['/digital-concierge/', 'app'],
    ['/settings/virtual-access', 'app'],
    ['/auth/login', 'app'],
  ])('%s carga la entrada %s', async (path, expected) => {
    window.history.pushState({}, '', path)
    await import('./main')
    expect(await screen.findByTestId('entry')).toHaveTextContent(expected)
  })
})
