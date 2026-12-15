import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { ThemeProvider } from '@/components/ThemeProvider'
import { FeedbackPanelContext } from '@/components/feedback/feedbackPanelContext'
import { renderWithProviders } from '@/test/renderWithProviders'
import { accessUser } from '@/test/accessUsers'
import { MobileHeader } from './MobileHeader'

const authState = vi.hoisted(() => ({ user: null as unknown, logout: vi.fn() }))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ data: authState.user, isLoading: false, isError: false, logout: authState.logout }),
}))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => false }))
vi.mock('@/components/NotificationBell', () => ({ NotificationBell: () => <button type="button">Notificaciones</button> }))
vi.mock('@/components/profile/ProfileAvatar', () => ({ ProfileAvatar: () => <span>avatar</span> }))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const openFeedback = vi.fn()

function renderHeader(feedback: boolean) {
  return renderWithProviders(
    <ThemeProvider>
      <FeedbackPanelContext.Provider value={{ available: feedback, open: openFeedback }}>
        <Routes>
          <Route path="/" element={<MobileHeader />} />
          <Route path="/my-profile" element={<h1>Mi perfil</h1>} />
        </Routes>
      </FeedbackPanelContext.Provider>
    </ThemeProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  authState.user = { ...accessUser('Residente', ['visits.read']), name: 'Ana Pérez', email: 'ana@example.com' }
  authState.logout.mockResolvedValue(undefined)
})

describe('MobileHeader: hoja del avatar', () => {
  it('tocar el avatar abre una hoja (no navega) con cuenta, política, tema con etiquetas y cerrar sesión', async () => {
    const user = userEvent.setup()
    renderHeader(true)

    await user.click(screen.getByRole('button', { name: 'Menú de la cuenta' }))

    const sheet = await screen.findByRole('dialog')
    expect(within(sheet).getByText('Ana Pérez')).toBeInTheDocument()
    expect(within(sheet).getByText('ana@example.com')).toBeInTheDocument()
    expect(within(sheet).getByRole('link', { name: 'Mi perfil' })).toHaveAttribute('href', '/my-profile')
    expect(within(sheet).getByRole('link', { name: 'Política de privacidad' })).toHaveAttribute('href', '/privacy-policy')
    expect(within(sheet).getByRole('link', { name: 'Términos' })).toHaveAttribute('href', '/legal/terminos')
    expect(within(sheet).getByRole('link', { name: 'Documentos legales' })).toHaveAttribute('href', '/legal')
    expect(within(sheet).getByRole('button', { name: 'Enviar comentarios' })).toBeInTheDocument()
    for (const label of ['Claro', 'Oscuro', 'Sistema']) {
      expect(within(sheet).getByRole('radio', { name: label })).toHaveTextContent(label)
    }
    expect(within(sheet).getByRole('button', { name: 'Cerrar sesión' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Mi perfil' })).not.toBeInTheDocument()
  })

  it('la barra ya no tiene botón de tema', () => {
    renderHeader(false)

    expect(screen.queryByRole('button', { name: /Cambiar a tema/ })).not.toBeInTheDocument()
  })

  it('sin comentarios disponibles la hoja no los ofrece', async () => {
    const user = userEvent.setup()
    renderHeader(false)

    await user.click(screen.getByRole('button', { name: 'Menú de la cuenta' }))

    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Enviar comentarios' })).not.toBeInTheDocument()
  })

  it('"Enviar comentarios" cierra la hoja y abre el panel', async () => {
    const user = userEvent.setup()
    renderHeader(true)

    await user.click(screen.getByRole('button', { name: 'Menú de la cuenta' }))
    await user.click(await screen.findByRole('button', { name: 'Enviar comentarios' }))

    expect(openFeedback).toHaveBeenCalledTimes(1)
  })

  it('cambiar el tema desde la hoja lo aplica y lo guarda', async () => {
    const user = userEvent.setup()
    renderHeader(false)

    await user.click(screen.getByRole('button', { name: 'Menú de la cuenta' }))
    await user.click(await screen.findByRole('radio', { name: 'Oscuro' }))

    expect(document.documentElement).toHaveClass('dark')
    expect(window.localStorage.getItem('vigilia-theme')).toBe('dark')
  })
})
