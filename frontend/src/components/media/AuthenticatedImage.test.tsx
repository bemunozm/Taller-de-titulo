import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ApiError } from '@/helpers/httpErrors'
import { imageBlob } from '@/test/imageBlob'
import { renderWithProviders } from '@/test/renderWithProviders'
import { AuthenticatedImage } from './AuthenticatedImage'

const mediaApi = vi.hoisted(() => ({ fetchImageBlob: vi.fn<(path: string) => Promise<Blob>>() }))
vi.mock('@/api/MediaAPI', () => mediaApi)

const downloadHelper = vi.hoisted(() => ({ saveBlobAsFile: vi.fn() }))
vi.mock('@/helpers/download', () => downloadHelper)

const PATH = '/anomalies/a-1/snapshot'

beforeEach(() => {
  vi.clearAllMocks()
  mediaApi.fetchImageBlob.mockResolvedValue(imageBlob())
})

describe('AuthenticatedImage', () => {
  it('muestra la imagen con su alt real una vez cargada', async () => {
    renderWithProviders(<AuthenticatedImage path={PATH} alt="Captura de la cámara" />)

    const image = await screen.findByRole('img', { name: 'Captura de la cámara' })
    expect(image).toHaveAttribute('src', expect.stringMatching(/^blob:/))
  })

  it('mientras carga avisa con un estado accesible', async () => {
    mediaApi.fetchImageBlob.mockReturnValue(new Promise(() => undefined))
    renderWithProviders(<AuthenticatedImage path={PATH} alt="Captura" />)

    expect(await screen.findByRole('status')).toHaveTextContent('Cargando imagen…')
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  it('sin ruta muestra el aviso de "sin imagen" y no pide nada', () => {
    renderWithProviders(<AuthenticatedImage path={null} alt="Captura" emptyMessage="Este evento no tiene foto" />)

    expect(screen.getByRole('status')).toHaveTextContent('Este evento no tiene foto')
    expect(mediaApi.fetchImageBlob).not.toHaveBeenCalled()
  })

  it('si falla avisa con role=alert y permite reintentar', async () => {
    mediaApi.fetchImageBlob.mockRejectedValueOnce(new ApiError('Sin conexión', null))
    const user = userEvent.setup()
    renderWithProviders(<AuthenticatedImage path={PATH} alt="Captura" />)

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo cargar la imagen.')
    await user.click(screen.getByRole('button', { name: 'Reintentar' }))

    expect(await screen.findByRole('img', { name: 'Captura' })).toBeInTheDocument()
  })

  it('un 404 dice que la imagen ya no está disponible, sin botón de reintentar', async () => {
    mediaApi.fetchImageBlob.mockRejectedValue(new ApiError('La imagen ya no está disponible', 404))
    renderWithProviders(<AuthenticatedImage path={PATH} alt="Captura" />)

    expect(await screen.findByText('La imagen ya no está disponible.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
  })

  it('renderPlaceholder reemplaza los avisos por defecto', async () => {
    renderWithProviders(
      <AuthenticatedImage
        path={null}
        alt="Captura"
        renderPlaceholder={({ status }) => <p>estado personalizado: {status}</p>}
      />,
    )

    expect(screen.getByText('estado personalizado: empty')).toBeInTheDocument()
  })

  it('no ampliable: la imagen no es un botón', async () => {
    renderWithProviders(<AuthenticatedImage path={PATH} alt="Captura" />)

    await screen.findByRole('img', { name: 'Captura' })
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('ampliable: abre un diálogo con la misma imagen y la descarga con un nombre claro, sin pedirla otra vez', async () => {
    const user = userEvent.setup()
    renderWithProviders(<AuthenticatedImage path={PATH} alt="Captura" expandable downloadName="alerta-a-1" />)

    await user.click(await screen.findByRole('button', { name: 'Ampliar imagen: Captura' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('img', { name: 'Captura' })).toHaveAttribute('src', expect.stringMatching(/^blob:/))

    await user.click(within(dialog).getByRole('button', { name: /Descargar/ }))

    expect(downloadHelper.saveBlobAsFile).toHaveBeenCalledTimes(1)
    const [blob, filename] = downloadHelper.saveBlobAsFile.mock.calls[0] as [Blob, string]
    expect(blob.type).toBe('image/jpeg')
    expect(filename).toBe('alerta-a-1.jpg')
    expect(mediaApi.fetchImageBlob).toHaveBeenCalledTimes(1)
  })
})
