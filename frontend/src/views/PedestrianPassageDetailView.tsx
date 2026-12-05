import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowPathIcon,
  CameraIcon,
  ChevronLeftIcon,
  ClockIcon,
  DocumentTextIcon,
  ExclamationTriangleIcon,
  PhotoIcon,
  UserIcon,
} from '@heroicons/react/24/outline'
import { getPedestrianPassage } from '@/api/PedestrianPassagesAPI'
import { PedestrianDirectionBadge } from '@/components/traceability/PedestrianDirectionBadge'
import { Button } from '@/components/ui/Button'
import { DescriptionDetails, DescriptionList, DescriptionTerm } from '@/components/ui/DescriptionList'
import { Heading, Subheading } from '@/components/ui/Heading'
import { ApiError } from '@/helpers/httpErrors'
import {
  PEDESTRIAN_PASSAGES_LIST_PATH,
  formatCrossedAt,
  pedestrianDirectionMeta,
} from '@/helpers/pedestrianPassage'
import { toJpegDataUrl } from '@/helpers/securityAlerts'
import { RETENTION_DAYS } from '@/helpers/privacyPolicy'

const CARD = 'rounded-lg border border-zinc-200 bg-white shadow dark:border-zinc-800 dark:bg-zinc-900'
const EMPTY = <span className="text-zinc-400 dark:text-zinc-600">-</span>

function BackToList() {
  const navigate = useNavigate()
  return (
    <Button plain onClick={() => navigate(PEDESTRIAN_PASSAGES_LIST_PATH)} className="mb-4">
      <ChevronLeftIcon className="h-5 w-5" />
      Volver a Trazabilidad
    </Button>
  )
}

function DetailSkeleton() {
  return (
    <div className="mx-auto max-w-7xl p-6" role="status" aria-label="Cargando registro">
      <div className="mb-4 h-10 w-48 animate-pulse motion-reduce:animate-none rounded bg-zinc-200 dark:bg-zinc-800" />
      <div className={`${CARD} mb-6 p-6`}>
        <div className="mb-2 h-8 w-64 animate-pulse motion-reduce:animate-none rounded bg-zinc-200 dark:bg-zinc-800" />
        <div className="h-4 w-48 animate-pulse motion-reduce:animate-none rounded bg-zinc-200 dark:bg-zinc-800" />
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className={`${CARD} h-72 animate-pulse motion-reduce:animate-none lg:col-span-2`} />
        <div className={`${CARD} h-72 animate-pulse motion-reduce:animate-none`} />
      </div>
    </div>
  )
}

interface DetailErrorProps {
  error: unknown
  onRetry: () => void
  retrying: boolean
}

function DetailError({ error, onRetry, retrying }: DetailErrorProps) {
  const status = error instanceof ApiError ? error.status : null
  const notFound = status === 404
  const forbidden = status === 403 || status === 401
  const title = notFound ? 'Registro no encontrado' : forbidden ? 'Sin acceso a este registro' : 'No se pudo cargar el registro'
  const message =
    error instanceof Error && error.message ? error.message : 'Ocurrió un error inesperado. Intenta de nuevo.'

  return (
    <div className="mx-auto max-w-7xl p-6">
      <BackToList />
      <div role="alert" className={`${CARD} p-12 text-center`}>
        <ExclamationTriangleIcon className="mx-auto mb-4 h-16 w-16 text-red-500" aria-hidden="true" />
        <Heading className="mb-2">{title}</Heading>
        <p className="mb-6 text-zinc-500 dark:text-zinc-400">{message}</p>
        {notFound || forbidden ? null : (
          <Button outline onClick={onRetry} disabled={retrying}>
            <ArrowPathIcon className={retrying ? 'animate-spin' : ''} />
            Reintentar
          </Button>
        )}
      </div>
    </div>
  )
}

export function PedestrianPassageDetailView() {
  const { id = '' } = useParams()

  const passageQuery = useQuery({
    queryKey: ['pedestrian-passages', 'detail', id],
    queryFn: () => getPedestrianPassage(id),
    enabled: id !== '',
    // Un 404/403 no se arregla reintentando.
    retry: false,
  })

  const passage = passageQuery.data

  if (passageQuery.isPending && id !== '') return <DetailSkeleton />
  if (!passage) {
    const error = id === '' ? new ApiError('Falta el identificador del registro', 404) : passageQuery.error
    return <DetailError error={error} onRetry={() => passageQuery.refetch()} retrying={passageQuery.isFetching} />
  }

  const meta = pedestrianDirectionMeta(passage.direction)
  const imageSrc = toJpegDataUrl(passage.snapshotJpegB64)
  const when = formatCrossedAt(passage.crossedAt)
  const cameraName = passage.cameraName || passage.cameraId || null

  return (
    <div className="mx-auto max-w-7xl p-6">
      <nav aria-label="Ruta de navegación" className="mb-6">
        <ol className="flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400">
          <li>
            <Link to="/traceability" className="transition-colors hover:text-zinc-900 dark:hover:text-zinc-100">
              Trazabilidad
            </Link>
          </li>
          <ChevronLeftIcon className="h-4 w-4 rotate-180" aria-hidden="true" />
          <li>
            <Link
              to={PEDESTRIAN_PASSAGES_LIST_PATH}
              className="transition-colors hover:text-zinc-900 dark:hover:text-zinc-100"
            >
              Personas
            </Link>
          </li>
          <ChevronLeftIcon className="h-4 w-4 rotate-180" aria-hidden="true" />
          <li aria-current="page" className="font-medium text-zinc-900 dark:text-zinc-100">
            Detalle #{passage.id.slice(0, 8)}
          </li>
        </ol>
      </nav>

      <header className={`${CARD} mb-6 p-6`}>
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-3">
            <div className="rounded-lg bg-zinc-100 p-2 dark:bg-zinc-800">
              <UserIcon className="h-6 w-6 text-zinc-700 dark:text-zinc-300" aria-hidden="true" />
            </div>
            <div>
              <Heading className="mb-2">{meta.sentence}</Heading>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-zinc-600 dark:text-zinc-400">
                <span className="inline-flex items-center gap-1.5">
                  <ClockIcon className="h-4 w-4" aria-hidden="true" />
                  {when ?? 'Fecha desconocida'}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <CameraIcon className="h-4 w-4" aria-hidden="true" />
                  {cameraName ?? 'Cámara sin identificar'}
                </span>
              </div>
            </div>
          </div>
          <PedestrianDirectionBadge direction={passage.direction} />
        </div>
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section aria-labelledby="passage-photo" className={`${CARD} lg:col-span-2`}>
          <div className="flex items-center gap-2 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800">
            <PhotoIcon className="h-5 w-5 text-zinc-700 dark:text-zinc-300" aria-hidden="true" />
            <Subheading id="passage-photo">Foto</Subheading>
          </div>
          <div className="p-6">
            {imageSrc ? (
              <img
                src={imageSrc}
                alt={`${meta.sentence} por ${cameraName ?? 'la cámara'}`}
                className="h-auto w-full rounded-lg border border-zinc-200 bg-zinc-950 object-contain dark:border-zinc-700"
              />
            ) : (
              <div className="rounded-lg border-2 border-dashed border-zinc-300 bg-zinc-100 p-12 text-center dark:border-zinc-700 dark:bg-zinc-800">
                <p className="text-sm font-medium text-zinc-600 dark:text-zinc-400">No hay foto disponible</p>
                <p className="text-xs text-zinc-500">
                  La foto se elimina a los {RETENTION_DAYS.images} días, o este paso se registró sin captura.
                </p>
              </div>
            )}
          </div>
        </section>

        <section aria-labelledby="passage-summary" className={`${CARD} self-start`}>
          <div className="flex items-center gap-2 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800">
            <DocumentTextIcon className="h-5 w-5 text-zinc-700 dark:text-zinc-300" aria-hidden="true" />
            <Subheading id="passage-summary">Información general</Subheading>
          </div>
          <div className="p-6">
            <DescriptionList>
              <DescriptionTerm>Dirección</DescriptionTerm>
              <DescriptionDetails>
                <PedestrianDirectionBadge direction={passage.direction} />
              </DescriptionDetails>

              <DescriptionTerm>Cámara</DescriptionTerm>
              <DescriptionDetails>{cameraName ?? EMPTY}</DescriptionDetails>

              <DescriptionTerm>Fecha y hora</DescriptionTerm>
              <DescriptionDetails>{when ?? EMPTY}</DescriptionDetails>
            </DescriptionList>
            <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
              El sistema no identifica a las personas: solo registra que alguien cruzó la puerta.
            </p>
          </div>
        </section>
      </div>
    </div>
  )
}
