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

/**
 * Convierte el SVG de un QR a un PNG cuadrado sobre fondo blanco. Trabaja sobre
 * una copia del SVG ajustada a `size`, así que sirve para cualquier QR ya
 * dibujado (también una miniatura) sin depender de ids del documento.
 */
export async function svgToPngBlob(svg: SVGSVGElement, size: number = QR_EXPORT_SIZE): Promise<Blob> {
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
    canvas.width = size
    canvas.height = size
    const context = canvas.getContext('2d')
    if (!context) {
      throw new Error('No se pudo preparar la imagen del código QR')
    }
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, size, size)
    context.drawImage(image, 0, 0, size, size)
    return await canvasToBlob(canvas)
  } finally {
    URL.revokeObjectURL(url)
  }
}
