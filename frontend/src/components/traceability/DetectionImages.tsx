import { AuthenticatedImage } from '@/components/media/AuthenticatedImage'
import { hasPlateImage, plateCropPath, plateFramePath, type DetectionImageSource } from '@/helpers/mediaPaths'

interface DetectionImagesProps {
  detection: DetectionImageSource | null | undefined
  /** Hora de captura, para la leyenda del cuadro completo. */
  capturedAt?: string
  /** Mensaje cuando no hay ninguna imagen. */
  emptyMessage?: string
}

/**
 * Cuadro completo (ampliable y descargable) y recorte de la patente. Solo pide
 * la imagen cuya bandera (`hasFrame`/`hasCrop`) está activa, y solo mientras
 * este componente está montado (detalle abierto), nunca en un listado.
 */
export function DetectionImages({ detection, capturedAt, emptyMessage = 'No hay imagen disponible' }: DetectionImagesProps) {
  if (!detection || !hasPlateImage(detection)) {
    return (
      <div className="rounded-lg border-2 border-dashed border-zinc-300 bg-zinc-100 p-12 text-center dark:border-zinc-700 dark:bg-zinc-800">
        <p className="text-sm font-medium text-zinc-600 dark:text-zinc-400">{emptyMessage}</p>
        <p className="text-xs text-zinc-500">La captura no pudo ser almacenada</p>
      </div>
    )
  }

  const framePath = plateFramePath(detection)
  const cropPath = plateCropPath(detection)
  const captured = capturedAt ? new Date(capturedAt) : null
  const capturedLabel = captured && !Number.isNaN(captured.getTime()) ? captured.toLocaleTimeString('es-CL') : null

  return (
    <div className="space-y-3">
      {framePath && (
        <figure className="space-y-1">
          <div className="overflow-hidden rounded-lg border-2 border-zinc-200 bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800">
            <AuthenticatedImage
              path={framePath}
              alt="Cuadro completo capturado por la cámara"
              className="h-auto w-full"
              expandable
              downloadName={`patente-${detection.id}-cuadro`}
            />
          </div>
          {capturedLabel && (
            <figcaption className="text-xs text-zinc-500 dark:text-zinc-400">Capturado a las {capturedLabel}</figcaption>
          )}
        </figure>
      )}
      {cropPath && (
        <figure className="space-y-1">
          <AuthenticatedImage
            path={cropPath}
            alt="Recorte de la patente"
            className="max-h-40 w-auto rounded border border-zinc-200 dark:border-zinc-700"
            downloadName={`patente-${detection.id}-recorte`}
          />
          <figcaption className="text-xs text-zinc-500 dark:text-zinc-400">Recorte de la patente</figcaption>
        </figure>
      )}
    </div>
  )
}
