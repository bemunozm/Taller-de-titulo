import type { ReactNode } from 'react'

export type Fact = readonly [label: string, value: ReactNode]

interface FactsProps {
  facts: ReadonlyArray<Fact>
}

/** Datos del registro como lista de nombre y valor ("Cámara  Portón principal"). */
export function Facts({ facts }: FactsProps) {
  return (
    <dl className="grid grid-cols-[88px_1fr] gap-x-3 gap-y-2 text-sm">
      {facts.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-fg-muted">{label}</dt>
          <dd className="min-w-0 break-words text-fg">{value}</dd>
        </div>
      ))}
    </dl>
  )
}
