import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { VirtualKioskView } from '@/views/VirtualKioskView'
import { VISITOR_ACCESS_ROUTE } from '@/helpers/kiosk'

/**
 * Entrada mínima del kiosco virtual (`/acceso/:accessToken`): lo que el visitante descarga con datos móviles.
 * No arrastra el router de la app ni nada del kiosko fijo (voz, `html5-qrcode`, mediapipe), de la administración
 * ni del cliente de consultas: la página habla con la API con `axios` directo y guarda todo en memoria.
 */
export function VisitorApp() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path={`${VISITOR_ACCESS_ROUTE}/:accessToken`} element={<VirtualKioskView />} />
        {/* `/acceso` o `/acceso/` sin token: la misma página, que lo muestra como acceso no disponible. */}
        <Route path="*" element={<VirtualKioskView />} />
      </Routes>
    </BrowserRouter>
  )
}
