import { useRef, type ReactNode, type RefObject } from 'react'
import { PAGE_PADDING_Y_DESKTOP_PX } from '@/components/shell/PageContainer'
import { fitStage, type StageFit } from '@/helpers/cameraLayout'
import { useAvailableArea } from '@/hooks/useAvailableArea'
import { useIsDesktop } from '@/hooks/useMediaQuery'

/** Ancho fijo de la lista lateral en escritorio (px). */
const LIST_WIDTH_PX = 340
/** Separación entre marco y lista (px); coincide con `lg:gap-5`. */
const GAP_PX = 20
/** Separación entre el marco y el pie (px); coincide con `mt-3` del pie. */
const FOOTER_GAP_PX = 12

interface CameraSingleLayoutProps {
  /** `fit` es null en celular o mientras no se haya medido; `footerRef` va en el pie bajo el marco. */
  children: (fit: StageFit | null, footerRef: RefObject<HTMLDivElement | null>) => ReactNode
}

/**
 * Distribución del modo una cámara en escritorio: el marco de video ocupa todo
 * el ancho que deja la lista (340px a la derecha) y la lista tiene exactamente
 * su alto. En celular no hace nada.
 */
export function CameraSingleLayout({ children }: CameraSingleLayoutProps) {
  const isDesktop = useIsDesktop()
  const areaRef = useRef<HTMLDivElement | null>(null)
  const footerRef = useRef<HTMLDivElement | null>(null)
  const area = useAvailableArea(areaRef, {
    enabled: isDesktop,
    bottomReserve: PAGE_PADDING_Y_DESKTOP_PX + FOOTER_GAP_PX,
    reserveRef: footerRef,
  })

  const fit =
    isDesktop && area.width > 0
      ? fitStage({ width: area.width, height: area.height, listWidth: LIST_WIDTH_PX, gap: GAP_PX })
      : null

  return (
    <div ref={areaRef} className="w-full">
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-5">{children(fit, footerRef)}</div>
    </div>
  )
}
