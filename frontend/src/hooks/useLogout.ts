import { useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'react-toastify'
import { useAuth } from '@/hooks/useAuth'

/** Cierra la sesión, avisa y lleva al login. Un fallo al cerrar no impide salir. */
export function useLogout(): () => Promise<void> {
  const navigate = useNavigate()
  const { logout } = useAuth()

  return useCallback(async () => {
    try {
      await logout()
    } catch {
      // ignore
    }
    toast.success('Cerraste sesión correctamente')
    navigate('/auth/login')
  }, [logout, navigate])
}
