import { UserIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { profilePicturePath } from '@/helpers/mediaPaths'
import { resolveUserStatus } from '@/helpers/userStatus'
import { getInitials } from '@/helpers/visitsView'
import { useAuthenticatedImage } from '@/hooks/useAuthenticatedImage'
import type { UserListItem } from '@/types/userAdmin'

interface UserAvatarProps {
  user: Pick<UserListItem, 'id' | 'name' | 'hasProfilePicture' | 'status' | 'anonymizedAt' | 'deletedAt' | 'emailVerified'>
  size?: 'md' | 'lg'
  className?: string
}

/**
 * Foto de perfil si la cuenta tiene una; si no (o mientras llega), sus iniciales. Una cuenta anonimizada no tiene
 * nombre ni foto: se dibuja una silueta. Es decorativo: el nombre ya está al lado.
 */
export function UserAvatar({ user, size = 'md', className }: UserAvatarProps) {
  const anonymized = resolveUserStatus(user) === 'anonymized'
  const image = useAuthenticatedImage(anonymized ? null : profilePicturePath(user))
  const initials = anonymized ? '' : getInitials(user.name)

  return (
    <span
      aria-hidden="true"
      className={clsx(
        'relative flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold',
        size === 'lg' ? 'size-12 text-sm' : 'size-10 text-xs',
        initials ? 'bg-selected text-accent' : 'bg-surface-2 text-fg-muted',
        className,
      )}
    >
      {initials || <UserIcon className="size-5" />}
      {image.src ? <img src={image.src} alt="" className="absolute inset-0 size-full object-cover" /> : null}
    </span>
  )
}
