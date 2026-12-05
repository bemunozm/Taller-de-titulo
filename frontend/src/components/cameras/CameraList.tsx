import { useEffect, useRef } from 'react'
import clsx from 'clsx'
import { getCameraName, getUnavailableReason } from '@/helpers/cameras'
import type { Camera } from '@/types/index'

interface CameraListProps {
  cameras: ReadonlyArray<Camera>
  selectedId: string | undefined
  onSelect: (cameraId: string) => void
  /** Alto fijo del panel en escritorio (px), igual al del video. Sin él, el panel crece con su contenido. */
  height?: number
}

const STATUS_LABEL = {
  inactive: 'Desactivada',
  unregistered: 'Sin conexión',
} as const

/** Deja la fila a la vista dentro del propio contenedor, sin mover la página. */
function scrollRowIntoView(container: HTMLElement, row: HTMLElement): void {
  const rowTop = row.offsetTop
  const rowBottom = rowTop + row.offsetHeight

  if (rowTop < container.scrollTop) {
    container.scrollTop = rowTop - 8
  } else if (rowBottom > container.scrollTop + container.clientHeight) {
    container.scrollTop = rowBottom - container.clientHeight + 8
  }
}

/**
 * Lista de cámaras para elegir cuál ver. En escritorio es un panel con scroll
 * propio junto al video; en celular, la lista bajo el video.
 */
export function CameraList({ cameras, selectedId, onSelect, height }: CameraListProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const rowRefs = useRef(new Map<string, HTMLButtonElement>())

  useEffect(() => {
    const container = containerRef.current
    const row = selectedId ? rowRefs.current.get(selectedId) : undefined
    if (container && row) scrollRowIntoView(container, row)
  }, [selectedId])

  return (
    <div
      style={height ? { height } : undefined}
      className="flex min-w-0 flex-col lg:rounded-[14px] lg:border lg:border-border lg:bg-surface lg:p-2"
    >
      <h2 className="shrink-0 px-3 pt-2 pb-1.5 text-xs font-semibold tracking-[0.05em] text-fg-muted uppercase max-lg:hidden">
        Todas las cámaras
      </h2>
      <div ref={containerRef} className="relative min-h-0 flex-1 overflow-y-auto">
      <ul className="flex flex-col gap-0.5">
        {cameras.map((camera) => {
          const isSelected = camera.id === selectedId
          const reason = getUnavailableReason(camera)

          return (
            <li key={camera.id}>
              <button
                type="button"
                ref={(node) => {
                  if (node) rowRefs.current.set(camera.id, node)
                  else rowRefs.current.delete(camera.id)
                }}
                aria-current={isSelected ? 'true' : undefined}
                onClick={() => onSelect(camera.id)}
                className={clsx(
                  'flex min-h-14 w-full items-center gap-3 rounded-[10px] px-3 py-2 text-left text-[15px] text-fg lg:text-sm',
                  'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100',
                  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
                  isSelected ? 'bg-selected font-semibold' : 'font-medium pointer-fine:hover:bg-surface-2',
                )}
              >
                <span
                  aria-hidden="true"
                  className={clsx(
                    'size-2.5 shrink-0 rounded-full',
                    reason === null ? 'bg-success' : reason === 'inactive' ? 'bg-fg-muted' : 'bg-danger',
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{getCameraName(camera)}</span>
                  {camera.location ? (
                    <span className="block truncate text-[13px] font-normal text-fg-muted lg:text-xs">
                      {camera.location}
                    </span>
                  ) : null}
                </span>
                {reason ? (
                  <span
                    className={clsx(
                      'shrink-0 text-xs font-medium',
                      reason === 'unregistered' ? 'text-danger' : 'text-fg-muted',
                    )}
                  >
                    {STATUS_LABEL[reason]}
                  </span>
                ) : null}
              </button>
            </li>
          )
        })}
      </ul>
      </div>
    </div>
  )
}
