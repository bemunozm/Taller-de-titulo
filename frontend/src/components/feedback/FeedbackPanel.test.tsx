import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { ApiError } from '@/helpers/httpErrors'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { FeedbackPayload } from '@/types/feedback'
import { FeedbackPanel } from './FeedbackPanel'
import { FeedbackProvider } from './FeedbackProvider'
import { useFeedbackPanel } from './feedbackPanelContext'

const api = vi.hoisted(() => ({
  getFeedbackAvailability: vi.fn<() => Promise<boolean>>(),
  sendFeedback: vi.fn<(payload: FeedbackPayload) => Promise<void>>(),
}))
vi.mock('@/api/FeedbackAPI', () => api)
const media = vi.hoisted(() => ({ desktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ useIsDesktop: () => media.desktop }))

function renderPanel(onClose = vi.fn(), route = '/visits?x=1#h') {
  return {
    onClose,
    ...renderWithProviders(
      <Routes>
        <Route path="*" element={<FeedbackPanel open onClose={onClose} />} />
      </Routes>,
      { route },
    ),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  media.desktop = true
  api.sendFeedback.mockResolvedValue(undefined)
})

describe('FeedbackPanel', () => {
  it('muestra el título, la bajada, los tres tipos, el contador, la casilla marcada y la nota', async () => {
    renderPanel()

    expect(await screen.findByRole('dialog', { name: 'Envíanos un comentario' })).toBeInTheDocument()
    expect(screen.getByText('Cuéntanos qué funciona mal o qué mejorarías. Lo lee el equipo de Vigilia.')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Algo no funciona' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: 'Una idea' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Otro' })).toBeInTheDocument()
    expect(screen.getByText('0 / 2000')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Incluir información técnica (pantalla y navegador)' })).toBeChecked()
    expect(screen.getByText('No incluyas contraseñas ni datos de otras personas.')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Tu comentario' })).toHaveAttribute('maxlength', '2000')
  })

  it('envía el tipo, el texto y el contexto técnico (ruta sin query ni hash, ventana, navegador)', async () => {
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole('radio', { name: 'Una idea' }))
    await user.type(screen.getByRole('textbox', { name: 'Tu comentario' }), '  Sería útil ver el historial  ')
    expect(screen.getByText('31 / 2000')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Enviar' }))

    await waitFor(() => expect(api.sendFeedback).toHaveBeenCalledTimes(1))
    const sent = api.sendFeedback.mock.calls[0]?.[0] as FeedbackPayload
    expect(sent.category).toBe('idea')
    expect(sent.message).toBe('Sería útil ver el historial')
    expect(sent.context?.path).toBe('/visits')
    expect(sent.context?.viewport).toMatch(/^\d+x\d+$/)
    expect(sent.context?.userAgent).toBe(navigator.userAgent.slice(0, 300))
    expect(Object.keys(sent)).toEqual(['category', 'message', 'context'])
  })

  it('sin la casilla no envía contexto', async () => {
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole('checkbox', { name: /Incluir información técnica/ }))
    await user.type(screen.getByRole('textbox', { name: 'Tu comentario' }), 'Hola')
    await user.click(screen.getByRole('button', { name: 'Enviar' }))

    await waitFor(() => expect(api.sendFeedback).toHaveBeenCalled())
    expect(api.sendFeedback.mock.calls[0]?.[0]).toEqual({ category: 'problem', message: 'Hola' })
  })

  it('un texto vacío no se envía y lo dice', async () => {
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole('button', { name: 'Enviar' }))

    expect(await screen.findByText('Escribe tu comentario antes de enviar.')).toBeInTheDocument()
    expect(api.sendFeedback).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: 'Tu comentario' })).toHaveFocus()
  })

  it('tras enviar muestra el agradecimiento sin promesas de plazo y "Cerrar" cierra', async () => {
    const user = userEvent.setup()
    const { onClose } = renderPanel()

    await user.type(await screen.findByRole('textbox', { name: 'Tu comentario' }), 'Algo falla')
    await user.click(screen.getByRole('button', { name: 'Enviar' }))

    expect(await screen.findByText('Gracias, recibimos tu comentario.')).toBeInTheDocument()
    expect(screen.queryByText(/días|horas|plazo/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: 'Cerrar' }).at(-1) as HTMLElement)
    expect(onClose).toHaveBeenCalled()
  })

  it.each([
    [429, 'Enviaste varios comentarios seguidos. Inténtalo de nuevo más tarde.'],
    [502, 'No pudimos enviar tu comentario. Inténtalo de nuevo en unos minutos.'],
    [503, 'El envío de comentarios no está disponible.'],
  ])('un %i muestra el mensaje del servidor en el formulario y conserva el texto', async (status, message) => {
    api.sendFeedback.mockRejectedValueOnce(new ApiError(message, status))
    const user = userEvent.setup()
    renderPanel()

    await user.type(await screen.findByRole('textbox', { name: 'Tu comentario' }), 'Mi texto')
    await user.click(screen.getByRole('button', { name: 'Enviar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByRole('textbox', { name: 'Tu comentario' })).toHaveValue('Mi texto')
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeEnabled()
  })

  it('un error genérico del servidor se reemplaza por un texto propio', async () => {
    api.sendFeedback.mockRejectedValueOnce(new ApiError('Bad Gateway', 502))
    const user = userEvent.setup()
    renderPanel()

    await user.type(await screen.findByRole('textbox', { name: 'Tu comentario' }), 'Hola')
    await user.click(screen.getByRole('button', { name: 'Enviar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Por ahora no podemos recibir comentarios')
  })

  it('en celular es una hoja inferior con el mismo contenido', async () => {
    media.desktop = false
    renderPanel()

    expect(await screen.findByRole('dialog', { name: 'Envíanos un comentario' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Otro' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeInTheDocument()
  })
})

function Opener() {
  const { available, open } = useFeedbackPanel()
  return available ? (
    <button type="button" onClick={() => open()}>
      Enviar comentarios
    </button>
  ) : (
    <p>sin comentarios</p>
  )
}

describe('FeedbackProvider: disponibilidad', () => {
  it('con enabled=true ofrece abrir el panel', async () => {
    api.getFeedbackAvailability.mockResolvedValue(true)
    const user = userEvent.setup()
    renderWithProviders(
      <FeedbackProvider>
        <Opener />
      </FeedbackProvider>,
    )

    await user.click(await screen.findByRole('button', { name: 'Enviar comentarios' }))

    expect(await screen.findByRole('dialog', { name: 'Envíanos un comentario' })).toBeInTheDocument()
  })

  it.each([
    ['enabled=false', () => api.getFeedbackAvailability.mockResolvedValue(false)],
    ['la consulta falla', () => api.getFeedbackAvailability.mockRejectedValue(new Error('boom'))],
  ])('con %s no se ofrece en ningún lugar', async (_name, arrange) => {
    arrange()
    renderWithProviders(
      <FeedbackProvider>
        <Opener />
      </FeedbackProvider>,
    )

    await waitFor(() => expect(api.getFeedbackAvailability).toHaveBeenCalled())
    expect(screen.getByText('sin comentarios')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Enviar comentarios' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
