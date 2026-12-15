# Correos de Vigilia

Un solo camino de envio: `backend/src/mail/`.

- `mail-sender.ts`: unico lugar que arma el transporte SMTP (`SMTP_*`, `MAIL_FROM`) y envia. Lo comparten `MailService` (Nest) y los hooks de better-auth (sin DI).
- `templates/`: funciones puras `datos -> { subject, html, text }` sobre una sola plantilla (`layout.ts`). `format.ts` sanea los textos de otras personas.
- `mail.service.ts`: `MailService`. Los avisos nunca lanzan ni rechazan la promesa; llamarlos DESPUES del commit, con `void`, nunca dentro de una transaccion.
- Previsualizar sin enviar: `npm run mail:preview -- <carpeta> [urlDelFrontend]` (escribe `.html` y `.txt`).
- El logo sale de `{FRONTEND_URL}/email/logo.png` y `logo-dark.png` (`frontend/public/email/`).
- `@nestjs-modules/mailer` ya no existe en el proyecto: nada lo importaba.

## Transporte SMTP

### TLS obligatorio (`SMTP_REQUIRE_TLS`)

Por defecto la conexion DEBE cifrarse:

- Puerto 465: TLS implicito (`secure: true`).
- Cualquier otro puerto (587, 2587, ...): `secure: false` + `requireTLS: true`. Nodemailer abre la conexion, exige que el servidor anuncie `STARTTLS` y sube a TLS antes de autenticar o enviar. Si el servidor NO lo anuncia, el envio falla (ni la clave ni el mensaje viajan en claro).
- `SMTP_REQUIRE_TLS=false` (unico valor que lo desactiva; cualquier otro, o vacio, exige TLS) es la salida explicita para:
  - desarrollo y pruebas con un sumidero SMTP local sin TLS (el harness e2e, `backend/test/e2e/harness/e2e-env.ts`, ya lo fija en `false`);
  - un proveedor que no ofrece STARTTLS (no recomendado: la clave SMTP y el contenido de los correos viajarian en claro).
- Es una variable OPCIONAL (por defecto `true`), declarada en `backend/src/config/env.validation.ts`, `backend/.env.example`, `deploy/.env.example` y `deploy/docker-compose.prod.yml` (`${SMTP_REQUIRE_TLS:-true}`).

**Riesgo en produccion.** Hoy el proveedor recibe en un puerto no estandar (2587). Un servidor SMTP en 2587 casi siempre ofrece STARTTLS (es el puerto de envio de varios proveedores, equivalente a 587), asi que `requireTLS` no deberia romper nada. Pero si ese proveedor NO anuncia STARTTLS en ese puerto (o espera TLS implicito, como el 465), TODOS los correos pasan a fallar con codigo `TLS` (o `CONNECTION`): no llegan activaciones, restablecimientos ni avisos, y el unico sintoma visible es el log `Correo "<tipo>" no enviado [TLS]` y `activationEmailSent: false` en las aprobaciones. Antes de desplegar: enviar una activacion de prueba o, como remedio inmediato, poner `SMTP_REQUIRE_TLS=false` en el entorno de despliegue (y pedirle al proveedor STARTTLS o el puerto 465).

### Pool de conexiones

El transporte usa `pool: true` con 3 conexiones simultaneas como maximo y hasta 100 mensajes por conexion. Una rafaga (la retencion anonimizando muchas cuentas, un reenvio masivo) se encola sobre esas conexiones en vez de abrir una por correo. En el barrido de retencion los avisos "datos eliminados" ademas salen en secuencia (`DisabledUserAnonymizer.anonymize(id, { awaitNotice: true })`); en las operaciones interactivas (suprimir una cuenta desde la administracion) el aviso va en segundo plano y no demora la respuesta.

### Errores y log

`sendMailOrThrow` NO relanza el error de nodemailer (trae `response`, `rejected`, `command`, es decir direcciones, y el logger de better-auth lo imprime al capturar el error de un hook). Relanza un `MailSendError` generico: `Correo "<tipo>" no enviado (<CODIGO>)`, sin `cause`. Codigos: `NOT_CONFIGURED`, `INVALID_ACTION`, `CONNECTION`, `TIMEOUT`, `TLS`, `AUTH`, `REJECTED`, `PROTOCOL`, `UNKNOWN`. El log propio guarda el tipo, el codigo, el motivo y la pila, pasados por el filtro de datos personales (`scrubPiiInText`). Nunca se registra el destinatario ni el contenido.

Si el enlace de la accion de un correo no es una URL http(s) valida, `renderEmail` lanza `InvalidEmailActionError`: el correo NO sale (ni siquiera sin boton) y se registra como fallo de envio con codigo `INVALID_ACTION`.

## Quien espera al SMTP

| Camino | Espera al SMTP | Por que |
| --- | --- | --- |
| Activacion desde Usuarios, Solicitudes o reenvios (`runWithActivationEmail`) | Si | Necesita saber si el correo salio para responder `activationEmailSent`. Un fallo lo avisa `markActivationEmailFailed()`. |
| "Olvide mi contrasena" (`POST /auth/forgot-password`, publico) | No | El hook `sendResetPassword` devuelve de inmediato y envia en segundo plano; el tiempo de respuesta no distingue una cuenta con correo de una sin el. Aplica tambien a una cuenta pendiente (que recibe su enlace de activacion). |
| `POST /auth/request-code` (publico) | No | El hook `sendVerificationEmail` envia en segundo plano. Ademas `AuthService.requestConfirmationCode` espera un piso de 500 ms para "no existe" / "ya confirmada" (el mismo que aplica better-auth a la cuenta pendiente), porque antes esas respuestas eran ~500 ms mas rapidas. |
| Cambio del correo propio (`POST /auth/email-change`): enlace a la direccion nueva y aviso a la actual | No | Salen en segundo plano; la respuesta es identica exista o no otra cuenta con la direccion (ver abajo) y su tiempo no depende del SMTP. La persona puede pedir otro. |
| Avisos (`MailService`) | No | Siempre con `void`, despues del commit. |

`advanced.backgroundTasks` de better-auth NO se uso: es global y habria dejado de esperar tambien a la activacion. La espera selectiva se resuelve en los hooks (`auth/reset-password-hook.ts`, `auth/verification-email-hook.ts`) segun `isActivationEmailRun()`.

## Cambio de correo de una cuenta

Contrato exacto (rutas, cuerpos, respuestas, errores): `contracts/account-email-change.json`.

Hay DOS caminos y no se mezclan:

- **La propia persona** (`POST /auth/email-change`, desde Mi perfil): con contrasena y confirmacion de la direccion nueva. Es el UNICO camino para cambiar el correo propio.
- **La plataforma** sobre OTRA cuenta (`PATCH /users/:id`, solo super-admin): sin cambios (ver "Cambio hecho por la plataforma").

### Cambio del correo propio

Problema que resuelve: antes `POST /auth/profile` cambiaba el correo al instante, sin contrasena ni confirmacion; con una sesion robada o un equipo desatendido alguien se lo cambiaba a su propia direccion, usaba "olvide mi contrasena" y se quedaba con la cuenta (ademas revelaba con un 409 si una direccion ya tenia cuenta).

Flujo:

1. **Pedir** (`POST /auth/email-change`, sesion): exige la contrasena actual. El correo de la cuenta NO cambia. Se guarda un cambio PENDIENTE (`pending_email_changes`: direccion nueva + SHA-256 del token + vencimiento a 1 hora; uno por cuenta, pedir otro reemplaza al anterior) y salen dos correos en segundo plano:
   - a la direccion NUEVA: "Confirma este correo para tu cuenta de Vigilia" (neutro, sin nombre) con el enlace `{FRONTEND_URL}/auth/confirm-email-change?token=...` y la aclaracion "Confirmar asocia esta direccion a una cuenta de Vigilia. Si no pediste este cambio, no confirmes: no pasara nada.". La pagina NO confirma al cargar: pide un clic explicito (un escaner de enlaces o una vista previa no deben cambiar nada);
   - a la direccion ACTUAL (solo si estaba confirmada o la cuenta activada): "Se pidio cambiar el correo de tu cuenta" con la nueva enmascarada, "Si fuiste tu, abre el enlace que enviamos a la direccion nueva para terminar el cambio." y "Si no fuiste tu, cambia tu contrasena ahora" (el login sigue siendo por la direccion actual, asi que el enlace de restablecer SI sirve).
2. **Mientras hay un pendiente** la cuenta usa la direccion ANTERIOR para todo (login, "olvide mi contrasena", avisos). `GET /auth/user` suma `pendingEmail` (enmascarado) y `pendingEmailExpiresAt`; `GET /auth/email-change` los devuelve solos; `DELETE /auth/email-change` cancela (idempotente: sin nada que cancelar responde 200 con `cancelled: false` y "No habia un cambio de correo pendiente."). Un pendiente vencido no hace nada ni se muestra.
3. **Confirmar** (`POST /auth/email-change/confirm`, PUBLICO, por token de un solo uso): en una transaccion cambia el correo, lo deja confirmado (`emailVerified = true`), borra el pendiente y los enlaces de restablecimiento pendientes. Orden de bloqueos: primero la cuenta (`user`), despues el pendiente (el mismo de la anonimizacion, para no interbloquearse); el token se resuelve a su cuenta sin bloquear y el pendiente se revalida bajo el candado, asi dos confirmaciones simultaneas siguen consumiendolo una sola vez. Si la respuesta 200 se pierde y la persona reintenta con el mismo token recibe el 400 generico (el token es de un solo uso y NO se guarda gastado, para no debilitarlo): el frontend agrega "Si ya confirmaste, inicia sesion con la direccion nueva.". Despues cierra las sesiones y avisa a la direccion ANTERIOR ("El correo de tu cuenta cambio", con la nueva enmascarada).

**Sesiones al confirmar.** Se cierran TODAS las de la cuenta salvo la de la propia request cuando trae una sesion valida de la MISMA cuenta (la persona abrio el enlace en su navegador ya autenticado: no se le pide volver a entrar). El enlace es publico, asi que quien lo abre sin sesion (otro equipo, el celular) cierra todas, incluida una robada. La sesion conservada no queda con datos viejos: better-auth lee el usuario de la base en cada request (no hay cache de cookie). Se cierran por la API de better-auth (corre los hooks y corta los sockets al instante) y, si falla, borrando las filas de `session`. Si ninguna via funciona el correo YA cambio: la respuesta trae `otherSessionsRevoked: false` y un texto que manda cambiar la contrasena (no se esconde detras de un 500).

**Sin enumeracion.** Pedir responde LO MISMO (claves, mensaje y vencimiento) exista o no otra cuenta con la direccion, incluidas las deshabilitadas o anonimizadas (la restriccion unica de `user.email` las cuenta). Si existe, el pendiente se guarda igual con un token que nadie recibe y NO sale ningun enlace; al confirmar, y tambien si la direccion paso a ser de otra cuenta entre el pedido y el enlace, falla con un 400 generico (el mismo para token inexistente, usado, vencido, reemplazado, cancelado o cuenta dada de baja). Nunca hay 409. Los correos no bloquean la respuesta.

**Contrasena y limites.**
- Contrasena incorrecta: 400 "La contrasena no es correcta.". Una cuenta sin contrasena propia (pendiente de activar) no puede pedir el cambio.
- **Contador de contrasenas incorrectas por CUENTA, en la base** (tabla `account_attempts`, `kind = 'wrong-password'`; `AccountAttemptsService`): lo comparten `POST /auth/email-change`, `POST /auth/update-password` y `POST /auth/check-password` (antes cada ruta tenia su contador en memoria: ~15 intentos por 15 minutos con una sesion robada, reiniciados en cada despliegue y multiplicados por instancia). 5 contrasenas incorrectas en 15 minutos (ventana deslizante) bloquean las TRES rutas con 429 (`WRONG_PASSWORD_LOCKED_MESSAGE`, mas `retryAfterSeconds`) sin verificar la contrasena. El intento se RESERVA antes de verificar (insercion bajo `pg_advisory_xact_lock` por cuenta y clase: cierra la carrera de N solicitudes simultaneas) y se DEVUELVE si la contrasena era correcta o el fallo fue nuestro (500/401); asi un acierto no gasta cupo ni borra fallos previos. Las filas de mas de un dia se limpian al reservar. Cada ruta conserva ademas su limite propio (`auth-password`, 5 por 15 minutos por usuario).
- Ademas, 3 pedidos con la contrasena correcta por hora por cuenta (429 al 4.o), en la misma tabla (`kind = 'email-change-request'`): sobrevive a reinicios y vale para todas las instancias. Si guardar el pendiente falla, el cupo se devuelve.
- La direccion nueva solo admite caracteres ASCII (el DTO rechaza con 400 `josé@...`, `ñ`, dominios con tildes): el servidor guarda con `toLowerCase()` de JS y compara con `lower()` de Postgres; con letras no ASCII los dos pueden discrepar y la comprobacion de "ya es de otra cuenta" dejaria de coincidir con la restriccion unica.
- Confirmar: 10 por 15 minutos por IP (`auth-email-change-confirm`). Ver y cancelar: 60 por minuto por usuario (`auth-email-change-pending`). Los correos tienen ademas el tope de 5 por hora por cuenta de `EmailChangeNoticeLimiter` (este si en memoria: solo frena avisos, no el cambio).

**Identidad en las rutas.** Todo `:id` UUID de ruta pasa por `ParseUuidLowercasePipe` (envuelve `ParseUUIDPipe` y devuelve minusculas): Postgres resuelve un UUID en mayusculas, y una guarda `id === actor.userId` ("es mi propia cuenta") contra el parametro crudo se esquivaba escribiendo el propio UUID en mayusculas. Ademas las guardas de `UsersService` y `RoleAssignmentPolicy` comparan con `isSameId` (sin distinguir mayusculas) y, en `updateForActor`, contra la fila leida (`target.id`).

**Exportacion de datos.** `GET /auth/me/data-export` (`formatVersion` 7) incluye `pendingEmailChange` (direccion nueva completa, `requestedAt`, `expiresAt`; solo si esta vigente; nunca el token ni su hash).

**Que cancela o borra el pendiente:** confirmar, cancelar, pedir otro, cambiar o restablecer la contrasena (el aviso aconseja justamente eso), que la plataforma cambie el correo de esa cuenta, deshabilitarla o anonimizarla, y el barrido de retencion (`pendingEmailChanges`, tecnico, borra los vencidos: guardan una direccion personal).

**Por que no se uso `user.changeEmail` de better-auth (1.6.23, `dist/api/routes/update-user.mjs`):** no pide la contrasena (solo una sesion "fresca"), el pendiente es un JWT sin estado (no se puede ver, cancelar ni reemplazar, ni es de un solo uso), no cierra sesiones ni invalida los enlaces de restablecimiento, y exponerlo exige abrir `/change-email` y `/verify-email` con `requestType` en la lista blanca HTTP de better-auth, que se mantiene cerrada. Por eso el pendiente es una tabla propia (migracion `PendingEmailChange`) con el token guardado solo como hash.

**`POST /auth/profile` y `PATCH /users/:id` sobre la propia cuenta** ya no cambian el correo: un `email` distinto del actual responde 400 ("Para cambiar tu correo usa \"Cambiar correo\" en Mi perfil...") y no se guarda nada; el mismo correo (otra capitalizacion incluida) no hace nada, para que el formulario del perfil pueda seguir reenviandolo. Aplica tambien al super-admin sobre si mismo.

**Auditoria** (modulo AUTH, entidad User, grupo `sessions` de la bitacora): `EMAIL_CHANGE_REQUEST`, `EMAIL_CHANGE_CONFIRM` y `EMAIL_CHANGE_CANCEL`. Guardan solo la direccion nueva enmascarada y el vencimiento; nunca la direccion completa, la contrasena ni el token. Pedir con contrasena incorrecta tambien queda (FAILED). Confirmar es una ruta publica: el autor sale de la cuenta que identifico el token (`request.auditActorId`, fijado DESPUES de validarlo); un token invalido se audita sin autor.

### Cambio hecho por la plataforma (otra cuenta)

`PATCH /users/:id` de otra persona (solo super-admin) termina en `UsersService.notifyEmailChanged`, que nunca lanza. NO cambio con el trabajo anterior.

| Destinatario | Cuando | Contenido |
| --- | --- | --- |
| Correo ANTERIOR | Solo si estaba confirmado o la cuenta ya estaba activada antes del cambio (`emailVerified` o `activatedAt`). | "El correo de tu cuenta cambio", con la direccion nueva enmascarada en usuario Y dominio (`m•••@g•••.com`). |
| Correo NUEVO, cuenta en uso | Siempre. | "La administracion actualizo el correo de tu cuenta. Confirma esta direccion para seguir recibiendo los avisos." Sin "activa tu cuenta" ni bienvenida. |
| Correo NUEVO, cuenta PENDIENTE (nunca activada) | Siempre. | El cambio borra su enlace de activacion, asi que se reenvia la ACTIVACION a la direccion nueva. |

- El correo queda SIN confirmar (`emailVerified = false`: el correo es la identidad de login, cyber B2), se cierran todas las sesiones de esa cuenta y se borra su cambio de correo propio pendiente.
- Tope: cada cuenta dispara como maximo 5 correos de cada tipo por hora (`EmailChangeNoticeLimiter`, en memoria). `PATCH /users/:id` tiene `@RateLimit('users-update')` (60 por hora por usuario).
- La bienvenida ("Te damos la bienvenida a Vigilia") solo sale en la PRIMERA confirmacion de una cuenta nueva (sin `activatedAt` ni contrasena). Confirmar el cambio de correo propio no la dispara (`createAfterEmailVerification` revisa que la cuenta ya estuviera activada; el flujo propio ni pasa por better-auth).
- Si alguien pide el enlace en `/auth/request-code` para una cuenta ya activada pero sin confirmar (tras un cambio de la plataforma), recibe la confirmacion neutra (no se sabe quien cambio el correo).
- Que sirve si la persona no fue tras un cambio de la plataforma: el inicio de sesion es por correo, asi que "olvide mi contrasena" con la direccion anterior ya NO encuentra la cuenta. Sirve contactar a la administracion (que escala a la plataforma) y cambiar la contrasena desde Mi perfil si la sesion sigue abierta.

## Textos de otras personas y destinatarios no confirmados

- Nombres (saludo `Hola <nombre>,` de todos los correos, titular en la activacion, condominio): `templates/format.ts`.
  - `personNameForMail`: solo letras de cualquier alfabeto (con sus marcas), espacios y `' - .`; sin caracteres de control (`Cc`) ni de formato (`Cf`: bidi, ancho cero); espacios colapsados; hasta 60 caracteres; `null` si queda vacio o trae 5 o mas digitos seguidos (en el saludo no hay saludo; en la activacion sale "Una persona de tu hogar").
  - `placeNameForMail` (condominio): igual, pero admite digitos y `& , ( )`.
  - `neutralizeLinks`: neutraliza solo lo que parece URL con esquema (`http[:]//x[.]cl`), dominio con extension (`evil[.]com`, `www[.]sitio[.]cl`) o correo (`a[at]b[.]cl`). "Parque S.A." y "Dr. Perez" salen intactos.
- "Tu solicitud para unirte a un hogar no fue aprobada": texto fijo; no lleva el nombre de la persona invitada, ni el de quien invito, ni datos del hogar, ni motivo, ni dice si la direccion tiene cuenta.
- "Tu cuenta fue deshabilitada" / "habilitada de nuevo": no se envian a cuentas que nunca se activaron (sin `activatedAt`, sin correo confirmado y sin contrasena).
- "Si no fuiste tu" va en el CUERPO (despues de la accion), no en el pie gris, en todos los correos de seguridad.

## Veracidad de los textos de rostro y de datos eliminados

- "Tus datos fueron eliminados": lista lo que realmente se borra (nombre, correo, telefono, RUT, acceso, vehiculos y registro de rostro). La foto de perfil se declara eliminada solo si ya se borro; si el borrado en el almacenamiento fallo (`picturePending`, la retencion lo reintenta) dice "Tu foto de perfil se elimina en las proximas horas." No dice que se elimino "todo": **la auditoria conserva el correo, el RUT y el telefono ENMASCARADOS** (`userAuditSnapshot`, `oldValue`/`newValue`) y el id de la cuenta durante 365 dias, ademas de las visitas por 90 dias. El texto dice que esos registros se conservan "por un plazo limitado, con tus datos personales ocultos o parcialmente ocultos". Un correo enmascarado (`m***@dominio.cl`) deja el dominio entero y, junto con el RUT enmascarado, es casi-identificador: queda como hallazgo aparte.
- Solo avisa la llamada que hace la transicion a "anonimizada" (`UsersService.anonymizeDisabledUser` lo decide bajo el lock de la fila y devuelve `anonymized` / `already-anonymized`): la retencion y una supresion manual simultaneas no mandan dos correos.
- Registro de rostro: el texto de autorizacion coincide con el consentimiento del servidor (`biometrics/biometric-consent-version.ts`): el rostro se compara con las personas que cruzan el acceso peatonal, el resultado solo lo ve la administracion y no abre puertas ni decide nada por si solo. Motivos de eliminacion: la persona ("Eliminaste tu registro de rostro de Vigilia."), la administracion ("La administracion de tu condominio elimino tu registro de rostro.") y la retencion ("... porque paso el plazo maximo sin actividad registrada.").

## Interfaz para el registro de rostro (modulo biometrics)

Importar `MailModule` en el modulo que llame e inyectar `MailService`.

```ts
faceConsentGranted(userId: string): Promise<void>
faceConsentRevoked(userId: string, by: 'self' | 'administration' | 'expired'): Promise<void>
```

- Resuelven el destinatario por `userId` (solo cuentas vigentes: no deshabilitadas ni anonimizadas; si no hay, no envian).
- No lanzan. Sin SMTP o con fallo solo registran el tipo de correo.
- Llamar tras confirmar la operacion: `void this.mail.faceConsentGranted(userId)`.
- `by`: `self` (la persona), `administration` (la administracion elimino el registro), `expired` (paso el plazo maximo sin actividad registrada).
- Si se revoca por baja de cuenta (`account_disabled`) o supresion, NO llamar: esos casos ya avisan con los correos de cuenta deshabilitada y datos eliminados.

## Enviar comentarios (correo al equipo)

Contrato exacto (rutas, cuerpo, errores, límites): `contracts/feedback.json`. Módulo `backend/src/feedback/`; plantilla `templates/feedback-email.ts`.

- **Qué es.** Cualquier usuario con sesión escribe al equipo de la plataforma desde la app y el comentario sale **por correo**. No se guarda en la base de datos ni en el log (el log dice solo `Comentario enviado (tipo: idea)` o `no enviado`, sin texto ni direcciones; el módulo de correo agrega su línea habitual con el tipo `feedback` y el código de fallo, con las direcciones enmascaradas).
- **Encendido.** Variable OPCIONAL `FEEDBACK_EMAIL_TO` (una dirección simple o vacía), declarada en `env.validation.ts`, `backend/.env.example`, `deploy/.env.example` y `deploy/docker-compose.prod.yml` (`${FEEDBACK_EMAIL_TO:-}`). Vacía o inválida = función apagada (un valor inválido, de cualquier largo, apaga la función sin impedir el arranque; el servidor lo avisa una vez en el log, sin imprimir el valor): `GET /feedback/availability` responde `enabled: false` (la app oculta la opción) y `POST /feedback` responde 503. Un valor inválido NO tumba el arranque. Necesita SMTP configurado (sin él, 502).
- **Correo.** Asunto fijo por tipo (`Comentario de Vigilia: Algo no funciona | Una idea | Otro`), nunca con texto de la persona. Cuerpo: tipo, texto escrito por la persona (rotulado como no verificado; escapado, saltos de línea preservados), quién envía (nombre, correo, roles, condominio y su id), fecha y hora de Chile y el contexto técnico si vino (pantalla, tamaño de ventana, navegador, versión).
- **`Reply-To`.** `OutgoingMail.replyTo` (opcional, en `mail.types.ts`): `mail-sender.ts` lo manda como encabezado solo si pasa `isPlainMailAddress` (dirección simple de hasta 254 caracteres, sin nombre, espacios, comas ni saltos de línea); si no, el correo sale sin `Reply-To` y el texto "Puedes responderle directamente" no aparece. Sigue habiendo UN solo transporte y el remitente (`From`) es siempre `MAIL_FROM`: no se suplanta a la persona. Como el correo de la cuenta es el que la persona usa para entrar, responder le llega a ella.
- **Saneo.** `freeTextForMail` (`templates/format.ts`): recorta, normaliza saltos de línea, quita caracteres de control y de formato (bidi, ancho cero) y limita las líneas en blanco. El DTO lo aplica ANTES de validar el largo (1 a 2000 caracteres) y la plantilla lo repite (idempotente). El mensaje, el nombre y los roles pasan por `neutralizeLinks` (el cliente de correo no los convierte en enlaces); el nombre además por `personNameForMail` (hasta 60 caracteres); el HTML va escapado y los saltos de línea salen como `<br>` (`EmailDetail.multiline` en `layout.ts`).
- **Límites.** 5 por hora por persona (`feedback-send`, `@RateLimit(policy, { message })`) y un tope total por hora para todo el sistema (`SlidingWindowCap` en `feedback-global-cap.ts`, ventana deslizante en memoria, aplicado en `FeedbackService` solo cuando de verdad se intenta enviar). Ambos responden 429 con el mismo mensaje en español. El contador del tope total vive en el proceso (el backend corre en una sola instancia). No hay tope por condominio.
- **Auditoría.** No se audita. `FEEDBACK_SENT` exigiría agregar un valor al enum de Postgres `audit_logs.action` (migración), fuera del alcance de este cambio.

## Tabla de correos

| Asunto | Cuando sale | A quien | Que NO contiene |
| --- | --- | --- | --- |
| Activa tu cuenta de Vigilia | Se crea una cuenta o se reenvia la activacion (Usuarios, Solicitudes, hogar); tambien "olvide mi contrasena" de una cuenta pendiente, o al cambiar la plataforma el correo de una cuenta pendiente. | La direccion de la cuenta pendiente. | Contrasenas; nombres sin sanear (titular y condominio pasan por `personNameForMail` / `placeNameForMail`, o "Una persona de tu hogar"). |
| Restablece tu contrasena | "Olvide mi contrasena" de una cuenta con contrasena. | La direccion de la cuenta. | Si la cuenta existe en otras respuestas (la respuesta HTTP es la misma). |
| Confirma tu cuenta de Vigilia | `POST /auth/request-code` de una cuenta nueva sin confirmar. | La direccion de la cuenta. | Nada si la cuenta no existe o ya esta confirmada (misma respuesta y misma duracion). |
| Confirma este correo para tu cuenta de Vigilia | La persona pide cambiar su propio correo (`POST /auth/email-change`, solo si la direccion no es de otra cuenta); o se pide `request-code` de una cuenta ya activada sin confirmar. | La direccion NUEVA. | Saludo, nombre ni ningun texto escrito por el usuario. |
| Se pidio cambiar el correo de tu cuenta | La persona pide cambiar su propio correo (`POST /auth/email-change`), solo si la direccion actual estaba confirmada o la cuenta activada. | La direccion ACTUAL. | La direccion nueva completa (usuario y dominio enmascarados); quien lo pidio. |
| Confirma el nuevo correo de tu cuenta de Vigilia | La plataforma cambia el correo de una cuenta en uso. | La direccion NUEVA. | "Activa" ni "bienvenida"; el nombre sale saneado. |
| Te damos la bienvenida a Vigilia | Primera confirmacion de una cuenta nueva. | La direccion de la cuenta. | Nunca sale al confirmar un cambio de correo de una cuenta en uso. |
| Tu contrasena cambio | Restablecer con enlace (cuenta que ya tenia contrasena) o cambiarla con sesion. | La direccion de la cuenta. | La contrasena; no sale al activar una cuenta nueva. |
| El correo de tu cuenta cambio | Se confirma el cambio de correo propio, o la plataforma cambia el correo de la cuenta; solo si el anterior estaba confirmado o la cuenta activada. | El correo ANTERIOR. | La direccion nueva completa (usuario y dominio enmascarados); enlace de restablecimiento. |
| Tu cuenta fue deshabilitada | Se deshabilita una cuenta que alguna vez se activo. | La direccion de la cuenta. | Motivo ni quien la deshabilito. |
| Tu cuenta fue habilitada de nuevo | Se habilita una cuenta que alguna vez se activo. | La direccion de la cuenta. | Motivo ni quien la habilito. |
| Tus datos fueron eliminados de Vigilia | Se anonimiza la cuenta (retencion o supresion), solo en la llamada que hace la transicion. | La direccion que tenia la cuenta ANTES de anonimizarla (solo en memoria). | Una afirmacion de que se borro "todo"; la foto como borrada si sigue pendiente. |
| Descargaste una copia de tus datos | La persona descarga `GET /auth/me/data-export`. | La direccion de la cuenta. | El contenido de la descarga. |
| Tu solicitud para unirte a un hogar no fue aprobada | La administracion rechaza una solicitud de invitacion al hogar. | La direccion escrita en la solicitud (puede no ser de quien se cree). | Nombre del invitado, de quien invito o del hogar; motivo; si la direccion tiene cuenta. |
| Autorizaste el registro de tu rostro | La persona da el consentimiento biometrico. | La direccion de la cuenta. | Resultados de reconocimiento; promesas de apertura de puertas. |
| Tu registro de rostro fue eliminado | Revocacion de la persona, eliminacion por la administracion o caducidad por inactividad. | La direccion de la cuenta. | "A pedido tuyo" en la eliminacion por la administracion. |
| Comentario de Vigilia: Algo no funciona / Una idea / Otro | Una persona con sesión envía un comentario (`POST /feedback`). | El equipo de la plataforma (`FEEDBACK_EMAIL_TO`), con `Reply-To` = la persona. | Texto de la persona en el asunto (el asunto es fijo por tipo); HTML sin escapar. |
| Tu visita fue autorizada / Tu visita a <condominio> fue autorizada | Con `VISITOR_QR_SMS_ENABLED=true` (apagado por defecto). | El contacto del visitante. | Datos del residente; el nombre del condominio sale saneado. |
