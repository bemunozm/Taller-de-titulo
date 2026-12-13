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
| Confirmacion de correo tras un cambio de correo | No | Nada depende del resultado; la persona puede pedirlo otra vez. |
| Avisos (`MailService`) | No | Siempre con `void`, despues del commit. |

`advanced.backgroundTasks` de better-auth NO se uso: es global y habria dejado de esperar tambien a la activacion. La espera selectiva se resuelve en los hooks (`auth/reset-password-hook.ts`, `auth/verification-email-hook.ts`) segun `isActivationEmailRun()`.

## Cambio de correo de una cuenta

Quien cambia: la propia persona (`POST /auth/profile`, o `PATCH /users/:id` sobre su propio id) o la plataforma (`PATCH /users/:id` de otra persona; solo el super-admin). Ambos caminos terminan en `UsersService.notifyEmailChanged`, que nunca lanza.

| Destinatario | Cuando | Contenido |
| --- | --- | --- |
| Correo ANTERIOR | Solo si estaba confirmado o la cuenta ya estaba activada antes del cambio (`emailVerified` o `activatedAt`). | "El correo de tu cuenta cambio", con la direccion nueva enmascarada en usuario Y dominio (`m•••@g•••.com`). |
| Correo NUEVO, cambio propio | Siempre. | Confirmacion NEUTRA: asunto "Confirma este correo para tu cuenta de Vigilia", sin saludo, sin nombre ni texto escrito por el usuario, con el enlace de verificacion de better-auth. |
| Correo NUEVO, cambio de la plataforma, cuenta en uso | Siempre. | "La administracion actualizo el correo de tu cuenta. Confirma esta direccion para seguir recibiendo los avisos." Sin "activa tu cuenta" ni bienvenida. |
| Correo NUEVO, cambio de la plataforma, cuenta PENDIENTE (nunca activada) | Siempre. | El cambio borra su enlace de activacion, asi que se reenvia la ACTIVACION a la direccion nueva. |

- Tope: cada cuenta dispara como maximo 5 correos de cada tipo por hora (`EmailChangeNoticeLimiter`, en memoria; con varias instancias del backend el tope real es 5 por instancia). Ademas `POST /auth/profile` tiene `@RateLimit('auth-profile-update')` (20 por hora por usuario) y `PATCH /users/:id` tiene `@RateLimit('users-update')` (60 por hora por usuario). El decorador no puede condicionar por el contenido de la peticion, por eso el tope de las rutas es amplio y el especifico esta en el limitador de avisos.
- La bienvenida ("Te damos la bienvenida a Vigilia") solo sale en la PRIMERA confirmacion de una cuenta nueva (la cuenta no se habia activado nunca: sin `activatedAt` ni contrasena). Confirmar la direccion nueva de una cuenta en uso no la dispara (`createAfterEmailVerification`).
- Si alguien pide el enlace en `/auth/request-code` para una cuenta ya activada pero sin confirmar, recibe la confirmacion neutra (no se sabe quien cambio el correo).
- Que sirve si la persona no fue (el aviso no promete lo que no funciona): el inicio de sesion es por correo, asi que tras el cambio "olvide mi contrasena" con la direccion anterior ya NO encuentra la cuenta. Lo que si sirve es (1) contactar a la administracion, que escala a la plataforma (solo ella puede cambiar el correo de una cuenta ajena) y (2) cambiar la contrasena desde Mi perfil si la sesion sigue abierta (cierra las demas sesiones).

### `emailVerified` en el cambio de correo propio: NO se desmarca

Decision: el cambio propio deja `emailVerified` como estaba. Marcarlo en `false` sin esperar la confirmacion no bloquea el inicio de sesion (no hay `requireEmailVerification`), ni el restablecimiento de contrasena, ni los guards, ni las notificaciones; pero SI cambia otras cosas:

- `emailVerified` define el estado derivado de la cuenta (`userStatusOf`, `users-query.service`, `household.service`): una persona activa pasaria a verse como `pending` ("creada por un administrador, aun sin activar") en el listado de Usuarios, en el hogar y en el filtro `active`.
- La alerta de Inicio `accounts-not-activated` (usuarios con `emailVerified = false`) la contaria como cuenta sin activar.
- `assertResendable` permitiria "reenviar la activacion" a una cuenta que ya esta en uso (enviaria un restablecimiento).
- El endpoint de better-auth que envia el correo de verificacion no envia nada a una cuenta con `emailVerified = true`, asi que el enlace de la confirmacion neutra se firma directamente (`auth/email-verification-link.ts`, `createEmailVerificationToken` de better-auth, misma vigencia de 1 hora).

Consecuencia: en el cambio propio la confirmacion de la direccion nueva es informativa, no condiciona nada (la direccion nueva ya es la de la cuenta). Si se quiere que la direccion solo se aplique al confirmar, hay que decidirlo aparte (columna de correo pendiente o el flujo `changeEmail` de better-auth).

En el cambio hecho por la plataforma `emailVerified` si se desmarca (correccion P5, cyber B2: el correo es la identidad de login) y se cierran todas las sesiones; eso no cambia.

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

## Tabla de correos

| Asunto | Cuando sale | A quien | Que NO contiene |
| --- | --- | --- | --- |
| Activa tu cuenta de Vigilia | Se crea una cuenta o se reenvia la activacion (Usuarios, Solicitudes, hogar); tambien "olvide mi contrasena" de una cuenta pendiente, o al cambiar la plataforma el correo de una cuenta pendiente. | La direccion de la cuenta pendiente. | Contrasenas; nombres sin sanear (titular y condominio pasan por `personNameForMail` / `placeNameForMail`, o "Una persona de tu hogar"). |
| Restablece tu contrasena | "Olvide mi contrasena" de una cuenta con contrasena. | La direccion de la cuenta. | Si la cuenta existe en otras respuestas (la respuesta HTTP es la misma). |
| Confirma tu cuenta de Vigilia | `POST /auth/request-code` de una cuenta nueva sin confirmar. | La direccion de la cuenta. | Nada si la cuenta no existe o ya esta confirmada (misma respuesta y misma duracion). |
| Confirma este correo para tu cuenta de Vigilia | La persona cambia su propio correo; o se pide `request-code` de una cuenta ya activada sin confirmar. | La direccion NUEVA. | Saludo, nombre ni ningun texto escrito por el usuario. |
| Confirma el nuevo correo de tu cuenta de Vigilia | La plataforma cambia el correo de una cuenta en uso. | La direccion NUEVA. | "Activa" ni "bienvenida"; el nombre sale saneado. |
| Te damos la bienvenida a Vigilia | Primera confirmacion de una cuenta nueva. | La direccion de la cuenta. | Nunca sale al confirmar un cambio de correo de una cuenta en uso. |
| Tu contrasena cambio | Restablecer con enlace (cuenta que ya tenia contrasena) o cambiarla con sesion. | La direccion de la cuenta. | La contrasena; no sale al activar una cuenta nueva. |
| El correo de tu cuenta cambio | Cambio de correo, solo si el anterior estaba confirmado o la cuenta activada. | El correo ANTERIOR. | La direccion nueva completa (usuario y dominio enmascarados); enlace de restablecimiento. |
| Tu cuenta fue deshabilitada | Se deshabilita una cuenta que alguna vez se activo. | La direccion de la cuenta. | Motivo ni quien la deshabilito. |
| Tu cuenta fue habilitada de nuevo | Se habilita una cuenta que alguna vez se activo. | La direccion de la cuenta. | Motivo ni quien la habilito. |
| Tus datos fueron eliminados de Vigilia | Se anonimiza la cuenta (retencion o supresion), solo en la llamada que hace la transicion. | La direccion que tenia la cuenta ANTES de anonimizarla (solo en memoria). | Una afirmacion de que se borro "todo"; la foto como borrada si sigue pendiente. |
| Descargaste una copia de tus datos | La persona descarga `GET /auth/me/data-export`. | La direccion de la cuenta. | El contenido de la descarga. |
| Tu solicitud para unirte a un hogar no fue aprobada | La administracion rechaza una solicitud de invitacion al hogar. | La direccion escrita en la solicitud (puede no ser de quien se cree). | Nombre del invitado, de quien invito o del hogar; motivo; si la direccion tiene cuenta. |
| Autorizaste el registro de tu rostro | La persona da el consentimiento biometrico. | La direccion de la cuenta. | Resultados de reconocimiento; promesas de apertura de puertas. |
| Tu registro de rostro fue eliminado | Revocacion de la persona, eliminacion por la administracion o caducidad por inactividad. | La direccion de la cuenta. | "A pedido tuyo" en la eliminacion por la administracion. |
| Tu visita fue autorizada / Tu visita a <condominio> fue autorizada | Con `VISITOR_QR_SMS_ENABLED=true` (apagado por defecto). | El contacto del visitante. | Datos del residente; el nombre del condominio sale saneado. |
