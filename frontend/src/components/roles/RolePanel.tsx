import {
  ArrowUturnLeftIcon,
  ChevronRightIcon,
  GlobeAltIcon,
  LockClosedIcon,
  PencilIcon,
  Square2StackIcon,
  TrashIcon,
  UserGroupIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useMemo, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ConfirmDangerButton } from '@/components/household/ConfirmDangerButton'
import { DetailPanelFrame, type PanelActionsLayout } from '@/components/household/DetailPanelFrame'
import { ACCENT_LINK, PanelActions, PanelNotice } from '@/components/household/panelParts'
import { actionSize } from '@/components/household/panelStyles'
import { PRIMARY_BUTTON } from '@/components/traceability/traceButtons'
import { PASS_MUTED_TEXT_CLASS } from '@/components/visits/VisitPass'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { formatDayMonth } from '@/helpers/householdDates'
import { RoleInUseError } from '@/api/RoleAPI'
import { areaCoverage, type PermissionAreaGroup } from '@/helpers/permissionCatalog'
import { canManageRole } from '@/helpers/roles'
import { describeCameraReach, describePeopleWithRole, describeRoleInUse, roleTagKind } from '@/helpers/roleDisplay'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import type { useRoleActions } from '@/hooks/useRoles'
import type { DeletedRoleView, RoleView } from '@/types/roles'
import { RoleCapabilities } from './RoleCapabilities'
import { RoleTag } from './RoleTag'

const DETAIL_LABEL = 'Detalle del rol'
const SYSTEM_NOTICE = 'Los roles de sistema vienen con Vigilia y no se modifican.'

export interface RolePanelProps {
  role: RoleView | DeletedRoleView
  /** Todos los permisos que existen, agrupados por área (con los de plataforma). */
  groups: ReadonlyArray<PermissionAreaGroup>
  /** Cuántos permisos existen en total. */
  total: number
  /** Solo el super administrador crea, edita, elimina, restaura y duplica. */
  canManage: boolean
  /** Puede abrir Usuarios (para "Ver personas"). */
  canOpenUsers: boolean
  /** Puede abrir la configuración de cámaras. */
  canOpenCameras: boolean
  actions: ReturnType<typeof useRoleActions>
  onClose: () => void
  onEdit: (role: RoleView) => void
  onDuplicate: (role: RoleView) => void
}

function isDeleted(role: RoleView | DeletedRoleView): role is DeletedRoleView {
  return role.deletedAt !== null
}

const CLOSE_ON_PASS =
  'absolute top-2.5 right-2.5 flex size-11 items-center justify-center rounded-xl text-white transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white pointer-fine:hover:bg-white/13 motion-reduce:transition-none motion-reduce:active:scale-100'

const PASS_LINK =
  'inline-flex min-h-11 items-center rounded-lg text-[13px] font-semibold text-pass-tone-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white'

// ---------------------------------------------------------------------------------------------
// Cabecera oscura
// ---------------------------------------------------------------------------------------------

interface RolePassProps {
  role: RoleView
  total: number
  groups: ReadonlyArray<PermissionAreaGroup>
  held: ReadonlySet<string>
  canOpenUsers: boolean
  isDesktop: boolean
  onClose: () => void
}

function RolePass({ role, total, groups, held, canOpenUsers, isDesktop, onClose }: RolePassProps) {
  const coverage = areaCoverage(groups, held)
  const count = role.permissions.length
  const cameras = describeCameraReach(role.cameraCount, role.cameraTotal)

  return (
    <div
      className={clsx(
        'relative flex flex-col gap-4 border-pass-border bg-pass text-white',
        'bg-[radial-gradient(120%_90%_at_100%_0%,color-mix(in_srgb,var(--c-brand-light)_30%,transparent),transparent_58%)]',
        // PC: la cabecera llega hasta los bordes del panel. Celular: una tarjeta dentro de la página.
        isDesktop ? '-mx-5 -mt-5 px-5 pt-5 pb-5' : 'rounded-[22px] border p-5 shadow-card',
      )}
    >
      <div className="flex items-center">
        <RoleTag kind={roleTagKind(role)} onPass />
      </div>
      {isDesktop ? (
        <button type="button" onClick={onClose} aria-label="Cerrar detalle" className={CLOSE_ON_PASS}>
          <XMarkIcon aria-hidden="true" className="size-5" />
        </button>
      ) : null}

      <div className="flex min-w-0 flex-col gap-1.5">
        <h2 title={role.name} className="text-[28px] leading-[1.1] font-semibold tracking-[-0.02em] break-words">
          {role.name}
        </h2>
        <p className={clsx('text-sm leading-snug break-words', PASS_MUTED_TEXT_CLASS)}>{role.description || 'Sin descripción.'}</p>
      </div>

      <div className="flex flex-col gap-2">
        <p className="tabular-nums">
          <span className={clsx('text-sm', PASS_MUTED_TEXT_CLASS)}>Puede </span>
          <b className="text-[40px] leading-none font-semibold tracking-[-0.03em]">{count}</b>
          <span className={clsx('text-sm', PASS_MUTED_TEXT_CLASS)}> de {total} cosas</span>
        </p>
        <div aria-hidden="true" className="grid grid-cols-8 gap-1">
          {coverage.map((area) => (
            <span key={area.areaId} className="relative block h-[7px] overflow-hidden rounded-full bg-white/16">
              <span
                className="absolute inset-y-0 left-0 rounded-full bg-pass-tone-accent"
                style={{ width: `${area.total > 0 ? Math.round((area.held / area.total) * 100) : 0}%` }}
              />
            </span>
          ))}
        </div>
        <p className={clsx('text-xs', PASS_MUTED_TEXT_CLASS)}>Una barra por área: cuánto de cada una puede hacer</p>
      </div>

      <dl className="grid grid-cols-2 gap-4 border-t border-white/14 pt-3.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className={clsx('order-2 text-[12.5px]', PASS_MUTED_TEXT_CLASS)}>{describePeopleWithRole(role.userCount)}</dt>
          <dd className="order-1 text-xl font-semibold tracking-[-0.01em] tabular-nums">{role.userCount}</dd>
          {canOpenUsers && role.userCount > 0 ? (
            <dd className="order-3">
              <Link to={`/settings/users?role=${encodeURIComponent(role.id)}`} className={PASS_LINK}>
                Ver personas →
              </Link>
            </dd>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <dt className={clsx('order-2 text-[12.5px]', PASS_MUTED_TEXT_CLASS)}>{cameras.caption}</dt>
          <dd className="order-1 text-xl font-semibold tracking-[-0.01em] tabular-nums">{cameras.value}</dd>
        </div>
      </dl>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Avisos
// ---------------------------------------------------------------------------------------------

function NoticeLine({ icon: NoticeIcon, children }: { icon: typeof GlobeAltIcon; children: ReactNode }) {
  return (
    <p className="flex items-center gap-3 rounded-2xl bg-surface-2 px-3.5 py-3 text-sm text-fg-muted">
      <NoticeIcon aria-hidden="true" className="size-[18px] shrink-0" />
      {children}
    </p>
  )
}

interface BlockedNoticeProps {
  roleId: string
  title: string
  text: string
  userCount: number
  cameraCount: number
  canOpenUsers: boolean
  canOpenCameras: boolean
}

/** El rol no se puede eliminar ni restaurar todavía: el motivo y el camino para resolverlo. */
function BlockedNotice({ roleId, title, text, userCount, cameraCount, canOpenUsers, canOpenCameras }: BlockedNoticeProps) {
  return (
    <div role="status" className="flex items-start gap-3 rounded-2xl bg-warning/14 p-3.5">
      <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-surface/70 text-warning">
        <UserGroupIcon className="size-[18px]" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-[15px] font-semibold text-fg">{title}</p>
        <p className="text-sm leading-snug text-fg-muted">{text}</p>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0">
          {userCount > 0 && canOpenUsers ? (
            <Link to={`/settings/users?role=${encodeURIComponent(roleId)}`} className={ACCENT_LINK}>
              Ver personas
              <ChevronRightIcon aria-hidden="true" className="size-3.5" />
            </Link>
          ) : null}
          {cameraCount > 0 && canOpenCameras ? (
            <Link to="/settings/cameras" className={ACCENT_LINK}>
              Ver cámaras
              <ChevronRightIcon aria-hidden="true" className="size-3.5" />
            </Link>
          ) : null}
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Acciones: solo el super administrador
// ---------------------------------------------------------------------------------------------

interface RoleActionsProps {
  role: RoleView | DeletedRoleView
  layout: PanelActionsLayout
  canManage: boolean
  actions: ReturnType<typeof useRoleActions>
  onEdit: (role: RoleView) => void
  onDuplicate: (role: RoleView) => void
}

function RoleActions({ role, layout, canManage, actions, onEdit, onDuplicate }: RoleActionsProps) {
  const bar = layout === 'bar'
  const size = actionSize(layout)
  const buttonFit = bar ? 'min-w-0 px-2' : undefined
  const deleted = isDeleted(role)

  // El pie del panel de un rol de sistema lleva el aviso aunque quien mira no pueda hacer nada.
  const systemNote =
    role.isSystem && !deleted && !bar ? (
      <p className="flex min-w-0 items-center gap-2.5 px-3 py-3 text-[13px] text-fg-muted">
        <LockClosedIcon aria-hidden="true" className="size-4 shrink-0" />
        {SYSTEM_NOTICE}
      </p>
    ) : null

  if (!canManage) {
    return systemNote ? <div className="shrink-0 border-t border-hairline">{systemNote}</div> : null
  }

  if (deleted) {
    return (
      <PanelActions layout={layout}>
        <button
          type="button"
          className={clsx(PRIMARY_BUTTON, size, buttonFit)}
          disabled={actions.busy}
          onClick={() => actions.restore.mutate(role)}
        >
          <ArrowUturnLeftIcon aria-hidden="true" className="size-4" />
          {actions.restore.isPending ? 'Restaurando…' : 'Restaurar'}
        </button>
      </PanelActions>
    )
  }

  if (role.isSystem) {
    const duplicate = (
      <button type="button" className={clsx(SECONDARY_BUTTON, size, buttonFit)} onClick={() => onDuplicate(role)}>
        <Square2StackIcon aria-hidden="true" className="size-4" />
        Duplicar como rol nuevo
      </button>
    )
    if (bar) return <PanelActions layout="bar">{duplicate}</PanelActions>
    return (
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-hairline py-2.5 pr-3.5 pl-2">
        {systemNote}
        {duplicate}
      </div>
    )
  }

  const inUse = role.userCount > 0 || role.cameraCount > 0

  return (
    <PanelActions
      layout={layout}
      start={
        <ConfirmDangerButton
          icon={TrashIcon}
          confirmLabel="Toca de nuevo para eliminar"
          busy={actions.remove.isPending}
          busyLabel="Eliminando…"
          disabled={inUse || actions.busy}
          bar={bar}
          onConfirm={() => actions.remove.mutate(role)}
        >
          Eliminar
        </ConfirmDangerButton>
      }
    >
      <button type="button" className={clsx(SECONDARY_BUTTON, size, buttonFit)} onClick={() => onDuplicate(role)}>
        <Square2StackIcon aria-hidden="true" className="size-4" />
        Duplicar
      </button>
      <button type="button" className={clsx(PRIMARY_BUTTON, size, buttonFit)} onClick={() => onEdit(role)}>
        <PencilIcon aria-hidden="true" className="size-4" />
        Editar
      </button>
    </PanelActions>
  )
}

// ---------------------------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------------------------

/**
 * Panel del rol: cuánto puede hacer, a cuántas personas y cámaras alcanza, y lo que puede hacer por área. Una
 * sola superficie junto a la lista (en celular, una página completa con la barra de acciones).
 */
export function RolePanel({ role, groups, total, canManage, canOpenUsers, canOpenCameras, actions, onClose, onEdit, onDuplicate }: RolePanelProps) {
  const isDesktop = useIsDesktop()
  const held = useMemo(() => new Set(role.permissions.map((permission) => permission.id)), [role.permissions])
  const deleted = isDeleted(role)
  const blocked = canManageRole(role, canManage) && !deleted && (role.userCount > 0 || role.cameraCount > 0)
  // El servidor no restauró el rol porque quedó con personas o cámaras ligadas: se explica aquí, además del aviso.
  const restoreError = actions.restore.error
  const restoreBlocked = deleted && restoreError instanceof RoleInUseError && actions.restore.variables?.id === role.id ? restoreError : null

  return (
    <DetailPanelFrame
      label={DETAIL_LABEL}
      recordKey={role.id}
      // En PC la cabecera oscura trae su propio botón de cerrar.
      onClose={isDesktop ? undefined : onClose}
      heading={<RolePass role={role} total={total} groups={groups} held={held} canOpenUsers={canOpenUsers} isDesktop={isDesktop} onClose={onClose} />}
      renderActions={(layout) => (
        <RoleActions role={role} layout={layout} canManage={canManage} actions={actions} onEdit={onEdit} onDuplicate={onDuplicate} />
      )}
    >
      {deleted ? (
        <PanelNotice icon={TrashIcon} tone="muted" title={role.deletedAt ? `Eliminado el ${formatDayMonth(role.deletedAt) ?? 'día indicado'}` : 'Eliminado'}>
          {role.deletedBy ? `Por ${role.deletedBy.name}. ` : ''}Se puede restaurar cuando quieras.
        </PanelNotice>
      ) : role.isSystem ? (
        isDesktop ? null : <NoticeLine icon={LockClosedIcon}>{SYSTEM_NOTICE}</NoticeLine>
      ) : (
        <NoticeLine icon={GlobeAltIcon}>Este rol existe en todos los condominios.</NoticeLine>
      )}

      {blocked ? (
        <BlockedNotice
          roleId={role.id}
          title="No se puede eliminar todavía"
          text={describeRoleInUse(role.userCount, role.cameraCount)}
          userCount={role.userCount}
          cameraCount={role.cameraCount}
          canOpenUsers={canOpenUsers}
          canOpenCameras={canOpenCameras}
        />
      ) : null}
      {restoreBlocked ? (
        <BlockedNotice
          roleId={role.id}
          title="No se puede restaurar todavía"
          text={restoreBlocked.message}
          userCount={restoreBlocked.userCount}
          cameraCount={restoreBlocked.cameraCount}
          canOpenUsers={canOpenUsers}
          canOpenCameras={canOpenCameras}
        />
      ) : null}

      <RoleCapabilities key={role.id} groups={groups} held={held} />
    </DetailPanelFrame>
  )
}
