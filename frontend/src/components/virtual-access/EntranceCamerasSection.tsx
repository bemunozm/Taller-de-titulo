import { useId, useState } from 'react'
import { toast } from 'react-toastify'
import { ArrowDownIcon, ArrowUpIcon, VideoCameraIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Select'
import { MAX_ENTRANCE_CAMERAS, type EntranceCameraOption, type EntranceKiosk } from '@/api/EntranceCamerasAPI'
import { getUserFacingErrorMessage } from '@/helpers/httpErrors'
import { useEntranceCameras, useUpdateEntranceCameras } from '@/hooks/useEntranceCameras'

const KIOSK_LABEL: Record<EntranceKiosk['type'], string> = {
  'web-kiosk': 'Kiosco de la entrada',
  'virtual-kiosk': 'QR impreso del acceso',
}

const ICON_BUTTON =
  'flex size-9 items-center justify-center rounded-lg text-fg-muted focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-30 pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg'

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

/** Moves the item at `index` one place up (`-1`) or down (`1`). */
function moveItem<T>(items: readonly T[], index: number, direction: -1 | 1): T[] {
  const target = index + direction
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return [...items]
  const next = [...items]
  const [item] = next.splice(index, 1)
  next.splice(target, 0, item as T)
  return next
}

/**
 * Configuración › Acceso por QR › "Cámaras de la entrada": el administrador elige, por kiosco (el de la entrada y
 * el QR impreso), qué cámaras puede ver EN VIVO el residente que contesta una llamada directa, y en qué orden (la
 * primera se abre sola). Sin cámaras, la llamada es solo de audio.
 */
export function EntranceCamerasSection() {
  const overview = useEntranceCameras()
  const data = overview.data

  return (
    <section aria-labelledby="entrance-cameras-title" className="mt-6 flex flex-col gap-3 rounded-[22px] border border-hairline bg-surface p-5 shadow-card print:hidden">
      <div className="flex items-center gap-2.5">
        <VideoCameraIcon aria-hidden="true" className="size-5 text-fg-muted" />
        <h2 id="entrance-cameras-title" className="text-base font-semibold text-fg">
          Cámaras de la entrada
        </h2>
      </div>
      <p className="text-sm text-fg-muted">
        Cuando un residente habla con una visita, puede ver estas cámaras en vivo mientras dura la llamada, aunque no tenga permiso de
        cámaras. Solo quien contesta, solo mientras dura y sin grabar.
      </p>
      <p className="text-sm font-medium text-warning">
        Cualquier residente que conteste una llamada de ese kiosco podrá ver estas cámaras: elige solo las que muestran la entrada.
      </p>

      {overview.isPending ? (
        <div role="status" aria-busy="true" className="h-24 animate-pulse rounded-xl bg-surface-2 motion-reduce:animate-none">
          <span className="sr-only">Cargando las cámaras de la entrada</span>
        </div>
      ) : overview.isError || !data ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-danger">
          {getUserFacingErrorMessage(overview.error, 'No pudimos cargar las cámaras de la entrada.')}
          <Button outline onClick={() => overview.refetch()}>
            Reintentar
          </Button>
        </div>
      ) : data.kiosks.length === 0 ? (
        <p className="text-sm text-fg-muted">Aún no hay un kiosco ni un QR activo en el condominio. Activa el acceso por QR para elegir sus cámaras.</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {data.kiosks.map((kiosk) => (
            <li key={`${kiosk.id}:${kiosk.cameraIds.join(',')}`}>
              <KioskCamerasEditor kiosk={kiosk} cameras={data.cameras} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function KioskCamerasEditor({ kiosk, cameras }: { kiosk: EntranceKiosk; cameras: readonly EntranceCameraOption[] }) {
  const [draft, setDraft] = useState<string[]>(kiosk.cameraIds)
  const update = useUpdateEntranceCameras()
  const selectId = useId()
  const names = new Map(cameras.map((camera) => [camera.id, camera.name]))
  const available = cameras.filter((camera) => !draft.includes(camera.id))
  const dirty = !sameList(draft, kiosk.cameraIds)
  const full = draft.length >= MAX_ENTRANCE_CAMERAS

  const save = () => {
    update.mutate(
      { kioskId: kiosk.id, cameraIds: draft },
      {
        onSuccess: () => toast.success('Cámaras de la entrada guardadas'),
        onError: (error) => toast.error(getUserFacingErrorMessage(error, 'No pudimos guardar las cámaras. Inténtalo de nuevo.')),
      },
    )
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-hairline p-4">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 className="text-sm font-semibold text-fg">{KIOSK_LABEL[kiosk.type]}</h3>
        <span className="text-sm text-fg-muted">{kiosk.location}</span>
        {kiosk.active ? null : <span className="text-xs font-medium text-warning">Desactivado</span>}
      </div>

      {draft.length === 0 ? (
        <p className="text-sm text-fg-muted">Sin cámaras: la llamada con la visita será solo de audio.</p>
      ) : (
        <ol aria-label={`Cámaras de ${KIOSK_LABEL[kiosk.type]}, en orden`} className="flex flex-col gap-1.5">
          {draft.map((id, index) => {
            const name = names.get(id) ?? 'Cámara'
            return (
              <li key={id} className="flex items-center gap-2 rounded-lg bg-surface-2 py-1 pr-1 pl-3">
                <span aria-hidden="true" className="w-5 text-sm font-semibold text-fg-muted tabular-nums">
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg">{name}</span>
                <button
                  type="button"
                  aria-label={`Subir ${name}`}
                  className={ICON_BUTTON}
                  disabled={index === 0}
                  onClick={() => setDraft((current) => moveItem(current, index, -1))}
                >
                  <ArrowUpIcon aria-hidden="true" className="size-4" />
                </button>
                <button
                  type="button"
                  aria-label={`Bajar ${name}`}
                  className={ICON_BUTTON}
                  disabled={index === draft.length - 1}
                  onClick={() => setDraft((current) => moveItem(current, index, 1))}
                >
                  <ArrowDownIcon aria-hidden="true" className="size-4" />
                </button>
                <button
                  type="button"
                  aria-label={`Quitar ${name}`}
                  className={ICON_BUTTON}
                  onClick={() => setDraft((current) => current.filter((item) => item !== id))}
                >
                  <XMarkIcon aria-hidden="true" className="size-4" />
                </button>
              </li>
            )
          })}
        </ol>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={selectId} className="sr-only">
          Agregar cámara
        </label>
        <div className="min-w-48 flex-1 sm:max-w-xs">
          <Select
            id={selectId}
            value=""
            disabled={full || available.length === 0}
            onChange={(event) => {
              const id = event.target.value
              if (id) setDraft((current) => (current.includes(id) || current.length >= MAX_ENTRANCE_CAMERAS ? current : [...current, id]))
            }}
          >
            <option value="">
              {full ? `Máximo ${MAX_ENTRANCE_CAMERAS} cámaras` : available.length === 0 ? 'No quedan cámaras por agregar' : 'Agregar cámara…'}
            </option>
            {available.map((camera) => (
              <option key={camera.id} value={camera.id}>
                {camera.name}
              </option>
            ))}
          </Select>
        </div>
        <Button color="brand" onClick={save} disabled={!dirty || update.isPending}>
          {update.isPending ? 'Guardando…' : 'Guardar'}
        </Button>
        {dirty ? (
          <Button plain onClick={() => setDraft(kiosk.cameraIds)} disabled={update.isPending}>
            Descartar
          </Button>
        ) : null}
      </div>
    </div>
  )
}
