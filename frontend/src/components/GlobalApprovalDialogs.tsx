import { useLocation } from 'react-router-dom'
import { VisitorApprovalDialog } from '@/components/VisitorApprovalDialog'
import { UnknownVehicleApprovalDialog } from '@/components/UnknownVehicleApprovalDialog'
import { useIsArrivalCardMounted } from '@/hooks/arrivalCardPresence'
import { isKioskRoute } from '@/helpers/kiosk'

/**
 * Diálogos globales de aprobación (residentes y conserjes). No se montan en
 * el kiosko: es un dispositivo público frente al visitante y, aunque el
 * navegador tuviera una sesión humana abierta, ahí no se aprueba nada.
 *
 * La vista de visitas del residente atiende las solicitudes de llegada con su
 * propia tarjeta (`ArrivalRequestCard`): mientras esté montada, el diálogo de
 * visitantes se aparta para no mostrar la misma solicitud dos veces.
 */
export function GlobalApprovalDialogs() {
  const { pathname } = useLocation()
  const isArrivalCardMounted = useIsArrivalCardMounted()

  if (isKioskRoute(pathname)) {
    return null
  }

  return (
    <>
      {isArrivalCardMounted ? null : <VisitorApprovalDialog />}
      <UnknownVehicleApprovalDialog />
    </>
  )
}
