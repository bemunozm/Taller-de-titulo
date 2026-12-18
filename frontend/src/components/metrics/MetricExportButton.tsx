import { ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'

interface MetricExportButtonProps {
  /** Qué se exporta, para el nombre accesible: "Exportar lectura de patentes". */
  what: string
  exporting: boolean
  onExport: () => void
}

/** Botón chico de exportar de una sección de Métricas. */
export function MetricExportButton({ what, exporting, onExport }: MetricExportButtonProps) {
  return (
    <button type="button" className={SECONDARY_BUTTON} disabled={exporting} aria-busy={exporting} aria-label={`Exportar ${what}`} onClick={onExport}>
      <ArrowDownTrayIcon aria-hidden="true" className="size-[18px]" />
      <span className="max-sm:hidden">{exporting ? 'Exportando…' : 'Exportar'}</span>
    </button>
  )
}
