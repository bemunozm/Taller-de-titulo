import { FACE_UPLOAD_MAX_BYTES } from '@/types/biometrics'

/**
 * Del cuadro de la cámara al JPEG que se sube. El cuadro NUNCA se voltea: el servidor distingue izquierda y
 * derecha con la imagen tal como la ve la cámara, y el espejo de la vista previa es solo CSS.
 */

/** Lado mayor máximo del JPEG que se envía. */
export const FACE_MAX_SIDE = 1280
export const FACE_JPEG_QUALITY = 0.9

const QUALITY_STEPS = [FACE_JPEG_QUALITY, 0.8, 0.7, 0.55] as const
const SHRINK_FACTOR = 0.75
const MIN_SIDE = 320

export interface FrameSize {
  width: number
  height: number
}

/** Reduce (nunca agranda) para que el lado mayor no pase de `maxSide`, conservando la proporción. */
export function scaleToFit(width: number, height: number, maxSide: number = FACE_MAX_SIDE): FrameSize {
  const largest = Math.max(width, height)
  if (largest <= maxSide) return { width: Math.round(width), height: Math.round(height) }
  const scale = maxSide / largest
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
}

/**
 * Dibuja `source` (sin voltearlo) en un canvas en memoria y lo exporta como JPEG de menos de 2 MB: baja la
 * calidad y, si aun así pesa de más, el tamaño. `null` si el navegador no puede exportarlo.
 */
export async function encodeFrameAsJpeg(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  maxBytes: number = FACE_UPLOAD_MAX_BYTES,
): Promise<Blob | null> {
  if (sourceWidth <= 0 || sourceHeight <= 0) return null
  const canvas = document.createElement('canvas')
  try {
    let size = scaleToFit(sourceWidth, sourceHeight)
    for (;;) {
      canvas.width = size.width
      canvas.height = size.height
      const context = canvas.getContext('2d')
      if (!context) return null
      context.drawImage(source, 0, 0, size.width, size.height)
      for (const quality of QUALITY_STEPS) {
        const blob = await toJpeg(canvas, quality)
        if (!blob) return null
        if (blob.size < maxBytes) return blob
      }
      const next = { width: Math.round(size.width * SHRINK_FACTOR), height: Math.round(size.height * SHRINK_FACTOR) }
      if (Math.max(next.width, next.height) < MIN_SIDE) return null
      size = next
    }
  } finally {
    // Suelta la memoria del cuadro: no se retiene nada de la imagen.
    canvas.width = 0
    canvas.height = 0
  }
}
