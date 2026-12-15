import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { ThemeProvider } from '@/components/ThemeProvider'
import { FeedbackPanelContext } from '@/components/feedback/feedbackPanelContext'
import { renderWithProviders } from '@/test/renderWithProviders'
import { accessUser, ADMIN_PERMISSIONS } from '@/test/accessUsers'
import { visibleNavItems } from '@/navigation/navItems'
import { UserMenu } from './UserMenu'

const authState = vi.hoisted(() => ({ user: null as unknown, logout: vi.fn() }))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ data: authState.user, isLoading: false, isError: false, logout: authState.logout }),
}))
vi.mock('@/components/profile/ProfileAvatar', () => ({ ProfileAvatar: () => <span>avatar</span> }))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const openFeedback = vi.fn()

function renderMenu({ feedback }: { feedback: boolean }) {
  const user = authState.user as ReturnType<typeof accessUser>
  const extra = visibleNavItems(user).filter((item) => item.placement === 'secondary')
  return renderWithProviders(
    <ThemeProvider>
      <FeedbackPanelContext.Provider value={{ available: feedback, open: openFeedback }}>
        <Routes>
          <Route path="/" element={<UserMenu extraItems={extra} />} />
          <Route path="/auth/login" element={<h1>Pantalla de login</h1>} />
        </Routes>
      </FeedbackPanelContext.Provider>
    </ThemeProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  authState.user = {
    ...accessUser('Administrador', ADMIN_PERMISSIONS),
    name: 'Camila Rojas',
    email: 'camila@example.com',
  }
  authState.logout.mockResolvedValue(undefined)
})

describe('UserMenu', () => {
  it('abre un panel con cabecera, perfil, avisos, secciones extra, política, tema y cerrar sesión', async () => {
    const user = userEvent.setup()
    renderMenu({ feedback: true })

    expect(screen.queryByText('camila@example.com')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Menú de la cuenta' }))

    expect(screen.getByText('Camila Rojas')).toBeInTheDocument()
    expect(screen.getByText('camila@example.com')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Mi perfil' })).toHaveAttribute('href', '/my-profile')
    expect(screen.getByRole('link', { name: 'Avisos' })).toHaveAttribute('href', '/my-profile#avisos')
    expect(screen.getByRole('link', { name: 'Trazabilidad' })).toHaveAttribute('href', '/traceability')
    expect(screen.getByRole('link', { name: 'Política de privacidad' })).toHaveAttribute('href', '/privacy-policy')
    expect(screen.getByRole('link', { name: 'Términos' })).toHaveAttribute('href', '/legal/terminos')
    expect(screen.getByRole('link', { name: 'Documentos legales' })).toHaveAttribute('href', '/legal')
    expect(screen.getByRole('button', { name: 'Enviar comentarios' })).toBeInTheDocument()
    expect(screen.getByRole('radiogroup', { name: 'Tema' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cerrar sesión' })).toBeInTheDocument()
  })

  it('el panel tiene fondo opaco (sin vidrio esmerilado)', async () => {
    const user = userEvent.setup()
    renderMenu({ feedback: false })

    await user.click(screen.getByRole('button', { name: 'Menú de la cuenta' }))

    const panel = screen.getByRole('link', { name: 'Mi perfil' }).closest('[id^="headlessui-popover-panel"]') as HTMLElement
    expect(panel.className).toContain('bg-surface')
    expect(panel.className).not.toMatch(/backdrop-blur|bg-surface\//)
  })

  it('sin comentarios disponibles no ofrece "Enviar comentarios"', async () => {
    const user = userEvent.setup()
    renderMenu({ feedback: false })

    await user.click(screen.getByRole('button', { name: 'Menú de la cuenta' }))

    expect(screen.queryByRole('button', { name: 'Enviar comentarios' })).not.toBeInTheDocument()
  })

  it('"Enviar comentarios" cierra el menú y abre el panel', async () => {
    const user = userEvent.setup()
    renderMenu({ feedback: true })

    await user.click(screen.getByRole('button', { name: 'Menú de la cuenta' }))
    await user.click(screen.getByRole('button', { name: 'Enviar comentarios' }))

    expect(openFeedback).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(screen.queryByRole('radiogroup', { name: 'Tema' })).not.toBeInTheDocument())
  })

  it('el control de tema cambia y guarda la preferencia sin cerrar el menú', async () => {
    const user = userEvent.setup()
    renderMenu({ feedback: false })

    await user.click(screen.getByRole('button', { name: 'Menú de la cuenta' }))
    await user.click(within(screen.getByRole('radiogroup', { name: 'Tema' })).getByRole('radio', { name: 'Oscuro' }))

    expect(document.documentElement).toHaveClass('dark')
    expect(window.localStorage.getItem('vigilia-theme')).toBe('dark')
    expect(screen.getByRole('radiogroup', { name: 'Tema' })).toBeInTheDocument()
  })

  it('cerrar sesión cierra, avisa y lleva al login', async () => {
    const user = userEvent.setup()
    renderMenu({ feedback: false })

    await user.click(screen.getByRole('button', { name: 'Menú de la cuenta' }))
    await user.click(screen.getByRole('button', { name: 'Cerrar sesión' }))

    await vi.waitFor(() => expect(authState.logout).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('heading', { name: 'Pantalla de login' })).toBeInTheDocument()
  })
})
