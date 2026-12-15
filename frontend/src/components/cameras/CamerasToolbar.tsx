import { Squares2X2Icon, VideoCameraIcon } from '@heroicons/react/20/solid'
import { SegmentedControl, type SegmentedControlOption } from '@/components/ui/SegmentedControl'
import type { CamerasViewMode } from '@/helpers/camerasPreferences'
import { CameraSearchField } from './CameraSearchField'

const MODE_OPTIONS: ReadonlyArray<SegmentedControlOption<CamerasViewMode>> = [
  { value: 'single', label: 'Una cámara', compactLabel: 'Una', icon: VideoCameraIcon },
  { value: 'mosaic', label: 'Mosaico', icon: Squares2X2Icon },
]

interface CamerasToolbarProps {
  total: number
  online: number
  query: string
  onQueryChange: (query: string) => void
  onClearQuery: () => void
  mode: CamerasViewMode
  onModeChange: (mode: CamerasViewMode) => void
  /** En celular y en modo "Una cámara" el buscador va bajo el video, junto a la lista. */
  hideSearch?: boolean
}

export function CamerasToolbar({
  total,
  online,
  query,
  onQueryChange,
  onClearQuery,
  mode,
  onModeChange,
  hideSearch = false,
}: CamerasToolbarProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <div className="flex flex-col lg:flex-row lg:items-baseline lg:gap-3">
        <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-fg lg:text-2xl">Cámaras</h1>
        <p aria-live="polite" className="text-[13px] text-fg-muted lg:text-sm">
          {total > 0 ? `${online} de ${total} en línea` : null}
        </p>
      </div>

      <div className="contents lg:flex lg:items-center lg:gap-3">
        {hideSearch ? null : (
          <CameraSearchField
            value={query}
            onChange={onQueryChange}
            onClear={onClearQuery}
            className="order-3 w-full lg:order-none lg:w-[300px]"
          />
        )}
        <SegmentedControl
          aria-label="Modo de visualización"
          options={MODE_OPTIONS}
          value={mode}
          onChange={onModeChange}
        />
      </div>
    </div>
  )
}
