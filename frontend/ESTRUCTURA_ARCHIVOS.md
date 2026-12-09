# Avisos (notificaciones): estructura del frontend

> Reemplaza al documento anterior, que describía el sistema previo al rediseño de avisos. El contrato
> con el servidor está en `backend/src/notifications/README.md`.

Un solo socket por pestaña (`services/WebSocketService.ts`) lo gobierna `components/RealtimeConnection.tsx`
según el login. Se autentica con la cookie de sesión; el servidor asigna las salas y el cliente solo
informa si la app está visible (`presence:visible`).

## Piezas

| Qué | Dónde |
|---|---|
| Campana y panel lateral | `components/NotificationBell.tsx`, `components/notifications/NotificationsPanel.tsx` |
| Página de avisos (`/notifications?filter=&topic=&q=&item=`) | `views/NotificationsView.tsx`, `components/notifications/*` |
| Tarjetas y pop-ups que piden respuesta | `components/notifications/ResponseCard.tsx`, `ResponseDialogs.tsx`, montados por `components/GlobalApprovalDialogs.tsx` |
| Datos, caché y acciones | `hooks/useNotifications.ts`, `helpers/notificationsCache.ts`, `services/notificationsRealtime.ts` |
| Reloj del servidor (cuentas regresivas) | `helpers/serverClock.ts`, `hooks/useServerNow.ts` |
| Qué me avisan (preferencias) | `views/NotificationSettingsView.tsx`, `components/notification-settings/*` |
| Dónde recibo avisos (equipos) | `views/NotificationDevicesView.tsx`, `hooks/usePushChannel.ts`, `services/pushDeviceSession.ts` |
| Avisos con la app cerrada | `public/sw.js`, `services/pushClient.ts`, `api/PushAPI.ts` |
| Instalación de la app | `public/manifest.webmanifest`, `components/pwa/*` |
| Prueba de avisos (`notifications.create`) | `views/NotificationTestView.tsx` |

## Permisos

La bandeja propia, las preferencias y los equipos solo piden sesión. `/notifications-test` exige
`notifications.create`.
