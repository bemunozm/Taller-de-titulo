import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { fetchImageBlob } from '@/api/MediaAPI'
import { ApiError } from '@/helpers/httpErrors'
import { mediaQueryKey } from '@/helpers/mediaPaths'

/** Las fotos de evidencia no cambian: se reutilizan al navegar entre vistas. */
const IMAGE_STALE_MS = 10 * 60_000
/** Un Blob HD pesa cientos de KB: no se retiene sin observadores más de 5 minutos. */
const IMAGE_GC_MS = 5 * 60_000

export type AuthenticatedImageStatus = 'empty' | 'loading' | 'ready' | 'error' | 'not-found'

export interface AuthenticatedImage {
  status: AuthenticatedImageStatus
  /** Object URL listo para un `<img src>`; `null` mientras no esté `ready`. */
  src: string | null
  /** Bytes de la imagen (para descargarla); `null` mientras no esté `ready`. */
  blob: Blob | null
  error: Error | null
  retry: () => void
}

interface ObjectUrl {
  blob: Blob
  url: string
}

/**
 * Carga una imagen protegida por sesión y entrega un object URL.
 *
 * - `path` `null`/`undefined` = el recurso no tiene imagen: no se hace ninguna
 *   petición y el estado es `empty`.
 * - La caché de react-query (`['media', path]`) guarda el Blob, no la URL: cada
 *   componente crea su propio object URL al montar y lo revoca al desmontar o al
 *   cambiar de imagen, así ningún consumidor puede quedar con una URL revocada
 *   por otro y no hay URLs huérfanas.
 * - Para refrescar una imagen cuya ruta no cambia (foto de perfil) basta
 *   invalidar `mediaQueryKey(path)`.
 */
export function useAuthenticatedImage(path: string | null | undefined): AuthenticatedImage {
  const enabled = typeof path === 'string' && path !== ''
  const query = useQuery({
    queryKey: mediaQueryKey(path ?? ''),
    queryFn: ({ signal }) => fetchImageBlob(path as string, signal),
    enabled,
    // Un 404/403 no se arregla reintentando; un fallo de red se reintenta a mano.
    retry: false,
    staleTime: IMAGE_STALE_MS,
    gcTime: IMAGE_GC_MS,
    refetchOnWindowFocus: false,
  })

  const blob = enabled ? (query.data ?? null) : null
  const [objectUrl, setObjectUrl] = useState<ObjectUrl | null>(null)

  useEffect(() => {
    if (!blob) return undefined
    const url = URL.createObjectURL(blob)
    setObjectUrl({ blob, url })
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [blob])

  // Una URL solo vale para el Blob con que se creó: tras un cambio de imagen no se
  // sirve la anterior (ya revocada) mientras el efecto crea la nueva.
  const src = blob !== null && objectUrl?.blob === blob ? objectUrl.url : null

  if (!enabled) {
    return { status: 'empty', src: null, blob: null, error: null, retry: () => undefined }
  }

  const error = query.error
  const retry = () => {
    void query.refetch()
  }
  if (query.isError) {
    const notFound = error instanceof ApiError && error.status === 404
    return { status: notFound ? 'not-found' : 'error', src: null, blob: null, error, retry }
  }
  if (src !== null && blob !== null) {
    return { status: 'ready', src, blob, error: null, retry }
  }
  return { status: 'loading', src: null, blob: null, error: null, retry }
}
