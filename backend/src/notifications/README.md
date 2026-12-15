# Avisos (notificaciones) de Vigilia

Rediseño de Notificaciones: modelo de avisos, preferencias por usuario, avisos
con la app cerrada (Web Push estándar con VAPID, sin Firebase) y avisos que
piden respuesta. El contrato completo para el frontend (catálogo, endpoints,
eventos de socket, payload del service worker) está en el documento
`contract-notifications.md` que acompañó esta entrega; este README es la guía de
quien mantiene el backend.

> El detalle histórico de la conexión por socket (handshake, salas) está en
> `NOTIFICACIONES_PUSH.md`; sigue vigente para eso.

## Permisos: la bandeja propia solo exige sesión

Listar, resumen, detalle, leer, eliminar, restaurar, preferencias y equipos del
usuario **solo piden sesión** (`AuthGuard`): un rol personalizado creado a futuro
también tiene su campana sin que nadie le asigne permisos (no hay migración que
reparta `notifications.read|mark-read|delete`: los permisos siguen existiendo en
el seed y en los roles de sistema, pero ya no los exige ninguna ruta de la
bandeja propia). Los permisos quedan solo para lo ADMINISTRATIVO:
`notifications.create` (`POST /test`) y `notifications.delete`
(`POST /delete-old`). Cada consulta se acota a `recipientId = <usuario de la
sesión>`: no hay forma de pedir los avisos de otro.

Ver los NOMBRES de los demás destinatarios de un aviso (`alsoReceivedBy.people`)
depende de `users.read` (poder ver a los usuarios del condominio); sin él solo
se informa cuántos fueron. Ya no depende de `notifications.receive-admin`.

## Cómo fluye un aviso

```
emisor (visits, detections, families...)
   │  notificationsService.notify({ eventKey, recipients, message, ... })
   ▼
1. catálogo ........ qué evento es, urgencia, destinatarios, canales de fábrica
2. destinatarios ... RecipientResolver: por PERMISO, dentro de UN condominio
3. preferencias .... por usuario + "No molestar" (horario de Chile)
4. guardar ......... una fila por destinatario en `notifications` (si su canal
                     "dentro de Vigilia" aplica)
5. socket .......... `notification` + contadores a la sala `user:<id>`
6. app cerrada ..... PushDispatcher (cola en memoria, mejor esfuerzo); NO se
                     envía a quien tiene la app VISIBLE en alguna conexión
                     (salvo lo urgente, que se envía siempre)
```

`notify` **nunca lanza**: un fallo se registra y devuelve `[]`. La operación que
origina el aviso (un check-in, una detección) ya está hecha y no se revierte por
una notificación. El envío con la app cerrada además es asíncrono: no bloquea ni
rompe nada.

## Piezas

| Archivo                                    | Qué hace                                                                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `catalog/notification-catalog.ts`          | Fuente ÚNICA: eventos, temas, urgencia, destinatarios, canales de fábrica, textos genéricos del aviso externo, rutas de destino |
| `recipients/recipient-resolver.service.ts` | Reglas declarativas de destinatarios -> usuarios (SQL por permiso y membresía)                                                  |
| `notifications.service.ts`                 | La tubería (`notify`), `resolveByRef`, `expirePendingResponses`, contadores                                                     |
| `notifications-query.service.ts`           | Lista paginada, resumen, detalle, leer, borrar, restaurar                                                                       |
| `preferences/*`                            | Preferencias, "No molestar" (`do-not-disturb.ts`), valor efectivo por canal                                                     |
| `push/*`                                   | Equipos suscritos, política de endpoints (anti SSRF), cola de envío, cliente `web-push`                                         |
| `notification-presenter.ts`                | Fila -> JSON de la API y del socket (estado derivado, alias del contrato anterior)                                              |

## Destinatarios: por permiso, no por rol

| Regla                  | Quién                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `gate-staff`           | Usuarios activos del condominio con `notifications.receive-gate` (hoy: Conserje)                       |
| `administration`       | Usuarios activos del condominio con `notifications.receive-admin` (hoy: Administrador)                 |
| `host` / `host-family` | Quien registró la visita / su familia                                                                  |
| `family`               | Miembros de la familia `familyId`                                                                      |
| `explicit`             | Las personas que indica el emisor (afectado, propietario, residentes elegidos por el conserje digital) |
| `super-admin`          | Super administradores de la plataforma (única regla sin condominio)                                    |

**Por qué dos permisos nuevos y no un permiso existente.** El Administrador tiene
todo lo del Conserje (la regla de no-escalamiento de `RoleAssignmentPolicy` lo
exige: solo puede asignar roles cuyos permisos son un subconjunto de los
suyos), así que ningún permiso operativo existente (`detections.approve`,
`access.manual-open`...) separa "portería" de "administración", y el tablero
aprobado las distingue. `notifications.receive-gate` y `notifications.receive-admin`
son permisos de **audiencia**: solo deciden quién recibe ciertos avisos. SOLO
`receive-gate` está exento de la regla de no-escalamiento (`isAudiencePermission`;
sin la excepción el Administrador no podría asignar el rol Conserje). `receive-admin`
NO está exento: quien no lo tiene no puede dar a otros los avisos de
administración. Un rol personalizado puede recibir ambos.

Aislamiento: toda consulta exige membresía (`member`) en el condominio del hecho
y cuenta activa (`user.deletedAt IS NULL`). Sin condominio no se avisa a nadie
(salvo `super-admin`).

## Avisos que piden respuesta

Una sola fuente de verdad en columnas: `needsResponse`, `expiresAt`,
`resolvedAt`, `resolvedById`, `resolution` y el vínculo `responseRefType` /
`responseRefId` (`detection-attempt` o `concierge-request`).

- Cuando UNA persona responde, quien procesa la respuesta llama
  `resolveByRef(ref, { resolution, resolvedById })`: el aviso queda resuelto para
  TODOS los destinatarios (un solo `UPDATE ... WHERE resolvedAt IS NULL`:
  idempotente si dos responden a la vez) y se emite `notification:updated`.
- **Vencimiento: derivado al leer + barrido persistido.** El estado `expired` se
  deriva de `expiresAt` en cada lectura (sin ventana de desfase) y
  `ExpirationService` (singleton con `@Cron`, cada minuto) lo persiste y avisa por
  socket a las pantallas abiertas. Se eligió así y no solo un job porque un job
  deja hasta un minuto de aviso "vigente" que ya venció, y no solo lectura
  perezosa porque sin persistir no habría evento de socket ni consultas simples
  sobre el histórico. Los avisos del citófono ya NO se borran a los 45 min.
- `delete-all` no borra los que siguen pendientes.
- **El aviso del citófono vence con la solicitud.** `intercom.call` vence en
  `visit.createdAt + VISIT_APPROVAL_TTL_MINUTES` (`intercomCallExpiresAt`), el
  MISMO valor con que `ExpirationService` vence la solicitud. Un reenvío no
  estira la espera. (Antes eran 15 min fijos contra 30 de la solicitud.)
- **Al responder un vehículo pendiente** el orden es: la decisión ya está
  guardada (el claim atómico del intento es el `UPDATE` que la persiste) y
  RECIÉN después se resuelven los avisos. El vencimiento de un intento
  (`checkPendingDetectionStatus`, `rejectLostClaim`, barrido) es un `UPDATE`
  condicionado a que siga `Pendiente`, y `vehicle.pending-expired` solo sale si
  la fila cambió.
- **Reloj del servidor**: las respuestas y eventos que traen avisos con
  `expiresAt` (lista, resumen, detalle, restaurar, `notification`,
  `notification:updated`, `notification:counters`) incluyen `serverNow`.
- **Destino**: `intercom.call` lleva a `/notifications?item=<id del aviso>` (la
  ruta usa el id de la fila de cada destinatario, que se fija antes de
  guardar); sin fila (solo app cerrada) cae a `/notifications`.
- **Quien decide puede identificar**: el aviso guarda lo mínimo, pero lleva la
  referencia (`attemptId`, `detectionId`; `sessionId`, `visitId`; `anomalyId` +
  `hasSnapshot`). El detalle se pide por esa referencia a un endpoint que ya
  exige permiso y se audita (ver el contrato).

## Preferencias y "No molestar"

Tabla `notification_preferences` (usuario + clave de evento -> `inApp`, `push`;
`null` = valor de fábrica, así un cambio del catálogo llega solo a quien no tocó
nada) y `notification_settings` (horario, hora de Chile `America/Santiago`, puede
cruzar la medianoche; "lo urgente suena igual" por defecto verdadero).

- "Lo urgente" = lo que pide respuesta y lo que no se puede apagar
  (`guardian.alert`).
- "No molestar" silencia SOLO el canal con la app cerrada y solo lo no urgente.
  Dentro de Vigilia los avisos se guardan igual.

## Avisos con la app cerrada (Web Push)

- Estándar (RFC 8030/8291/8292), sin Firebase. Librería `web-push` **3.6.7**
  (CommonJS). La 4.x es solo ESM: falla en Jest y depende de `require(esm)` en
  producción; `web-push.client.spec.ts` lo documenta con la librería real.
- **Claves VAPID**: `npm run vapid:generate` (solo imprime; no escribe nada).
  Variables `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (las tres
  juntas, validadas en `config/env.validation.ts`). Sin ellas el canal queda
  DESACTIVADO con un aviso en el log y `GET /notifications/push/config` responde
  `enabled: false`. Cambiar la clave pública invalida todas las suscripciones.
- **Contenido genérico**: título y texto fijos por evento (catálogo). Nunca
  patentes, RUT, teléfonos ni unidad. TTL corto y urgencia alta en lo que pide
  respuesta (nunca más de lo que falta para que venza); `Topic` derivado del
  hecho para colapsar repetidos.
- **Excepción `intercom.call`** (`senderPushCopy` en el catálogo): una visita
  que espera aprobación lleva el texto del emisor (`NotifyInput.pushCopy`,
  `buildIntercomCallPushCopy`): solo el nombre que dio la visita y "en
  vehículo", distinto para el kiosco fijo/citófono y el QR del acceso (ver
  docs/modulos/kiosco-virtual.md). Se limpia a una línea y se acota; si falta,
  sale el del catálogo. Su TTL es 5 min (el resto de lo que pide respuesta, 2),
  igual acotado a lo que le queda a la solicitud. En `sw.js` es el único aviso
  con acción ("Ver y decidir", abre la app), vibración larga y `silent: false`.
- **Seguridad de los equipos**: el endpoint debe ser `https` de FCM, Mozilla,
  Apple o Windows (`push-endpoint-policy.ts`, evita SSRF). El endpoint y las
  claves nunca se devuelven ni se registran (ni en logs ni en auditoría).
  Máximo 10 equipos por usuario.
- **Se verifica al enviar**: usuario activo y equipo del condominio DEL AVISO
  (`PushDevicesService.findDeliverableDevices(userId, organizationId)`: el
  condominio del hecho, que el resolvedor de destinatarios ya comprobó contra la
  membresía del usuario; un equipo sin condominio —super administrador— y un
  aviso sin condominio no restringen). Así un usuario con dos membresías o un
  super administrador dentro de un condominio no se queda sin avisos, y nada
  cruza de condominio. 404/410 = baja lógica; 8 RECHAZOS PERMANENTES seguidos
  (400/401/403...) = baja; **las fallas transitorias (red, timeout, 5xx, 429) se
  reintentan y NO suman al contador de baja** (una caída del servicio de push no
  da de baja los equipos); 60 días sin actividad = baja (cron); lo dado de baja
  hace más de 30 días se borra (`RetentionService`, categoría `pushDevices`).
- **Traspaso de un equipo entre usuarios (tablet compartida)**: registrar un
  endpoint que ya es de OTRO usuario solo se permite si `p256dh` y `auth`
  coinciden EXACTAMENTE con lo guardado (misma suscripción, comparación en
  tiempo constante); si no, 409 genérico sin decir de quién es (conocer un
  endpoint no basta para quitárselo a su dueño). Aplica también a filas dadas de
  baja. El endpoint nunca viaja en una URL: `GET /devices` ya no lo recibe y el
  equipo de este navegador se identifica con `POST /devices/current` (cuerpo).
- **Baja sin sesión (`POST /devices/release`)**: por prueba de posesión
  (endpoint + claves). Es la única ruta de avisos sin sesión (controlador aparte,
  límite de 20 por minuto por IP); responde 204 siempre (no revela si existía).
  Sirve cuando la sesión venció y el navegador igual debe soltar su suscripción.
- **Presencia (sin aviso doble con la app abierta)**: el cliente informa por el
  socket autenticado `presence:visible { visible: boolean }`. El estado es POR
  CONEXIÓN (`notification-presence.ts`), empieza en "no visible", se limpia al
  desconectar y la identidad sale del socket (un cliente no puede marcar a otro
  usuario; cuerpos con claves de más se ignoran). Si el usuario tiene al menos
  una conexión visible, NO se encola el aviso externo (el pop-up lo cubre),
  salvo en lo urgente (`isUrgentPush`: pide respuesta o no se puede apagar):
  ese se envía siempre, así que con la app abierta puede verse el pop-up y la
  notificación del sistema (decisión de producto). Vive
  en la memoria del proceso: con varias instancias del backend cada una conoce
  solo sus sockets (si el usuario está visible en otra instancia se envía igual:
  el lado seguro, nunca se pierde un aviso).
- Cola en memoria: concurrencia 4, 500 pendientes. **Lo urgente** (avisos que
  piden respuesta y los bloqueados dentro de Vigilia, como la alerta del
  Guardián) tiene cupo propio (30 por usuario y por minuto) separado de lo
  informativo (otros 30), sale primero y es lo último que la cola descarta.
  2 reintentos solo en fallas transitorias. Un reinicio pierde lo encolado (el
  aviso dentro de Vigilia ya está guardado).
- Nada de esto garantiza entrega ni latencia: los servicios de push no la
  prometen. Nada importante depende solo de él.

## Cómo agregar un emisor nuevo

1. Si el evento no existe, agrégalo al catálogo (`NOTIFICATION_EVENT_KEYS` y
   `NOTIFICATION_CATALOG`): tema, urgencia, regla(s) de destinatarios, canales de
   fábrica, `appliesTo`, texto genérico (si admite la app cerrada) y ruta. Hay
   pruebas que fallan si el catálogo se rompe (texto con datos personales,
   regla sin su permiso en `appliesTo`...).
2. Llama a la tubería:

```ts
await this.notificationsService.notify({
  eventKey: 'visit.cancelled',
  recipients: { organizationId: visit.organizationId, hostId: visit.host?.id },
  title: 'Visita cancelada',
  message: `Se canceló la visita de ${visit.visitorName}.`, // español llano
  data: { visitId: visit.id }, // ids; sin RUT/teléfono; patente enmascarada
  routeParams: { visitId: visit.id }, // completa la ruta del evento
});
```

3. Si el evento **pide respuesta**, agrega `response: { expiresAt, ref: { type,
id } }` y, al procesar la respuesta, llama `resolveByRef`.
4. Si el hecho puede repetirse, agrega `dedupe: { key, windowSeconds }` (la clave
   sin datos personales; para una patente usa un hash, ver
   `unauthorizedDedupeKey`). El dedupe es **atómico**: la consulta de repetidos y
   el guardado van en una transacción bajo `pg_advisory_xact_lock(hashtext(key))`,
   así dos avisos simultáneos del mismo hecho (el cron y una lectura, o dos
   instancias) no se duplican. Quien recibe SOLO con la app cerrada no tiene fila
   que lo recuerde: su dedupe es una marca en memoria del proceso (con varias
   instancias, un repetido ocasional; nunca un aviso perdido).
5. Prueba el emisor con un doble de `NotificationsService.notify`.

Reglas: `data` y la clave de deduplicación nunca llevan RUT ni teléfono; una
patente va enmascarada con `maskPlate`; el texto con la app cerrada sale solo
del catálogo.

## Emisores conectados

Todos llaman a `notify` DESPUÉS de confirmar la operación y sin poder romperla
(un fallo del aviso solo queda en el log).

| Evento                           | Dónde se engancha                                                                                                                                           | Destinatarios                                                                         | Dedupe                                                                                                  |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `visit.cancelled`                | `VisitsService.cancel` (cancelar) y `VisitsService.deny` (rechazo de la solicitud del citófono)                                                             | Quien registró la visita + portería, SIN quien canceló o rechazó (`excludeUserIds`)   | No hace falta: la transición es una sola                                                                |
| `intercom.missed`                | `ExpirationService.expireAwaitingApprovalVisits` (cada minuto, TTL `VISIT_APPROVAL_TTL_MINUTES`)                                                            | Los residentes a los que se llamó (`concierge_sessions.residentsNotified`) + portería | Solo avisa lo que ESE barrido hizo vencer (claim por id) + `intercom-missed:<visitId>` 24 h             |
| `vehicle.pending-expired`        | `pending-attempt-expiry.ts` (único punto de salida): barrido de 5 min, `listPendingDetections`, respuesta tardía y `isPendingActive`                        | Portería + administración del condominio del intento                                  | `pending-expired:<attemptId>` 24 h (varios caminos cierran el mismo intento)                            |
| `vehicle.resident-without-owner` | `DetectionsService` (rama `hasActiveOwner === false`), además del `vehicle.pending` de portería                                                             | Solo administración                                                                   | `resident-without-owner:<vehicleId>` 24 h                                                               |
| `gate.manual-open`               | `AccessControlController.manualOpen` (solo `POST /access/manual-open`, solo si algún módulo recibió la orden)                                               | Administración, SIN quien abrió                                                       | `manual-open:<userId>:<type>` 30 s (doble clic)                                                         |
| `camera.down`                    | `PlateReaderMonitor` (cron `monitor.plate-readers`, cada minuto)                                                                                            | Administración                                                                        | Una caída = un aviso + `camera-down:<cameraId>` 30 min                                                  |
| `gate-module.offline`            | `GateModuleMonitor` (cron `monitor.gate-modules`, cada minuto)                                                                                              | Administración                                                                        | Una caída = un aviso + `gate-module-offline:<hubId>` 30 min                                             |
| `account.changed`                | `UsersService.updateForActor` (rol, familia), `UsersService.enableForActor`, `FamiliesService` (agregar/quitar miembro, eliminar familia, cambio de unidad) | La persona afectada, nunca quien hizo el cambio                                       | No hace falta                                                                                           |
| `system.errors`                  | `SystemErrorsMonitor` (cron `monitor.system-errors`, cada 10 min)                                                                                           | Super administrador                                                                   | `system-errors` 1 h: como máximo un aviso por hora                                                      |
| `visit.arrived` (+ portería)     | Ya está en el catálogo (`host`, `host-family`, `gate-staff`); `VisitsService.checkIn` no avisa a portería por otro lado                                     | Anfitrión, su familia y portería                                                      | No hace falta                                                                                           |
| `vehicle.unauthorized`           | `DetectionsService.sendDetectionNotifications`                                                                                                              | Portería + administración                                                             | `unauthorized:<cámara>:<in/out>:<hash de la patente>` 120 s (el LPR lee muchas veces al mismo vehículo) |

**Unidad (casa) en los avisos de visitas que llegan a portería**: `visit.arrived`,
`visit.cancelled`, `intercom.missed` y los `gate.not-opened` de una visita llevan
` Unidad <identificador>.` en el texto y `data.unitIdentifier` (se resuelve por
la familia del anfitrión, de quien rechazó o de los residentes llamados:
`units/unit-identifier.lookup.ts`). El aviso externo sigue genérico. Si no se
puede resolver, el aviso sale igual sin la frase.

### Monitores de disponibilidad (`camera.down`, `gate-module.offline`)

`common/monitoring/outage-tracker.ts` decide CUÁNDO avisar (pura, sin E/S):
una caída se avisa recién cuando lleva 3 minutos SEGUIDOS, un solo aviso por
caída, y lo que no aparece en la lectura se olvida. El estado vive en memoria:
tras un reinicio del servidor cada caída parte de cero (no se avisa nada de
golpe al arrancar) y el `dedupe` de 30 min evita repetir un aviso reciente. No
hay aviso de recuperación porque el tablero aprobado no lo contempla.

Solo señales FIABLES:

- **Lector de patentes (`camera.down`)**: estado del worker de la cámara según
  el manager LPR (`CameraStatusService.readPlateReaders`). Si el manager no
  responde no se avisa nada. El VIDEO no se usa: MediaMTX conecta bajo demanda,
  así que "sin video" no se distingue de "nadie está mirando". Tampoco se vigila
  el worker del Guardián (el aviso dice "lector de patentes").
- **Módulo del portón (`gate-module.offline`)**: conexión por socket
  (`HubGateway.isHubConnected`, heartbeat cada 60 s). Solo módulos físicos
  activos, con condominio y `accessType`, y solo después de VERLOS conectados
  desde que arrancó el servidor (`Hub.lastSeen` de la base nunca se actualiza,
  así que no hay otra forma fiable de saber que "antes funcionaba"). Un módulo
  que ya estaba caído cuando el servidor arrancó no avisa hasta que se conecte
  y vuelva a caer.

Los crons viven en providers singleton y están en la lista de
`scheduled-jobs.boot.spec.ts`.

## Migración `1791760000000-NotificationsRedesign`

Una sola migración (aún sin desplegar). Mapea los avisos antiguos al modelo nuevo
y **minimiza** los datos personales de las filas viejas (irreversible: `down` no
los puede restaurar):

- se quitan el RUT, el teléfono y el motivo del visitante (`data.visitor`) y
  `data.reason`;
- la patente se enmascara con el mismo criterio de `maskPlate` (`AB**12`) en
  `data.plate`, `data.visitor.plate` y en el `title`/`message` de los avisos de
  vehículos, visitas, citófono y portón. Es idempotente y acotada: no toca lo que
  ya lleva `*` y en los textos solo reemplaza el valor guardado en `data` o una
  patente de 6 caracteres en mayúsculas (los demás avisos no se tocan);
- un `data.expiresAt` ilegible (p. ej. `2026-13-45T..`) NO aborta la migración: se
  trata como nulo, y el aviso que pide respuesta y queda sin vencimiento se deja
  ya vencido (si no quedaría "pendiente" para siempre);
- los ayudantes SQL (`pg_temp.notif_safe_timestamptz`, `pg_temp.notif_mask_plate`)
  viven solo en la sesión de la migración y se eliminan al terminar.

La migración que repartía `notifications.read|mark-read|delete` a todos los roles
se ELIMINÓ: la bandeja propia ya solo exige sesión.

El cursor de paginación del listado ordena y compara con `createdAt` truncado a
milisegundos (la precisión de una fecha de JS), así no se salta filas con
microsegundos.

## Pruebas

- Unitarias: `catalog/`, `recipients/`, `preferences/`, `push/`, servicio y
  controlador (`*.spec.ts`).
- `push/web-push.client.spec.ts` usa la librería real contra un servidor falso con
  TLS local (genera un certificado con `openssl`; si no existe, esa parte se
  salta) y descifra el mensaje como lo haría el navegador. **El envío a FCM,
  Mozilla o Apple reales no se prueba en CI.**
- Emisores nuevos: specs junto a cada uno (`visits.service.spec`, `expiration.service.spec`, `pending-attempt-expiry.spec`, `detections.service.spec`, `access-control.http.spec`, `plate-reader-monitor.service.spec`, `gate-module-monitor.service.spec`, `system-errors-monitor.service.spec`, `outage-tracker.spec`, `users.service.tenant.spec`, `families.service.spec`).
- e2e: `test/e2e/notifications.e2e-spec.ts` (visita cancelada, espera vencida, residente sin propietario, cambio de rol, bandeja con un rol personalizado sin permisos de avisos, traspaso de equipos con y sin las mismas claves, baja sin sesión, detalle del vehículo pendiente, detalle de la solicitud del citófono, unidad en el aviso de portería). Sin e2e: `gate.manual-open` (necesita un módulo conectado por socket; lo cubre `access-control.http.spec` con los guards reales) y los monitores y `system.errors` (son crons).
