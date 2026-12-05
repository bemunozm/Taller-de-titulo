import { Avatar } from '@/components/ui/Avatar'
import { profilePicturePath } from '@/helpers/mediaPaths'
import { useAuthenticatedImage } from '@/hooks/useAuthenticatedImage'

interface ProfileAvatarProps {
  user: { id: string; name: string; hasProfilePicture?: boolean | null }
  /** Texto alternativo; por defecto el nombre de la persona. */
  alt?: string
  className?: string
}

/**
 * Avatar de una persona: pide su foto a `GET /users/:id/profile-picture` solo si
 * `hasProfilePicture` es `true`. Mientras carga, si falla o si no tiene foto, se
 * ven sus iniciales (el `Avatar` las pinta debajo de la imagen).
 */
export function ProfileAvatar({ user, alt, className }: ProfileAvatarProps) {
  const image = useAuthenticatedImage(profilePicturePath(user))
  return (
    <Avatar
      src={image.src}
      initials={user.name.charAt(0).toUpperCase()}
      alt={alt ?? user.name}
      className={className}
    />
  )
}
