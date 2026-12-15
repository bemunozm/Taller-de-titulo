import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VERSION_CHECK_INTERVAL_MS, VERSION_CHECK_MIN_GAP_MS } from '@/helpers/appVersion'
import { reloadPage } from '@/helpers/reloadPage'
import { renderWithProviders } from '@/test/renderWithProviders'
import { AppUpdateNotice } from './AppUpdateNotice'

// `window.location.reload` no se puede reemplazar en jsdom: se mockea el módulo que lo envuelve.
vi.mock('@/helpers/reloadPage', () => ({ reloadPage: vi.fn() }))

const BUILD = 'build-a'
const fetchMock = vi.fn()

function deploy(version: string) {
  fetchMock.mockResolvedValue({ ok: true, json: () => Promise.resolve({ version }) })
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function becomeVisible() {
  setVisibility('visible')
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
  })
}

function renderNotice(route = '/visits') {
  return renderWithProviders(
    <>
      <nav>
        <Link to="/vehicles">Vehículos</Link>
        <Link to="/visits?sheet=new">Hoja</Link>
      </nav>
      <AppUpdateNotice />
    </>,
    { route },
  )
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.stubGlobal('__APP_VERSION__', BUILD)
  vi.stubGlobal('fetch', fetchMock)
  setVisibility('visible')
  deploy(BUILD)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  fetchMock.mockReset()
  vi.mocked(reloadPage).mockReset()
  Reflect.deleteProperty(document, 'visibilityState')
})

describe('AppUpdateNotice', () => {
  it('no muestra nada mientras la versión desplegada es la misma', async () => {
    renderNotice()
    await advance(VERSION_CHECK_INTERVAL_MS)

    expect(fetchMock).toHaveBeenCalledWith('/version.json', { cache: 'no-store' })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('avisa con un botón Actualizar cuando hay un build distinto', async () => {
    renderNotice()
    deploy('build-b')
    await advance(VERSION_CHECK_INTERVAL_MS)

    expect(screen.getByRole('status')).toHaveTextContent('Hay una versión nueva de Vigilia.')
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: 'Actualizar' }))
    expect(reloadPage).toHaveBeenCalledTimes(1)
  })

  it('detecta la versión al volver a ser visible la pestaña', async () => {
    renderNotice()
    await advance(VERSION_CHECK_MIN_GAP_MS)
    deploy('build-b')
    setVisibility('hidden')
    await advance(VERSION_CHECK_MIN_GAP_MS)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    await becomeVisible()

    expect(screen.getByRole('status')).toBeInTheDocument()
  })

  it('ignora los errores de red y el JSON inválido', async () => {
    renderNotice()
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    await advance(VERSION_CHECK_INTERVAL_MS)
    fetchMock.mockResolvedValue({ ok: true, json: () => Promise.reject(new SyntaxError('bad json')) })
    await advance(VERSION_CHECK_INTERVAL_MS)
    fetchMock.mockResolvedValue({ ok: false, json: () => Promise.resolve({ version: 'build-b' }) })
    await advance(VERSION_CHECK_INTERVAL_MS)

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('no consulta más de una vez por minuto', async () => {
    renderNotice()
    await becomeVisible()
    await becomeVisible()
    await becomeVisible()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await advance(VERSION_CHECK_MIN_GAP_MS)
    await becomeVisible()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('no consulta con la pestaña oculta', async () => {
    renderNotice()
    setVisibility('hidden')
    await advance(VERSION_CHECK_INTERVAL_MS * 2)

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('no recarga al navegar si no hay versión nueva', async () => {
    renderNotice()
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('link', { name: 'Vehículos' }))

    expect(reloadPage).not.toHaveBeenCalled()
  })

  it('recarga al cambiar de ruta cuando hay versión nueva', async () => {
    renderNotice()
    deploy('build-b')
    await advance(VERSION_CHECK_INTERVAL_MS)
    expect(reloadPage).not.toHaveBeenCalled()

    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('link', { name: 'Vehículos' }))

    expect(reloadPage).toHaveBeenCalledTimes(1)
  })

  it('no recarga si solo cambia la query (hojas y formularios abiertos)', async () => {
    renderNotice()
    deploy('build-b')
    await advance(VERSION_CHECK_INTERVAL_MS)

    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('link', { name: 'Hoja' }))

    expect(reloadPage).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toBeInTheDocument()
  })

  it('no hace nada en el kiosko', async () => {
    renderNotice('/digital-concierge')
    deploy('build-b')
    await advance(VERSION_CHECK_INTERVAL_MS * 2)

    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('en dev y tests (sin id de build) no consulta', async () => {
    vi.stubGlobal('__APP_VERSION__', undefined)
    renderNotice()
    await advance(VERSION_CHECK_INTERVAL_MS * 2)

    expect(fetchMock).not.toHaveBeenCalled()
  })
})
