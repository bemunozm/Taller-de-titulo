# Kiosco virtual (QR impreso en el acceso)

Un QR IMPRESO pegado en el acceso abre la pagina del conserje (`/digital-concierge`) en el celular PERSONAL de cada visitante. Ese celular no tiene (ni debe tener) el secreto de un hub: se identifica con un token publico del condominio y una sesion corta por celular.

Alcance de esta fase: SOLO el canje del codigo de visita. Las llamadas de voz se suman despues (dependen de otra rama); el diseno ya deja la llave (`visitorId`, ver "Preparado para voz").

Codigo: `backend/src/digital-concierge/virtual-access/`.

## Modelo de identidad

- **Identidad publica = un `Hub` de tipo `virtual-kiosk`**, uno por condominio (`hubId = vk-<organizationId>`), con `organizationId` obligatorio y `publicAccessToken`: 128 bits (`randomBytes(16)`, 22 caracteres base64url), en claro con indice unico `IDX_hubs_public_access_token`. Va en claro a proposito: es un identificador publico que esta impreso en una pared, y asi el administrador puede volver a ver el afiche.
- **Un `virtual-kiosk` no es un dispositivo.** No tiene `secretHash` utilizable y, aunque lo tuviera:
  - `verifyHubCredentials` (HTTP `X-Hub-Secret` y handshake del socket `/hub`) responde `not_a_device`;
  - `HubGateway.handleConnection` desconecta cualquier identidad `virtual-kiosk` (defensa en profundidad);
  - `sendDoorOpen` solo entrega a `physical-hub`: el kiosco virtual jamas recibe `hub:door_open` ni cuenta como hub fisico;
  - `HubsService` rechaza crearlo, editarlo, convertir otro hub en virtual o rotar su "secret" por la ruta de plataforma (`/hubs`); `PublicHub` nunca incluye el token;
  - el canal del agente es `unknown` (sin tools).
- **Sesion de visitante** (`POST /concierge/visitor/sessions`): token firmado propio, sin estado: `vt1.<claims base64url>.<HMAC-SHA256>`.
  - Claims: `{ v, hubId, organizationId, visitorId (aleatorio, 128 bits), tokenFingerprint, exp }`. Vigencia 20 minutos, sin renovacion (para seguir, se abre otra sesion con el mismo QR).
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

Una sesion de visitante solo entra a rutas marcadas con `@AllowVisitorSessions()` (solo por metodo, nunca por clase). Hoy: `POST /concierge/qr/redeem`. En cualquier otra ruta que pase por `ConciergeAuthGuard` responde 403. `visitor-routes.deny-by-default.spec.ts` recorre los controladores con el guard real, falla si otra ruta queda marcada y falla si aparece un controlador nuevo con `ConciergeAuthGuard`. Las rutas que usan `HubAuthGuard` o `AuthGuard` directamente (`/concierge/device`, `respond`, `pending-actions`...) ignoran el header.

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
| Sesion | 20 min | `visitor-session-tokens.ts` |
| Cache del estado del hub | 10 s, 1.000 entradas | `virtual-hub-state-cache.ts` |

Los mapas en memoria tienen tope de claves (10.000 IPs, 1.000 condominios) y expiracion/purga periodica. Son constantes en codigo (no hay variables de entorno nuevas: una obligatoria faltante ya tumbo produccion).

El codigo corto tiene 31^8 combinaciones, asi que adivinarlo no es viable con estos limites; por eso se alerta sin bloquear a todos (un bloqueo global seria una palanca de denegacion de servicio contra los visitantes legitimos).

### IP del cliente

Todos los limitadores usan `req.ip`, que Express resuelve con `TRUST_PROXY` (main.ts); la clave de conteo es `clientIpKey` (IPv4 tal cual, IPv4 mapeada en IPv6 = IPv4, IPv6 por /64), la misma de `HubAuthFailureLimiter`. En produccion (`deploy/docker-compose.prod.yml`) `TRUST_PROXY=1`: un solo proxy (Traefik), asi que la IP es la ultima entrada de `X-Forwarded-For` que agrega Traefik y un cliente no puede elegir la suya. Es confiable mientras el trafico entre SOLO por Traefik: el backend tambien publica el puerto 3000 (para los modulos ESP32 por Tailscale) y ese camino no pasa por el proxy (el firewall del VPS lo bloquea desde internet; si se abriera, un visitante podria elegir su IP por `X-Forwarded-For`).

## Preparado para voz (no implementado)

`request.visitor.visitorId` (aleatorio por sesion) sera la llave de "una llamada activa por celular" en la fase siguiente. Las rutas de llamada se marcaran con `@AllowVisitorSessions()`; el canal del agente del `virtual-kiosk` hoy es `unknown` (sin tools) y habra que definir el suyo.

## Riesgos aceptados

1. **El QR impreso no prueba presencia.** Quien tenga el enlace puede canjear su codigo desde cualquier lugar (una foto del afiche basta). Mitigacion: el codigo de visita es de un solo ingreso (solo `PENDING`), tiene ventana de validez, el anfitrion recibe el aviso con el canal, y el afiche se puede rotar (`/rotate`) o apagar (`/disable`) al instante.
2. **Limitadores en memoria = una sola instancia del backend.** Con varias instancias cada una cuenta por su lado (los topes efectivos suben a N x) y un reinicio los borra; la invalidacion de la cache del guard solo corta al instante en la instancia que atendio el cambio (las demas, a los 10 s). Si se escala, mover estos estados al almacen compartido del throttler.
3. Detras de CGNAT o una red movil compartida varios visitantes pueden compartir IP: los limites por IP (10/min) y la pausa del teclado (por `hubId + IP`) pueden afectar a visitantes legitimos en el mismo momento. Es el costo de no usar un identificador del dispositivo, que el visitante controla.
4. `publicAccessToken` en claro en la BD: quien lea la tabla `hubs` puede armar el afiche. Es un identificador publico (impreso en la pared); lo que protege al condominio es el codigo de visita, no este token.
5. Rotar `BETTER_AUTH_SECRET` invalida las sesiones de visitante vigentes (hasta 20 min): el visitante simplemente abre otra con el QR.

## Permiso `digital-concierge.virtual-access`

Las cuatro rutas de gestion exigen SOLO este permiso (constante `VIRTUAL_ACCESS_PERMISSION`). Lo tienen el rol de sistema **Administrador** y el **Super Administrador** (recibe todos los permisos por definicion, aunque sin condominio las rutas responden 403). El **Conserje** NO lo tiene aunque conserve `digital-concierge.manage`; tampoco Residente, Seguridad ni Desarrollador.

Como llega a una base existente: sin migracion. `DataInitializationService.onModuleInit` corre en cada arranque: (1) inserta en `permission` los permisos de `DEFAULT_PERMISSIONS` que falten y (2) `syncSystemRoles` deja cada rol de sistema con EXACTAMENTE los permisos de `DEFAULT_ROLES` (agrega y quita). Los roles son globales (no hay roles por condominio), asi que tras desplegar y reiniciar, el Administrador de todos los condominios existentes lo recibe sin pasos manuales. Los roles personalizados (no de sistema) no se tocan: si alguno debe tenerlo, se asigna a mano desde la pantalla de roles. Los usuarios ya con sesion lo ven al recargar su sesion/permisos.

`condominiumName` es el nombre publico del condominio (el mismo `condominium.name` de `POST /concierge/visitor/sessions`, leido de la tabla `organization` con `findCondominiumName`); sirve para rotular el afiche sin abrir una sesion publica. Siempre es `string` (`''` si la organizacion no tuviera nombre) y viene tambien con el acceso deshabilitado.
