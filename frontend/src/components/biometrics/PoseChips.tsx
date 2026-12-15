import { CheckIcon, ExclamationTriangleIcon, LockClosedIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { POSE_ICONS } from '@/components/biometrics/poseIconMap'
import { StatusChip, type StatusChipTone } from '@/components/onboarding/StatusChip'
import { POSE_LABELS, POSE_SHORT_LABELS } from '@/helpers/biometricMessages'
import type { PoseCaptureState } from '@/hooks/useFaceCaptureSession'
import type { BiometricPose } from '@/types/biometrics'

type PoseDisplayStatus = 'done' | 'current' | 'rejected' | 'locked' | 'pending'

const STATUS_TEXT: Record<PoseDisplayStatus, string> = {
  done: 'Hecha',
  current: 'Ahora',
  rejected: 'Rechazada',
  locked: 'Bloqueada',
  pending: 'Pendiente',
}

const STATUS_TONE: Record<PoseDisplayStatus, StatusChipTone> = {
  done: 'success',
  current: 'accent',
  rejected: 'warning',
  locked: 'muted',
  pending: 'muted',
}

interface PoseChipsProps {
  poses: readonly BiometricPose[]
  current: BiometricPose
  states: Readonly<Record<BiometricPose, PoseCaptureState>>
  /** Poses que aún no se pueden tomar (todas menos el frente, hasta tener el frente). */
  isLocked: (pose: BiometricPose) => boolean
  onSelect: (pose: BiometricPose) => void
  /** Hay un envío en curso: no se cambia de pose. */
  disabled?: boolean
  /** `chips`: fila de botones (celular). `list`: filas con su estado escrito (PC). */
  variant: 'chips' | 'list'
}

function displayStatus(pose: BiometricPose, current: BiometricPose, state: PoseCaptureState, locked: boolean): PoseDisplayStatus {
  if (locked) return 'locked'
  if (state.status === 'rejected') return 'rejected'
  if (state.status === 'accepted') return 'done'
  return pose === current ? 'current' : 'pending'
}

/**
 * Las posiciones de la captura. Cada una dice su estado con texto (el color solo lo refuerza): hecha, actual,
 * pendiente, bloqueada (candado) o rechazada. Se puede elegir cualquiera que no esté bloqueada, también una ya
 * hecha para repetirla.
 */
export function PoseChips({ poses, current, states, isLocked, onSelect, disabled = false, variant }: PoseChipsProps) {
  return (
    <ul aria-label="Posiciones" className={clsx(variant === 'chips' ? 'grid grid-cols-5 gap-2' : 'flex flex-col divide-y divide-hairline')}>
      {poses.map((pose) => {
        const locked = isLocked(pose)
        const state = states[pose]
        const status = displayStatus(pose, current, state, locked)
        const selected = pose === current && !locked
        const PoseIcon = status === 'done' ? CheckIcon : status === 'locked' ? LockClosedIcon : status === 'rejected' ? ExclamationTriangleIcon : POSE_ICONS[pose]
        const statusLabel = locked ? 'Bloqueada hasta tomar la de frente' : STATUS_TEXT[status]

        if (variant === 'list') {
          return (
            <li key={pose}>
              <button
                type="button"
                disabled={locked || disabled}
                aria-pressed={selected}
                onClick={() => onSelect(pose)}
                className="flex min-h-14 w-full items-center gap-3 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed"
              >
                <span
                  aria-hidden="true"
                  className={clsx(
                    'flex size-10 shrink-0 items-center justify-center rounded-full',
                    status === 'done' && 'bg-success/15 text-success',
                    status === 'rejected' && 'bg-warning/15 text-warning',
                    status === 'current' && 'bg-selected text-accent',
                    (status === 'pending' || status === 'locked') && 'bg-surface-2 text-fg-muted',
                  )}
                >
                  <PoseIcon className="size-5" />
                </span>
                <span className={clsx('min-w-0 flex-1 text-[15px] font-semibold', locked ? 'text-fg-muted' : 'text-fg')}>
                  {POSE_LABELS[pose].charAt(0).toUpperCase() + POSE_LABELS[pose].slice(1)}
                </span>
                <StatusChip tone={STATUS_TONE[status]}>{STATUS_TEXT[status]}</StatusChip>
              </button>
            </li>
          )
        }

        return (
          <li key={pose} className="min-w-0">
            <button
              type="button"
              disabled={locked || disabled}
              aria-pressed={selected}
              onClick={() => onSelect(pose)}
              className={clsx(
                'flex min-h-16 w-full flex-col items-center justify-center gap-1 rounded-xl border px-1 py-2 text-xs font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed motion-reduce:transition-none',
                status === 'done' && 'border-success/40 bg-success/10 text-fg',
                status === 'rejected' && 'border-warning/50 bg-warning/10 text-fg',
                status === 'current' && 'border-accent bg-selected text-fg',
                status === 'pending' && 'border-border bg-surface text-fg',
                status === 'locked' && 'border-transparent bg-surface-2 text-fg-muted',
                selected && status === 'done' && 'ring-2 ring-accent',
              )}
            >
              <span
                aria-hidden="true"
                className={clsx(
                  'flex size-7 items-center justify-center rounded-full',
                  status === 'done' && 'bg-success/15 text-success',
                  status === 'rejected' && 'bg-warning/20 text-warning',
                  status === 'current' && 'bg-accent/15 text-accent',
                  (status === 'pending' || status === 'locked') && 'bg-surface-2 text-fg-muted',
                )}
              >
                <PoseIcon className="size-4" />
              </span>
              <span className="truncate">{POSE_SHORT_LABELS[pose]}</span>
              <span className="sr-only">{statusLabel}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
