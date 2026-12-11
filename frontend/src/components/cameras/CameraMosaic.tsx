import { useRef } from 'react'
import { CameraPlayer } from '@/components/CameraPlayer'
import { PAGE_PADDING_Y_DESKTOP_PX } from '@/components/shell/PageContainer'
import { fitMosaicGrid } from '@/helpers/cameraLayout'
import { getCameraMount, getCameraName, getUnavailableReason } from '@/helpers/cameras'
import { useAvailableArea } from '@/hooks/useAvailableArea'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import type { Camera } from '@/types/index'

interface CameraMosaicProps {
  cameras: ReadonlyArray<Camera>
  onOpen: (cameraId: string) => void
}

/** Separación entre cuadros en escritorio (px); coincide con `lg:gap-3`. */
const DESKTOP_GAP_PX = 12
/** Separación entre la grilla y el pie (px); coincide con `lg:gap-5`. */
const FOOTER_GAP_PX = 20
/** Escalonado de la primera conexión de cada cuadro, para no negociar todos a la vez. */
export const TILE_START_STAGGER_MS = 120
export const TILE_START_DELAY_MAX_MS = 1500

/**
 * Mosaico de cámaras: siempre muestra todas y ocupa el ancho completo del
 * contenedor. En escritorio elige las columnas para que quepan sin scroll en la
 * pantalla (o, si quedarían ilegibles, deja scroll); en celular son 2
 * columnas. Cada visor se pausa solo fuera de pantalla (`autoPause`).
 */
export function CameraMosaic({ cameras, onOpen }: CameraMosaicProps) {
  const isDesktop = useIsDesktop()
  const areaRef = useRef<HTMLDivElement | null>(null)
  const footerRef = useRef<HTMLParagraphElement | null>(null)
  const area = useAvailableArea(areaRef, {
    enabled: isDesktop,
    bottomReserve: PAGE_PADDING_Y_DESKTOP_PX + FOOTER_GAP_PX,
    reserveRef: footerRef,
    remeasureKey: cameras.length,
  })

  const fit =
    isDesktop && area.width > 0
      ? fitMosaicGrid({ count: cameras.length, width: area.width, height: area.height, gap: DESKTOP_GAP_PX })
      : null

  return (
    <div className="flex flex-col gap-4 lg:gap-5">
      <div ref={areaRef} className="w-full">
        {/* Un solo <ul> y las mismas keys: cambiar de columnas no remonta los visores. */}
        <ul
          className="grid grid-cols-2 gap-2 lg:grid-cols-3 lg:gap-3 xl:grid-cols-4"
          style={fit ? { gridTemplateColumns: `repeat(${fit.columns}, minmax(0, 1fr))` } : undefined}
        >
          {cameras.map((camera, index) => (
            <li key={camera.id} className="aspect-[4/3] min-w-0 lg:aspect-video">
              <CameraPlayer
                cameraId={getCameraMount(camera)}
                name={getCameraName(camera)}
                location={camera.location}
                variant="tile"
                autoPause
                quality={camera.hasSubStream === true ? 'sub' : 'main'}
                startDelayMs={Math.min(index * TILE_START_STAGGER_MS, TILE_START_DELAY_MAX_MS)}
                unavailableReason={getUnavailableReason(camera)}
                onExpand={() => onOpen(camera.id)}
              />
            </li>
          ))}
        </ul>
      </div>

      <p ref={footerRef} className="px-1 text-[13px] text-fg-muted">
        {isDesktop
          ? 'Clic en una cámara para verla en grande. Las cámaras fuera de pantalla se pausan solas.'
          : 'Toca una cámara para ampliarla.'}
      </p>
    </div>
  )
}
