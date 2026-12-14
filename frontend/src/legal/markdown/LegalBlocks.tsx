import clsx from 'clsx'
import type { ReactNode } from 'react'
import { LegalInlines } from './LegalInlines'
import { useLegalRender } from './renderContext'
import type { LegalBlock, LegalHeading, LegalListItem, TableAlign } from './types'

type HeadingTag = 'h2' | 'h3' | 'h4' | 'h5' | 'h6'

function headingTag(level: number, embedded: boolean): HeadingTag {
  return `h${Math.min(6, Math.max(2, level + (embedded ? 1 : 0)))}` as HeadingTag
}

const ALIGN_CLASS: Record<Exclude<TableAlign, null>, string> = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
}

export function LegalHeadingView({ heading }: { heading: LegalHeading }) {
  const { embedded } = useLegalRender()
  const Tag = headingTag(heading.level, embedded)
  const isSection = heading.level === 2
  return (
    <Tag
      id={heading.id}
      // Recibe el foco al elegir la sección en el índice del celular; no es interactivo, así que sin contorno.
      tabIndex={-1}
      className={clsx(
        'scroll-mt-6 outline-none',
        isSection
          ? clsx(
              'flex items-baseline gap-3 font-semibold tracking-tight text-balance text-fg',
              embedded ? 'text-base/7' : 'text-xl/8 md:text-[22px]/8',
            )
          : heading.level === 3
            ? 'pt-2 text-base/7 font-semibold tracking-tight text-balance text-fg'
            : 'pt-1 text-sm/6 font-semibold tracking-wide text-fg-muted uppercase',
      )}
    >
      {heading.number !== null && (
        <span aria-hidden="true" className="font-mono text-sm font-semibold text-accent tabular-nums">
          {heading.number}
        </span>
      )}
      <span>
        <LegalInlines nodes={heading.children} />
      </span>
    </Tag>
  )
}

function ListItemView({ item }: { item: LegalListItem }) {
  const [first, ...rest] = item.children
  // Ítem "tight": el primer párrafo va en línea, sin el margen de un bloque; lo demás (listas anidadas…) se apila debajo.
  const lead = first?.type === 'paragraph' ? <LegalInlines nodes={first.children} /> : null
  const others = lead === null ? item.children : rest
  return (
    <>
      {lead}
      {others.length > 0 && (
        <div className={clsx('space-y-2', lead !== null && 'mt-2')}>
          <LegalBlocks blocks={others} nested />
        </div>
      )}
    </>
  )
}

function ListView({ block, nested }: { block: Extract<LegalBlock, { type: 'list' }>; nested: boolean }) {
  const hasCheckboxes = block.items.some((item) => item.checked !== null)
  if (block.ordered) {
    return (
      <ol
        role="list"
        start={block.start}
        className={clsx('list-decimal space-y-2 pl-6 marker:font-medium marker:text-fg-muted', !nested && 'max-w-[70ch]')}
      >
        {block.items.map((item, index) => (
          <li key={index} className="pl-1">
            <ListItemView item={item} />
          </li>
        ))}
      </ol>
    )
  }
  return (
    <ul role="list" className={clsx('space-y-2', !nested && 'max-w-[70ch]')}>
      {block.items.map((item, index) =>
        hasCheckboxes ? (
          <li key={index} className="flex gap-2.5">
            <span
              role="img"
              aria-label={item.checked ? 'Casilla marcada' : 'Casilla sin marcar'}
              className="select-none text-lg/6 text-fg-muted"
            >
              {item.checked ? '☑' : '☐'}
            </span>
            <span className="min-w-0 flex-1">
              <ListItemView item={item} />
            </span>
          </li>
        ) : (
          <li key={index} className="relative pl-5">
            <span aria-hidden="true" className="absolute top-[0.7rem] left-0 size-1.5 rounded-full bg-accent/60 print:bg-black" />
            <ListItemView item={item} />
          </li>
        ),
      )}
    </ul>
  )
}

function TableView({ block }: { block: Extract<LegalBlock, { type: 'table' }> }) {
  const hasHeader = block.header.some((cell) => cell.length > 0)
  const cellAlign = (column: number): string => {
    const align = block.align[column]
    return align ? ALIGN_CLASS[align] : 'text-left'
  }
  return (
    // Región desplazable y enfocable: en el celular las tablas anchas se recorren de lado, con teclado o con el dedo.
    <div
      role="region"
      aria-label="Tabla; se desplaza hacia los lados si no cabe"
      tabIndex={0}
      className="overflow-x-auto rounded-xl bg-surface ring-1 ring-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent print:overflow-visible print:ring-0"
    >
      <table className="w-full min-w-[32rem] border-collapse text-sm/6 print:min-w-0">
        {hasHeader && (
          <thead className="bg-surface-2/60 text-xs font-medium tracking-wide text-fg-muted uppercase">
            <tr>
              {block.header.map((cell, column) => (
                <th key={column} scope="col" className={clsx('px-4 py-3 font-medium', cellAlign(column))}>
                  <LegalInlines nodes={cell} />
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody className="divide-y divide-border/60">
          {block.rows.map((row, rowIndex) => (
            <tr key={rowIndex} className="align-top">
              {row.map((cell, column) =>
                // Sin encabezado (tabla de "dato · valor"), la primera columna nombra la fila.
                !hasHeader && column === 0 ? (
                  <th key={column} scope="row" className={clsx('w-2/5 px-4 py-3.5 font-normal text-fg-muted', cellAlign(column))}>
                    <LegalInlines nodes={cell} />
                  </th>
                ) : (
                  <td key={column} className={clsx('px-4 py-3.5 text-fg', cellAlign(column))}>
                    <LegalInlines nodes={cell} />
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

interface LegalBlocksProps {
  blocks: readonly LegalBlock[]
  /** Dentro de un ítem de lista o una cita: sin el ancho máximo de lectura. */
  nested?: boolean
}

export function LegalBlocks({ blocks, nested = false }: LegalBlocksProps): ReactNode {
  return blocks.map((block, index) => {
    const key = `${block.type}-${index}`
    switch (block.type) {
      case 'heading':
        return <LegalHeadingView key={key} heading={block} />
      case 'paragraph':
        return (
          <p key={key} className={clsx('text-pretty', !nested && 'max-w-[70ch]')}>
            <LegalInlines nodes={block.children} />
          </p>
        )
      case 'list':
        return <ListView key={key} block={block} nested={nested} />
      case 'table':
        return <TableView key={key} block={block} />
      case 'blockquote':
        return (
          <blockquote
            key={key}
            className="max-w-[70ch] space-y-3 rounded-r-xl border-l-4 border-accent/40 bg-surface-2/50 py-3.5 pr-4 pl-4 print:border-black print:bg-transparent"
          >
            <LegalBlocks blocks={block.children} nested />
          </blockquote>
        )
      case 'hr':
        return <hr key={key} className="border-border/60" />
    }
  })
}
