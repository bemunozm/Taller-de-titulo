import { isAuthRejection, useAuth } from '@/hooks/useAuth'
import type { User } from '@/types/index'

export type SessionGate =
  | { status: 'loading' }
  | { status: 'ready'; user: User }
  /** El servidor rechazó la sesión (401/403) o no hay ninguna: corresponde el login. */
  | { status: 'rejected' }
  /** Sin red, 5xx o timeout y sin usuario en caché: no se sabe si hay sesión, se ofrece reintentar. */
  | { status: 'unavailable'; retrying: boolean; retry: () => void }

/**
 * Criterio único de las pantallas que exigen sesión. Solo un rechazo del servidor manda al login; un error
 * transitorio nunca lo hace. Si ya hay un usuario en caché y la relectura falla por red, se sigue con ese
 * usuario (TanStack Query conserva `data` cuando una relectura falla), sin interrumpir a quien está usando la app.
 */
export function useSessionGate(): SessionGate {
  const { data: user, error, isError, isFetching, isLoading, refetch } = useAuth()

  if (isLoading) return { status: 'loading' }

  const rejected = isError && isAuthRejection(error)
  if (user && !rejected) return { status: 'ready', user }
  if (!user && isError && !rejected) {
    return { status: 'unavailable', retrying: isFetching, retry: () => void refetch() }
  }
  return { status: 'rejected' }
}
