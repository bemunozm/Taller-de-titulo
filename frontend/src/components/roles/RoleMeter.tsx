import clsx from 'clsx'

interface RoleMeterProps {
  held: number
  total: number
  className?: string
}

/** Barra fina de "cuánto de todo puede hacer". Es decoración: el dato va escrito al lado. */
export function RoleMeter({ held, total, className }: RoleMeterProps) {
  const percent = total > 0 ? Math.min(100, Math.round((held / total) * 100)) : 0
  return (
    <span aria-hidden="true" className={clsx('block h-1.5 overflow-hidden rounded-full bg-surface-2', className)}>
      <span className="block h-full rounded-full bg-accent" style={{ width: `${percent}%` }} />
    </span>
  )
}
