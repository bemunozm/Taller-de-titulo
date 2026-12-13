import { ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { Dialog, DialogActions, DialogBody, DialogTitle } from '@/components/ui/Dialog'
import { saveBlobAsFile } from '@/helpers/download'
import { imageFilename } from '@/helpers/imageFilename'

interface ImageLightboxProps {
  open: boolean
  onClose: () => void
  src: string
  blob: Blob
  alt: string
  downloadName: string
  /** Por defecto se puede descargar; las vistas con imágenes sensibles lo apagan. */
  allowDownload?: boolean
}

/** Imagen a tamaño grande con descarga. Reutiliza el object URL y los bytes ya cargados: no pide nada. */
export function ImageLightbox({ open, onClose, src, blob, alt, downloadName, allowDownload = true }: ImageLightboxProps) {
  return (
    <Dialog open={open} onClose={onClose} size="5xl">
      <DialogTitle>{alt}</DialogTitle>
      <DialogBody>
        <img
          src={src}
          alt={alt}
          className="mx-auto max-h-[70vh] w-auto max-w-full rounded-lg bg-zinc-950 object-contain"
        />
      </DialogBody>
      <DialogActions>
        {allowDownload ? (
          <Button outline onClick={() => saveBlobAsFile(blob, imageFilename(downloadName, blob))}>
            <ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
            Descargar
          </Button>
        ) : null}
        <Button onClick={onClose}>Cerrar</Button>
      </DialogActions>
    </Dialog>
  )
}
