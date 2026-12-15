# Kiosco virtual (QR impreso en el acceso)

Un QR IMPRESO pegado en el acceso abre la pagina del conserje (`/digital-concierge`) en el celular PERSONAL de cada visitante. Ese celular no tiene (ni debe tener) el secreto de un hub: se identifica con un token publico del condominio y una sesion corta por celular.

Alcance: el canje del codigo de visita y las LLAMADAS DE VOZ a una casa (el visitante habla con Sofia desde su propio telefono, igual que en el kiosco fijo; ver "Llamadas de voz").

Codigo: `backend/src/digital-concierge/virtual-access/` (identidad, sesion, socket `/visitor`, limites) y, para la voz, `live-voice.controller.ts`, `services/virtual-call-admission.service.ts` y `services/live-call.registry.ts`.

## Modelo de identidad

- **Identidad publica = un `Hub` de tipo `virtual-kiosk`**, uno por condominio (`hubId = vk-<organizationId>`), con `organizationId` obligatorio y `publicAccessToken`: 128 bits (`randomBytes(16)`, 22 caracteres base64url), en claro con indice unico `IDX_hubs_public_access_token`. Va en claro a proposito: es un identificador publico que esta impreso en una pared, y asi el administrador puede volver a ver el afiche.
- **Un `virtual-kiosk` no es un dispositivo.** No tiene `secretHash` utilizable y, aunque lo tuviera:
  - `verifyHubCredentials` (HTTP `X-Hub-Secret` y handshake del socket `/hub`) responde `not_a_device`;
  - `HubGateway.handleConnection` desconecta cualquier identidad `virtual-kiosk` (defensa en profundidad);
  - `sendDoorOpen` solo entrega a `physical-hub`: el kiosco virtual jamas recibe `hub:door_open` ni cuenta como hub fisico;
  - `HubsService` rechaza crearlo, editarlo, convertir otro hub en virtual o rotar su "secret" por la ruta de plataforma (`/hubs`); `PublicHub` nunca incluye el token;
  - el canal del agente es `virtual-kiosk`: EXACTAMENTE las tools del kiosco web (`buscar_residente`, `guardar_datos_visitante`, `notificar_residente`, `reenviar_notificacion`, `finalizar_llamada`, `consultar_estado_solicitud`). Nunca `abrir_acceso` ni las `consultar_*` de gestion, ni en el filtro (`getAvailableFor`) ni en el dispatcher. `tool-channel-matrix.spec.ts` falla si una tool declara un kiosco y no el otro.
- **Sesion de visitante** (`POST /concierge/visitor/sessions`): token firmado propio, sin estado: `vt1.<claims base64url>.<HMAC-SHA256>`.
  - Claims: `{ v, hubId, organizationId, visitorId (aleatorio, 128 bits), tokenFingerprint, exp }`. Vigencia 20 minutos.
  - **Renovacion conservando el `visitorId`:** la misma ruta `POST /concierge/visitor/sessions { accessToken }` con el header `X-Visitor-Token` de la sesion VIGENTE. Si ese token fue firmado por este backend, no vencio y es de este mismo hub, condominio y afiche (huella), la sesion nueva conserva el `visitorId` y la respuesta trae `renewed: true`. En cualquier otro caso (vencido, de otro condominio, de un afiche rotado, basura) se abre una sesion nueva con otro id y `renewed: false`, sin error ni pista del motivo. El cliente NUNCA envia un `visitorId` en claro (el body solo admite `accessToken`). El `visitorId` es la llave de "una llamada por celular" y de la sala del socket: renovar a tiempo mantiene la llamada en curso a nombre del mismo celular.
  - Clave de firma DERIVADA con HKDF-SHA256 desde `BETTER_AUTH_SECRET` (que el backend ya exige) con la etiqueta fija `vigilia.visitor-session.v1`. No hay variables de entorno nuevas. Rotar `BETTER_AUTH_SECRET` invalida las sesiones (duran 20 min).
  - `tokenFingerprint` = HMAC del `publicAccessToken` vigente (otro dominio de la misma clave): no revela el token y cambia al rotarlo.
  - Se envia en el header `X-Visitor-Token` (no `Authorization`: asi `AuthGuard` y better-auth nunca lo interpretan). CORS: `X-Visitor-Token` esta en `allowedHeaders` de `buildHttpCorsOptions` (sin eso el preflight cruzado del canje falla). No hay otra lista de headers permitidos ni de headers redactados en logs; el backend no registra headers de acceso.

## Flujo

1. El Administrador del condominio (permiso `digital-concierge.virtual-access`) activa el acceso virtual: `POST /concierge/virtual-access/enable`. La respuesta trae `accessToken`; el frontend arma la URL del afiche con el.
2. El visitante escanea el QR impreso -> pagina del conserje con el token -> `POST /concierge/visitor/sessions { accessToken }` -> `{ visitorToken, expiresAt, condominium: { name } }`.
3. El visitante teclea el codigo de su visita (el QR de su propia visita esta en ese mismo telefono: no se puede escanear con la camara) -> `POST /concierge/qr/redeem` con `X-Visitor-Token`.
4. `KioskQrService.redeem` (misma logica del kiosco: tenant del hub, anfitrion activo, solo primera entrada `PENDING`, `checkIn` atomico) con canal `virtual-kiosk`: el aviso al anfitrion dice que la visita ingreso con su codigo desde su celular, la auditoria `VISIT_QR_VALIDATE` registra `source: virtual-kiosk`, `visitorId` y la IP (la bitacora la enmascara para quien no es super administrador), y la apertura va a los hubs FISICOS del condominio (`hubId: null`).

El backend acepta `shortCode` o `qrCode` (misma credencial); no hay restriccion por `source`. Sin oraculo: las respuestas son las mismas genericas del kiosco (`invalid` para cualquier forma de codigo corto; solo `already_inside` y `too_many_attempts` se distinguen).

### Corte inmediato

`VisitorSessionGuard` valida en CADA request: firma y `exp`; hub existente, activo, `virtual-kiosk`, de la misma organizacion; y huella igual a la del token vigente. El estado del hub sale de `VirtualHubStateCache` (TTL 10 s, 1.000 entradas) con invalidacion explicita en `enable`/`rotate`/`disable` (con `generation`, como `HubCredentialCache`: una lectura en curso no repuebla con datos viejos). Rotar o deshabilitar corta todas las sesiones al instante en la instancia que atendio el cambio.

### Denegar por defecto

Una sesion de visitante solo entra a rutas marcadas con `@AllowVisitorSessions()` (solo por metodo, nunca por clase). Hoy son CUATRO: `POST /concierge/qr/redeem`, `POST /concierge/voice/sessions`, `POST /concierge/voice/sessions/:sessionId/end` y `POST /concierge/session/:sessionId/status` (las tres ultimas solo sobre la llamada PROPIA). En cualquier otra ruta que pase por `ConciergeAuthGuard` responde 403: las rutas legacy de voz Realtime (`session/start`, `agent-config`, `execute-tool`, `session/:id/end`), `context`, el chat del agente y las acciones pendientes siguen cerradas. `visitor-routes.deny-by-default.spec.ts` recorre los controladores con el guard real, falla si otra ruta queda marcada y falla si aparece un controlador nuevo con `ConciergeAuthGuard`. Las rutas que usan `HubAuthGuard` o `AuthGuard` directamente (`/concierge/device`, `respond`, `pending-actions`...) ignoran el header.

## Gestion (administrador del condominio)

`/concierge/virtual-access`, sesion humana + permiso `digital-concierge.virtual-access` + condominio del propio usuario (un super administrador sin condominio recibe 403).

| Ruta | Efecto |
| --- | --- |
| `GET` | `{ condominiumName, enabled, accessToken \| null, createdAt \| null, rotatedAt \| null }` (la misma forma devuelven enable, rotate y disable) |
| `POST /enable` | crea el kiosco virtual o lo reactiva con un token NUEVO; idempotente (si ya esta activo no cambia nada) |
| `POST /rotate` | token nuevo: el afiche anterior y todas las sesiones vigentes dejan de servir |
| `POST /disable` | desactivacion logica (`active = false`) y borra el token (reactivar no revive el afiche viejo ni las sesiones) |

Todo se audita (`module DIGITAL_CONCIERGE`, `entityType VirtualAccess`, `newValue.operation = enable | rotate | disable`, actor = el usuario). NUNCA se escribe el token en la auditoria ni en los logs. Se reutilizan las acciones `CREATE`/`UPDATE` (sin valores nuevos de enum).

## Limites y valores

| Limite | Valor | Donde |
| --- | --- | --- |
| Abrir sesion (`concierge-visitor-session`) | 10/min por IP | `rate-limit.policies.ts` |
| Canje (`concierge-qr-redeem`) con sesion de visitante | 10/min por IP (con hub fisico sigue por `hubId`) | `rate-limit.policies.ts`, `rateLimitTracker` |
| Gestion (`concierge-virtual-access-manage`) | 20/min por usuario | `rate-limit.policies.ts` |
| Fallos con token de acceso desconocido | 20 por IP (/64 en IPv6) en 10 min -> 429; un acierto no los perdona | `visitor-session-failure-limiter.ts` |
| Pausa del teclado | 5 fallos seguidos con forma de codigo corto -> 60 s, por `hubId + IP` (no pausa a otras IP; el kiosco fisico sigue por `hubId`) | `virtual-kiosk-limiter.ts` (instancia propia de `KioskTypedCodeLimiter`) |
| Alerta a porteria | 30 canjes fallidos en 10 min sumando todas las IP -> UNA alerta (`kiosk.codes-blocked`) por ventana; NO pausa a nadie | `virtual-kiosk-limiter.ts` |
| Fusible por condominio | 60 canjes/min, aciertos o no -> `too_many_attempts` (`retryAfterSeconds: 60`) | `virtual-kiosk-limiter.ts` |
| Sesion | 20 min (renovable conservando el `visitorId`) | `visitor-session-tokens.ts` |
| **Llamada: llamadas creadas por IP** | 3 cada 10 min por IP (/64 en IPv6): cuenta solo los intentos que pasaron todos los controles y siguieron a crear la llamada (`VIRTUAL_CALL_MAX_STARTS_PER_IP`) -> 429 `too_many_calls` | `virtual-call-limits.ts`, `virtual-call-limiter.ts` |
| **Llamada: intentos rechazados por IP** | 10 cada 10 min por IP (/64): casa no disponible, linea ocupada o tope diario (`VIRTUAL_CALL_MAX_REJECTIONS_PER_IP`). Contador APARTE: no gasta el cupo de llamadas creadas. Al excederlo -> 429 `too_many_calls` antes de mirar ninguna casa | `virtual-call-limits.ts`, `virtual-call-limiter.ts` |
| **Llamada: rafaga** (`concierge-session-start`) | 6/min por IP exacta, cualquier resultado -> 429 del throttler (sin `code`) | `rate-limit.policies.ts` |
| **Llamada: una por celular** | 1 llamada activa por `hubId:visitorId` -> 409 `call_already_active` | `live-call.registry.ts` |
| **Llamada: simultaneas por condominio** | 2 (`VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB`), contando las que se estan creando -> 409 `line_busy` ("La linea esta ocupada, intenta en un momento.") | `virtual-call-limits.ts`, `live-call.registry.ts` |
| **Llamada: tope diario por condominio** | 60 por dia calendario de Chile (`VIRTUAL_CALL_DAILY_CAP_PER_ORG`), contado en la BD sobre `concierge_sessions` (`source = 'virtual-kiosk'`): sobrevive reinicios -> 429 `daily_limit_reached` | `virtual-call-limits.ts`, `virtual-call-admission.service.ts` |
| **Llamada: proteccion del residente** | 3 llamadas a la MISMA casa cada 30 min por la via virtual (`VIRTUAL_CALL_MAX_PER_HOUSE`, `VIRTUAL_CALL_HOUSE_WINDOW_MS`), contado en la BD por `targetFamilyId` -> 409 `house_unavailable` | `virtual-call-limits.ts`, `virtual-call-admission.service.ts`, `digital-concierge.service.ts` |
| **Llamada: duracion maxima** | la del kiosco fijo (`OPENAI_LIVE_MAX_CALL_SECONDS`) | `live-voice.config.ts` |
| **Llamada: alertas a porteria** | UNA por ventana: tope diario alcanzado (cada 12 h) y 10 rechazos en 10 min sumando todas las IP (linea ocupada, casa no disponible, demasiados intentos, tope diario). No bloquean a nadie mas alla de los topes. Evento `kiosk.codes-blocked` con titulo propio | `virtual-call-limiter.ts` |
| **Socket `/visitor`** | 6 conexiones por IP, 40 por condominio, 2 por sesion de visitante (la mas antigua se corta); 20 handshakes rechazados por IP en 10 min -> se bloquea esa IP | `virtual-call-limits.ts`, `visitor.gateway.ts` |
| Cache del estado del hub | 10 s, 1.000 entradas | `virtual-hub-state-cache.ts` |

Los mapas en memoria tienen tope de claves (10.000 IPs, 1.000 condominios) y expiracion/purga periodica. Son constantes en codigo (no hay variables de entorno nuevas: una obligatoria faltante ya tumbo produccion).

**Sin oraculo de casas.** Casa inexistente, casa sin residentes y casa bloqueada por su tope responden lo MISMO (409, `code: 'house_unavailable'`, "No fue posible llamar a esa casa en este momento; pide ayuda en porteria.") y hacen el mismo trabajo en la base. El kiosco fijo no valida la casa al crear la llamada (Sofia responde "no encontre esa casa" en la conversacion); por la via virtual se valida antes para no pagar una sesion de OpenAI ni molestar a nadie. Que una llamada SI se cree revela que la casa existe y tiene residentes, igual que la conversacion con Sofia en el kiosco fijo: lo acotan los limites por IP y el tope diario.

**Por que dos contadores por IP.** Un visitante legitimo detras de una IP compartida (CGNAT) que marca mal la casa no debe quedarse sin poder llamar: un intento RECHAZADO no gasta ninguna de las 3 llamadas de la ventana. Los rechazos tienen su propio tope, mas holgado (10 cada 10 min); al excederlo la IP recibe `too_many_calls` sin que se consulte la casa, asi que las respuestas tampoco sirven para enumerar casas a gran velocidad (como mucho 10 respuestas por IP cada 10 min, y 6 por minuto). Detalles: una llamada admitida que luego falla en OpenAI si gasta un inicio (el intento fue real); el doble toque del mismo celular (`call_already_active`) no cuenta en ninguno; insistir estando bloqueado no alarga el bloqueo (se audita, no se vuelve a contar). El frontend debe tratar igual cualquier 429 ("intenta en unos minutos"): el de rafaga no trae `code`. Viven en memoria (`VirtualCallLimiter`), no en el throttler, porque dependen del RESULTADO del intento, que un guard no conoce.

Los topes por casa y diario son "suaves" ante carreras: dos llamadas simultaneas pueden pasar ambas el conteo (como mucho, una de mas por el cupo de 2 simultaneas).

El codigo corto tiene 31^8 combinaciones, asi que adivinarlo no es viable con estos limites; por eso se alerta sin bloquear a todos (un bloqueo global seria una palanca de denegacion de servicio contra los visitantes legitimos).

### IP del cliente

Todos los limitadores usan `req.ip`, que Express resuelve con `TRUST_PROXY` (main.ts); la clave de conteo es `clientIpKey` (IPv4 tal cual, IPv4 mapeada en IPv6 = IPv4, IPv6 por /64), la misma de `HubAuthFailureLimiter`. En produccion (`deploy/docker-compose.prod.yml`) `TRUST_PROXY=1`: un solo proxy (Traefik), asi que la IP es la ultima entrada de `X-Forwarded-For` que agrega Traefik y un cliente no puede elegir la suya. Es confiable mientras el trafico entre SOLO por Traefik: el backend tambien publica el puerto 3000 (para los modulos ESP32 por Tailscale) y ese camino no pasa por el proxy (el firewall del VPS lo bloquea desde internet; si se abriera, un visitante podria elegir su IP por `X-Forwarded-For`).

## Llamadas de voz

El visitante que abrio la pagina del QR impreso puede "Llamar a una casa" y hablar con Sofia desde su telefono. Varios visitantes llaman a la vez, cada uno con su llamada. El audio es WebRTC entre el navegador y OpenAI; el backend media el SDP y ejecuta las tools por el sideband, igual que en el kiosco fijo (`docs/modulos/kiosco-voz-gpt-live.md`). La UNICA forma de abrir un acceso sigue siendo que el residente apruebe (`respondToVisitor`): la orden va a los hubs FISICOS del condominio.

### Flujo

1. `POST /concierge/visitor/sessions { accessToken }` -> `visitorToken` (ver arriba). Renovar antes de que venza.
2. Socket: namespace `/visitor`, `auth: { visitorToken }` (opcional pero recomendado; el respaldo es el polling de `/status`).
3. `POST /concierge/voice/sessions` con `X-Visitor-Token` y body `{ houseNumber, sdpOffer }` -> 201 `{ sessionId, sdpAnswer, maxCallSeconds }`. El backend, en este orden: rafaga por IP (throttler); limites por IP de llamadas creadas y de intentos rechazados; reserva el cupo del celular y de la linea (sincrono); tope diario; resuelve la casa y su tope; crea la `ConciergeSession` (`source: 'virtual-kiosk'`, `visitorId`, `targetFamilyId`, `destinationHouse`); crea la sesion en OpenAI con el canal `virtual-kiosk`; engancha el sideband.
4. Durante la llamada llegan por el socket `concierge:voice_event` (`tool_result`, `awaiting_resident`, `call_ended`) y `visitor:response:<sessionId>` (decision del residente), SOLO al celular dueno. Respaldo: `POST /concierge/session/:sessionId/status`.
5. `POST /concierge/voice/sessions/:sessionId/end` (204, idempotente) al colgar.

### Dueno de la llamada

- **Una llamada activa por celular.** La llave del registro de llamadas (`LiveCallRegistry`) es una "device key": el `hubId` para un kiosco fijo (sin cambio) y `hubId:visitorId` para un visitante (un `hubId` no puede contener `:`).
- `concierge_sessions.visitorId` (migracion `ConciergeSessionVisitorCalls`) guarda al dueno. `status` y `end` de un visitante exigen MISMO hub, MISMO condominio y MISMO `visitorId` (`DigitalConciergeService.isOwningDevice`): un visitante no ve ni termina la llamada de otro visitante ni la de un kiosco fijo, y un kiosco fijo tampoco las de un visitante (403).
- **Casa fijada.** La casa sale del body validado, se resuelve en la base al crear la llamada y queda en `concierge_sessions.targetFamilyId`. `notificar_residente` en una sesion virtual solo avisa a residentes de ESA familia (y de una sola): aunque el visitante convenza al agente de buscar otra casa, el aviso no sale. Si el numero marcado es ambiguo (p. ej. "303" con A-303 y B-303) la llamada se crea sin casa fijada, Sofia pregunta cual, y la casa se fija (y su tope se revisa) en el primer aviso.

### Eventos hacia el celular: namespace `/visitor`

El visitante NO usa `/hub` (ese namespace es de dispositivos: recibe ordenes de puerta y es "ultimo gana" por `hubId`; un visitante ahi podria expulsar al kiosco). `VisitorGateway`:

- Handshake `auth: { visitorToken }`, verificado en un middleware (antes del CONNECT) con `VisitorSessionGuard.authenticate`, la MISMA verificacion del guard HTTP: firma, vencimiento, hub activo y de tipo `virtual-kiosk`, condominio y huella del afiche vigente. Cualquier rechazo responde el mismo `connect_error: unauthorized`.
- Cada socket queda en UNA sala, `hubId:visitorId`. Los eventos se entregan solo a esa sala y solo si la sesion sigue siendo del condominio de la llamada; nada se difunde a un condominio. El cliente no puede emitir nada (no hay handlers).
- El socket se corta al vencer su token (el cliente reconecta con el token renovado: mismo `visitorId`, misma sala) y al rotar o deshabilitar el afiche.
- CORS y el chequeo de `Origin` del handshake los aplica `VigiliaIoAdapter` a todos los namespaces (un navegador solo conecta desde el frontend).
- `ConciergeEventRouter` decide el destino con un tipo cerrado: `{ kind: 'hub', hubId, organizationId }` (va a `HubGateway`, como siempre) o `{ kind: 'visitor', hubId, visitorId, organizationId }` (va a `VisitorGateway`). Una llamada de visitante nunca llega a `/hub` y una de kiosco nunca a `/visitor`.

### Corte al rotar o deshabilitar el afiche

`VirtualAccessService.rotate` / `disable` invalidan la cache del guard (las sesiones dejan de servir por HTTP: 401) y llaman a `VisitorGateway.revokeHub`: desconecta todos los sockets de ese hub, rechaza los handshakes en curso y avisa a `LiveCallRegistry`, que cierra TODAS las llamadas de visitantes de ese hub (`session.close` a OpenAI, sesion `CANCELLED`). Una llamada que aun se estaba creando no llega a engancharse (403) y se cierra upstream. Las llamadas del kiosco fijo del mismo condominio no se tocan.

### Cierre limpio

Si el celular se va (cierra la pestana, pierde la red, bloquea la pantalla) la llamada termina por los mecanismos del kiosco fijo: OpenAI cierra la sesion al perder el par WebRTC (`session.closed`), el plazo de conexion (`OPENAI_LIVE_CONNECT_DEADLINE_SECONDS`) si el audio nunca conecto, el tope de duracion (`OPENAI_LIVE_MAX_CALL_SECONDS`) y los timers post-desenlace. El cupo del celular y el de la linea son el MISMO registro (`LiveCallRegistry`), asi que se liberan por los mismos caminos que el kiosco fijo: no hay un contador aparte que pueda quedar desfasado. `live-voice.visitor.http.spec.ts` comprueba que tras cada camino de error el registro vuelve a cero.

### Aviso al residente

El residente debe saber que la llamada viene del QR y que eso NO prueba que la persona este en la entrada. Para una sesion `virtual-kiosk` el aviso `intercom.call` cambia:

- `title`: "Llamada desde el QR del acceso" (el del kiosco fijo y el citofono sigue siendo "Visitante en porteria").
- `message`: "<nombre> llama desde el QR del acceso (patente ...). Esto no confirma que la persona este en la entrada."
- `data.channel`: `'virtual-kiosk'` (ausente en las llamadas del kiosco fijo o del citofono).
- `GET /concierge/session/:sessionId/request` agrega `channel: 'virtual-kiosk'` (campo ausente en los demas casos).

Pendiente fuera de este modulo: el texto del aviso con la app CERRADA (push) sale del catalogo (`pushCopy` de `intercom.call`: "Hay una visita esperando en la porteria") y es el mismo para todos los canales; el residente ve la distincion al abrir la app.

### Auditoria y privacidad

Cada llamada iniciada y cada rechazo quedan en `audit_logs` (`module DIGITAL_CONCIERGE`, `action CREATE`, `entityType ConciergeSession`, actor de maquina): `newValue = { source, channel: 'virtual-kiosk', visitorId, hubId, houseNumber, result: 'started' | 'rejected', reason?, sessionId? }` y `metadata.ip` (la bitacora la enmascara para quien no es super administrador), con el mismo criterio que el canje virtual. Nunca se registra el SDP, audio, transcripciones ni tokens, ni en la auditoria ni en los logs. El motivo REAL de un rechazo de casa (`house_unknown`, `house_without_residents`, `house_call_cap`) solo queda ahi. La retencion anonimiza `visitorId` junto con los datos del visitante.

## Riesgos aceptados

1. **El QR impreso no prueba presencia.** Quien tenga el enlace puede canjear su codigo desde cualquier lugar (una foto del afiche basta). Mitigacion: el codigo de visita es de un solo ingreso (solo `PENDING`), tiene ventana de validez, el anfitrion recibe el aviso con el canal, y el afiche se puede rotar (`/rotate`) o apagar (`/disable`) al instante.
   - **Tambien vale para las llamadas:** alguien con el enlace puede llamar a una casa desde cualquier lugar, hacer sonar al residente y, si este aprueba, abrir el acceso sin estar ahi. Mitigaciones: topes por IP (3 llamadas creadas y 10 intentos rechazados cada 10 min), por condominio (2 simultaneas, 60 al dia) y por casa (3 cada 30 min); el residente es quien decide y ve que la llamada es del acceso virtual ("Llamada desde el QR del acceso... no confirma que la persona este en la entrada"); el agente no tiene ninguna tool de apertura en este canal; todo queda auditado con IP y `visitorId`; y rotar el afiche corta las sesiones, los sockets y las llamadas al instante.
2. **Limitadores en memoria = una sola instancia del backend.** Con varias instancias cada una cuenta por su lado (los topes efectivos suben a N x) y un reinicio los borra; la invalidacion de la cache del guard solo corta al instante en la instancia que atendio el cambio (las demas, a los 10 s). Si se escala, mover estos estados al almacen compartido del throttler.
3. Detras de CGNAT o una red movil compartida varios visitantes pueden compartir IP: los limites por IP (10/min, y 3 llamadas creadas o 10 intentos rechazados cada 10 min) y la pausa del teclado (por `hubId + IP`) pueden afectar a visitantes legitimos en el mismo momento. Es el costo de no usar un identificador del dispositivo, que el visitante controla.
   - "Una llamada por celular" se apoya en el `visitorId`, que el visitante puede renovar abriendo otra sesion: por eso los topes que importan son por IP, por condominio y por casa.
4. `publicAccessToken` en claro en la BD: quien lea la tabla `hubs` puede armar el afiche. Es un identificador publico (impreso en la pared); lo que protege al condominio es el codigo de visita, no este token.
5. Rotar `BETTER_AUTH_SECRET` invalida las sesiones de visitante vigentes (hasta 20 min): el visitante simplemente abre otra con el QR.
6. Costo: cada llamada factura en OpenAI mientras esta viva. Peor caso por condominio: 60 llamadas al dia de hasta `OPENAI_LIVE_MAX_CALL_SECONDS` cada una, 2 a la vez. Mantener el limite de gasto del proveedor (ver `kiosco-voz-gpt-live.md` §13).
7. El registro de llamadas, los sockets `/visitor` y las alertas viven en memoria de UNA instancia del backend (mismo limite que la voz del kiosco fijo). Los topes diario y por casa si estan en la base.

## Permiso `digital-concierge.virtual-access`

Las cuatro rutas de gestion exigen SOLO este permiso (constante `VIRTUAL_ACCESS_PERMISSION`). Lo tienen el rol de sistema **Administrador** y el **Super Administrador** (recibe todos los permisos por definicion, aunque sin condominio las rutas responden 403). El **Conserje** NO lo tiene aunque conserve `digital-concierge.manage`; tampoco Residente, Seguridad ni Desarrollador.

Como llega a una base existente: sin migracion. `DataInitializationService.onModuleInit` corre en cada arranque: (1) inserta en `permission` los permisos de `DEFAULT_PERMISSIONS` que falten y (2) `syncSystemRoles` deja cada rol de sistema con EXACTAMENTE los permisos de `DEFAULT_ROLES` (agrega y quita). Los roles son globales (no hay roles por condominio), asi que tras desplegar y reiniciar, el Administrador de todos los condominios existentes lo recibe sin pasos manuales. Los roles personalizados (no de sistema) no se tocan: si alguno debe tenerlo, se asigna a mano desde la pantalla de roles. Los usuarios ya con sesion lo ven al recargar su sesion/permisos.

`condominiumName` es el nombre publico del condominio (el mismo `condominium.name` de `POST /concierge/visitor/sessions`, leido de la tabla `organization` con `findCondominiumName`); sirve para rotular el afiche sin abrir una sesion publica. Siempre es `string` (`''` si la organizacion no tuviera nombre) y viene tambien con el acceso deshabilitado.
