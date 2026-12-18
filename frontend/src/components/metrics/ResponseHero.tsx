import clsx from 'clsx'
import { ON_PASS_BUTTON } from '@/components/visits/visitButtonStyles'
import { formatCount, formatDuration, formatRate, formatTarget } from '@/helpers/metricsFormat'
import type { MetricsSection, ResponseMetrics } from '@/types/metrics'
import { SrTable } from './SectionFrame'

const HERO_CLASS =
  'grid gap-8 rounded-[26px] border border-pass-border bg-pass bg-[radial-gradient(70%_130%_at_100%_0%,rgba(31,182,242,0.30),rgba(31,182,242,0)_62%)] p-6 text-white shadow-card sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] lg:gap-11 lg:px-9 lg:py-8'
const LABEL_CLASS = 'text-xs font-semibold tracking-wider text-pass-tone-muted uppercase'

interface ResponseHeroProps {
  section: MetricsSection<ResponseMetrics>
  onRetry: () => void
}

function bucketLabels(targetSeconds: string): Record<string, string> {
  return {
    lt1: 'menos de 1 s',
    '1to2': '1 a 2 s',
    '2to3': '2 a 3 s',
    '3to5': '3 a 5 s',
    gt5: `más de ${targetSeconds} s`,
  }
}

interface HistogramProps {
  data: ResponseMetrics
  empty: boolean
  targetSeconds: string
}

/** Histograma de 5 tramos con la línea de la meta entre el último tramo "a tiempo" y el "más de N s". */
function ResponseHistogram({ data, empty, targetSeconds }: HistogramProps) {
  const labels = bucketLabels(targetSeconds)
  const maxCount = Math.max(0, ...data.buckets.map((bucket) => bucket.count))
  const summary = data.buckets.map((bucket) => `${labels[bucket.key]}: ${formatCount(bucket.count)}`).join('; ')

  return (
    <div className="flex flex-col justify-end gap-2">
      <span className={clsx(LABEL_CLASS, 'mb-0.5')}>Cuánto tardó cada pasada</span>
      <div role="img" aria-label={`Cuánto tardó cada pasada. ${summary}. Meta: ${targetSeconds} s.`} className="relative pt-7">
        <div className="relative flex h-[190px] items-end border-b border-white/20 sm:h-[220px]">
          {data.buckets.map((bucket) => {
            const over = bucket.key === 'gt5'
            // El tramo más alto llega al 80 %: arriba queda lugar para el número.
            const height = empty || bucket.count === 0 || maxCount === 0 ? 0 : (bucket.count / maxCount) * 80
            return (
              <div key={bucket.key} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end px-1.5 sm:px-2">
                {empty ? null : (
                  <span className="mb-1.5 text-sm font-semibold tabular-nums">{formatCount(bucket.count)}</span>
                )}
                <div
                  className={clsx(
                    'w-full max-w-[76px] origin-bottom rounded-[7px] motion-safe:animate-bar-rise',
                    over ? 'bg-pass-tone-warning' : 'bg-pass-tone-accent',
                    empty && 'opacity-25',
                  )}
                  style={{ height: height > 0 ? `${height}%` : '4px', minHeight: 4 }}
                />
              </div>
            )
          })}
          {empty ? null : (
            <>
              <div aria-hidden="true" className="absolute -top-5 bottom-0 left-[80%] border-l border-dashed border-white/80" />
              <span
                aria-hidden="true"
                className="absolute -top-7 right-[20%] pr-2 text-xs font-semibold whitespace-nowrap"
              >
                Meta: {targetSeconds} s
              </span>
            </>
          )}
        </div>
        <div className="mt-2 flex">
          {data.buckets.map((bucket) => (
            <span key={bucket.key} className="min-w-0 flex-1 px-0.5 text-center text-xs text-pass-tone-muted">
              {labels[bucket.key]}
            </span>
          ))}
        </div>
      </div>
      <SrTable
        caption="Cuánto tardó cada pasada"
        headers={['Tramo', 'Pasadas']}
        rows={data.buckets.map((bucket) => [labels[bucket.key], formatCount(bucket.count)])}
      />
    </div>
  )
}

/** Bloque protagonista (oscuro en ambos temas): ¿el portón responde a tiempo? */
export function ResponseHero({ section, onRetry }: ResponseHeroProps) {
  if (!section.ok) {
    return (
      <section aria-labelledby="metrics-response" className={HERO_CLASS}>
        <div className="flex flex-col gap-1.5">
          <span className={LABEL_CLASS}>Decisión del sistema</span>
          <h2 id="metrics-response" className="text-[22px] font-medium sm:text-[26px]">
            ¿El sistema decide a tiempo?
          </h2>
        </div>
        <div role="alert" className="flex flex-col items-start justify-center gap-3">
          <p className="text-base font-semibold">No pudimos cargar esta parte.</p>
          <button type="button" className={ON_PASS_BUTTON} onClick={onRetry}>
            Reintentar
          </button>
        </div>
      </section>
    )
  }

  const data = section.data
  const targetSeconds = formatTarget(data.targetMs / 1000)
  const rate = data.complianceRate
  const empty = rate === null
  const withinTarget = rate !== null && rate >= data.targetRate

  return (
    <section aria-labelledby="metrics-response" className={HERO_CLASS}>
      <div className="flex min-w-0 flex-col gap-[18px]">
        <div className="flex flex-col gap-1.5">
          <span className={LABEL_CLASS}>Decisión del sistema</span>
          <h2 id="metrics-response" className="text-[22px] leading-tight font-medium sm:text-[26px]">
            ¿El sistema decide a tiempo?
          </h2>
          <p className="max-w-[420px] text-sm text-pass-tone-muted">
            Mide desde que la patente queda confirmada hasta que el sistema decide si abre. No incluye lo que pasa antes ni la confirmación del portón: eso está en «Respuesta del portón».
          </p>
        </div>

        {rate === null ? (
          <div className="flex flex-col gap-2.5">
            <p className="max-w-[360px] text-[28px] leading-tight font-semibold tracking-[-0.02em]">
              Todavía no hay pasadas en este período.
            </p>
            <p className="max-w-[330px] text-sm text-pass-tone-muted">Cuando el portón se use, aquí verás qué tan rápido responde.</p>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-2.5">
              <p className="text-[68px] leading-[0.92] font-semibold tracking-[-0.045em] tabular-nums sm:text-[84px] lg:text-[92px]">
                {formatRate(rate)}
                <span className="ml-1.5 text-[0.45em] tracking-normal text-pass-tone-muted">%</span>
              </p>
              <p className="max-w-[330px] text-[15px] leading-[1.45]">
                de las pasadas se resolvieron en menos de {targetSeconds} segundos
              </p>
              <div>
                <span className="inline-flex h-7 items-center gap-2 rounded-full bg-white/13 px-3 text-[13px] font-semibold">
                  <span
                    aria-hidden="true"
                    className={clsx('size-2 rounded-full', withinTarget ? 'bg-pass-tone-success' : 'bg-pass-tone-warning')}
                  />
                  {withinTarget ? 'Dentro de la meta' : 'Bajo la meta'} ({formatTarget(data.targetRate)}&nbsp;%)
                </span>
              </div>
              {!withinTarget && data.slowestCamera ? (
                <p className="max-w-[330px] text-sm leading-snug text-pass-tone-warning">
                  Revisa la cámara {data.slowestCamera.name}: concentra las pasadas lentas.
                </p>
              ) : null}
            </div>
            <dl className="flex flex-wrap gap-x-6 gap-y-3">
              <Stat label="La más rápida" value={formatDuration(data.fastestMs ?? null)} hidden={data.fastestMs === undefined} />
              <Stat label="Lo normal" value={formatDuration(data.typicalMs)} />
              <Stat label="Promedio" value={formatDuration(data.averageMs ?? null)} hidden={data.averageMs === undefined} />
              <Stat label="La más lenta" value={formatDuration(data.slowestMs)} />
              <Stat label="pasadas medidas" value={formatCount(data.measured)} />
            </dl>
          </>
        )}
      </div>

      <ResponseHistogram data={data} empty={empty} targetSeconds={targetSeconds} />
    </section>
  )
}

function Stat({ label, value, hidden = false }: { label: string; value: string; hidden?: boolean }) {
  if (hidden) return null
  return (
    <div className="flex flex-col-reverse gap-0.5">
      <dt className="text-[12.5px] text-pass-tone-muted">{label}</dt>
      <dd className="text-[22px] leading-none font-semibold tracking-[-0.01em] tabular-nums">{value}</dd>
    </div>
  )
}
