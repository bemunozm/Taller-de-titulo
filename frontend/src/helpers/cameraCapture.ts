import { saveBlobAsFile, toLocalIsoDate } from '@/helpers/download'

/**
 * Nombre de archivo de una captura: `<camara-normalizada>-AAAA-MM-DD-HHmmss.png`
 * en la hora local. El nombre pierde tildes y símbolos para ser válido en
 * cualquier sistema de archivos.
 */
export function buildCaptureFilename(cameraName: string, date: Date = new Date()): string {
  const slug = cameraName
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

  const pad = (value: number) => String(value).padStart(2, '0')
  const time = `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`

  return `${slug || 'camara'}-${toLocalIsoDate(date)}-${time}.png`
}

/**
 * Dibuja el cuadro actual del video en un canvas y lo devuelve como PNG.
 * `null` si el video aún no tiene imagen. Lanza si el navegador no puede
 * producir el archivo (p. ej. un canvas sin contexto).
 */
export async function captureVideoFrame(video: HTMLVideoElement): Promise<Blob | null> {
  const width = video.videoWidth
  const height = video.videoHeight
  if (!width || !height) return null

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height

  const context = canvas.getContext('2d')
  if (!context) throw new Error('canvas-unavailable')
  context.drawImage(video, 0, 0, width, height)

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('canvas-empty'))), 'image/png')
  })
}

export function downloadCapture(blob: Blob, filename: string): void {
  saveBlobAsFile(blob, filename)
}
