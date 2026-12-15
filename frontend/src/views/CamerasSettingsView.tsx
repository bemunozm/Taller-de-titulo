import { PlusIcon } from '@heroicons/react/24/outline'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'react-toastify'
import { listCameras } from '@/api/CameraAPI'
import { CameraDeleteDialog } from '@/components/camera-settings/CameraDeleteDialog'
import { CameraFormSheet, type CameraFormTarget } from '@/components/camera-settings/CameraFormSheet'
import { CameraPanel, type CameraSheetKind } from '@/components/camera-settings/CameraPanel'
import {
  CameraNotFound,
  CamerasEmpty,
  CamerasLoadError,
  CamerasNoResults,
  CamerasSkeleton,
} from '@/components/camera-settings/CamerasPageStates'
import { HealthLine } from '@/components/camera-settings/HealthLine'
import { CameraList } from '@/components/camera-settings/list/CameraList'
import { GuardianSheet, PlatesSheet } from '@/components/camera-settings/sheets'
import { ModuleHeader } from '@/components/settings/ModuleHeader'
import { TraceSearch } from '@/components/traceability/TraceSearch'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import { filterCameras } from '@/helpers/cameras'
import { selectableFaceModes } from '@/helpers/guardianFaceMode'
import { useBiometricState } from '@/hooks/useBiometrics'
import { useCameraPermissions } from '@/hooks/useCameraPermissions'
import { CAMERAS_KEY, useCamerasStatus } from '@/hooks/useCamerasStatus'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { usePermissions } from '@/hooks/usePermissions'
import { parseGuardianFaceMode, type Camera } from '@/types/index'

const SEARCH_LABEL = 'Buscar por nombre o lugar'
const SEARCH_MAX_LENGTH = 80

const PARAMS = { camera: 'camera', create: 'new', edit: 'edit', sheet: 'sheet' } as const
const SHEETS: ReadonlyArray<CameraSheetKind> = ['plates', 'guardian', 'passage']

function readSheet(value: string | null): CameraSheetKind | null {
  return SHEETS.find((sheet) => sheet === value) ?? null
}

/** Devuelve el foco a la fila de la cámara que se cerró (la fila ya está pintada cuando corre el temporizador). */
function focusRow(id: string): void {
  const row = Array.from(document.querySelectorAll<HTMLElement>('[data-row-id]')).find((element) => element.dataset.rowId === id)
  row?.focus()
}

/** Conserva el último valor no nulo: una hoja que se cierra sigue pintada mientras sale. */
function useRetained<T>(value: T | null): T | null {
  const [retained, setRetained] = useState<T | null>(value)
  if (value !== null && value !== retained) setRetained(value)
  return value ?? retained
}

interface SheetRequest {
  kind: CameraSheetKind
  camera: Camera
}

/**
 * Cámaras del condominio: una lista que responde dos preguntas, si cada cámara funciona y qué hace, con un
 * panel de detalle al lado (en celular, una página completa). Las hojas de configuración, el formulario y el
 * detalle viven en la URL: `?camera=`, `?new=1`, `?edit=` y `?sheet=plates|guardian|passage`.
 */
export function CamerasSettingsView() {
  const [params, setParams] = useSearchParams()
  const isDesktop = useIsDesktop()
  const permissions = useCameraPermissions()
  const { hasPermission } = usePermissions()
  const { canCreate, canUpdate, isSuperAdmin, isLoading: permissionsLoading } = permissions

  const camerasQuery = useQuery({ queryKey: CAMERAS_KEY, queryFn: listCameras })
  const statusQuery = useCamerasStatus(canUpdate)
  const cameras = useMemo(() => camerasQuery.data ?? [], [camerasQuery.data])
  const statuses = useMemo(
    () => new Map((statusQuery.data?.cameras ?? []).map((entry) => [entry.id, entry])),
    [statusQuery.data],
  )

  const [search, setSearch] = useState('')
  const query = search.trim().slice(0, SEARCH_MAX_LENGTH)
  const filtered = useMemo(() => filterCameras(cameras, query), [cameras, query])

  // --- URL ---
  // Una sola actualización por evento: las funcionales de React Router no se encolan.
  const updateParams = useCallback(
    (changes: Readonly<Record<string, string | null>>) => {
      setParams(
        (current) => {
          const next = new URLSearchParams(current)
          for (const [name, value] of Object.entries(changes)) {
            if (value === null) next.delete(name)
            else next.set(name, value)
          }
          return next
        },
        { replace: true },
      )
    },
    [setParams],
  )

  const cameraId = params.get(PARAMS.camera)
  const editId = params.get(PARAMS.edit)
  const wantsCreate = params.get(PARAMS.create) === '1'
  const rawSheet = params.get(PARAMS.sheet)
  const sheet = readSheet(rawSheet)

  const hrefFor = useCallback((id: string) => `?${PARAMS.camera}=${encodeURIComponent(id)}`, [])

  const selected = cameras.find((camera) => camera.id === cameraId)
  const loaded = !camerasQuery.isLoading && !camerasQuery.isError
  const missing = cameraId !== null && loaded && !selected
  // Una cámara que no existe se avisa en el panel y la URL se limpia: no queda colgado un `?camera=` inútil.
  const [missingShown, setMissingShown] = useState(false)

  const editCamera = cameras.find((camera) => camera.id === editId)

  // --- Parámetros que no se pueden atender: se limpian en vez de quedar colgados en la URL ---
  useEffect(() => {
    if (!loaded || permissionsLoading) return
    const stale: Record<string, string | null> = {}
    if (cameraId !== null && !selected) {
      stale[PARAMS.camera] = null
      stale[PARAMS.sheet] = null
      setMissingShown(true)
    } else if (selected) {
      setMissingShown(false)
    }
    if (editId !== null && (!editCamera || !canUpdate)) {
      stale[PARAMS.edit] = null
      if (!editCamera) toast.info('No encontramos esa cámara.')
    }
    if (wantsCreate && !canCreate) stale[PARAMS.create] = null
    if (rawSheet !== null && (sheet === null || cameraId === null)) stale[PARAMS.sheet] = null
    if (Object.keys(stale).length > 0) updateParams(stale)
  }, [loaded, permissionsLoading, cameraId, selected, editId, editCamera, canUpdate, wantsCreate, canCreate, rawSheet, sheet, updateParams])

  const closeDetail = () => {
    const closing = cameraId
    updateParams({ [PARAMS.camera]: null, [PARAMS.sheet]: null })
    if (closing) window.setTimeout(() => focusRow(closing), 0)
  }

  // --- Formulario ---
  const editedId = editCamera?.id
  // El formulario necesita un destino estable: un refetch de la lista no debe reiniciarlo mientras se escribe.
  const formTarget = useMemo<CameraFormTarget | null>(() => {
    if (canUpdate && editCamera) return { mode: 'edit', camera: editCamera }
    if (wantsCreate && canCreate) return { mode: 'create' }
    return null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canUpdate, canCreate, wantsCreate, editedId])

  const closeForm = () => updateParams({ [PARAMS.create]: null, [PARAMS.edit]: null })
  const openCreate = () => updateParams({ [PARAMS.create]: '1', [PARAMS.edit]: null })

  // --- Eliminar ---
  const [deleteTarget, setDeleteTarget] = useState<Camera | null>(null)
  const handleDeleted = (camera: Camera) => {
    if (camera.id === cameraId) updateParams({ [PARAMS.camera]: null, [PARAMS.sheet]: null })
  }

  // --- Hojas de configuración ---
  const sheetRequest = useMemo<SheetRequest | null>(
    () => (sheet && selected ? { kind: sheet, camera: selected } : null),
    [sheet, selected],
  )
  const shownSheet = useRetained(sheetRequest)
  const closeSheet = () => updateParams({ [PARAMS.sheet]: null })

  // Niveles de rostro que esta persona puede poner y si la función está encendida. El estado de la función se lee solo
  // para quien podría elegir "comparar" y solo con la hoja del Guardián abierta; si no se puede leer, el servidor decide (409).
  const faceModes = selectableFaceModes(hasPermission)
  const canCompareFace = faceModes.some((mode) => mode === 'shadow')
  const guardianSheetOpen = sheetRequest !== null && sheetRequest.kind !== 'plates'
  const faceState = useBiometricState(canCompareFace && guardianSheetOpen)

  // --- Contenido ---
  let content: ReactNode
  if (camerasQuery.isLoading) {
    content = <CamerasSkeleton />
  } else if (camerasQuery.isError) {
    content = <CamerasLoadError onRetry={() => void camerasQuery.refetch()} />
  } else if (cameras.length === 0) {
    content = <CamerasEmpty canCreate={canCreate} onCreate={openCreate} />
  } else if (filtered.length === 0) {
    content = <CamerasNoResults query={query} onClear={() => setSearch('')} />
  } else {
    content = (
      <CameraList
        cameras={filtered}
        statuses={statuses}
        selectedId={cameraId}
        hrefFor={hrefFor}
        showOrganization={isSuperAdmin}
      />
    )
  }

  let detailContent: ReactNode = null
  if (!selected && (missing || missingShown)) {
    detailContent = <CameraNotFound onBack={() => setMissingShown(false)} />
  } else if (selected) {
    detailContent = (
      <CameraPanel
        key={selected.id}
        camera={selected}
        entry={statuses.get(selected.id)}
        permissions={permissions}
        onClose={closeDetail}
        onEdit={(camera) => updateParams({ [PARAMS.edit]: camera.id, [PARAMS.create]: null })}
        onDelete={setDeleteTarget}
        onConfigure={(kind) => updateParams({ [PARAMS.sheet]: kind })}
      />
    )
  }

  const showHealth = canUpdate && cameras.length > 0

  return (
    <div className="flex flex-col">
      <ModuleHeader
        title="Cámaras"
        actions={
          <>
            {cameras.length > 0 ? (
              <TraceSearch value={search} onChange={setSearch} label={SEARCH_LABEL} className="w-full sm:w-72" />
            ) : null}
            {canCreate ? (
              <Button color="brand" className={BRAND_BUTTON_FIT} onClick={openCreate}>
                <PlusIcon aria-hidden="true" className="size-[18px]" />
                Agregar cámara
              </Button>
            ) : null}
          </>
        }
      />

      {showHealth ? (
        <div className="-mt-3 mb-5 lg:-mt-4 lg:mb-6">
          <HealthLine count={cameras.length} system={statusQuery.data?.system} />
        </div>
      ) : null}

      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-3.5">{content}</div>
        {isDesktop ? (
          <div className="w-[440px] shrink-0 self-start lg:sticky lg:top-6">
            {detailContent ?? (
              <div className="flex min-h-[220px] items-center justify-center rounded-[22px] border border-dashed border-border p-6 text-center text-sm text-fg-muted">
                Elige una cámara para ver su detalle.
              </div>
            )}
          </div>
        ) : (
          detailContent
        )}
      </div>

      <CameraFormSheet
        target={formTarget}
        onClose={closeForm}
        onSaved={() => updateParams({ [PARAMS.edit]: null })}
        onFinishCreate={(camera) => updateParams({ [PARAMS.create]: null, [PARAMS.camera]: camera.id })}
        onFixSource={(camera) => updateParams({ [PARAMS.create]: null, [PARAMS.edit]: camera.id, [PARAMS.camera]: camera.id })}
      />
      <CameraDeleteDialog camera={deleteTarget} onClose={() => setDeleteTarget(null)} onDeleted={handleDeleted} canUpdate={canUpdate} />

      {shownSheet?.kind === 'plates' ? (
        <PlatesSheet camera={shownSheet.camera} canEdit={permissions.canEnableIa} open={sheetRequest !== null} onClose={closeSheet} />
      ) : null}
      {shownSheet && shownSheet.kind !== 'plates' ? (
        <GuardianSheet
          camera={{
            ...shownSheet.camera,
            enableGuardian: shownSheet.camera.enableGuardian === true,
            guardianFaceMode: parseGuardianFaceMode(shownSheet.camera.guardianFaceMode),
          }}
          canEdit={canUpdate}
          faceModes={faceModes}
          faceFunctionEnabled={faceState.data?.enabled}
          initialTool={shownSheet.kind === 'passage' ? 'passage-line' : 'zones'}
          open={sheetRequest !== null}
          onClose={closeSheet}
        />
      ) : null}
    </div>
  )
}
