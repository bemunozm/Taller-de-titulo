import { ChartBarIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useMemo, type ReactNode } from 'react'
import { RefreshNotice } from '@/components/face-review/RefreshNotice'
import { EmptyState, LoadError } from '@/components/onboarding/OnboardingParts'
import { PreferenceSwitch } from '@/components/notification-settings/PreferenceSwitch'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import { Button } from '@/components/ui/Button'
import { addDaysToKey, chileDayKey, startOfChileDay } from '@/helpers/chileTime'
import { formatThreshold, makeRate, readThresholdSweep, summarizeFaceReviewMetrics } from '@/helpers/faceReview'
import type { FaceReviewSummary } from '@/helpers/faceReview'
import { METRICS_TRUNCATED_NOTICE } from '@/helpers/faceReviewMessages'
import { RESULTS } from '@/helpers/faceReviewViewText'
import { RESULT_DAYS, describeLatestConfig, loadErrorMessage, sweepProposedCount, sweepRowMatching, type ResultDays } from '@/helpers/faceReviewView'
import { useFaceReviewMetrics } from '@/hooks/useFaceReview'
import { useNow } from '@/hooks/useNow'
import type { FaceReviewMetrics, ThresholdSweepRow } from '@/types/faceReview'

interface FaceReviewResultsProps {
  organizationId?: string
  days: ResultDays
  blindOnly: boolean
  onDaysChange: (days: ResultDays) => void
  onBlindChange: (blindOnly: boolean) => void
  onGoReview: () => void
}

const CARD = 'rounded-[22px] border border-hairline bg-surface shadow-card'

function Figure({ label, value, total, extra, help }: { label: string; value: number; total?: number; extra?: string | null; help: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 p-5">
      <dt className="text-[13px] font-semibold text-fg">{label}</dt>
      <dd className="flex flex-col gap-1">
        <span className="flex items-baseline gap-2">
          <span className="text-[32px] leading-none font-semibold tracking-[-0.02em] text-fg tabular-nums">{value}</span>
          {total !== undefined ? <span className="text-sm text-fg-muted tabular-nums">de {total}</span> : null}
          {extra ? <span className="text-sm text-fg-muted tabular-nums">{extra}</span> : null}
        </span>
        <span className="text-[13px] leading-snug text-fg-muted">{help}</span>
      </dd>
    </div>
  )
}

function SweepTable({ rows, current }: { rows: readonly ThresholdSweepRow[]; current: number | null }) {
  const readings = useMemo(() => readThresholdSweep(rows), [rows])
  const raw = useMemo(() => [...rows].sort((a, b) => a.threshold - b.threshold), [rows])
  const columns = RESULTS.sweepColumns
  const head = 'px-3 py-3 text-[11px] font-semibold tracking-wider text-fg-muted uppercase'
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={RESULTS.sweepTitle}>
      <table className="w-full min-w-[720px] border-separate border-spacing-0 text-sm tabular-nums">
        <caption className="sr-only">{RESULTS.sweepTitle}</caption>
        <thead>
          <tr>
            <th scope="col" className={clsx(head, 'sticky left-0 bg-surface pl-5 text-left')}>
              {columns.threshold}
            </th>
            {[columns.accepted, columns.correct, columns.incorrect, columns.dropped, columns.droppedCorrect, columns.precision].map((label) => (
              <th key={label} scope="col" className={clsx(head, 'text-right')}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {raw.map((row, index) => {
            const isCurrent = current !== null && Math.abs(row.threshold - current) < 0.0001
            const reading = readings[index]
            const cell = clsx('border-t border-hairline px-3 py-3 text-fg', isCurrent && 'bg-selected')
            const numeric = clsx(cell, 'text-right')
            return (
              <tr key={row.threshold} aria-current={isCurrent || undefined}>
                <th scope="row" className={clsx(cell, 'sticky left-0 pl-5 text-left font-semibold', !isCurrent && 'bg-surface')}>
                  <span className="inline-flex items-center gap-2">
                    {formatThreshold(row.threshold)}
                    {isCurrent ? <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-semibold text-accent">{RESULTS.sweepCurrent}</span> : null}
                  </span>
                </th>
                <td className={numeric}>{row.stillAccepted}</td>
                <td className={numeric}>{row.stillAcceptedCorrect}</td>
                <td className={numeric}>{row.stillAcceptedIncorrect}</td>
                <td className={numeric}>{row.noLongerAccepted}</td>
                <td className={numeric}>{row.noLongerAcceptedWereCorrect}</td>
                <td className={clsx(numeric, 'font-semibold')}>{reading.precision.rate === null ? RESULTS.noValue : reading.precision.percent}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function Body({ metrics, summary, blindOnly, onGoReview }: { metrics: FaceReviewMetrics; summary: FaceReviewSummary; blindOnly: boolean; onGoReview: () => void }) {
  const { results, totals } = metrics
  const hits = results.correctIdentifications + results.correctlyUnidentified
  const errors = results.incorrectIdentifications + results.falseIdentifications + results.missed
  const evaluated = results.evaluated
  // Pendientes del periodo (no el total del condominio): así cuadra con las demás cifras de la pantalla.
  const pending = totals.pending
  const emptyBlind = blindOnly && totals.blindReviewed === 0
  const showDetail = summary.hasData && !summary.isSmallSample

  const reviewedValue = blindOnly ? totals.blindReviewed : totals.reviewed
  const reviewedShare = makeRate(reviewedValue, totals.identifications)

  const rows = metrics.thresholdSweep
  const latest = metrics.latestConfig
  const current = latest === null ? null : (sweepRowMatching(rows, latest.threshold)?.threshold ?? null)
  const latestLine = describeLatestConfig(latest, rows)

  const reviewedExtra: string[] = [RESULTS.reviewed.pending(pending)]
  if (!blindOnly && results.unusable > 0) reviewedExtra.push(RESULTS.reviewed.unusable(results.unusable))

  return (
    <>
      <dl className={clsx(CARD, 'grid grid-cols-2 divide-hairline max-lg:[&>div:nth-child(n+3)]:border-t max-lg:[&>div:nth-child(2n)]:border-l max-lg:[&>div]:border-hairline lg:grid-cols-4 lg:[&>div:not(:first-child)]:border-l lg:[&>div]:border-hairline')}>
        <Figure label={RESULTS.compared.label} value={totals.identifications} help={RESULTS.compared.help} />
        <Figure
          label={blindOnly ? RESULTS.reviewed.labelBlind : RESULTS.reviewed.label}
          value={reviewedValue}
          extra={showDetail && reviewedShare.rate !== null ? reviewedShare.percent : null}
          help={reviewedExtra.join(' ')}
        />
        <Figure label={RESULTS.hits.label} value={hits} total={evaluated} help={RESULTS.hits.help} />
        <Figure label={RESULTS.errors.label} value={errors} total={evaluated} help={RESULTS.errors.help} />
      </dl>
      <p className="-mt-2 text-[13px] text-fg-muted">{RESULTS.populations(blindOnly)}</p>

      {metrics.truncated ? (
        <p role="status" className="rounded-2xl bg-warning/12 px-4 py-3 text-sm text-fg">
          {METRICS_TRUNCATED_NOTICE}
        </p>
      ) : null}
      {results.excludedErased > 0 ? <p className="text-[13px] text-fg-muted">{RESULTS.erased(results.excludedErased)}</p> : null}
      {summary.isSmallSample ? (
        <p role="status" className="rounded-2xl bg-surface-2 px-4 py-3 text-sm text-fg">
          {RESULTS.smallSample}
        </p>
      ) : null}

      {showDetail && rows.length > 0 ? (
        <section aria-labelledby="face-sweep" className={clsx(CARD, 'overflow-hidden')}>
          <div className="flex flex-col gap-1 p-5 pb-4">
            <h2 id="face-sweep" className="text-base font-semibold text-fg">
              {RESULTS.sweepTitle}
            </h2>
            <p className="text-sm text-fg-muted">
              {RESULTS.sweepSubtitle(sweepProposedCount(rows))} <span className="lg:hidden">{RESULTS.sweepScroll}</span>
            </p>
            <p className="text-sm font-medium text-fg">{latestLine}</p>
            {latest ? <p className="text-[13px] leading-snug text-fg-muted">{RESULTS.latestConfigHelp}</p> : null}
          </div>
          <SweepTable rows={rows} current={current} />
          <p className="border-t border-hairline px-5 py-4 text-[13px] leading-snug text-fg-muted">{RESULTS.sweepNote}</p>
        </section>
      ) : (
        <div className={CARD}>
          <EmptyState icon={ChartBarIcon} title={RESULTS.emptyTitle}>
            {emptyBlind ? RESULTS.noBlindBody : summary.hasData || totals.reviewed > 0 ? RESULTS.emptyBody(evaluated, totals.identifications) : RESULTS.noDataBody}
            {pending > 0 ? (
              <div className="mt-4 flex justify-center">
                <Button color="brand" className={BRAND_BUTTON_FIT} onClick={onGoReview}>
                  {RESULTS.goReview}
                  <span aria-hidden="true" className="rounded-md bg-white/20 px-1.5 text-xs font-semibold">
                    {pending}
                  </span>
                </Button>
              </div>
            ) : null}
          </EmptyState>
        </div>
      )}
    </>
  )
}

/** Pestaña "Resultados": cuánto acertó el sistema según lo que revisó una persona, y qué pasaría al subir el umbral. */
export function FaceReviewResults({ organizationId, days, blindOnly, onDaysChange, onBlindChange, onGoReview }: FaceReviewResultsProps) {
  const now = useNow(60 * 60_000)
  const dayKey = chileDayKey(now)
  const from = useMemo(() => startOfChileDay(addDaysToKey(dayKey, -(days - 1))).toISOString(), [dayKey, days])
  const query = useFaceReviewMetrics({ from, blind: blindOnly ? true : undefined, organizationId })
  const metrics = query.data
  const summary = useMemo(() => (metrics ? summarizeFaceReviewMetrics(metrics) : null), [metrics])
  const blindSwitchId = 'face-results-blind'

  return (
    <section aria-label="Resultados" className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-xl font-semibold tracking-[-0.01em] text-fg">{RESULTS.title}</h2>
          <p className="text-sm text-fg-muted">{RESULTS.subtitle(days)}</p>
        </div>
        <div role="group" aria-label={RESULTS.periodLabel} className="inline-flex gap-0.5 rounded-[10px] bg-surface-2 p-[3px]">
          {RESULT_DAYS.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={option === days}
              onClick={() => onDaysChange(option)}
              className={clsx(
                'inline-flex min-h-11 items-center justify-center rounded-lg px-3.5 text-sm transition-[background-color,color] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none sm:min-h-[38px]',
                option === days ? 'bg-surface font-semibold text-fg shadow-[0_1px_2px_rgba(4,10,18,0.25)]' : 'font-medium text-fg-muted pointer-fine:hover:text-fg',
              )}
            >
              {RESULTS.period[option]}
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-start justify-between gap-4 rounded-2xl bg-surface-2/70 px-4 py-2">
        <div className="flex min-w-0 flex-col justify-center py-1.5">
          <span id={blindSwitchId} className="text-sm font-semibold text-fg">
            {RESULTS.blindLabel}
          </span>
          <span id={`${blindSwitchId}-help`} className="text-[13px] leading-snug text-fg-muted">
            {RESULTS.blindHelp}
            {metrics ? ` ${RESULTS.blindCount(metrics.totals.blindReviewed, metrics.totals.reviewed)}` : ''}
          </span>
        </div>
        <PreferenceSwitch checked={blindOnly} onChange={onBlindChange} label={RESULTS.blindLabel} describedBy={`${blindSwitchId}-help`} />
      </div>

      {query.isLoading ? (
        <div role="status" aria-busy="true" className="flex flex-col gap-4 motion-safe:animate-pulse">
          <span className="sr-only">{RESULTS.loading}</span>
          <div aria-hidden="true" className="h-[130px] rounded-[22px] bg-surface-2" />
          <div aria-hidden="true" className="h-[240px] rounded-[22px] bg-surface-2" />
        </div>
      ) : !metrics || !summary ? (
        <LoadError message={loadErrorMessage(query.error, RESULTS.loadError)} onRetry={() => void query.refetch()} />
      ) : (
        <div className={clsx('flex flex-col gap-5 transition-opacity duration-150 motion-reduce:transition-none', query.isFetching && 'opacity-60')}>
          {query.isError ? <RefreshNotice error={query.error} fetching={query.isFetching} onRetry={() => void query.refetch()} /> : null}
          <Body metrics={metrics} summary={summary} blindOnly={blindOnly} onGoReview={onGoReview} />
        </div>
      )}
    </section>
  )
}
