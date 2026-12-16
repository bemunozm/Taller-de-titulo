import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { POLICY_UPDATE_PATH, PROFILE_PATH, policyAcceptanceMode } from '@/helpers/homePath'
import { useAuth } from '@/hooks/useAuth'

interface PolicyAcceptanceGateProps {
  children: ReactNode
}

/**
 * Compuerta única de las rutas con sesión (la monta `StackedLayout`, que envuelve todas las protegidas).
 *
 * - Residente que no aceptó la política vigente: va a `/policy-update` y vuelve a donde iba al aceptar. La única
 *   ruta que sigue abierta es Mi perfil (`/my-profile`), para que pueda ver o descargar sus datos sin aceptar (pedir que los borren es escribir a la administración).
 * - Personal (administrador, conserje, seguridad…): nunca se redirige; ve un aviso persistente (`PendingActionsBanner`).
 *
 * Las rutas públicas, el login, el kiosco y la propia pantalla de la política no pasan por aquí, así que no hay
 * bucle. Mientras la sesión carga, o sin sesión, no decide nada: de lo segundo se encarga el layout.
 */
export function PolicyAcceptanceGate({ children }: PolicyAcceptanceGateProps) {
  const { data: user } = useAuth()
  const location = useLocation()

  if (policyAcceptanceMode(user) === 'blocking' && !isProfilePath(location.pathname)) {
    const from = `${location.pathname}${location.search}${location.hash}`
    return <Navigate to={POLICY_UPDATE_PATH} replace state={{ from }} />
  }
  return children
}

function isProfilePath(pathname: string): boolean {
  return pathname === PROFILE_PATH || pathname === `${PROFILE_PATH}/`
}
