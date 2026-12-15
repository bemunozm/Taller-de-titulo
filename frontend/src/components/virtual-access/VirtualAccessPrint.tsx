import { createPortal } from 'react-dom'
import { VirtualAccessPoster } from './VirtualAccessPoster'

const PRINT_ID = 'vigilia-poster-print'

// Al imprimir solo sale el afiche: la app (`#root`) se oculta y el afiche, que vive en el `body`, ocupa la hoja.
// 180 × 250 mm con márgenes de 10 mm caben en Carta y en A4.
const PRINT_CSS = `
#${PRINT_ID} { display: none; }
@media print {
  @page { size: auto; margin: 10mm; }
  html, body { background: #ffffff !important; }
  #root { display: none !important; }
  #${PRINT_ID} { display: block; width: 180mm; height: 250mm; margin: 0 auto; break-inside: avoid; page-break-after: avoid; }
  #${PRINT_ID} svg { display: block; width: 180mm; height: 250mm; }
}
`

interface VirtualAccessPrintProps {
  condominiumName: string
  accessUrl: string
  privacyDisplayUrl: string
}

/** Copia del afiche solo para imprimir (invisible en pantalla). */
export function VirtualAccessPrint({ condominiumName, accessUrl, privacyDisplayUrl }: VirtualAccessPrintProps) {
  return createPortal(
    <div id={PRINT_ID} aria-hidden="true">
      <style>{PRINT_CSS}</style>
      <VirtualAccessPoster condominiumName={condominiumName} accessUrl={accessUrl} privacyDisplayUrl={privacyDisplayUrl} />
    </div>,
    document.body,
  )
}
