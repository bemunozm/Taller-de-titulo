import {
  BellIcon,
  ChevronRightIcon,
  ClockIcon,
  LockOpenIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  TrashIcon,
  UserIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'
import { ArrowLeftIcon, ArrowRightIcon } from '@heroicons/react/16/solid'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useRef, type ComponentType, type ReactNode, type SVGProps } from 'react'
import { Link } from 'react-router-dom'
import { getVehiclePassages } from '@/api/VehicleAPI'
import { ConfirmInlineButton } from '@/components/ui/ConfirmInlineButton'
import { DetailShell } from '@/components/traceability/DetailShell'
import { DecisionTag } from '@/components/traceability/TraceTag'
import { LicensePlate } from '@/components/visits/LicensePlate'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '@/components/traceability/traceButtons'
import { gateDidNotOpen, gateOutcomeNote, gateSafetyOutcome } from '@/helpers/gateSafety'
import { getVehicleTypeLabel, getAccessLevelLabel } from '@/helpers/vehicleAccess'
import { formatPassageMoment, formatVehicleMeta, getPassageDirectionLabel } from '@/helpers/vehicleActivity'
import { getVehicleActions } from '@/helpers/vehicleActions'
import { getGateSentence, type GateSentence } from '@/helpers/vehicleGate'
import { describeVehicleOwner } from '@/helpers/vehicleOwner'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useSetVehicleActive } from '@/hooks/useSetVehicleActive'
import { vehiclePassagesKey } from '@/hooks/useVehicleList'
import type { VehiclePermissions } from '@/hooks/useVehiclePermissions'
import type { VehicleDetail, VehiclePassage } from '@/types/index'

const DETAIL_LABEL = 'Detalle del vehículo'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

export interface VehiclePanelProps {
  vehicle: VehicleDetail
  now: Date
  permissions: VehiclePermissions
  /** Quien mira (solo se usa para decirle "Tú" a quien no ve todo el condominio). */
  viewerId: string | null
  onClose: () => void
  onEdit: (vehicle: VehicleDetail) => void
  onDelete: (vehicle: VehicleDetail) => void
}

// ---------------------------------------------------------------------------------------------
// Piezas compartidas por el panel de PC y la página de celular
// ---------------------------------------------------------------------------------------------

function describeCar(vehicle: VehicleDetail): { title: string; details: string } {
  const title = [vehicle.brand, vehicle.model].filter(Boolean).join(' ').trim()
  const details = [vehicle.color, vehicle.year ? String(vehicle.year) : null, getVehicleTypeLabel(vehicle.vehicleType)]
    .filter(Boolean)
    .join(' · ')
  return { title: title || 'Sin descripción', details }
}

/** Patente y vehículo: la cabecera del panel y de la página. */
function VehicleHeading({ vehicle, trailing }: { vehicle: VehicleDetail; trailing?: ReactNode }) {
  const { title, details } = describeCar(vehicle)
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="flex min-w-0 items-center gap-3.5">
        <LicensePlate plate={vehicle.plate} className="shrink-0 px-3 pt-1 text-xl" />
        <div className="flex min-w-0 flex-col">
          <h2 className="truncate text-lg leading-tight font-semibold text-fg">{title}</h2>
          {details ? <p className="truncate text-sm text-fg-muted">{details}</p> : null}
        </div>
      </div>
      {trailing}
    </div>
  )
}

const SENTENCE_ICONS: Record<GateSentence['kind'], Icon> = {
  opens: LockOpenIcon,
  visit: UserIcon,
  desk: BellIcon,
  inactive: PauseIcon,
}

const SENTENCE_TONES: Record<GateSentence['tone'], string> = {
  success: 'bg-success/14 text-success',
  accent: 'bg-accent/13 text-accent',
  warning: 'bg-warning/16 text-warning',
  muted: 'bg-surface-2 text-fg-muted',
}

/** Qué hace el portón con esta patente, en una frase: explica la etiqueta de la lista. */
function GateSentenceBlock({ sentence }: { sentence: GateSentence }) {
  const SentenceIcon = SENTENCE_ICONS[sentence.kind]
  return (
    <div className="flex items-start gap-3">
      <span
        aria-hidden="true"
        className={clsx('flex size-9 shrink-0 items-center justify-center rounded-full', SENTENCE_TONES[sentence.tone])}
      >
        <SentenceIcon className="size-[18px]" />
      </span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="text-[15px] font-semibold text-fg">{sentence.title}</p>
        <p className="text-sm leading-snug text-fg-muted">{sentence.description}</p>
      </div>
    </div>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-fg-muted">{label}</dt>
      <dd className="min-w-0 truncate text-sm font-medium text-fg">{children}</dd>
    </div>
  )
}

/** Cuatro datos en dos columnas. */
function VehicleFacts({ vehicle, viewerId, canViewAll }: { vehicle: VehicleDetail; viewerId: string | null; canViewAll: boolean }) {
  const owner = describeVehicleOwner(vehicle, { viewerId, canViewAll })
  const visit = vehicle.activeVisit ?? null
  const house = canViewAll ? (vehicle.household ?? 'Sin casa') : owner.hasOwner ? 'Tu casa' : 'Sin casa'

  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3.5 border-y border-hairline py-4">
      <Fact label="Propietario">{owner.name}</Fact>
      {visit ? (
        <Fact label="Visita de hoy">
          <Link
            to={`/visits?visit=${encodeURIComponent(visit.id)}`}
            className="inline-flex max-w-full items-center gap-1 font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <span className="truncate">{visit.visitorName}</span>
            <ChevronRightIcon aria-hidden="true" className="size-3 shrink-0" />
          </Link>
        </Fact>
      ) : (
        <Fact label="Casa">{house}</Fact>
      )}
      <Fact label="Acceso">{getAccessLevelLabel(vehicle.accessLevel) ?? 'Sin nivel'}</Fact>
      <Fact label="Tipo">{getVehicleTypeLabel(vehicle.vehicleType) ?? 'Sin especificar'}</Fact>
    </dl>
  )
}

const SECTION_TITLE = 'text-xs font-semibold tracking-[0.06em] text-fg-muted'

function PassageRow({ passage, now, linked }: { passage: VehiclePassage; now: Date; linked: boolean }) {
  const outcome = passage.decision === 'Permitido' ? gateSafetyOutcome(passage.reason) : null
  const didNotOpen = gateDidNotOpen(outcome)
  const note = gateOutcomeNote(outcome)
  const camera = passage.cameraName ?? 'Cámara sin identificar'
  const cameraLine = note ? `${camera} · ${note}` : camera
  const DirectionIcon = passage.direction === 'entry' ? ArrowRightIcon : passage.direction === 'exit' ? ArrowLeftIcon : null
  const directionLabel = didNotOpen ? `Intentó ${passage.direction === 'entry' ? 'entrar' : passage.direction === 'exit' ? 'salir' : 'pasar'}` : getPassageDirectionLabel(passage.direction)
  const rowClass =
    'grid min-h-[52px] grid-cols-[96px_minmax(0,1fr)_auto] items-center gap-x-3 py-1.5 lg:grid-cols-[92px_72px_minmax(0,1fr)_auto]'

  const content = (
    <>
      <span className="text-sm font-semibold text-fg tabular-nums">{formatPassageMoment(passage.at, now)}</span>
      <span className="flex min-w-0 flex-col lg:contents">
        <span
          className={clsx(
            'inline-flex items-center gap-1.5 text-sm font-medium',
            didNotOpen
              ? 'text-fg-muted'
              : passage.direction === 'entry'
                ? 'text-success'
                : passage.direction === 'exit'
                  ? 'text-accent'
                  : 'text-fg-muted',
          )}
        >
          {DirectionIcon ? <DirectionIcon aria-hidden="true" className="size-3.5 shrink-0" /> : null}
          {directionLabel}
        </span>
        <small title={cameraLine} className="truncate text-xs text-fg-muted lg:text-[13px]">
          {cameraLine}
        </small>
      </span>
      <DecisionTag decision={passage.decision} reason={passage.reason} />
    </>
  )

  return (
    <li className="[&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline">
      {linked ? (
        <Link
          to={`/traceability?tab=vehicles&item=${encodeURIComponent(passage.attemptId)}`}
          className={clsx(
            rowClass,
            '-mx-2 rounded-lg px-2 transition-colors duration-150 ease-(--ease-out) motion-reduce:transition-none',
            'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2',
          )}
        >
          {content}
        </Link>
      ) : (
        <div className={rowClass}>{content}</div>
      )}
    </li>
  )
}

function VehiclePassagesSection({ vehicle, now, canTrace }: { vehicle: VehicleDetail; now: Date; canTrace: boolean }) {
  const query = useQuery({
    queryKey: vehiclePassagesKey(vehicle.id),
    queryFn: () => getVehiclePassages(vehicle.id, 3),
  })
  const passages = query.data?.items ?? []
  const last30Days = query.data?.last30Days ?? 0

  let trailing: ReactNode = null
  if (passages.length > 0) {
    trailing = canTrace ? (
      <Link
        to={`/traceability?tab=vehicles&q=${encodeURIComponent(vehicle.plate)}`}
        className="inline-flex min-h-8 items-center gap-0.5 rounded-lg text-[13px] font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        Ver en Trazabilidad
        <ChevronRightIcon aria-hidden="true" className="size-3.5" />
      </Link>
    ) : last30Days > 0 ? (
      <small className="text-xs text-fg-muted">{last30Days} en 30 días</small>
    ) : null
  }

  let body: ReactNode
  if (query.isLoading) {
    body = (
      <div role="status" aria-busy="true" className="flex flex-col gap-2.5 motion-safe:animate-pulse">
        <span className="sr-only">Cargando los últimos pasos</span>
        {[0, 1, 2].map((slot) => (
          <span key={slot} aria-hidden="true" className="h-10 rounded-lg bg-surface-2" />
        ))}
      </div>
    )
  } else if (query.isError) {
    body = (
      <p role="alert" className="flex flex-wrap items-center gap-x-3 text-sm text-fg-muted">
        No pudimos cargar los pasos.
        <button
          type="button"
          onClick={() => void query.refetch()}
          className="min-h-11 rounded-lg font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Reintentar
        </button>
      </p>
    )
  } else if (passages.length === 0) {
    body = (
      <div className="flex items-start gap-2.5 rounded-xl bg-surface-2 p-3.5 text-sm text-fg-muted">
        <ClockIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
        <p>Todavía no pasa por el portón. Cuando la cámara lea esta patente, aparecerá aquí.</p>
      </div>
    )
  } else {
    body = (
      <ul aria-label="Últimos pasos">
        {passages.map((passage) => (
          <PassageRow key={passage.attemptId} passage={passage} now={now} linked={canTrace} />
        ))}
      </ul>
    )
  }

  return (
    <section aria-labelledby="vehicle-passages-title" className="flex flex-col gap-2.5">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h3 id="vehicle-passages-title" className={SECTION_TITLE}>
          ÚLTIMOS PASOS
        </h3>
        {trailing}
      </div>
      {body}
    </section>
  )
}

/** Todo lo que va entre la cabecera y las acciones; igual en PC y en celular. */
function VehicleBody({ vehicle, now, permissions, viewerId }: Pick<VehiclePanelProps, 'vehicle' | 'now' | 'permissions' | 'viewerId'>) {
  const owner = describeVehicleOwner(vehicle, { viewerId, canViewAll: permissions.canViewAll })
  const sentence = getGateSentence(
    { ...vehicle, hasOwner: owner.hasOwner },
    {
      ownerName: owner.hasOwner ? vehicle.owner?.name : null,
      ownerIsViewer: owner.isViewer,
      activeVisit: vehicle.activeVisit ?? null,
      // Reactivar es de quien ve todo el condominio: a los demás se les explica por qué no hay botón.
      canReactivate: permissions.canUpdate && permissions.canViewAll,
    },
    now,
  )

  return (
    <>
      <GateSentenceBlock sentence={sentence} />
      <VehicleFacts vehicle={vehicle} viewerId={viewerId} canViewAll={permissions.canViewAll} />
      <VehiclePassagesSection vehicle={vehicle} now={now} canTrace={permissions.canTrace} />
      <p className="text-xs text-fg-muted">{formatVehicleMeta(vehicle.createdAt, vehicle.updatedAt, now)}</p>
    </>
  )
}

// ---------------------------------------------------------------------------------------------
// Acciones: según los permisos reales, no según el nombre del rol
// ---------------------------------------------------------------------------------------------

interface VehicleActionsProps {
  vehicle: VehicleDetail
  permissions: VehiclePermissions
  layout: 'panel' | 'bar'
  onEdit: (vehicle: VehicleDetail) => void
  onDelete: (vehicle: VehicleDetail) => void
}

function VehicleActions({ vehicle, permissions, layout, onEdit, onDelete }: VehicleActionsProps) {
  const setActive = useSetVehicleActive()
  const available = getVehicleActions(vehicle, permissions)
  const inactive = vehicle.active === false
  const bar = layout === 'bar'
  const grow = bar ? 'flex-1 min-h-12' : ''

  if (!available.edit && !available.toggle && !available.remove) return null

  const toggle = available.toggle ? (
    inactive ? (
      <button
        key="activate"
        type="button"
        className={clsx(PRIMARY_BUTTON, grow, !bar && 'min-h-[38px] px-3.5 text-[13px] sm:min-h-[38px]')}
        disabled={setActive.isPending}
        onClick={() => setActive.mutate({ vehicle, active: true })}
      >
        <PlayIcon aria-hidden="true" className="size-4" />
        {setActive.isPending ? 'Activando…' : 'Activar'}
      </button>
    ) : (
      <ConfirmInlineButton
        key="deactivate"
        icon={PauseIcon}
        armedTone="warning"
        confirmLabel="Toca de nuevo para desactivar"
        busy={setActive.isPending}
        busyLabel="Desactivando…"
        className={bar ? 'min-h-12 flex-1 text-sm' : undefined}
        onConfirm={() => setActive.mutate({ vehicle, active: false })}
      >
        Desactivar
      </ConfirmInlineButton>
    )
  ) : null

  const edit = available.edit ? (
    <button
      key="edit"
      type="button"
      className={clsx(SECONDARY_BUTTON, grow, !bar && 'min-h-[38px] px-3.5 text-[13px]')}
      onClick={() => onEdit(vehicle)}
    >
      <PencilIcon aria-hidden="true" className="size-4" />
      Editar
    </button>
  ) : null

  const remove = available.remove ? (
    <button
      type="button"
      aria-label={bar ? 'Eliminar el vehículo' : undefined}
      onClick={() => onDelete(vehicle)}
      className={clsx(
        'inline-flex items-center justify-center gap-1.5 rounded-xl text-sm font-semibold text-danger',
        'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2',
        bar ? 'size-12 shrink-0 border border-border' : 'min-h-11 px-3',
      )}
    >
      <TrashIcon aria-hidden="true" className="size-[18px]" />
      {bar ? null : 'Eliminar'}
    </button>
  ) : null

  if (bar) {
    return (
      <div className="flex items-center gap-2">
        {remove}
        {toggle}
        {edit}
      </div>
    )
  }

  return (
    <div className="flex items-center justify-between gap-2 border-t border-hairline py-2.5 pr-3.5 pl-2">
      {remove ?? <span />}
      <span className="flex items-center gap-2">
        {inactive ? (
          <>
            {edit}
            {toggle}
          </>
        ) : (
          <>
            {toggle}
            {edit}
          </>
        )}
      </span>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// PC: panel junto a la lista. Celular: página completa con las acciones fijas abajo.
// ---------------------------------------------------------------------------------------------

function DesktopPanel({ vehicle, now, permissions, viewerId, onClose, onEdit, onDelete }: VehiclePanelProps) {
  const panelRef = useRef<HTMLElement | null>(null)

  // Al abrir el foco pasa al panel; al cambiar de vehículo ya está dentro.
  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true })
  }, [])

  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      aria-label={DETAIL_LABEL}
      className="flex max-h-[calc(100svh-3rem)] w-full animate-panel-in flex-col overflow-hidden rounded-[22px] border border-hairline bg-surface shadow-card focus:outline-none motion-reduce:animate-camera-fade"
    >
      {/* Al cambiar de vehículo solo cruza el contenido: el panel no se desplaza otra vez. */}
      <div key={vehicle.id} className="flex min-h-0 flex-1 animate-camera-fade flex-col motion-reduce:animate-none">
        <div className="shrink-0 px-5 pt-[18px] pr-2.5">
          <VehicleHeading
            vehicle={vehicle}
            trailing={
              <button
                type="button"
                onClick={onClose}
                aria-label="Cerrar detalle"
                className="flex size-11 shrink-0 items-center justify-center rounded-xl text-fg-muted transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg motion-reduce:transition-none motion-reduce:active:scale-100"
              >
                <XMarkIcon aria-hidden="true" className="size-5" />
              </button>
            }
          />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto overscroll-contain px-5 py-[18px]">
          <VehicleBody vehicle={vehicle} now={now} permissions={permissions} viewerId={viewerId} />
        </div>
        <VehicleActions vehicle={vehicle} permissions={permissions} layout="panel" onEdit={onEdit} onDelete={onDelete} />
      </div>
    </aside>
  )
}

/**
 * Panel de información rápida del vehículo: una sola superficie con la patente y el vehículo, qué hace
 * el portón, cuatro datos, los últimos pasos y, al pie, las acciones que el usuario puede hacer.
 */
export function VehiclePanel(props: VehiclePanelProps) {
  const isDesktop = useIsDesktop()
  const { vehicle, onEdit, onDelete, permissions } = props

  if (isDesktop) return <DesktopPanel {...props} />

  const { edit, toggle, remove } = getVehicleActions(vehicle, permissions)

  return (
    <DetailShell
      label={DETAIL_LABEL}
      onClose={props.onClose}
      slideIn
      lead={<VehicleHeading vehicle={vehicle} />}
      actions={
        edit || toggle || remove ? (
          <VehicleActions vehicle={vehicle} permissions={permissions} layout="bar" onEdit={onEdit} onDelete={onDelete} />
        ) : null
      }
    >
      <VehicleBody vehicle={vehicle} now={props.now} permissions={permissions} viewerId={props.viewerId} />
    </DetailShell>
  )
}
