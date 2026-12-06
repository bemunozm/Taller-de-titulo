/** Lado, en píxeles, de la imagen PNG que se descarga o se comparte. */
export const QR_EXPORT_SIZE = 768

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('No se pudo leer el código QR'))
    image.src = url
  })
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob)
      } else {
        reject(new Error('No se pudo generar la imagen del código QR'))
      }
    }, 'image/png')
  })
}

/** Alto de la franja del código bajo el QR, como fracción del lado del QR. */
const CAPTION_HEIGHT_RATIO = 0.24
const CAPTION_LABEL = 'O DICTA ESTE CÓDIGO'
const CAPTION_LABEL_COLOR = '#5b6b7b'
const CAPTION_CODE_COLOR = '#0a2540'
/** El código ocupa como mucho esta fracción del ancho de la imagen. */
const CAPTION_MAX_WIDTH_RATIO = 0.9

/**
 * Dibuja bajo el QR "O DICTA ESTE CÓDIGO" y el código agrupado en mono grande,
 * legible aunque la imagen se vea chica en un chat. Escribe sobre el fondo blanco.
 */
function drawShortCodeCaption(context: CanvasRenderingContext2D, shortCode: string, size: number, top: number): void {
  const height = Math.round(size * CAPTION_HEIGHT_RATIO)
  context.textAlign = 'center'
  context.textBaseline = 'middle'

  context.fillStyle = CAPTION_LABEL_COLOR
  context.font = `600 ${Math.round(size * 0.032)}px sans-serif`
  context.fillText(CAPTION_LABEL, size / 2, top + height * 0.27)

  let fontSize = Math.round(size * 0.105)
  context.fillStyle = CAPTION_CODE_COLOR
  context.font = `700 ${fontSize}px ui-monospace, Menlo, Consolas, monospace`
  const maxWidth = size * CAPTION_MAX_WIDTH_RATIO
  const measured = context.measureText(shortCode).width
  if (measured > maxWidth) {
    fontSize = Math.floor((fontSize * maxWidth) / measured)
    context.font = `700 ${fontSize}px ui-monospace, Menlo, Consolas, monospace`
  }
  context.fillText(shortCode, size / 2, top + height * 0.68)
}

/**
 * Convierte el SVG de un QR a un PNG sobre fondo blanco. Trabaja sobre una
 * copia del SVG ajustada a `size`, así que sirve para cualquier QR ya
 * dibujado (también una miniatura) sin depender de ids del documento. Con
 * `shortCode` (ya agrupado, `K7MQ-2RX9`) la imagen suma una franja con el
 * código bajo el QR; sin él es cuadrada, como siempre.
 */
export async function svgToPngBlob(svg: SVGSVGElement, size: number = QR_EXPORT_SIZE, shortCode?: string): Promise<Blob> {
  const clone = svg.cloneNode(true) as SVGSVGElement
  clone.setAttribute('width', String(size))
  clone.setAttribute('height', String(size))
  if (!clone.getAttribute('xmlns')) {
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  }

  const svgBlob = new Blob([new XMLSerializer().serializeToString(clone)], {
    type: 'image/svg+xml;charset=utf-8',
  })
  const url = URL.createObjectURL(svgBlob)

  try {
    const image = await loadImage(url)
    const canvas = document.createElement('canvas')
    const captionHeight = shortCode ? Math.round(size * CAPTION_HEIGHT_RATIO) : 0
    canvas.width = size
    canvas.height = size + captionHeight
    const context = canvas.getContext('2d')
    if (!context) {
      throw new Error('No se pudo preparar la imagen del código QR')
    }
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, size, size + captionHeight)
    context.drawImage(image, 0, 0, size, size)
    if (shortCode) drawShortCodeCaption(context, shortCode, size, size)
    return await canvasToBlob(canvas)
  } finally {
    URL.revokeObjectURL(url)
  }
}
