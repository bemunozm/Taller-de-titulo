import { ArrowLeftStartOnRectangleIcon, ArrowRightEndOnRectangleIcon } from '@heroicons/react/16/solid'
import { Badge } from '@/components/ui/Badge'
import { pedestrianDirectionMeta } from '@/helpers/pedestrianPassage'
import type { PedestrianDirection } from '@/types/pedestrianPassage'

interface PedestrianDirectionBadgeProps {
  direction: PedestrianDirection
}

/** "Entró" / "Salió": además del color lleva un ícono y el texto, para no depender solo del color. */
export function PedestrianDirectionBadge({ direction }: PedestrianDirectionBadgeProps) {
  const meta = pedestrianDirectionMeta(direction)
  const Icon = direction === 'entry' ? ArrowRightEndOnRectangleIcon : ArrowLeftStartOnRectangleIcon
  return (
    <Badge color={meta.color} className="font-semibold">
      <Icon className="size-3.5" aria-hidden="true" />
      {meta.label}
    </Badge>
  )
}
