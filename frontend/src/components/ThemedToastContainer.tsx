import { ToastContainer } from 'react-toastify'
import { useIsNotificationPanelOpen } from '@/components/notifications/responseDialogStore'
import { NOTIFICATION_PANEL_CLEARANCE } from '@/helpers/notifications'
import { useTheme } from '@/hooks/useTheme'

/**
 * ToastContainer que sigue al tema resuelto (claro/oscuro). Va arriba a la derecha, bajo la cabecera
 * (60 px en PC, 56 px en celular): abajo a la derecha tapaba las acciones de los paneles laterales en
 * PC y la barra inferior en celular. Con el panel de avisos abierto (solo PC) se corre a su izquierda:
 * a la derecha taparía la cabecera del panel y su botón de cerrar.
 */
export function ThemedToastContainer() {
  const { resolvedTheme } = useTheme()
  const panelOpen = useIsNotificationPanelOpen()

  return (
    <ToastContainer
      position="top-right"
      autoClose={5000}
      hideProgressBar={false}
      closeOnClick
      draggable
      pauseOnHover
      theme={resolvedTheme}
      style={{
        top: 'calc(4.25rem + env(safe-area-inset-top))',
        ...(panelOpen ? { right: NOTIFICATION_PANEL_CLEARANCE } : {}),
      }}
    />
  )
}
