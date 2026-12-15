/** Pasa un SVG autocontenido (sin fuentes ni imágenes externas) a PNG del mismo tamaño que su `viewBox`. */
export async function svgToPngBlob(svg: SVGSVGElement, width: number, height: number): Promise<Blob> {
  const markup = new XMLSerializer().serializeToString(svg)
  const source = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(source)
  try {
    const image = new Image()
    image.width = width
    image.height = height
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('No se pudo leer el afiche.'))
      image.src = url
    })
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('El navegador no permite crear la imagen.')
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    context.drawImage(image, 0, 0, width, height)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No se pudo crear la imagen.'))), 'image/png')
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}
