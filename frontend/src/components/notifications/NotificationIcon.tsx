import clsx from 'clsx'
import type { ComponentType, SVGProps } from 'react'
import {
  CpuChipIcon,
  ExclamationTriangleIcon,
  LockOpenIcon,
  PhoneIcon,
  ShieldExclamationIcon,
  TruckIcon,
  UserGroupIcon,
  UserIcon,
  VideoCameraIcon,
} from '@heroicons/react/24/outline'
import { iconSpec, type IconKind, type IconTone } from '@/helpers/notifications'
import type { NotificationItem } from '@/types/notifications'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

const ICONS: Record<IconKind, Icon> = {
  person: UserIcon,
  phone: PhoneIcon,
  vehicle: TruckIcon,
  gate: LockOpenIcon,
  camera: VideoCameraIcon,
  shield: ShieldExclamationIcon,
  account: UserGroupIcon,
  system: ExclamationTriangleIcon,
  agent: CpuChipIcon,
}

const TONES: Record<IconTone, string> = {
  accent: 'bg-selected text-accent',
  warning: 'bg-warning/16 text-warning',
  danger: 'bg-danger/13 text-danger',
}

interface NotificationIconProps {
  item: Pick<NotificationItem, 'eventKey' | 'topic'>
  className?: string
}

/** Icono del aviso según su evento: decorativo (el título ya dice qué es). */
export function NotificationIcon({ item, className }: NotificationIconProps) {
  const spec = iconSpec(item)
  const Glyph = ICONS[spec.kind]
  return (
    <span
      aria-hidden="true"
      className={clsx('flex size-10 shrink-0 items-center justify-center rounded-full', TONES[spec.tone], className)}
    >
      <Glyph className="size-5" />
    </span>
  )
}
