import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { ThemeProvider } from '@/components/ThemeProvider'
import Router from './router'

function httpError(status: number): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data: { message: 'Unauthorized' } }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

// Visitante sin sesión: toda llamada a la API responde 401 (`getUser` usa `api(url)`).
const axiosMock = vi.hoisted(() => {
  const reject = async () => {
    throw new Error('sin sesión')
  }
  const api = Object.assign(vi.fn(reject), { get: vi.fn(reject), post: vi.fn(reject), request: vi.fn(reject) })
  const authApi = { get: vi.fn(reject), post: vi.fn(reject) }
  return { api, authApi }
})
vi.mock('@/lib/axios', () => ({ default: axiosMock.api, authApi: axiosMock.authApi }))

function renderAt(path: string) {
  window.history.pushState({}, '', path)
  const queryClient = createTestQueryClient()
  render(
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <Router />
      </QueryClientProvider>
    </ThemeProvider>,
  )
  return { queryClient }
}

/** Espera a que `useAuth` termine (con su reintento) y a que corran los efectos que redirigen. */
async function waitForSessionCheck(queryClient: ReturnType<typeof createTestQueryClient>): Promise<void> {
  await waitFor(() => expect(queryClient.getQueryState(['user'])?.status).toBe('error'), { timeout: 4_000 })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
}

beforeEach(() => {
  const unauthorized = httpError(401)
  axiosMock.api.mockRejectedValue(unauthorized)
  axiosMock.api.get.mockRejectedValue(unauthorized)
  axiosMock.api.post.mockRejectedValue(unauthorized)
})

afterEach(() => {
  vi.unstubAllGlobals()
  window.history.pushState({}, '', '/')
})

describe('Router: documentos legales públicos (Ley 21.719, art. 14 ter)', () => {
  it('/privacy-policy se ve sin sesión y no redirige al login', async () => {
    const { queryClient } = renderAt('/privacy-policy')

    // Se ve sin el "Verificando permisos..." de ProtectedRoute (los textos cargan bajo demanda, en su propio paquete).
    expect(await screen.findByRole('heading', { level: 1, name: /Política de privacidad/ })).toBeInTheDocument()
    expect(screen.queryByText('Verificando permisos...')).not.toBeInTheDocument()

    // Y sigue ahí cuando `useAuth` ya dio la sesión por inexistente.
    await waitForSessionCheck(queryClient)
    expect(window.location.pathname).toBe('/privacy-policy')
    expect(screen.getByRole('heading', { level: 1, name: /Política de privacidad/ })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Iniciar sesión' })).not.toBeInTheDocument()
  })

  it('/legal lista los documentos y cada uno se ve sin sesión, en su propia ruta', async () => {
    const { queryClient } = renderAt('/legal')
    expect(await screen.findByRole('heading', { level: 1, name: 'Documentos legales' })).toBeInTheDocument()
    await waitForSessionCheck(queryClient)
    expect(window.location.pathname).toBe('/legal')
    expect(screen.getByRole('heading', { level: 1, name: 'Documentos legales' })).toBeInTheDocument()
  })

  it.each([
    ['/legal/terminos', /Términos y Condiciones de Uso/],
    ['/legal/condominios', /Condiciones del Servicio Vigilia para Condominios/],
    ['/legal/contrato-de-encargo', /Contrato de Encargo de Tratamiento/],
    ['/legal/autorizacion-biometrica', /Autorización para el tratamiento de mi rostro/],
    ['/legal/avisos', /Avisos y carteles de privacidad/],
    ['/legal/confidencialidad', /Compromiso de Confidencialidad/],
  ])('%s es pública: se ve sin sesión y no redirige al login', async (path, title) => {
    const { queryClient } = renderAt(path)

    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument()
    await waitForSessionCheck(queryClient)
    expect(window.location.pathname).toBe(path)
    expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument()
  })

  it('una ruta protegida sin sesión sí redirige al login (control del test anterior)', async () => {
    const { queryClient } = renderAt('/my-profile')

    await waitForSessionCheck(queryClient)
    expect(window.location.pathname).toBe('/auth/login')
  })

  it('el detalle de anomalía es una ruta protegida: sin sesión redirige al login', async () => {
    const { queryClient } = renderAt('/traceability/anomalies/11111111-1111-4111-8111-111111111111')

    await waitForSessionCheck(queryClient)
    expect(window.location.pathname).toBe('/auth/login')
  })

  it('el login enlaza la política', async () => {
    renderAt('/auth/login')

    expect(await screen.findByRole('heading', { name: 'Iniciar sesión' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Política de privacidad' })).toHaveAttribute('href', '/privacy-policy')
    expect(screen.getByRole('link', { name: 'Términos' })).toHaveAttribute('href', '/legal/terminos')
    expect(screen.getByRole('link', { name: 'Documentos legales' })).toHaveAttribute('href', '/legal')
  })
})
