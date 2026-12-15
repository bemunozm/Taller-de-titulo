import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { ThemeProvider } from '@/components/ThemeProvider'
import { MobileHeader } from '@/components/shell/MobileHeader'
import { UserMenu } from '@/components/shell/UserMenu'
import { accessUser } from '@/test/accessUsers'
import { renderWithProviders } from '@/test/renderWithProviders'
import { FeedbackProvider } from './FeedbackProvider'
import { useFeedbackPanel } from './feedbackPanelContext'

const api = vi.hoisted(() => ({
  getFeedbackAvailability: vi.fn<() => Promise<boolean>>(),
  sendFeedback: vi.fn<() => Promise<void>>(),
}))
vi.mock('@/api/FeedbackAPI', () => api)
const media = vi.hoisted(() => ({ desktop: false }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => media.desktop }))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    data: { ...accessUser('Residente', ['visits.read']), name: 'Ana Pérez', email: 'ana@example.com' },
    isLoading: false,
    isError: false,
    logout: vi.fn(),
  }),
}))
vi.mock('@/components/NotificationBell', () => ({ NotificationBell: () => <button type="button">Notificaciones</button> }))
vi.mock('@/components/profile/ProfileAvatar', () => ({ ProfileAvatar: () => <span>avatar</span> }))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

function renderShell(entry: 'mobile' | 'desktop') {
  media.desktop = entry === 'desktop'
  return renderWithProviders(
    <ThemeProvider>
      <FeedbackProvider>
        <Routes>
          <Route path="/" element={entry === 'mobile' ? <MobileHeader /> : <UserMenu extraItems={[]} />} />
        </Routes>
      </FeedbackProvider>
    </ThemeProvider>,
  )
}

async function openFeedbackFromMenu(user: ReturnType<typeof userEvent.setup>) {
  const trigger = await screen.findByRole('button', { name: 'Menú de la cuenta' })
  await user.click(trigger)
  await user.click(await screen.findByRole('button', { name: 'Enviar comentarios' }))
  await screen.findByRole('dialog', { name: 'Envíanos un comentario' })
  return trigger
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  api.getFeedbackAvailability.mockResolvedValue(true)
  api.sendFeedback.mockResolvedValue(undefined)
})

describe.each([
  ['la hoja del avatar en celular', 'mobile'],
  ['el menú del avatar en escritorio', 'desktop'],
] as const)('foco al cerrar los comentarios abiertos desde %s', (_label, entry) => {
  it('Escape devuelve el foco al botón "Menú de la cuenta"', async () => {
    const user = userEvent.setup()
    renderShell(entry)
    const trigger = await openFeedbackFromMenu(user)

    await user.keyboard('{Escape}')

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Envíanos un comentario' })).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('la × devuelve el foco al botón "Menú de la cuenta"', async () => {
    const user = userEvent.setup()
    renderShell(entry)
    const trigger = await openFeedbackFromMenu(user)

    // En jsdom la hoja del avatar nunca termina su transición de salida y deja la del panel como oculta.
    await user.click(screen.getAllByRole('button', { name: 'Cerrar', hidden: true }).at(-1) as HTMLElement)

    await waitFor(() => expect(trigger).toHaveFocus())
  })
})

describe('foco al cerrar los comentarios ya enviados', () => {
  it('"Cerrar" devuelve el foco al botón "Menú de la cuenta"', async () => {
    const user = userEvent.setup()
    renderShell('desktop')
    const trigger = await openFeedbackFromMenu(user)

    await user.type(screen.getByRole('textbox', { name: 'Tu comentario' }), 'Algo falla')
    await user.click(screen.getByRole('button', { name: 'Enviar' }))
    await screen.findByText('Gracias, recibimos tu comentario.')
    await user.click(screen.getAllByRole('button', { name: 'Cerrar' }).at(-1) as HTMLElement)

    await waitFor(() => expect(trigger).toHaveFocus())
  })
})

describe('foco al cerrar los comentarios abiertos desde una fila estable', () => {
  it('vuelve al elemento enfocado al abrir (p. ej. la fila de Mi perfil)', async () => {
    function Row() {
      const feedback = useFeedbackPanel()
      return (
        <button type="button" onClick={() => feedback.open()}>
          Fila de comentarios
        </button>
      )
    }
    media.desktop = true
    const user = userEvent.setup()
    renderWithProviders(
      <FeedbackProvider>
        <Row />
      </FeedbackProvider>,
    )

    const row = await screen.findByRole('button', { name: 'Fila de comentarios' })
    await user.click(row)
    await screen.findByRole('dialog', { name: 'Envíanos un comentario' })
    await user.click(screen.getByRole('button', { name: 'Cerrar' }))

    await waitFor(() => expect(row).toHaveFocus())
  })
})
