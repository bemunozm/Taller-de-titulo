import { useState } from 'react'
import clsx from 'clsx'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'react-toastify'
import { ArrowDownTrayIcon, CalendarDaysIcon, ClockIcon, ExclamationCircleIcon } from '@heroicons/react/24/outline'
import DashboardAPI from '@/api/DashboardAPI'
import { AlertsSection } from '@/components/metrics/AlertsSection'
import { CamerasSection } from '@/components/metrics/CamerasSection'
import { DailyMovementSection } from '@/components/metrics/DailyMovementSection'
import { HourlyHeatmapSection } from '@/components/metrics/HourlyHeatmapSection'
import {
  CustomRangePanel,
  MetricsRangeSelector,
  type CustomRangeDraft,
} from '@/components/metrics/MetricsRangeControl'
import { MetricsSkeleton } from '@/components/metrics/MetricsSkeleton'
import { OutcomesSection } from '@/components/metrics/OutcomesSection'
import { ResponseHero } from '@/components/metrics/ResponseHero'
import { VisitsSection } from '@/components/metrics/VisitsSection'
import { ModuleHeader } from '@/components/settings/ModuleHeader'
import { StateBox } from '@/components/visits/VisitsPageStates'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { useMetricsOverview } from '@/hooks/useMetricsOverview'
import { formatChileClock } from '@/helpers/chileTime'
import { saveBlobAsFile } from '@/helpers/download'
import { buildResponseTimeCsv, responseTimeCsvFilename } from '@/helpers/metricsCsv'
import { describeMetricsPeriod, formatCount } from '@/helpers/metricsFormat'
import { alertsLink } from '@/helpers/metricsLinks'
import {
  customRangeError,
  metricsRangeChanges,
  readMetricsRange,
  resolveMetricsRange,
  type MetricsPreset,
  type MetricsRangeInput,
} from '@/helpers/metricsRange'

/** Métricas: cómo anduvo el condominio en un período (portón, resultados, movimiento, cámaras, visitas y alertas). */
export function MetricsView() {
  const [params, setParams] = useSearchParams()
  const input = readMetricsRange(params)
  const resolution = resolveMetricsRange(input)

  const [customOpen, setCustomOpen] = useState(input.preset === 'custom')
  const [draft, setDraft] = useState<CustomRangeDraft>({ from: input.from, to: input.to })
  const [exporting, setExporting] = useState(false)

  const query = useMetricsOverview(input)
  const overview = query.data
  const refreshFailed = query.isRefetchError && overview !== undefined

  const applyRange = (next: MetricsRangeInput) => {
    const nextParams = new URLSearchParams(params)
    const changes = metricsRangeChanges(next)
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) nextParams.delete(key)
      else nextParams.set(key, value)
    }
    setParams(nextParams, { replace: true })
  }

  const handlePresetChange = (preset: MetricsPreset) => {
    if (preset === 'custom') {
      if (!customOpen) {
        // Parte de lo que se está mirando, para que ajustar un extremo sea un solo cambio.
        setDraft(resolution.ok ? { from: resolution.fromKey, to: resolution.toKey } : { from: input.from, to: input.to })
        setCustomOpen(true)
      }
      return
    }
    setCustomOpen(false)
    applyRange({ preset, from: '', to: '' })
  }

  const handleApplyCustom = () => {
    if (customRangeError(draft.from, draft.to) !== null) return
    applyRange({ preset: 'custom', from: draft.from, to: draft.to })
  }

  const handleExport = async () => {
    if (exporting) return
    const fresh = resolveMetricsRange(input)
    if (!fresh.ok) return
    setExporting(true)
    try {
      const result = await DashboardAPI.getResponseTimeExport(fresh.from, fresh.to)
      if (result.rows.length === 0) {
        toast.error('No hay registros para exportar en este período.')
        return
      }
      const csv = buildResponseTimeCsv(result.rows)
      saveBlobAsFile(
        new Blob([csv], { type: 'text/csv;charset=utf-8' }),
        responseTimeCsvFilename(fresh.fromKey, fresh.toKey),
      )
      if (result.truncated) {
        toast.info(
          `Se exportaron los primeros ${formatCount(result.rows.length)} de ${formatCount(result.total)}. Acota el período para el resto.`,
        )
      } else {
        toast.success('Registros exportados')
      }
    } catch {
      toast.error('No pudimos exportar. Inténtalo de nuevo.')
    } finally {
      setExporting(false)
    }
  }

  const retry = () => {
    void query.refetch()
  }

  const header = (
    <ModuleHeader
      title="Métricas"
      subtitle="Cómo anduvo el condominio en el período."
      actions={
        <>
          <MetricsRangeSelector value={customOpen ? 'custom' : input.preset} onChange={handlePresetChange} />
          <button
            type="button"
            className={clsx(SECONDARY_BUTTON, 'max-sm:w-full')}
            disabled={exporting || !resolution.ok}
            aria-busy={exporting}
            onClick={handleExport}
          >
            <ArrowDownTrayIcon aria-hidden="true" className="size-[18px]" />
            Exportar
          </button>
        </>
      }
    />
  )

  const customPanel = customOpen ? (
    <CustomRangePanel draft={draft} onChange={setDraft} onApply={handleApplyCustom} />
  ) : null

  if (!resolution.ok) {
    return (
      <div>
        {header}
        {customPanel}
        <StateBox
          icon={CalendarDaysIcon}
          title="Elige un período válido"
          description={resolution.error}
        />
      </div>
    )
  }

  if (query.isError && overview === undefined) {
    return (
      <div>
        {header}
        {customPanel}
        <StateBox
          icon={ExclamationCircleIcon}
          iconClassName="text-danger"
          role="alert"
          title="No pudimos cargar las métricas."
          description="Revisa tu conexión e inténtalo de nuevo."
          action={
            <button type="button" className={SECONDARY_BUTTON} onClick={retry}>
              Reintentar
            </button>
          }
        />
      </div>
    )
  }

  if (overview === undefined) {
    return (
      <div>
        {header}
        {customPanel}
        <MetricsSkeleton />
      </div>
    )
  }

  const periodLabel = describeMetricsPeriod(input.preset, resolution.fromKey, resolution.toKey)
  const updating = query.isPlaceholderData

  return (
    <div>
      {header}
      {customPanel}

      {updating ? (
        <p role="status" className="sr-only">
          Actualizando métricas
        </p>
      ) : null}

      <div
        aria-busy={updating}
        className={clsx(
          'flex flex-col gap-8 transition-opacity duration-150 motion-reduce:transition-none',
          updating && 'opacity-60',
        )}
      >
        <ResponseHero section={overview.response} onRetry={retry} />

        {/* En celular las secciones van apiladas en este orden; en PC se reparten en dos columnas. */}
        <div className="flex flex-col gap-8 lg:grid lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] lg:items-start lg:gap-10">
          <div className="contents lg:flex lg:flex-col lg:gap-8">
            <div className="order-1 lg:order-none">
              <OutcomesSection section={overview.outcomes} onRetry={retry} />
            </div>
            <div className="order-2 lg:order-none">
              <DailyMovementSection section={overview.daily} periodLabel={periodLabel} onRetry={retry} />
            </div>
            <div className="order-6 lg:order-none">
              <AlertsSection section={overview.alerts} alertsHref={alertsLink(input)} onRetry={retry} />
            </div>
          </div>
          <div className="contents lg:flex lg:flex-col lg:gap-8">
            <div className="order-3 lg:order-none">
              <HourlyHeatmapSection section={overview.hourly} onRetry={retry} />
            </div>
            <div className="order-4 lg:order-none">
              <CamerasSection section={overview.cameras} onRetry={retry} />
            </div>
            <div className="order-5 lg:order-none">
              <VisitsSection section={overview.visits} onRetry={retry} />
            </div>
          </div>
        </div>

        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-fg-muted">
          <ClockIcon aria-hidden="true" className="size-4 shrink-0" />
          <span>Actualizado a las {formatChileClock(overview.generatedAt)} · Horario de Chile</span>
          {refreshFailed ? (
            <span role="status" className="text-warning">
              No pudimos actualizar; se ve lo último que cargó.
            </span>
          ) : null}
        </p>
      </div>
    </div>
  )
}
