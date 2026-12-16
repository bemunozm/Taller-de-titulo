# Privacidad: runbook de retención y derechos (Fase 4 · P7.R)

Diseño y plazos: `docs/modulos/privacidad-ley-21719.md` §3 (retención) y §4 (derechos). Este archivo explica solo cómo operarlo.

## 1. Retención automática (`RetentionService`)

- Corre todos los días a las **3:30, hora de Chile**, por lotes de 500 filas, con un tope por categoría. Lo que sobra sigue la noche siguiente.
- Es idempotente y **nunca toca registros vigentes**: visitas no terminales, sesiones ACTIVE ni detecciones esperando al conserje.
- Las visitas ACTIVE sin salida se cierran como EXPIRED pasadas `VISIT_ACTIVE_GRACE_HOURS` desde `validUntil` (`ExpirationService`). Las sesiones del conserje abandonadas pasan a TIMEOUT después de 1 hora, con `endTime` = inicio + 1 h (también `ExpirationService`; su solicitud AWAITING la expira el TTL de `VISIT_APPROVAL_TTL_MINUTES`). Recién entonces entran a la retención.
- El resumen de cada corrida, solo con conteos, queda en el log y en la auditoría: módulo `PRIVACY`, acción `RETENTION_SWEEP`. Lo lee el super-admin.

| Categoría | Acción | Plazo |
|---|---|---|
| `detectionImages`, `anomalyImages`, `pedestrianPassageImages` | Borra el objeto en Cloudflare R2 (recorte, cuadro completo, foto de anomalía o del paso) y luego limpia su clave; la fila sigue. Si el borrado remoto falla, la clave se conserva y el siguiente barrido reintenta. | `RETENTION_IMAGES_DAYS`, o de inmediato si la detección ya está anonimizada |
| `visits`, `conciergeSessions` | Anonimiza. La visita suelta su vehículo (`vehicleId = NULL`). | `RETENTION_VISITS_DAYS` desde el cierre: `COALESCE(exitTime, LEAST(validUntil, updatedAt))` |
| `visitorVehicles` | Borra los vehículos de visita sin dueño que ninguna visita usa. | `RETENTION_VISITS_DAYS` desde `updatedAt` |
| `detections` | Anonimiza la patente, el residente y el motivo de sus intentos. | `RETENTION_ACCESS_LOG_DAYS` |
| `householdInvitationsClosed`, `householdInvitationsApproved` | Anonimiza las solicitudes de invitación del hogar: RUT, nombre, correo, teléfono, edad y motivo del rechazo a NULL (la fila se conserva; nunca las pendientes). | `RETENTION_INVITATIONS_CLOSED_DAYS` (rechazadas, canceladas, vencidas) y `RETENTION_INVITATIONS_APPROVED_DAYS` (aprobadas), desde `decidedAt` |
| `anomalies`, `pedestrianPassages` (bitácora peatonal), `notifications`, `pendingActions` (todas), `auditLogs` | Borra. | Su `RETENTION_*_DAYS` (los pasos peatonales usan `RETENTION_ANOMALIES_DAYS`) |
| `disabledUsers` | Anonimiza la cuenta, borra sus vehículos y la foto de perfil en R2. | `RETENTION_DISABLED_USERS_DAYS` desde la baja |
| `biometricsInactive` | Biometría: revoca el consentimiento (`inactive`) y purga vectores y recortes de quien no registra actividad (consentimiento, última pose en ese condominio o sesión viva) hace más del plazo; por condominio. Los recortes se borran en R2 en el acto; si falla, `faceEnrollmentsPurge` los reintenta. Dato personal: no corre con `RETENTION_ENABLED=false`. | `RETENTION_BIOMETRICS_INACTIVE_DAYS` (365) |
| `faceIdentifications` | Identificación facial en sombra (entrega 3.C): borra los resultados guardados por paso (sin persona asociada si no hubo identificación; los de una persona que revoca se borran antes, en la propia revocación). Mismo plazo que la foto del paso: sin foto no se puede revisar. Dato personal: no corre con `RETENTION_ENABLED=false`. | `RETENTION_IMAGES_DAYS` (30) |
| `biometricConsentEvidence` | Biometría: anula la IP y el user-agent (evidencia) de un consentimiento YA REVOCADO; la fila, `textVersion`, `textSha256`, `ageAtGrant`, las fechas y el motivo se conservan (no identifican por sí solos). Nunca toca un consentimiento vigente. Con plazo 0 o con supresión/anonimización se anula en el acto al revocar. Dato personal: no corre con `RETENTION_ENABLED=false`. | `RETENTION_BIOMETRIC_EVIDENCE_DAYS` (365, 0 a 1825) desde `revokedAt` |
| `faceCameraLearnedExpired` | Biometría: da de baja (vector anulado, `deletedAt`) los vectores `camera_confirmed` con más de `FACE_CAMERA_LEARNED_TTL_DAYS` (180) días, aunque la persona siga registrada; el recorte lo borra de R2 `faceEnrollmentsPurge`. Selfies y derivados no se tocan. |
| `faceEnrollmentsPurge` | Biometría: reintenta el borrado en R2 del recorte de poses ya dadas de baja (el vector ya está anulado) y recién entonces vacía `photoKey` y fija `purgedAt`. Técnica: corre aunque `RETENTION_ENABLED=false`. | Poses con baja hace más de 10 minutos |
| `systemLogs`, `authSessions`, `authVerifications`, `pendingEmailChanges`, `authRateLimits` | Borra (limpieza técnica). `pendingEmailChanges`: cambios de correo propio sin confirmar (guardan la dirección nueva) una vez vencido el enlace. | `RETENTION_SYSTEM_LOGS_DAYS`, vencimiento propio y 1 día |

- `RETENTION_ENABLED=false` apaga **solo** las categorías de datos personales. La limpieza técnica corre siempre.
- `RETENTION_DRY_RUN=true` solo cuenta, en todas las categorías.

**Dónde viven las imágenes:** todas son objetos de un bucket privado de Cloudflare R2 (D14, `contracts/media-storage.json`); la BD guarda solo la clave (`snapshotKey`, `plateCropKey`, `fullFrameKey`, `profilePictureKey`), que nunca se loguea ni sale en una respuesta. El borrado va por clave, no por URL. El **lifecycle del bucket** (borra bajo `org/` a los 120 días) es solo una red de seguridad para huérfanos: **no** es la retención, que aplica este módulo a los 30 días. Una imagen que aún esté en la cola de respaldo (`media_outbox`) se borra también de la cola.

**Imágenes viejas en Cloudinary:** el backend ya no usa Cloudinary. Las fotos de perfil se traspasan a R2 (`media-backfill`) y los frames del LPR que estuvieran allí no se borran automáticamente: quedan para **limpieza manual** desde la consola de Cloudinary.

### Disparo manual

Desde `backend/`, con la misma `.env` del backend:

```bash
node scripts/retention-run.js            # dry-run: imprime cuánto haría por categoría
node scripts/retention-run.js --apply    # aplica (borra y anonimiza)
```

- Comparte el lock con el cron. Si el backend está barriendo, responde `already-running`.
- En producción, sin ts-node, usa `dist/`: corre `npm run build` antes.
- Levanta el contexto completo de la app (sin HTTP), así que corren los mismos hooks de arranque que en el backend.
- **Antes del primer `--apply` en el piloto, revisa el dry-run.**

## 2. Derechos de los titulares

### Acceso y portabilidad: `GET /api/v1/auth/me/data-export`

El residente descarga sus datos desde su perfil. Es un JSON adjunto (`vigilia-mis-datos-<YYYY-MM-DD>.json`), con un límite de 5 por hora. De los visitantes solo sale el nombre.

### Supresión u oposición: `POST /api/v1/privacy/erasure`

La usa la administración, con el permiso `privacy.manage`. Límite: 20 por hora. El cuerpo lleva **exactamente uno** de `rut`, `plate` o `userId`. El super-admin agrega `organizationId` cuando usa `rut` o `plate`. Por **RUT** también depura las solicitudes de invitación del hogar de ese condominio con ese RUT (normalizado igual que el índice único): las pendientes se cancelan (con su registro de auditoría de sistema) y a todas se les pone en NULL RUT, nombre, correo, teléfono, edad y motivo del rechazo; la fila se conserva. El conteo va en `anonymized.invitations`. No hay criterio por teléfono.

```bash
API=https://vigilia.example.cl
# 1) Iniciar sesión (cookie de better-auth)
curl -c cookies.txt -H "Content-Type: application/json" -H "Origin: $FRONTEND_URL" \
  -d '{"email":"admin@condominio.cl","password":"..."}' \
  "$API/api/auth/sign-in/email"
# 2) Suprimir por RUT (o {"plate":"BBCD12"}, o {"userId":"<uuid>"})
curl -b cookies.txt -H "Content-Type: application/json" -H "Origin: $FRONTEND_URL" \
  -d '{"rut":"12.345.678-5"}' \
  "$API/api/v1/privacy/erasure"
```

**Respuesta:**

```json
{ "criterion": "rut", "organizationId": "<uuid>",
  "anonymized": { "visits": 2, "conciergeSessions": 1, "detections": 0, "accessAttempts": 0, "users": 0 },
  "deleted": { "notifications": 3, "pendingActions": 1, "visitorVehicles": 0 },
  "skipped": { "visits": 1, "conciergeSessions": 0, "detections": 0, "visitorVehicles": 0 },
  "imagesPendingDeletion": 0, "complete": true }
```

- **`skipped`**: registros vigentes que coinciden, por ejemplo una visita en curso. No se tocan. Hay que repetir el pedido cuando terminen.
- **`complete: false`**: se procesó un lote de 500 filas por categoría. Repite el mismo pedido: es idempotente.
- **`imagesPendingDeletion`**: imágenes (objetos en R2) que borrará la próxima corrida de retención. Si se necesita ya, usa `node scripts/retention-run.js --apply`.
- **Por `userId`**: la cuenta debe estar **deshabilitada** antes (`PATCH /users/:id/disable`); si no, responde 409. Una cuenta de personal (Conserje, Seguridad, Administrador) solo la anonimiza el super-admin; para los demás responde 403. La respuesta trae `id` = `userId`, que la auditoría registra como `entityId`.
- **Auditoría**: queda como `PRIVACY / DATA_ERASURE`, solo con los conteos. Nunca se guarda el RUT ni la patente en claro.
- **Plazo legal**: 30 días corridos para responder al titular, prorrogables una vez por 30 días más.

## 3. Riesgos residuales conocidos

- **B2, el nombre en `access_attempts.reason`:** el motivo de un intento de acceso puede llevar el nombre del residente (p. ej. "Residente X autorizado"). Se limpia solo en dos casos: al anonimizar la detección, a los `RETENTION_ACCESS_LOG_DAYS` (90 días), o con una supresión **por patente**. Una supresión por RUT o por usuario no lo toca, porque el intento no guarda el RUT. Para borrarlo antes, hay que pedir además la supresión por las patentes de la persona.
- **Vehículos de residentes:** se borran al anonimizar la cuenta. La supresión por patente solo borra los vehículos **de visita** (sin dueño).

---

## 4. Despliegue del paquete legal (Ley 21.719: política 6.0, términos 1.0, consentimiento facial 2.0)

Orden: variables de entorno -> backend -> migración
`1791860000000-AddTermsAcceptance` (`npm run migration:run`; agrega
`user.termsAcceptedVersion` y `user.termsAcceptedAt`, NULL, idempotente) ->
frontend. Contrato: `contracts/resident-onboarding.json` (`deployment.legalPackage`).

- **Ventana de frontend en caché (PWA).** El frontend viejo manda solo
  `{ version }` a `POST /auth/onboarding/accept-privacy` y recibe 400 de
  validación (falta `termsVersion`) hasta que la persona recargue. Es lo
  esperado; `termsVersion` es obligatorio y no hay modo de compatibilidad.
  Una versión desactualizada responde 400 con `code: 'LEGAL_VERSION_OUTDATED'`
  y `document: 'privacy' | 'terms'`.
- **Re-aceptación de residentes.** Al desplegar, quien ya terminó el onboarding
  debe aceptar de nuevo la política 6.0 y los términos 1.0 (pantalla "La política
  cambió"). El servidor no bloquea otras rutas por eso.
- **Re-aceptación del consentimiento facial 2.0.** Quien tiene el rostro
  registrado con la 1.1 debe aceptar la 2.0. Sus poses NO se borran y pasan al
  consentimiento nuevo al aceptar, pero mientras tanto `enrolled` es false: sale
  de la galería en sombra y los pasos pasados que le correspondían se muestran
  como "no registrada". No se purga nada automáticamente.
- **Retención en el correo de visitas.** El plazo que dice el correo del QR es el
  efectivo (`RETENTION_VISITS_DAYS`), no un valor fijo.
- **Límite de ritmo.** `accept-privacy`: 20 por 15 minutos por usuario (429).
