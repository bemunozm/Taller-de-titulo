import { useLocation } from 'react-router-dom'
import { ResponseDialogs } from '@/components/notifications/ResponseDialogs'
import { ResidentDirectCallHost } from '@/components/notifications/ResidentDirectCallHost'
import { useAuth } from '@/hooks/useAuth'
import { isKioskRoute } from '@/helpers/kiosk'

/**
 * Pop-ups globales de los avisos que piden respuesta (vehículo esperando en el portón, visita en la
 * portería). No se montan en el kiosko: es un dispositivo público frente al visitante y, aunque el
 * navegador tuviera una sesión humana abierta, ahí no se responde nada. Se montan por usuario: un
 * login nuevo no hereda qué avisos ya saltaron en la sesión anterior.
 *
 * La vista de visitas del residente atiende las llamadas del citófono con su propia tarjeta
 * (`ArrivalRequestCard`): mientras esté montada, el pop-up no repite esa llamada.
 */
export function GlobalApprovalDialogs() {
  const { pathname } = useLocation()
  const { data: user } = useAuth()

  if (isKioskRoute(pathname) || !user) {
    return null
  }

  return (
    <>
      <ResponseDialogs key={user.id} />
      {/* Llamada directa con una visita ("Hablar"): audio, eventos del socket y aviso con vibración. */}
      <ResidentDirectCallHost key={`direct-call-${user.id}`} />
    </>
  )
}
