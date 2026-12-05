/** Relación de aspecto de todos los cuadros de video. */
export const VIDEO_ASPECT = 16 / 9

/** Ancho mínimo legible de un cuadro del mosaico; por debajo se prefiere el scroll. */
export const MIN_MOSAIC_TILE_WIDTH_PX = 260

/** Alto mínimo del marco de video en modo una cámara; en ventanas más bajas la página hace scroll. */
export const MIN_STAGE_FRAME_HEIGHT_PX = 320

export interface FitMosaicGridInput {
  /** Cantidad de cámaras a mostrar. */
  count: number
  /** Ancho útil del contenedor (px); la grilla siempre lo ocupa completo. */
  width: number
  /** Alto disponible, desde el inicio de la grilla hasta el borde inferior útil (px). */
  height: number
  /** Separación entre cuadros (px). */
  gap: number
  /** Ancho mínimo legible de un cuadro (px). */
  minTileWidth?: number
}

export interface MosaicGridFit {
  columns: number
  rows: number
  /** Ancho de cada cuadro (px, fraccionario): `(ancho − gaps) / columnas`. */
  tileWidth: number
  /** Alto de cada cuadro (px, 16:9). */
  tileHeight: number
  /** true si no caben todas sin scroll vertical con cuadros legibles. */
  scrolls: boolean
}

function describe(count: number, columns: number, width: number, gap: number, scrolls: boolean): MosaicGridFit {
  const rows = Math.ceil(count / columns)
  const tileWidth = (width - gap * (columns - 1)) / columns
  return { columns, rows, tileWidth, tileHeight: (tileWidth * 9) / 16, scrolls }
}

/**
 * La grilla ocupa siempre todo el ancho del contenedor: cada cuadro mide
 * `(ancho − gap·(c−1)) / c` y es 16:9. Se elige el MENOR número de columnas
 * cuyo alto total cabe en `height` (cuadros lo más grandes posible). Si
 * ninguna cabe con cuadros de al menos `minTileWidth`, se usa el mayor número
 * de columnas legibles y la página hace scroll.
 */
export function fitMosaicGrid({
  count,
  width,
  height,
  gap,
  minTileWidth = MIN_MOSAIC_TILE_WIDTH_PX,
}: FitMosaicGridInput): MosaicGridFit {
  const total = Math.max(1, Math.floor(count))
  const safeWidth = Math.max(0, width)
  let widest = 1

  for (let columns = 1; columns <= total; columns += 1) {
    const tileWidth = (safeWidth - gap * (columns - 1)) / columns
    if (tileWidth < minTileWidth) break
    widest = columns

    const fit = describe(total, columns, safeWidth, gap, false)
    const totalHeight = fit.rows * fit.tileHeight + gap * (fit.rows - 1)
    if (totalHeight <= height) return fit
  }

  return describe(total, widest, safeWidth, gap, true)
}

export interface FitStageInput {
  /** Ancho útil del contenedor para marco + lista (px). */
  width: number
  /** Alto disponible desde el inicio del escenario hasta el borde inferior útil (px). */
  height: number
  /** Ancho fijo de la lista lateral (px). */
  listWidth: number
  /** Separación entre marco y lista (px). */
  gap: number
  minFrameHeight?: number
}

export interface StageFit {
  /** Ancho del marco de video: todo lo que deja la lista (px). */
  frameWidth: number
  /** Alto del marco y de la lista: el 16:9 de ese ancho, limitado por el alto disponible (px). */
  frameHeight: number
}

/**
 * El marco ocupa todo el ancho que deja la lista. Su alto es el 16:9 de ese
 * ancho, limitado por el alto disponible y nunca menor a `minFrameHeight` (en
 * ventanas muy bajas la página hace scroll). Si el límite es el alto, el video
 * queda con franjas a los lados dentro del marco (`object-contain`).
 */
export function fitStage({
  width,
  height,
  listWidth,
  gap,
  minFrameHeight = MIN_STAGE_FRAME_HEIGHT_PX,
}: FitStageInput): StageFit {
  const frameWidth = Math.max(1, Math.floor(width - listWidth - gap))
  const naturalHeight = Math.round((frameWidth * 9) / 16)
  const frameHeight = Math.max(minFrameHeight, Math.min(naturalHeight, Math.floor(height)))
  return { frameWidth, frameHeight }
}
