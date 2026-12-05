import { useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ArrowPathIcon, ChevronLeftIcon, ChevronRightIcon, XMarkIcon } from '@heroicons/react/16/solid'
import { listPedestrianPassages } from '@/api/PedestrianPassagesAPI'
import { listCameras } from '@/api/CameraAPI'
import { Button } from '@/components/ui/Button'
import { Field, Label } from '@/components/ui/Fieldset'
import { Subheading } from '@/components/ui/Heading'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/Table'
import {
  PEDESTRIAN_DIRECTIONS,
  PEDESTRIAN_PAGE_SIZE,
  dateInputToIso,
  formatCrossedAt,
  isInvertedDateRange,
  pedestrianDirectionMeta,
  pedestrianPassageDetailPath,
} from '@/helpers/pedestrianPassage'
import type { PedestrianDirection } from '@/types/pedestrianPassage'
import { PedestrianDirectionBadge } from './PedestrianDirectionBadge'
import { PedestrianPassageStats } from './PedestrianPassageStats'

const COLUMN_COUNT = 3

function isDirection(value: string): value is PedestrianDirection {
  return PEDESTRIAN_DIRECTIONS.some((direction) => direction === value)
}

function formatRowDate(value: string): string {
  return formatCrossedAt(value, { dateStyle: 'medium', timeStyle: 'short' }) ?? 'fecha desconocida'
}

/** Cómo se activa el registro: es lo primero que necesita saber quien ve la pestaña vacía. */
function HowToEnable() {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center gap-2">
      <p className="font-medium text-zinc-700 dark:text-zinc-300">Aún no hay personas registradas</p>
      <p className="text-sm text-zinc-500 dark:text-zinc-400">
        Para activar el registro, dibuja una línea de paso sobre la puerta en la configuración de la cámara: en{' '}
        <Link to="/settings/cameras" className="font-medium underline underline-offset-2">
          Configuración · Cámaras
        </Link>
        , abre el menú de la cámara y elige <strong className="font-semibold">Registro de personas (línea de paso)</strong>.
        Cada persona que cruce la línea aparecerá aquí con su foto, la hora y si entró o salió.
      </p>
    </div>
  )
}

export function PedestrianPassageTable() {
  const queryClient = useQueryClient()
  const [cameraId, setCameraId] = useState('')
  const [direction, setDirection] = useState<PedestrianDirection | ''>('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [page, setPage] = useState(0)

  const invertedRange = isInvertedDateRange(fromDate, toDate)
  const from = dateInputToIso(fromDate, 'start')
  const to = dateInputToIso(toDate, 'end')

  // Las cámaras son solo para el filtro: si fallan, el listado sigue funcionando.
  const { data: cameras = [] } = useQuery({ queryKey: ['cameras'], queryFn: () => listCameras(), retry: false })

  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ['pedestrian-passages', 'list', { cameraId, direction, from, to, page }],
    queryFn: () =>
      listPedestrianPassages({
        cameraId: cameraId || undefined,
        direction: direction || undefined,
        from,
        to,
        limit: PEDESTRIAN_PAGE_SIZE,
        offset: page * PEDESTRIAN_PAGE_SIZE,
      }),
    enabled: !invertedRange,
    placeholderData: keepPreviousData,
  })

  const items = data?.items ?? []
  const total = data?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / PEDESTRIAN_PAGE_SIZE))
  const hasFilters = cameraId !== '' || direction !== '' || fromDate !== '' || toDate !== ''

  const resetPage = () => setPage(0)
  const clearFilters = () => {
    setCameraId('')
    setDirection('')
    setFromDate('')
    setToDate('')
    resetPage()
  }
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['pedestrian-passages'] })
  }

  const selectedCamera = cameras.find((camera) => camera.id === cameraId)

  let emptyState: ReactNode = null
  if (invertedRange) {
    emptyState = <span role="alert">La fecha «Desde» es posterior a «Hasta». Corrige el rango para ver el registro.</span>
  } else if (isLoading) {
    emptyState = <span>Cargando registro de personas...</span>
  } else if (isError) {
    emptyState = (
      <div role="alert" className="flex flex-col items-center gap-3">
        <span className="text-red-600 dark:text-red-400">
          {error instanceof Error && error.message ? error.message : 'No se pudo cargar el registro de personas'}
        </span>
        <Button outline onClick={() => refetch()} disabled={isFetching}>
          <ArrowPathIcon className={isFetching ? 'animate-spin' : ''} />
          Reintentar
        </Button>
      </div>
    )
  } else if (items.length === 0) {
    emptyState = hasFilters ? 'Ningún registro coincide con los filtros' : <HowToEnable />
  }

  const firstShown = total === 0 ? 0 : page * PEDESTRIAN_PAGE_SIZE + 1
  const lastShown = Math.min(total, page * PEDESTRIAN_PAGE_SIZE + items.length)

  return (
    <>
      <PedestrianPassageStats cameraId={cameraId || undefined} cameraLabel={selectedCamera?.name} />

      <div className="rounded-lg border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <div className="border-b border-zinc-200 p-4 dark:border-zinc-800">
          <div className="mb-3 flex items-center justify-between">
            <Subheading level={3} className="text-sm font-semibold">
              Registro de personas
            </Subheading>
            <div className="flex gap-2">
              <Button plain onClick={refresh} disabled={isFetching} aria-label="Actualizar registro">
                <ArrowPathIcon className={isFetching ? 'size-4 animate-spin motion-reduce:animate-none' : 'size-4'} />
              </Button>
              {hasFilters && (
                <Button plain onClick={clearFilters} aria-label="Limpiar filtros">
                  <XMarkIcon className="size-4" />
                </Button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Field>
              <Label>Cámara</Label>
              <Select
                name="camera"
                value={cameraId}
                onChange={(event) => {
                  setCameraId(event.target.value)
                  resetPage()
                }}
              >
                <option value="">Todas las cámaras</option>
                {cameras.map((camera) => (
                  <option key={camera.id} value={camera.id}>
                    {camera.name || camera.location || camera.id}
                  </option>
                ))}
              </Select>
            </Field>
            <Field>
              <Label>Dirección</Label>
              <Select
                name="direction"
                value={direction}
                onChange={(event) => {
                  setDirection(isDirection(event.target.value) ? event.target.value : '')
                  resetPage()
                }}
              >
                <option value="">Entradas y salidas</option>
                {PEDESTRIAN_DIRECTIONS.map((value) => (
                  <option key={value} value={value}>
                    {pedestrianDirectionMeta(value).label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field>
              <Label>Desde</Label>
              <Input
                type="date"
                name="from"
                value={fromDate}
                max={toDate || undefined}
                onChange={(event) => {
                  setFromDate(event.target.value)
                  resetPage()
                }}
              />
            </Field>
            <Field>
              <Label>Hasta</Label>
              <Input
                type="date"
                name="to"
                value={toDate}
                min={fromDate || undefined}
                onChange={(event) => {
                  setToDate(event.target.value)
                  resetPage()
                }}
              />
            </Field>
          </div>
        </div>

        <div className="overflow-x-auto">
          <Table>
            <TableHead>
              <TableRow>
                <TableHeader>Fecha y hora</TableHeader>
                <TableHeader>Cámara</TableHeader>
                <TableHeader>Dirección</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {emptyState !== null ? (
                <TableRow>
                  <TableCell colSpan={COLUMN_COUNT} className="py-10 text-center text-zinc-500">
                    {emptyState}
                  </TableCell>
                </TableRow>
              ) : (
                items.map((item) => {
                  const date = new Date(item.crossedAt)
                  const validDate = !Number.isNaN(date.getTime())
                  return (
                    // Toda la fila lleva al detalle; el enlace de la primera celda es el foco de teclado.
                    <TableRow
                      key={item.id}
                      href={pedestrianPassageDetailPath(item.id)}
                      title={`Ver detalle del paso del ${formatRowDate(item.crossedAt)}`}
                    >
                      <TableCell>
                        <div className="flex flex-col">
                          <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                            {validDate ? date.toLocaleDateString('es-CL') : 'Fecha desconocida'}
                          </span>
                          {validDate && (
                            <span className="text-xs text-zinc-500 dark:text-zinc-400">
                              {date.toLocaleTimeString('es-CL')}
                            </span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <span className="text-sm">{item.cameraName || item.cameraId || 'Cámara sin identificar'}</span>
                      </TableCell>
                      <TableCell>
                        <PedestrianDirectionBadge direction={item.direction} />
                      </TableCell>
                    </TableRow>
                  )
                })
              )}
            </TableBody>
          </Table>
        </div>

        {!isError && !invertedRange && total > 0 && (
          <nav
            aria-label="Paginación del registro de personas"
            className="flex items-center justify-between gap-3 border-t border-zinc-200 px-4 py-3 dark:border-zinc-800"
          >
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              {firstShown}–{lastShown} de {total}
            </p>
            <div className="flex items-center gap-2">
              <Button plain onClick={() => setPage((current) => Math.max(0, current - 1))} disabled={page === 0}>
                <ChevronLeftIcon />
                Anterior
              </Button>
              <span className="text-sm text-zinc-600 dark:text-zinc-400" aria-live="polite">
                Página {page + 1} de {pageCount}
              </span>
              <Button
                plain
                onClick={() => setPage((current) => Math.min(pageCount - 1, current + 1))}
                disabled={page >= pageCount - 1}
              >
                Siguiente
                <ChevronRightIcon />
              </Button>
            </div>
          </nav>
        )}
      </div>
    </>
  )
}
