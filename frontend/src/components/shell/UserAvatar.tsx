import { Avatar } from '@/components/ui/Avatar'
import { ProfileAvatar } from '@/components/profile/ProfileAvatar'
import { useAuth } from '@/hooks/useAuth'

interface UserAvatarProps {
  className?: string
}

/** Avatar de la persona con sesión (su foto o sus iniciales). */
export function UserAvatar({ className }: UserAvatarProps) {
  const { data: user } = useAuth()

  if (!user) {
    return <Avatar src="/profile-photo.jpg" className={className} />
  }

  return <ProfileAvatar user={user} className={className} />
}
