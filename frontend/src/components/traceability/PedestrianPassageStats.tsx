import { useQuery } from '@tanstack/react-query'
import { ArrowLeftStartOnRectangleIcon, ArrowRightEndOnRectangleIcon } from '@heroicons/react/24/outline'
import { getPedestrianPassageStats } from '@/api/PedestrianPassagesAPI'
import { Button } from '@/components/ui/Button'
import { localDayRange } from '@/helpers/pedestrianPassage'

interface CounterProps {
  icon: typeof ArrowRightEndOnRectangleIcon
  iconClassName: string
  valueClassName: string
  label: string
  value: number | null
  footnote: string
}

function Counter({ icon: Icon, iconClassName, valueClassName, label, value, footnote }: CounterProps) {
  return (
    <section
      aria-label={label}
      className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-700 dark:bg-zinc-800"
    >
      <div className="mb-2 flex items-center gap-3">
        <Icon aria-hidden="true" className={`size-6 ${iconClassName}`} />
        <p className="text-sm font-medium text-zinc-600 dark:text-zinc-400">{label}</p>
      </div>
      <p className={`text-3xl font-bold ${valueClassName}`}>{value === null ? '–' : value.toLocaleString('es-CL')}</p>
      <p className="mt-1 text-xs text-zinc-500">{footnote}</p>
    </section>
  )
}

interface PedestrianPassageStatsProps {
  /** Cámara filtrada en la tabla: los contadores siguen al mismo filtro. */
  cameraId?: string
  /** Nombre de esa cámara, para la nota al pie. */
  cameraLabel?: string
}

/** Entradas y salidas de hoy (día local del navegador). */
export function PedestrianPassageStats({ cameraId, cameraLabel }: PedestrianPassageStatsProps) {
  // La fecha va en la clave: si la pestaña sigue abierta pasada la medianoche, el siguiente render pide el día nuevo.
  const dayKey = localDayRange().from
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: ['pedestrian-passages', 'stats', { day: dayKey, cameraId: cameraId ?? '' }],
    queryFn: () => getPedestrianPassageStats({ ...localDayRange(), cameraId }),
  })

  const footnote = isError ? 'No se pudieron cargar' : `Hoy, ${cameraId ? (cameraLabel ?? 'en la cámara elegida') : 'en todas las cámaras'}`

  return (
    <div className="mb-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Counter
          icon={ArrowRightEndOnRectangleIcon}
          iconClassName="text-emerald-600 dark:text-emerald-400"
          valueClassName="text-emerald-600 dark:text-emerald-400"
          label="Entradas de hoy"
          value={data?.entries ?? null}
          footnote={footnote}
        />
        <Counter
          icon={ArrowLeftStartOnRectangleIcon}
          iconClassName="text-sky-600 dark:text-sky-400"
          valueClassName="text-sky-600 dark:text-sky-400"
          label="Salidas de hoy"
          value={data?.exits ?? null}
          footnote={footnote}
        />
      </div>
      {isError && (
        <div role="alert" className="mt-2 flex items-center gap-3 text-sm text-red-600 dark:text-red-400">
          <span>No se pudieron cargar los contadores del día.</span>
          <Button plain onClick={() => refetch()} disabled={isFetching}>
            Reintentar
          </Button>
        </div>
      )}
    </div>
  )
}
