# Módulo Dashboard (backend)

Métricas de Inicio (resumen operativo) y de la pantalla Métricas.

## Estructura

```
dashboard/
├── dashboard.module.ts
├── dashboard.controller.ts          # rutas /dashboard/*
├── dashboard.service.ts             # resumen, tendencia, actividad reciente, etc. (Inicio)
├── metrics/
│   ├── metrics.service.ts           # DashboardMetricsService: metrics/overview y exportación
│   ├── metrics.constants.ts         # zona horaria, meta de 5 s, tope de 90 días y 5.000 filas
│   ├── metrics-time.ts              # rango válido, días y "hoy" en horario de Chile
│   └── metrics.types.ts             # forma de la respuesta
├── dto/
│   ├── dashboard-query.dto.ts       # period / startDate / endDate (resumen y rutas de Inicio)
│   └── metrics-range-query.dto.ts   # from / to ISO con zona (metrics/overview y detailed)
└── entities/dashboard-stats.entity.ts   # interfaces de respuesta (no son tablas)
```

## Permisos y condominio

Todas las rutas usan `AuthGuard` + `AuthorizationGuard` y exigen el permiso
**`admin.dashboard`**. Cada ruta resuelve el condominio del actor
(`TenantContextService`) y acota todas las consultas a él; el super-admin ve toda
la plataforma y un actor sin condominio no ve filas. Los `system_logs`
(errores, salud de servicios) son de plataforma: solo el super-admin.

## Endpoints

| Ruta | Qué devuelve | Parámetros |
|---|---|---|
| `GET /dashboard/summary` | `{ security, systemHealth, userActivity, lastUpdated }` | `period` (`today`/`week`/`month`/`custom`), `startDate`, `endDate` |
| `GET /dashboard/visits/trend` | Visitas por día (`date`, `visits`, `vehicular`, `pedestrian`, `detections`, `avgResponseTime`) | `days` 1-90 (7) |
| `GET /dashboard/activity/recent` | Actividad mixta (detección, visita, auditoría, error) | `limit` 1-50, `type` |
| `GET /dashboard/detections/latest` | Últimas detecciones (sin imágenes) | `limit` 1-100, `matchedOnly` |
| `GET /dashboard/detections/hourly` | Detecciones de hoy por hora | |
| `GET /dashboard/cameras/activity` | Detecciones de hoy por cámara | |
| `GET /dashboard/visits/distribution` | Visitas vehiculares/peatonales del mes | |
| `GET /dashboard/errors/trends` | Errores por servicio, 24 h vs 24-48 h (solo super-admin) | |
| `GET /dashboard/metrics/overview` | Métricas consolidadas de la pantalla Métricas (ver abajo) | `from`, `to` (ISO con zona, obligatorios) |
| `GET /dashboard/metrics/response-time/detailed` | Detalle exportable `{ range, rows, total, truncated }`; patente enmascarada (`plateMasked`), fecha de decisión `decidedAt`; queda en la auditoría (`DETECTIONS/DATA_EXPORT`) | `from`, `to` |
| `GET /dashboard/metrics/response-time` | **Deprecada**: reemplazada por `metrics/overview`; sin consumidores conocidos | `period`, `startDate`, `endDate` |

## `GET /dashboard/metrics/overview`

`from` y `to` son instantes ISO 8601 con hora y zona; `to` debe ser posterior a
`from` y el rango no puede superar **90 días** (400 con mensaje en español).
Días y horas se agrupan en horario de Chile (`America/Santiago`, constante
`METRICS_TIME_ZONE`) con `AT TIME ZONE` explícito en SQL: no dependen de la zona
del proceso ni de la sesión de Postgres.

Cada sección se calcula por separado (`Promise.allSettled`) y llega como
`{ ok: true, data }` o `{ ok: false }` (el error queda en el log), así una
sección caída no oculta el resto.

Definiciones:

- **Pasada vehicular** = un `AccessAttempt` (la BD garantiza a lo sumo uno por
  pasada, así que una detección o lectura repetida no se cuenta dos veces).
  Las lecturas `Duplicado` no cuentan en ninguna sección.
- **response**: pasadas con decisión de acceso (sin `Registrado`) y
  `responseTimeMs` medido. El tiempo es "desde la detección hasta que el sistema
  decidió o **avisó al conserje**": en una pasada que pidió aprobación NO es el
  tiempo hasta que una persona aprobó. Cumple si es ≤ 5.000 ms; meta del 95 %.
  Tramos: `lt1` < 1 s, `1to2`, `2to3`, `3to5` (hasta 5.000 inclusive), `gt5`.
- **outcomes** (resultado final; categorías excluyentes; sin `Duplicado` ni
  `Registrado`): `openedAlone` = `Permitido` sin respuesta humana;
  `waitedApproval` = pasó por aprobación (una persona la aprobó o rechazó, o
  sigue esperando vigente); `notOpened` = `Denegado` sin respuesta humana;
  `expired` = `Expirado` o `Pendiente` vencido. Límite del modelo: no se puede
  distinguir una aprobación del conserje de una de otro rol, ni saber si el
  portón abrió físicamente (el intento guarda la decisión, no el resultado
  del portón); "abrió solo" significa "se autorizó sin intervención humana".
- **daily / hourly / cameras**: tráfico = pasadas vehiculares (incluidas las de
  cámaras de solo registro) + pasos peatonales (`pedestrian_passages`, uno por
  cruce, entrada o salida). `hourly` trae las 168 celdas (lunes=1) y `peak` es la
  hora del día con más pasadas sumando todo el rango. `cameras` incluye las
  apagadas y las sin actividad.
- **visits**: visitas con ingreso (`entryTime`) en el rango; estadía típica =
  mediana entre ingreso y salida de las que tienen ambos.
- **alerts**: anomalías del Guardián creadas en el rango; revisadas = cualquier
  estado distinto de `open`. `anomaly_events.timestamp` no lleva zona: se
  interpreta con la zona de sesión de Postgres con que lo escribió `now()`.

## Notas sobre `/summary`

- `security.unauthorizedVehicles`: pasadas de hoy (día de Chile) que terminaron
  `Denegado`.
- `security.avgResponseTime`: tiempo de respuesta promedio en ms.
- `systemHealth.avgDetectionConfidence`: confianza promedio del detector y el OCR
  de las últimas 24 h (0-1). `systemHealth.avgResponseTime` es un alias
  **deprecado** con el mismo valor (no es un tiempo; Inicio aún lo lee).

## Rendimiento

Las consultas de métricas son agregadas y parten de `access_attempts` y
`pedestrian_passages`, ambas con índice por condominio y fecha. El resumen usa
`plate_detections` por condominio y fecha: índice
`IDX_plate_detections_org_created_at` (migración `1791752000000`).
