import type { CameraStatusEntry } from '@/api/CameraAPI'
import { getCameraStatus, sortCamerasForList } from '@/helpers/cameraStatus'
import type { Camera } from '@/types/index'
import { CameraRow } from './CameraRow'

interface CameraListProps {
  cameras: ReadonlyArray<Camera>
  statuses: ReadonlyMap<string, CameraStatusEntry>
  selectedId: string | null
  /** Enlace a la fila: conserva la búsqueda en la URL. */
  hrefFor: (id: string) => string
  showOrganization: boolean
}

/** Lista de cámaras en una sola tarjeta. Las desactivadas van al final. */
export function CameraList({ cameras, statuses, selectedId, hrefFor, showOrganization }: CameraListProps) {
  const ordered = sortCamerasForList(cameras)
  const hasSelection = selectedId !== null

  return (
    <div className="@container rounded-[22px] border border-hairline bg-surface p-1.5 shadow-card @[640px]:p-2">
      <ul aria-label="Cámaras">
        {ordered.map((camera) => (
          <li key={camera.id} className="[&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline">
            <CameraRow
              camera={camera}
              status={getCameraStatus(camera, statuses.get(camera.id))}
              href={hrefFor(camera.id)}
              selected={camera.id === selectedId}
              replace={hasSelection}
              showOrganization={showOrganization}
            />
          </li>
        ))}
      </ul>
    </div>
  )
}
