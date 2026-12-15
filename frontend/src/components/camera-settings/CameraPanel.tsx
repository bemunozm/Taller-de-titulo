import {
  ChevronRightIcon,
  ExclamationTriangleIcon,
  LockClosedIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  ShieldCheckIcon,
  TrashIcon,
  TruckIcon,
  UsersIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useId, useRef, useState, type ComponentType, type ReactNode, type SVGProps } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'react-toastify'
import { registerCamera, updateCamera, type CameraStatusEntry } from '@/api/CameraAPI'
import { DetailShell } from '@/components/traceability/DetailShell'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '@/components/traceability/traceButtons'
import { ConfirmInlineButton } from '@/components/ui/ConfirmInlineButton'
import { getCameraStatus, type CameraProblem, type CameraStatusInfo } from '@/helpers/cameraStatus'
import { countZones, opensGate, summarizeGuardian, summarizePassage, summarizePlates } from '@/helpers/cameraSummary'
import { useCameraFunctionToggle } from '@/hooks/useCameraFunctionToggle'
import type { CameraPermissions } from '@/hooks/useCameraPermissions'
import { CAMERAS_KEY } from '@/hooks/useCamerasStatus'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import type { Camera } from '@/types/index'
import { FunctionSwitch } from './FunctionSwitch'
import { StatusLabel } from './list/StatusTone'

const DETAIL_LABEL = 'Detalle de la cámara'

export type CameraSheetKind = 'plates' | 'guardian' | 'passage'

export interface CameraPanelProps {
  camera: Camera
  /** Estado que informa el servidor; sin él se usan solo los datos de la cámara. */
  entry?: CameraStatusEntry
  permissions: CameraPermissions
  onClose: () => void
  onEdit: (camera: Camera) => void
  onDelete: (camera: Camera) => void
  /** Abre la hoja de configuración (Patentes, Guardián o línea de paso). */
  onConfigure: (kind: CameraSheetKind) => void
}

type Icon = ComponentType<SVGProps<SVGSVGElement>>

const RECONNECT_FAILED = 'No pudimos reconectarla. Revisa la dirección de video y vuelve a intentarlo.'
const MAX_REASON_LENGTH = 140

// ---------------------------------------------------------------------------------------------
// Acciones del panel (se llaman una vez y las comparten la versión de PC y la de celular)
// ---------------------------------------------------------------------------------------------

function usePanelActions(camera: Camera) {
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: CAMERAS_KEY })

  const plates = useCameraFunctionToggle('plates')
  const guardian = useCameraFunctionToggle('guardian')

  const reconnect = useMutation({
    mutationFn: () => registerCamera(camera.id),
    onSuccess: (result) => {
      if (result.registered) toast.success('Cámara reconectada.')
    },
    onSettled: refresh,
  })

  const setActive = useMutation({
    mutationFn: (active: boolean) => updateCamera(camera.id, { active }),
    onSuccess: (_camera, active) => {
      toast.success(active ? 'Cámara activada.' : 'Cámara desactivada.')
    },
    // Al reactivar, el mensaje del servidor (por ejemplo, falta el permiso de análisis) queda junto al botón.
    onError: (error: Error, active) => {
      if (!active) toast.error(error.message || 'No pudimos cambiar el estado de la cámara.')
    },
    onSettled: refresh,
  })

  return { plates, guardian, reconnect, setActive }
}

type PanelActions = ReturnType<typeof usePanelActions>

// ---------------------------------------------------------------------------------------------
// Piezas compartidas
// ---------------------------------------------------------------------------------------------

function CameraHeading({
  camera,
  status,
  showOrganization,
  trailing,
}: {
  camera: Camera
  status: CameraStatusInfo
  showOrganization: boolean
  trailing?: ReactNode
}) {
  const place = [camera.location, showOrganization ? camera.organizationName : null].filter(Boolean).join(' · ')
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="flex min-w-0 flex-col gap-1">
        <h2 className="truncate text-lg leading-tight font-semibold text-fg">{camera.name || 'Sin nombre'}</h2>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-fg-muted">
          {place ? <span className="truncate">{place}</span> : null}
          <StatusLabel tone={status.tone} label={status.label} className="font-medium" />
          {camera.active === false ? null : (
            <Link
              to="/cameras"
              className="inline-flex items-center gap-0.5 rounded-md font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              Ver en vivo
              <ChevronRightIcon aria-hidden="true" className="size-3.5" />
            </Link>
          )}
        </p>
      </div>
      {trailing}
    </div>
  )
}

function reconnectFailure(actions: PanelActions): string | null {
  const { reconnect } = actions
  if (reconnect.isError) return reconnect.error.message || RECONNECT_FAILED
  if (reconnect.data && !reconnect.data.registered) {
    const reason = reconnect.data.reason?.trim()
    return reason && reason.length <= MAX_REASON_LENGTH ? `${RECONNECT_FAILED} (${reason})` : RECONNECT_FAILED
  }
  return null
}

function ProblemNotice({ problem, canReconnect, actions }: { problem: CameraProblem; canReconnect: boolean; actions: PanelActions }) {
  const failure = reconnectFailure(actions)
  const critical = problem.canReconnect
  return (
    <div
      role="status"
      className={clsx(
        'flex flex-col gap-2.5 rounded-xl px-3.5 py-3 text-sm leading-snug',
        critical ? 'bg-danger/10 text-danger' : 'bg-warning/12 text-warning',
      )}
    >
      <div className="flex items-start gap-2">
        <ExclamationTriangleIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="font-semibold">{problem.title}</p>
          <p>{problem.text}</p>
        </div>
      </div>
      {problem.canReconnect && canReconnect ? (
        <div className="flex flex-col gap-2 pl-[26px]">
          <button
            type="button"
            disabled={actions.reconnect.isPending}
            onClick={() => actions.reconnect.mutate()}
            className={clsx(SECONDARY_BUTTON, 'self-start')}
          >
            {actions.reconnect.isPending ? 'Reconectando…' : 'Reconectar'}
          </button>
          {failure ? (
            <p role="alert" className="font-medium">
              {failure}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

interface FunctionRowProps {
  icon: Icon
  title: string
  sentence: string
  warning?: string | null
  /** El texto del enlace ("Configurar") y lo que hace. */
  linkLabel: string
  onLink: () => void
  /** Interruptor o estado a la derecha. */
  control: ReactNode
  /** Lo que va bajo la frase (por ejemplo, la confirmación de apagar). */
  extra?: ReactNode
}

function FunctionRow({ icon: RowIcon, title, sentence, warning, linkLabel, onLink, control, extra }: FunctionRowProps) {
  const sentenceId = useId()
  return (
    <div className="flex items-start gap-3 py-3 [&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline">
      <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-selected text-accent">
        <RowIcon className="size-[18px]" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {/* Título y enlace en la misma línea; en celular el enlace conserva 44 px de alto táctil. */}
        <div className="flex flex-wrap items-center gap-x-3">
          <h3 className="text-[15px] font-semibold text-fg">{title}</h3>
          <button
            type="button"
            onClick={onLink}
            className="inline-flex items-center gap-0.5 rounded-md text-[13px] font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent max-lg:min-h-11"
          >
            {linkLabel}
            <ChevronRightIcon aria-hidden="true" className="size-3.5" />
          </button>
        </div>
        <p id={sentenceId} key={sentence} className="animate-camera-fade text-sm leading-snug text-fg-muted motion-reduce:animate-none">
          {sentence}
        </p>
        {warning ? (
          <p className="mt-0.5 flex items-start gap-1.5 text-xs leading-snug font-medium text-warning">
            <ExclamationTriangleIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
            {warning}
          </p>
        ) : null}
        {extra}
      </div>
      <div className="flex shrink-0 items-center">{control}</div>
    </div>
  )
}

/** Estado sin interruptor, para quien no puede cambiarlo. */
function StateChip({ on }: { on: boolean }) {
  return (
    <span className={clsx('rounded-full px-2.5 py-0.5 text-xs font-semibold', on ? 'bg-success/14 text-success' : 'bg-surface-2 text-fg-muted')}>
      {on ? 'Encendido' : 'Apagado'}
    </span>
  )
}

interface ConfirmOffProps {
  text: string
  confirmLabel: string
  onConfirm: () => void
  onCancel: () => void
}

/** Confirmación en línea de apagar algo que protege el portón. */
function ConfirmOff({ text, confirmLabel, onConfirm, onCancel }: ConfirmOffProps) {
  return (
    <div role="alert" className="mt-1.5 flex flex-col gap-2 rounded-xl bg-warning/12 p-3 text-[13px] leading-snug text-warning">
      <p className="font-medium">{text}</p>
      <div className="flex gap-2">
        <button type="button" className={clsx(CONFIRM_OFF_BUTTON, 'bg-warning text-surface pointer-fine:hover:opacity-90')} onClick={onConfirm}>
          {confirmLabel}
        </button>
        <button type="button" className={clsx(CONFIRM_OFF_BUTTON, 'border border-border bg-surface text-fg pointer-fine:hover:bg-surface-2')} onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </div>
  )
}

const CONFIRM_OFF_BUTTON =
  'inline-flex min-h-11 items-center justify-center rounded-xl px-3.5 text-[13px] font-semibold transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100'

// ---------------------------------------------------------------------------------------------
// Cuerpo: aviso de problema y las tres funciones
// ---------------------------------------------------------------------------------------------

interface BodyProps {
  camera: Camera
  status: CameraStatusInfo
  permissions: CameraPermissions
  actions: PanelActions
  onConfigure: (kind: CameraSheetKind) => void
}

function CameraBody({ camera, status, permissions, actions, onConfigure }: BodyProps) {
  const [confirming, setConfirming] = useState<'plates' | 'guardian' | null>(null)
  const inactive = camera.active === false
  const platesOn = camera.enableLpr === true
  const guardianOn = camera.enableGuardian === true
  const plates = summarizePlates(camera)
  const guardian = summarizeGuardian(camera)
  const passage = summarizePassage(camera)

  // El interruptor ya cambió de lado (optimista): la confirmación solo corresponde mientras la función sigue encendida.
  useEffect(() => {
    if (!platesOn && confirming === 'plates') setConfirming(null)
    if (!guardianOn && confirming === 'guardian') setConfirming(null)
  }, [platesOn, guardianOn, confirming])

  const togglePlates = (next: boolean) => {
    if (!next && opensGate(camera)) {
      setConfirming('plates')
      return
    }
    actions.plates.mutate({ cameraId: camera.id, enabled: next })
  }

  // Apagar el Guardián con una zona que protege el portón hace que el portón deje de esperar a las personas.
  const toggleGuardian = (next: boolean) => {
    if (!next && countZones(camera).gate > 0) {
      setConfirming('guardian')
      return
    }
    actions.guardian.mutate({ cameraId: camera.id, enabled: next })
  }

  return (
    <>
      {status.problem ? (
        <ProblemNotice problem={status.problem} canReconnect={permissions.canUpdate} actions={actions} />
      ) : null}
      {inactive ? (
        <p role="note" className="flex items-start gap-2 rounded-xl bg-surface-2 px-3.5 py-3 text-sm leading-snug text-fg-muted">
          <LockClosedIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
          Está desactivada: no transmite ni analiza. Actívala para volver a usar sus funciones.
        </p>
      ) : null}

      <div className="flex flex-col">
        <FunctionRow
          icon={TruckIcon}
          title="Patentes"
          sentence={plates.sentence}
          warning={plates.warning}
          linkLabel={permissions.canEnableIa ? 'Configurar' : 'Ver configuración'}
          onLink={() => onConfigure('plates')}
          extra={
            confirming === 'plates' ? (
              <ConfirmOff
                text="Si la apagas, esta cámara deja de abrir el portón."
                confirmLabel="Apagar Patentes"
                onCancel={() => setConfirming(null)}
                onConfirm={() => {
                  setConfirming(null)
                  actions.plates.mutate({ cameraId: camera.id, enabled: false })
                }}
              />
            ) : null
          }
          control={
            permissions.canEnableIa ? (
              <FunctionSwitch label="Patentes" checked={platesOn} pending={actions.plates.isPending} disabled={inactive} onChange={togglePlates} />
            ) : (
              <StateChip on={platesOn} />
            )
          }
        />
        <FunctionRow
          icon={ShieldCheckIcon}
          title="Guardián"
          sentence={guardian.sentence}
          warning={guardian.warning}
          linkLabel="Configurar"
          onLink={() => onConfigure('guardian')}
          extra={
            confirming === 'guardian' ? (
              <ConfirmOff
                text="El portón dejará de esperar a las personas."
                confirmLabel="Apagar Guardián"
                onCancel={() => setConfirming(null)}
                onConfirm={() => {
                  setConfirming(null)
                  actions.guardian.mutate({ cameraId: camera.id, enabled: false })
                }}
              />
            ) : null
          }
          control={
            permissions.canEnableIa ? (
              <FunctionSwitch
                label="Guardián"
                checked={guardianOn}
                pending={actions.guardian.isPending}
                disabled={inactive}
                onChange={toggleGuardian}
              />
            ) : (
              <StateChip on={guardianOn} />
            )
          }
        />
        <FunctionRow
          icon={UsersIcon}
          title="Conteo de personas"
          sentence={passage.sentence}
          warning={passage.warning}
          linkLabel={passage.hasLine ? 'Configurar' : 'Dibujar la línea'}
          onLink={() => onConfigure('passage')}
          control={null}
        />
      </div>
    </>
  )
}

// ---------------------------------------------------------------------------------------------
// Acciones del pie: según los permisos reales, no según el nombre del rol
// ---------------------------------------------------------------------------------------------

interface CameraActionsProps {
  camera: Camera
  permissions: CameraPermissions
  actions: PanelActions
  layout: 'panel' | 'bar'
  onEdit: (camera: Camera) => void
  onDelete: (camera: Camera) => void
}

function CameraActions({ camera, permissions, actions, layout, onEdit, onDelete }: CameraActionsProps) {
  const { canUpdate, canDelete } = permissions
  const inactive = camera.active === false
  const bar = layout === 'bar'
  const grow = bar ? 'flex-1 min-h-12' : ''
  const setActive = actions.setActive

  if (!canUpdate && !canDelete) return null

  const toggle = canUpdate ? (
    inactive ? (
      <button
        key="activate"
        type="button"
        className={clsx(PRIMARY_BUTTON, grow, !bar && 'min-h-[38px] px-3.5 text-[13px] sm:min-h-[38px]')}
        disabled={setActive.isPending}
        onClick={() => setActive.mutate(true)}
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
        onConfirm={() => setActive.mutate(false)}
      >
        Desactivar
      </ConfirmInlineButton>
    )
  ) : null

  const edit = canUpdate ? (
    <button
      key="edit"
      type="button"
      className={clsx(SECONDARY_BUTTON, grow, !bar && 'min-h-[38px] px-3.5 text-[13px]')}
      onClick={() => onEdit(camera)}
    >
      <PencilIcon aria-hidden="true" className="size-4" />
      Editar
    </button>
  ) : null

  const remove = canDelete ? (
    <button
      type="button"
      aria-label={bar ? 'Eliminar la cámara' : undefined}
      onClick={() => onDelete(camera)}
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

  const activationError =
    inactive && setActive.isError ? (
      <p role="alert" className="text-[13px] leading-snug font-medium text-danger">
        {setActive.error.message || 'No pudimos activar la cámara.'}
      </p>
    ) : null

  if (bar) {
    return (
      <>
        {activationError}
        <div className="flex items-center gap-2">
          {remove}
          {toggle}
          {edit}
        </div>
      </>
    )
  }

  return (
    <div className="border-t border-hairline">
      {activationError ? <div className="px-5 pt-2.5">{activationError}</div> : null}
      <div className="flex items-center justify-between gap-2 py-2.5 pr-3.5 pl-2">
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
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// PC: panel junto a la lista. Celular: página completa con las acciones fijas abajo.
// ---------------------------------------------------------------------------------------------

function DesktopPanel({ camera, entry, permissions, onClose, onEdit, onDelete, onConfigure }: CameraPanelProps) {
  const panelRef = useRef<HTMLElement | null>(null)
  const actions = usePanelActions(camera)
  const status = getCameraStatus(camera, entry)

  // Al abrir el foco pasa al panel; al cambiar de cámara ya está dentro.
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
      {/* Al cambiar de cámara solo cruza el contenido: el panel no se desplaza otra vez. */}
      <div key={camera.id} className="flex min-h-0 flex-1 animate-camera-fade flex-col motion-reduce:animate-none">
        <div className="shrink-0 px-5 pt-[18px] pr-2.5">
          <CameraHeading
            camera={camera}
            status={status}
            showOrganization={permissions.isSuperAdmin}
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
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-5 py-3">
          <CameraBody camera={camera} status={status} permissions={permissions} actions={actions} onConfigure={onConfigure} />
        </div>
        <CameraActions camera={camera} permissions={permissions} actions={actions} layout="panel" onEdit={onEdit} onDelete={onDelete} />
      </div>
    </aside>
  )
}

function MobilePanel({ camera, entry, permissions, onClose, onEdit, onDelete, onConfigure }: CameraPanelProps) {
  const actions = usePanelActions(camera)
  const status = getCameraStatus(camera, entry)
  const hasActions = permissions.canUpdate || permissions.canDelete

  return (
    <DetailShell
      label={DETAIL_LABEL}
      onClose={onClose}
      slideIn
      lead={<CameraHeading camera={camera} status={status} showOrganization={permissions.isSuperAdmin} />}
      actions={
        hasActions ? (
          <CameraActions camera={camera} permissions={permissions} actions={actions} layout="bar" onEdit={onEdit} onDelete={onDelete} />
        ) : null
      }
    >
      <CameraBody camera={camera} status={status} permissions={permissions} actions={actions} onConfigure={onConfigure} />
    </DetailShell>
  )
}

/**
 * Panel de la cámara: una sola superficie con su nombre, lugar y estado, el aviso de problema (con
 * "Reconectar"), las tres funciones (Patentes, Guardián y Conteo de personas) y, al pie, lo que el usuario
 * puede hacer con ella.
 */
export function CameraPanel(props: CameraPanelProps) {
  const isDesktop = useIsDesktop()
  return isDesktop ? <DesktopPanel {...props} /> : <MobilePanel {...props} />
}
