import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { VirtualAccessStatus } from '@/api/VirtualAccessAPI'
import { ApiError } from '@/helpers/httpErrors'
import { renderWithProviders } from '@/test/renderWithProviders'
import { VirtualAccessView } from './VirtualAccessView'

const api = vi.hoisted(() => ({
  getVirtualAccess: vi.fn<() => Promise<VirtualAccessStatus>>(),
  enableVirtualAccess: vi.fn<() => Promise<VirtualAccessStatus>>(),
  rotateVirtualAccess: vi.fn<() => Promise<VirtualAccessStatus>>(),
  disableVirtualAccess: vi.fn<() => Promise<VirtualAccessStatus>>(),
}))
vi.mock('@/api/VirtualAccessAPI', () => api)

// CI has no VITE_API_URL: the real client would throw on import.
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), request: vi.fn() } }))

// The entrance cameras have their own test (EntranceCamerasSection.test.tsx): here only whether they appear.
vi.mock('@/components/virtual-access/EntranceCamerasSection', () => ({
  EntranceCamerasSection: () => <section aria-label="Cámaras de la entrada (doble)" />,
}))

const permissionState = vi.hoisted(() => ({ granted: ['digital-concierge.virtual-access'] as string[] }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => permissionState.granted.includes(permission),
    hasAnyPermission: (...permissions: string[]) => permissions.some((permission) => permissionState.granted.includes(permission)),
  }),
}))

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('react-toastify', () => ({ toast: toastMock }))

const posterExport = vi.hoisted(() => ({ svgToPngBlob: vi.fn() }))
vi.mock('@/helpers/posterExport', () => posterExport)

const download = vi.hoisted(() => ({ saveBlobAsFile: vi.fn() }))
vi.mock('@/helpers/download', () => download)

// qrcode.react no deja el valor codificado en el DOM: el doble lo expone para comprobar la dirección.
vi.mock('qrcode.react', () => ({
  QRCodeSVG: ({ value, level }: { value: string; level: string }) => <svg data-testid="qr" data-value={value} data-level={level} />,
}))

const NAME = 'Condominio San Lorenzo'
const ACTIVE: VirtualAccessStatus = { enabled: true, condominiumName: NAME, accessToken: 'tokenAAAAAAAAAAAAAAAAAA', createdAt: '2026-12-10T15:00:00.000Z', rotatedAt: null }
const NEVER: VirtualAccessStatus = { enabled: false, condominiumName: NAME, accessToken: null, createdAt: null, rotatedAt: null }
const DISABLED: VirtualAccessStatus = { enabled: false, condominiumName: NAME, accessToken: null, createdAt: '2026-12-10T15:00:00.000Z', rotatedAt: null }

beforeEach(() => {
  vi.clearAllMocks()
  permissionState.granted = ['digital-concierge.virtual-access']
})

describe('VirtualAccessView: permisos', () => {
  it('sin el permiso del acceso por QR no pide nada ni muestra el afiche (solo digital-concierge.manage no basta)', () => {
    permissionState.granted = ['digital-concierge.manage']
    renderWithProviders(<VirtualAccessView />)

    expect(screen.getByText('No tienes permiso para ver esta pantalla')).toBeInTheDocument()
    expect(api.getVirtualAccess).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /activar/i })).not.toBeInTheDocument()
  })
})

describe('VirtualAccessView: cámaras de la entrada', () => {
  it('el administrador ve la sección de cámaras de la entrada; sin el permiso, no', () => {
    api.getVirtualAccess.mockReturnValue(new Promise(() => {}))
    const view = renderWithProviders(<VirtualAccessView />)
    expect(screen.getByRole('region', { name: 'Cámaras de la entrada (doble)' })).toBeInTheDocument()
    view.unmount()

    permissionState.granted = []
    renderWithProviders(<VirtualAccessView />)
    expect(screen.queryByRole('region', { name: 'Cámaras de la entrada (doble)' })).not.toBeInTheDocument()
  })
})

describe('VirtualAccessView: estados', () => {
  it('cargando muestra un estado accesible', () => {
    api.getVirtualAccess.mockReturnValue(new Promise(() => undefined))
    renderWithProviders(<VirtualAccessView />)
    expect(screen.getByRole('status')).toHaveTextContent('Cargando el acceso por QR')
  })

  it('error: explica y permite reintentar', async () => {
    api.getVirtualAccess.mockRejectedValueOnce(new ApiError('Sin conexión', null, null, null, true))
    api.getVirtualAccess.mockResolvedValueOnce(NEVER)
    const user = userEvent.setup()
    renderWithProviders(<VirtualAccessView />)

    expect(await screen.findByText('No pudimos cargar el acceso por QR')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(await screen.findByText('Aún no activas el acceso por QR')).toBeInTheDocument()
  })

  it('nunca activado: explica qué es y ofrece activarlo', async () => {
    api.getVirtualAccess.mockResolvedValue(NEVER)
    renderWithProviders(<VirtualAccessView />)

    expect(await screen.findByText('Aún no activas el acceso por QR')).toBeInTheDocument()
    expect(screen.getByText(/Es un QR impreso que pegas en la entrada/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Activar acceso por QR' })).toBeInTheDocument()
  })

  it('desactivado antes: avisa que el afiche viejo no sirve', async () => {
    api.getVirtualAccess.mockResolvedValue(DISABLED)
    renderWithProviders(<VirtualAccessView />)

    expect(await screen.findByText('El acceso por QR está desactivado')).toBeInTheDocument()
    expect(screen.getByText(/ya no funciona/)).toBeInTheDocument()
  })
})

describe('VirtualAccessView: activar', () => {
  it('activa y muestra el afiche con el estado que devuelve el servidor', async () => {
    api.getVirtualAccess.mockResolvedValue(NEVER)
    api.enableVirtualAccess.mockResolvedValue(ACTIVE)
    const user = userEvent.setup()
    renderWithProviders(<VirtualAccessView />)

    await user.click(await screen.findByRole('button', { name: 'Activar acceso por QR' }))

    expect(await screen.findByText('Activo')).toBeInTheDocument()
    expect(toastMock.success).toHaveBeenCalledWith('Acceso por QR activado')
    expect(screen.getByRole('button', { name: /imprimir afiche/i })).toBeInTheDocument()
  })

  it('si falla, avisa y deja intentar de nuevo', async () => {
    api.getVirtualAccess.mockResolvedValue(NEVER)
    api.enableVirtualAccess.mockRejectedValue(new ApiError('', 500))
    const user = userEvent.setup()
    renderWithProviders(<VirtualAccessView />)

    await user.click(await screen.findByRole('button', { name: 'Activar acceso por QR' }))

    await waitFor(() => expect(toastMock.error).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: 'Activar acceso por QR' })).toBeEnabled()
  })
})

describe('VirtualAccessView: afiche', () => {
  it('el QR codifica origen + /acceso/<token> y el afiche trae título, pasos y aviso de privacidad', async () => {
    api.getVirtualAccess.mockResolvedValue(ACTIVE)
    renderWithProviders(<VirtualAccessView />)

    const posters = await screen.findAllByRole('img', { name: 'Afiche del acceso por QR' })
    const poster = posters[0]
    expect(await within(poster).findByText('CONDOMINIO SAN LORENZO')).toBeInTheDocument()
    expect(within(poster).getByText('¿Vienes')).toBeInTheDocument()
    expect(within(poster).getByText('de visita?')).toBeInTheDocument()
    expect(within(poster).getByText('Escanea el QR con la')).toBeInTheDocument()
    expect(within(poster).getByText('Escribe el código que')).toBeInTheDocument()
    expect(within(poster).getByText('La puerta se abre')).toBeInTheDocument()
    expect(within(poster).getByText(`${window.location.host}/privacy-policy`)).toBeInTheDocument()
    // El nombre viene del estado del acceso: no se abre ninguna sesión pública para obtenerlo.
    expect(api.getVirtualAccess).toHaveBeenCalledTimes(1)
  })

  it('el valor del QR es origen + /acceso/<token>, con corrección de errores alta', async () => {
    api.getVirtualAccess.mockResolvedValue(ACTIVE)
    renderWithProviders(<VirtualAccessView />)

    const qrs = await screen.findAllByTestId('qr')
    for (const qr of qrs) {
      expect(qr).toHaveAttribute('data-value', `${window.location.origin}/acceso/${ACTIVE.accessToken}`)
      expect(qr).toHaveAttribute('data-level', 'H')
    }
    // Vista previa y copia de impresión llevan el mismo QR.
    expect(qrs).toHaveLength(2)
  })

  it('descarga el PNG con un nombre derivado del condominio', async () => {
    api.getVirtualAccess.mockResolvedValue(ACTIVE)
    posterExport.svgToPngBlob.mockResolvedValue(new Blob(['png'], { type: 'image/png' }))
    const user = userEvent.setup()
    renderWithProviders(<VirtualAccessView />)

    await screen.findAllByText('CONDOMINIO SAN LORENZO')
    await user.click(screen.getByRole('button', { name: /descargar png/i }))

    await waitFor(() => expect(download.saveBlobAsFile).toHaveBeenCalled())
    expect(posterExport.svgToPngBlob).toHaveBeenCalledWith(expect.anything(), 1800, 2500)
    expect(download.saveBlobAsFile.mock.calls[0][1]).toBe('afiche-acceso-qr-condominio-san-lorenzo.png')
  })

  it('imprimir abre el diálogo de impresión del navegador', async () => {
    api.getVirtualAccess.mockResolvedValue(ACTIVE)
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined)
    const user = userEvent.setup()
    renderWithProviders(<VirtualAccessView />)

    await user.click(await screen.findByRole('button', { name: /imprimir afiche/i }))
    expect(print).toHaveBeenCalledTimes(1)
  })
})

describe('VirtualAccessView: rotar y desactivar piden confirmación', () => {
  it('generar un afiche nuevo explica que el impreso deja de servir y solo rota al confirmar', async () => {
    api.getVirtualAccess.mockResolvedValue(ACTIVE)
    api.rotateVirtualAccess.mockResolvedValue({ ...ACTIVE, accessToken: 'tokenBBBBBBBBBBBBBBBBBB', rotatedAt: '2026-12-11T10:00:00.000Z' })
    const user = userEvent.setup()
    renderWithProviders(<VirtualAccessView />)

    await user.click(await screen.findByRole('button', { name: 'Generar un afiche nuevo' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/dejará de servir de inmediato/)).toBeInTheDocument()
    expect(api.rotateVirtualAccess).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Generar afiche nuevo' }))
    await waitFor(() => expect(api.rotateVirtualAccess).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getAllByTestId('qr')[0]).toHaveAttribute('data-value', expect.stringContaining('tokenBBBBBBBBBBBBBBBBBB')))
  })

  it('volver cierra el diálogo sin rotar', async () => {
    api.getVirtualAccess.mockResolvedValue(ACTIVE)
    const user = userEvent.setup()
    renderWithProviders(<VirtualAccessView />)

    await user.click(await screen.findByRole('button', { name: 'Generar un afiche nuevo' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Volver' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.rotateVirtualAccess).not.toHaveBeenCalled()
  })

  it('desactivar explica que el afiche dejará de funcionar y, al confirmar, vuelve al estado desactivado', async () => {
    api.getVirtualAccess.mockResolvedValue(ACTIVE)
    api.disableVirtualAccess.mockResolvedValue(DISABLED)
    const user = userEvent.setup()
    renderWithProviders(<VirtualAccessView />)

    await user.click(await screen.findByRole('button', { name: 'Desactivar' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/dejará de funcionar de inmediato/)).toBeInTheDocument()
    expect(api.disableVirtualAccess).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Desactivar' }))
    expect(await screen.findByText('El acceso por QR está desactivado')).toBeInTheDocument()
    expect(toastMock.success).toHaveBeenCalledWith('Acceso por QR desactivado')
  })
})
