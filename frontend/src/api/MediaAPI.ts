import api from '@/lib/axios'
import { ApiError, toApiError } from '@/helpers/httpErrors'

/**
 * Descarga los bytes de una imagen protegida por sesión (`GET <path>`, con la
 * cookie de la sesión como el resto del API). `path` es relativo a la API, p. ej.
 * `/anomalies/:id/snapshot`. Un 404 significa que el recurso no es visible o ya
 * no tiene imagen (la retención la borra).
 */
export async function fetchImageBlob(path: string, signal?: AbortSignal): Promise<Blob> {
  try {
    const { data } = await api.get<Blob>(path, { responseType: 'blob', signal })
    // Un proxy o un error mal formado podría devolver HTML o JSON con 200.
    if (!(data instanceof Blob) || !data.type.startsWith('image/')) {
      throw new ApiError('La respuesta no es una imagen', null)
    }
    return data
  } catch (error) {
    throw toApiError(error, 'No se pudo cargar la imagen', {
      401: 'Tu sesión no permite ver esta imagen',
      403: 'No tienes permiso para ver esta imagen',
      404: 'La imagen ya no está disponible',
    })
  }
}
