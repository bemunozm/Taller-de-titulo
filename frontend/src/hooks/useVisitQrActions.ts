import { useCallback, useRef, useState, type RefObject } from 'react'
import { toast } from 'react-toastify'
import { svgToPngBlob } from '@/components/visits/visitQrImage'
import { formatShortCode } from '@/helpers/shortCode'

interface UseVisitQrActionsOptions {
  /** Nombre del archivo sin extensión, p. ej. `visita-maria-gonzalez`. */
  filename: string
  /** Texto que acompaña la imagen al compartir. */
  shareText: string
  /**
   * Código corto del pase: se dibuja bajo el QR de la imagen y se suma al texto de compartir.
   * Es obligatorio a propósito (pasar `visit.shortCode`): `null`/`undefined` solo si el
   * pase no tiene código, nunca por omisión.
   */
  shortCode: string | null | undefined
}

interface VisitQrActions {
  /** Asignar al `ref` del `VisitQr` que se va a exportar. */
  qrRef: RefObject<SVGSVGElement | null>
  isBusy: boolean
  download: () => Promise<void>
  share: () => Promise<void>
}

const SHARE_TITLE = 'Pase de visita'

/** Margen para que el navegador empiece la descarga antes de soltar el object URL. */
const REVOKE_DELAY_MS = 10_000

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  // Algunos navegadores solo respetan el clic de un enlace que está en el documento.
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  // Revocar en el mismo turno puede cancelar la descarga (Safari, Firefox).
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS)
}

async function copyImage(blob: Blob): Promise<boolean> {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return false
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    return true
  } catch {
    return false
  }
}

/**
 * Descargar y compartir el QR como imagen. Compartir usa Web Share con el
 * archivo; si el dispositivo no puede, copia la imagen al portapapeles y, en
 * último caso, la descarga. Los avisos son toasts, nunca `alert()`.
 */
export function useVisitQrActions({ filename, shareText, shortCode }: UseVisitQrActionsOptions): VisitQrActions {
  const qrRef = useRef<SVGSVGElement | null>(null)
  const [isBusy, setIsBusy] = useState(false)
  const file = `${filename}.png`
  const groupedCode = shortCode ? formatShortCode(shortCode) : ''
  const fullShareText = groupedCode ? `${shareText} Código: ${groupedCode}` : shareText

  const buildImage = useCallback(async (): Promise<Blob | null> => {
    const svg = qrRef.current
    if (!svg) {
      toast.error('No pudimos preparar la imagen del código. Inténtalo de nuevo.')
      return null
    }
    try {
      return await svgToPngBlob(svg, undefined, groupedCode || undefined)
    } catch {
      toast.error('No pudimos preparar la imagen del código. Inténtalo de nuevo.')
      return null
    }
  }, [groupedCode])

  const download = useCallback(async () => {
    setIsBusy(true)
    try {
      const blob = await buildImage()
      if (!blob) return
      triggerDownload(blob, file)
      toast.success('Guardamos la imagen del código')
    } finally {
      setIsBusy(false)
    }
  }, [buildImage, file])

  const share = useCallback(async () => {
    setIsBusy(true)
    try {
      const blob = await buildImage()
      if (!blob) return

      const image = new File([blob], file, { type: 'image/png' })
      if (typeof navigator.share === 'function' && navigator.canShare?.({ files: [image] })) {
        try {
          await navigator.share({ title: SHARE_TITLE, text: fullShareText, files: [image] })
          return
        } catch (error) {
          // AbortError: la persona cerró la hoja de compartir; no es un fallo.
          if (error instanceof DOMException && error.name === 'AbortError') return
        }
      }

      if (await copyImage(blob)) {
        toast.success('Copiamos la imagen del código. Pégala en tu chat.')
        return
      }

      triggerDownload(blob, file)
      toast.info('Tu dispositivo no puede compartir desde aquí. Guardamos la imagen del código.')
    } finally {
      setIsBusy(false)
    }
  }, [buildImage, file, fullShareText])

  return { qrRef, isBusy, download, share }
}
