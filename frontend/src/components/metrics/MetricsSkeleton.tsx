const PULSE = 'animate-pulse motion-reduce:animate-none'

function Bar({ className }: { className: string }) {
  return <div aria-hidden="true" className={`${PULSE} ${className}`} />
}

/** Esqueleto de la página mientras llega la primera respuesta; la cabecera y el selector no se tocan. */
export function MetricsSkeleton() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-8">
      <span className="sr-only">Cargando métricas</span>
      <div
        aria-hidden="true"
        className="grid gap-8 rounded-[26px] border border-pass-border bg-pass p-6 shadow-card sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] lg:gap-11 lg:px-9 lg:py-8"
      >
        <div className="flex flex-col gap-4">
          <Bar className="h-3 w-28 rounded-full bg-white/10" />
          <Bar className="h-6 w-64 max-w-full rounded-full bg-white/10" />
          <Bar className="h-20 w-48 rounded-2xl bg-white/10" />
          <Bar className="h-3 w-56 max-w-full rounded-full bg-white/10" />
          <Bar className="h-7 w-44 rounded-full bg-white/10" />
        </div>
        <div className="flex h-48 items-end gap-4 lg:h-56">
          {['h-3/4', 'h-full', 'h-1/2', 'h-2/5', 'h-1/5'].map((height) => (
            <Bar key={height} className={`${height} flex-1 rounded-[7px] bg-white/10`} />
          ))}
        </div>
      </div>
      <div aria-hidden="true" className="grid gap-8 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] lg:gap-10">
        {[0, 1].map((column) => (
          <div key={column} className="flex flex-col gap-4 border-t border-border pt-5">
            <Bar className="h-4 w-40 rounded-full bg-surface-2" />
            <Bar className="h-3 w-full rounded-full bg-surface-2" />
            <Bar className="h-3 w-5/6 rounded-full bg-surface-2" />
            <Bar className="h-3 w-2/3 rounded-full bg-surface-2" />
          </div>
        ))}
      </div>
    </div>
  )
}
