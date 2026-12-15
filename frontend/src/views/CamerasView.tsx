import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { listCameras } from '@/api/CameraAPI'
import { CameraList } from '@/components/cameras/CameraList'
import { CameraMosaic } from '@/components/cameras/CameraMosaic'
import { CameraSingleLayout } from '@/components/cameras/CameraSingleLayout'
import { CameraSearchField } from '@/components/cameras/CameraSearchField'
import { CameraStage, type NavigationSource } from '@/components/cameras/CameraStage'
import { CamerasEmptyState } from '@/components/cameras/CamerasEmptyState'
import { CamerasToolbar } from '@/components/cameras/CamerasToolbar'
import { meetsAccessRequirement, type AccessRequirement } from '@/helpers/accessRequirement'
import { countOnlineCameras, filterCameras } from '@/helpers/cameras'
import {
  readSearch,
  readViewMode,
  writeSearch,
  writeViewMode,
  type CamerasViewMode,
} from '@/helpers/camerasPreferences'
import type { SwipeDirection } from '@/helpers/swipe'
import { useAuth } from '@/hooks/useAuth'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { ADMIN_ROLES } from '@/navigation/navItems'
import type { Camera } from '@/types/index'

const SEARCH_DEBOUNCE_MS = 250
const EMPTY_CAMERAS: ReadonlyArray<Camera> = []

/** Mismo requisito que el acceso a "Configuración" y a la ruta de cámaras del panel. */
const MANAGE_CAMERAS_REQUIREMENT: AccessRequirement = { permission: 'cameras.read', anyRole: ADMIN_ROLES }

export default function CamerasView() {
  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ['cameras'], queryFn: () => listCameras() })
  const { data: user } = useAuth()
  const isDesktop = useIsDesktop()

  const [mode, setMode] = useState<CamerasViewMode>(readViewMode)
  // La cámara elegida se guarda por id: la posición cambia al filtrar.
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  const [animateChange, setAnimateChange] = useState(false)

  const [query, setQuery] = useState(readSearch)
  const [debouncedQuery, setDebouncedQuery] = useState(query)

  const cameras = data ?? EMPTY_CAMERAS

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query)
      writeSearch(query)
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [query])

  const filtered = useMemo(() => filterCameras(cameras, debouncedQuery), [cameras, debouncedQuery])
  const online = useMemo(() => countOnlineCameras(cameras), [cameras])

  // Si la búsqueda deja fuera la elegida, se muestra la primera del resultado.
  const selectedIndex = Math.max(0, filtered.findIndex((camera) => camera.id === selectedId))
  const selected = filtered[selectedIndex]

  const changeQuery = useCallback((next: string) => {
    setQuery(next)
  }, [])

  const clearQuery = useCallback(() => {
    setQuery('')
    setDebouncedQuery('')
    writeSearch('')
  }, [])

  const changeMode = useCallback((next: CamerasViewMode) => {
    setMode(next)
    writeViewMode(next)
  }, [])

  const navigate = useCallback(
    (direction: SwipeDirection, source: NavigationSource) => {
      if (filtered.length < 2) return
      const step = direction === 'next' ? 1 : -1
      const target = filtered[(selectedIndex + step + filtered.length) % filtered.length]
      setAnimateChange(source === 'pointer')
      setSelectedId(target.id)
    },
    [filtered, selectedIndex],
  )

  const selectFromList = useCallback((cameraId: string) => {
    setAnimateChange(true)
    setSelectedId(cameraId)
  }, [])

  const openFromMosaic = useCallback(
    (cameraId: string) => {
      setAnimateChange(false)
      setSelectedId(cameraId)
      changeMode('single')
    },
    [changeMode],
  )

  // En celular, con la cámara en grande, el buscador baja junto a la lista (si hay lista que buscar).
  const searchBelowVideo = !isDesktop && mode === 'single' && !isLoading && filtered.length > 0

  const renderBody = () => {
    if (isLoading) return <CamerasEmptyState kind="loading" mode={mode} />
    if (cameras.length === 0) {
      return isError ? (
        <CamerasEmptyState kind="error" onRetry={() => void refetch()} />
      ) : (
        <CamerasEmptyState kind="empty" canManageCameras={meetsAccessRequirement(user, MANAGE_CAMERAS_REQUIREMENT)} />
      )
    }
    if (filtered.length === 0) {
      return <CamerasEmptyState kind="no-results" query={debouncedQuery.trim()} onClear={clearQuery} />
    }

    if (mode === 'mosaic') {
      return (
        <CameraMosaic
          cameras={filtered}
          onOpen={openFromMosaic}
        />
      )
    }

    return (
      <CameraSingleLayout>
        {(fit, footerRef) => (
          <>
            <CameraStage
              camera={selected}
              position={selectedIndex + 1}
              total={filtered.length}
              onNavigate={navigate}
              animateChange={animateChange}
              frameHeight={fit?.frameHeight}
              footerRef={footerRef}
            />
            <div className="flex min-w-0 flex-col gap-2">
              {searchBelowVideo ? (
                <CameraSearchField value={query} onChange={changeQuery} onClear={clearQuery} />
              ) : null}
              <CameraList
                cameras={filtered}
                selectedId={selected.id}
                onSelect={selectFromList}
                height={fit?.frameHeight}
              />
            </div>
          </>
        )}
      </CameraSingleLayout>
    )
  }

  return (
    <div className="flex flex-col gap-4 lg:gap-5">
      <CamerasToolbar
        total={cameras.length}
        online={online}
        query={query}
        onQueryChange={changeQuery}
        onClearQuery={clearQuery}
        mode={mode}
        onModeChange={changeMode}
        hideSearch={searchBelowVideo}
      />
      {renderBody()}
    </div>
  )
}
