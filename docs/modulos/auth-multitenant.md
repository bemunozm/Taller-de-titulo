# Fase 0 — Auth robusta + Multi-tenant (better-auth): diseño y plan de migración

> Estado: 🟡 en diseño (para revisar antes de implementar). Basado en research de julio 2026 + mapa del auth actual.

## 1. Objetivo
Reemplazar el auth JWT+RBAC hecho a mano por una base **robusta y multi-tenant** para el SaaS, aprovechando que hoy hay ~cero datos (migración barata). Que el agente-cerebro y todos los módulos nazcan **tenant-aware**.

## 2. Decisión de stack (fundamentada)
- **Librería:** `@thallesp/nestjs-better-auth` (community, **v2.7.0 · 4-jul-2026**, 569★, activa, peer dep `better-auth >= 1.5.0`). Provee `AuthGuard` global, `@AllowAnonymous()`, `@Roles()`, `@OrgRoles()`, `@UserHasPermission()`, `@MemberHasPermission()` — idiomático NestJS.
- **NO montar el handler vanilla a mano:** reimplementaríamos justo lo que la lib ya da.
- **Skills:** instalar `npx skills add better-auth/skills` — son **agent-skills** (guías de mejores prácticas para asistentes de IA como Claude Code), agnósticas de framework. Se usan **junto** con la lib, no en su lugar.
- **better-auth core:** fijar versión (última estable 1.6.x) y suscribirse a advisories (ver Riesgos).
- **Riesgo a vigilar:** bus-factor (un mantenedor principal en la lib community).

## 3. Arquitectura: qué maneja cada capa

```
┌─────────────────────────────────────────────────────────────┐
│ better-auth (identidad + sesión + organización)             │
│  - user / session / account / verification                  │
│  - email+password (hash bcrypt override), OAuth, 2FA        │
│  - organization plugin  →  tenant = CONDOMINIO              │
│  - roles GRUESOS (6): Super Admin, Admin, Conserje, ...      │
└───────────────┬─────────────────────────────────────────────┘
                │ request.user poblado con roles + permisos
                ▼
┌─────────────────────────────────────────────────────────────┐
│ RBAC FINO (app-side, SE MANTIENE INTACTO)                   │
│  - tabla Permission (79) + AuthorizationGuard               │
│  - @RequirePermissions / @RequireRoles  (114 usos, 17 files)│
│  - NO se remapea a better-auth → migración acotada          │
└─────────────────────────────────────────────────────────────┘
```

**Clave (del mapa de auth):** `AuthorizationGuard` solo lee `request.user.roles/permissions`; no le importa quién emitió la sesión. Reemplazamos **solo la capa de identidad/sesión** y conservamos todo el RBAC fino. Para poblar los permisos en la sesión sin round-trip extra por request, usar el plugin **`customSession`** (inyecta `roles`/`permissions` en la respuesta de sesión) o `definePayload` del plugin JWT.

## 4. Reconciliación del modelo `User` (decisión importante 🟡)
Hoy el `User` es rico (rut, phone, age, family, roles M:N) y **5+ módulos** dependen de `UsersService` (digital-concierge, detections, visits, vehicles, notifications). better-auth "quiere ser dueño" de su tabla `user`. Opciones:

- **A) Identidad separada + perfil app:** better-auth maneja su `user`/`session` mínimos; la app mantiene su `User` rico, enlazados por id. Bajo riesgo, pero **dos conceptos de usuario** que reconciliar (deuda).
- **B) Mapear better-auth sobre la tabla `User` existente** (`modelName`/`fields`). Riesgo: bugs abiertos `#6391` (override de `account.modelName` en login) y `#3774` (tabla "user" hardcodeada) — verificar antes.
- **C) ✅ (recomendada) `user` de better-auth como canónica + campos extendidos:** adoptar su `user` como fuente de verdad y colgar los campos de dominio (rut/phone/age/family) y el M:N de roles. Requiere re-homar `UsersService`, pero **hoy no hay datos** y con desarrollo asistido es de días. Deja UN solo modelo de usuario (lo correcto para un SaaS).

**Lean:** C, con A como fallback si los bugs de `modelName` (B) o el re-homing resultan más caros de lo esperado.

## 5. Sesiones
better-auth default = **cookies httpOnly + server session** (lookup en DB). Es más seguro que el JWT en `localStorage` actual (elimina XSS-token-theft). Cambia el contrato del frontend: `axios.ts`/`useAuth.ts`/`AuthAPI.ts` dejan `localStorage.AUTH_TOKEN` y pasan a cookies (withCredentials). Si se quiere stateless, hay `cookieCache` con `strategy:"jwt"` + plugin JWT (con el trade-off de invalidación).
**Lean:** cookies httpOnly (default) — más robusto y es lo esperado en un SaaS.

## 6. Casos especiales a resolver
- **Service token** (`createServiceToken`, JWT largo para el worker LPR): better-auth no lo cubre nativo. → usar el **plugin `apiKey`** o el plugin JWT de better-auth para credenciales de máquina, o mantener un emisor de service-tokens propio acotado. Decidir.
- **Códigos de 6 dígitos** (confirm/reset, tabla `Token`): se solapan con la verificación nativa de better-auth (`verification`). → migrar esos flujos a better-auth (emailOTP / verification) y retirar la tabla `Token` propia.
- **Emails** (`AuthEmailService`, 4 flujos): re-cablear a los hooks de better-auth (`sendVerificationEmail`, `sendResetPassword`, etc.) manteniendo tus templates.
- **bcrypt:** better-auth usa scrypt; override `emailAndPassword.password.hash/verify` para seguir con bcrypt (no hay passwords que migrar igual). 
- **JWT_SECRET hardcodeado** `'yourSecretKey'` (auth.module.ts:25): arreglar de paso.

## 7. Multi-tenant (organization = condominio)
- `organization` plugin: tablas `organization`/`member`/`invitation`/`team`; la sesión gana `activeOrganizationId`. → **organization = condominio**.
- `team` = subgrupo dentro del tenant (útil para **torres/edificios** de un condominio).
- **Tenant scoping en datos:** agregar `organizationId` a las entidades de dominio (vehículos, visitas, detecciones, cámaras, notificaciones, hubs) + un interceptor/guard que filtre por el tenant activo. Es el grueso del trabajo de aislamiento.
- `dynamicAccessControl` solo si cada condominio necesitara roles propios en runtime (por ahora, no).

## 7b. Onboarding y creación de cuentas (modelo de negocio)
**Política: NADIE se auto-registra** (`disableSignUp: true`). Las cuentas se crean en cascada, tal como Benjamin lo tenía pensado — y better-auth lo da nativo:

```
Plataforma (super-admin / nosotros)
  └─ crea el Condominio (organization) + su Administrador (owner de la org)
        └─ el Admin del condominio crea/invita a SUS usuarios
              (residentes, conserjes) DENTRO de su organization
```

Mecanismos de better-auth (organization + admin plugin):
- **Invitaciones** (`organization.inviteMember({ email, role })`): email al invitado → acepta y establece su contraseña. Tablas `invitation`/`member` ya vienen con el plugin.
- **Creación directa por admin** (admin plugin / API server-side): el admin crea la cuenta y el usuario la activa con un link de "establecer contraseña" (reutiliza el flujo de verification/reset).
- **Roles de la organización** (owner/admin/member, customizables) → se mapean a: Admin-condominio / Conserje / Residente.

Esto **reemplaza** el `/auth/register` deshabilitado y el "cuenta creada por admin" propio (`sendAccountCreatedByAdminEmail`). Se materializa en las fases de **organization (tenant)** + **flujos**. Guía: skill `organization-best-practices`.

## 8. Plan de migración (por pasos, cadencia en días)
1. **Spike/POC:** instalar `nestjs-better-auth` + skills; levantar auth email+password con bcrypt override; verificar body-parser deshabilitado y coexistencia con TypeORM (schema separado o tabla compartida).
2. **Modelo User:** implementar opción C (o A si el POC lo pide); enlazar roles/permisos; poblar `request.user` con permisos (customSession).
3. **Guards:** cambiar `AuthGuard` propio por el de la lib; **conservar `AuthorizationGuard` + decoradores** (verificar que `request.user` trae `roles.permissions`).
4. **Flujos:** migrar confirm/reset/forgot a verification de better-auth; re-cablear emails; resolver service-token.
5. **Multi-tenant:** organization plugin; agregar `organizationId` + scoping a entidades de dominio.
6. **Frontend:** migrar de `localStorage` a cookies (withCredentials); ajustar `useAuth`/`usePermissions`/`ProtectedRoute` al nuevo contrato.
7. **Limpieza:** retirar `auth.service`/`auth.guard`/`Token` propios ya reemplazados; arreglar `JWT_SECRET`; tests de los flujos críticos.

## 9. Riesgos y mitigaciones
- **Seguridad de la propia lib:** el update "Security update: June 2026" parchó varias CVEs (2 críticas en SSO y OIDC/MCP). → **pinnear versión**, no usar plugins deprecados, suscribirse a advisories.
- **Bugs `modelName`** (`#6391`/`#3774`): afectan la opción B → preferir C.
- **"better-auth quiere ser dueño del user"** + cookie-chunking (reportes 2026) → diseñar bien el esquema de sesión/cookies; opción C lo evita.
- **Express vs Fastify:** el backend debe correr sobre **Express** (el soporte Fastify de la lib es beta, issue `#147`). Confirmar (NestJS default es Express — OK).
- **Bus-factor** de la lib community → mantener la opción de caer al handler vanilla si se abandonara.

## 10. Decisiones (cerradas — Benjamin, 2026-07-11)
1. **Modelo User:** ✅ **Opción C** — `user` de better-auth canónica + campos de dominio extendidos (rut/phone/age/family/roles). Un solo modelo de usuario.
2. **Sesión:** ✅ **Cookies httpOnly** (default de better-auth). El frontend migra de `localStorage.AUTH_TOKEN` a cookies (`withCredentials`).
3. **Service token (worker LPR):** ✅ **Plugin `apiKey`** de better-auth para credenciales de máquina.
4. **Tenant:** ✅ **Solo `organization` = condominio** por ahora; `teams` (torres/edificios) se agregan después si el piloto lo pide.

Con esto el diseño queda **cerrado** y listo para implementar en la Fase 0.

## 11. Estado del POC (2026-07-11) — ✅ verificado
better-auth quedó montado **en paralelo** al auth propio, sin romper nada. Verificado end-to-end (build limpio, sign-in con cookie httpOnly, get-session ok, rutas propias siguen 401). Archivos: `src/auth/better-auth.ts`, `main.ts`, `app.module.ts`, `scripts/create-better-auth-schema.js`. Schema Postgres dedicado `better_auth`; bcrypt override; `secret` 48 chars.

**Correcciones/hallazgos del POC:**
- El plugin **apiKey NO está en el core** de better-auth 1.6.23 → es paquete **oficial separado** `@better-auth/api-key` (mismo monorepo). Ya instalado.
- **Orden de carga de env:** `better-auth.ts` construye el `pg.Pool` a nivel de import (antes de `ConfigModule`) → requiere `import 'dotenv/config'` explícito.

**Aristas de seguridad a resolver al cablear better-auth como auth REAL (checklist de la skill `better-auth-security-best-practices`):**
- 🔴 **Sign-up abierto:** `emailAndPassword` sin `disableSignUp` deja `/api/auth/sign-up/email` público — contradice la política "solo admins crean usuarios". Cerrar con `disableSignUp: true` + creación por invitación/admin (organization plugin).
- 🟠 **Rate limiting:** en prod viene ON, pero `storage` default es "memory" → configurar `storage: "database"` + `customRules` para sign-in/sign-up.
- 🟠 **Prod:** `baseURL` con HTTPS + `useSecureCookies`; auditar `npm audit` (vulns detectadas al instalar) con cybersecurity-engineer antes de mergear.
- 🟡 **Audit logging** vía `databaseHooks` (sesión creada/revocada) — refuerza la narrativa de seguridad de la tesis.

## 12. Tarea #16 — Modelo User unificado ✅ (2026-07-11, verificado)
El `user` de better-auth es la fuente de verdad (opción C). **Una sola tabla `user` en `public`**: TypeORM la crea (declara columnas nativas de better-auth + additionalFields `rut/phone/age/profilePicture`); better-auth crea `session/account/verification/organization/...` vía su CLI. `confirmed`→`emailVerified` nativo. `generateId: uuid` calza con las FK existentes. Plugin `customSession` inyecta `roles`+`permissions` (SQL parametrizado) en `get-session`. Verificado por Nova: build limpio, login legacy + módulos dependientes (`/users`,`/vehicles`) 200, sign-up + get-session devuelven el user unificado con roles/permisos. El RBAC fino quedó intacto.

**Aristas transitorias (para #17/#18/#19):**
- 🟠 **Dos stores de credenciales** conviven: `user.password` (legacy, AuthService JWT) y tabla `account` (better-auth). Un usuario existe en un path de login o el otro hasta que #17/#18 unifiquen. `user.password` quedó `nullable`.
- 🔴 **`disableSignUp` sigue sin setear** — `/api/auth/sign-up/email` alcanzable. Cerrar en #18/onboarding.
- 🟠 **`rut`/`phone` son additionalFields requeridos** → los flujos de invitación/creación por admin (#19, onboarding §7b) DEBEN proveerlos o el INSERT falla por NOT NULL. `phone` es `varchar(15)` (formato chileno `+569XXXXXXXX` = 12, cabe).

## 13. Tarea #17 — AuthGuard dual-mode ✅ (2026-07-11, verificado)
`src/auth/auth.guard.ts` reescrito: autentica vía **sesión de better-auth (cookie)** como primario y **JWT Bearer legacy** como fallback (`??`); en ambos caminos carga el User completo (roles.permissions.family) → `request.user`. `AuthorizationGuard` + los 114 `@RequirePermissions` + `@Public` intactos. Verificado por Nova: legacy 200/401/401, cookie better-auth 403(sin rol)/200(con rol). Build limpio.
- **Modo dual = transitorio:** #20 migra el frontend a cookies; #21 retira el fallback JWT.
- 🔴 **Deuda Jest/ESM (para #21):** `@thallesp/nestjs-better-auth` importa subpaths ESM-only de better-auth → Jest no puede parsear specs que importen `auth.guard.ts` (Node 22 sí, la app y el build funcionan). El suite ya estaba 100% rojo en baseline por otras razones. Arreglar la config de Jest (transform/ESM) antes de escribir tests de auth.

## 14. Tarea #18 — Flujos de cuenta + apiKey + disableSignUp ✅ (2026-07-11, verificado)
- **`disableSignUp: true`** → `/api/auth/sign-up/email` cerrado (400). Cuentas nacen por `UsersService.createAccountByAdmin` (admin-only) que dispara `requestPasswordReset` para que el usuario ponga su clave.
- **Flujos migrados a better-auth:** forgot/reset → `requestPasswordReset`/`resetPassword`; confirm/verify email → `verifyEmail`/`sendVerificationEmail`. Emails re-cableados a `src/auth/templates/better-auth-email.templates.ts` (nodemailer directo, sin DI). `forgot-password` ahora responde 200 genérico (anti-enumeración).
- **Bridge `user.password`** (mantiene vivo el login legacy hasta #20): `onPasswordReset` + `databaseHooks.account.create.after` espejan `account.password` → `user.password` (mismo hash bcrypt). Verificado: tras reset, login legacy funciona con la clave nueva. Limitación transitoria: `changePassword/setPassword` nativos aún no expuestos → sin bridge propio hasta que se cableen.
- **Service-token:** plugin `apiKey({enableMetadata:true})`; endpoint admin `POST /api/v1/auth/service-api-keys` (perm nuevo `auth.manage-service-tokens`). `createServiceToken` legacy → `@deprecated`.
- Verificado por Nova: build limpio, login legacy + módulos 200, sign-up 400, apiKey 201.
- 🟠 **Deuda (para #21):** `DataInitializationService` NO retro-asigna permisos nuevos a roles ya sembrados (solo si `role.permissions.length===0`) — Super Admin sí (dinámico), pero Administrador/Desarrollador no reciben `auth.manage-service-tokens` en re-seed. Falta un backfill/migration para permisos nuevos.

## 15. Tarea #19 — Multi-tenant (organization=condominio) ✅ (2026-07-11, verificado)
- `organization` plugin (`allowUserToCreateOrganization:false`); tenant resuelto desde la **membresía** del `request.user` (tabla `member`), NO desde `session.activeOrganizationId` → funciona con JWT legacy y sesión better-auth por igual.
- Mecanismo reutilizable en `src/common/tenant/`: `TenantInterceptor` (global) + `TenantContextService` (request-scoped) + helpers `scopeWhere`/`applyTenantFilter`/`stampOrganizationId` (SQL parametrizado, **super-admin bypass**).
- `organizationId` en 10 entidades núcleo; stamp+filter en cameras/units/families/vehicles; stamp resource-derived en detections/anomalies/notifications.
- Onboarding (`src/onboarding/`): `POST /onboarding/condominiums` (super-admin: crea condominio+admin) + `POST /onboarding/members` (admin: crea residentes/conserjes en su org). §7b materializado.
- Verificado por Nova (test independiente): 2 condominios, **cada admin ve SOLO su data**, super-admin cross-tenant, RBAC 403, login legacy+módulos 200. Build limpio.
- 🟠 **Pendiente para #21:** filtrado de `Visits`, filtrado de lectura en `detections`/`anomalies` (ya estampados), `Hub` (sin CRUD REST hoy).

## 17. Tarea #21 — Hardening de seguridad ✅ (2026-07-11, verificado)
Auditoría del cybersecurity-engineer (2🔴 · 3🟠 · 3🟡 · 5🔵) + fixes implementados y verificados por Nova. Postura: de "Necesita mejoras" → "Aceptable".
- 🔴 **Ingesta cerrada:** `ServiceApiKeyGuard` (verifica `x-api-key` vía `verifyApiKey`) en `/detections/plates(+attempts)` y `/anomalies`; `/workers/ia-health` → `AuthGuard` (lo usa el frontend). Worker LPR (`lpr/settings.py`, `lpr/api/client.py`) manda `x-api-key` desde `LPR_SERVICE_API_KEY`. **Verificado: 401 sin key.** Cierra el riesgo #1 (abrir el portón sin auth).
- 🔴 **JWT_SECRET:** eliminado el fallback `'yourSecretKey'`, fail-fast + `algorithms:['HS256']`. **Bug grave encontrado:** por orden de carga, `auth.module` firmaba los JWT con el secret hardcodeado ignorando el `.env` — arreglado con `import 'dotenv/config'`.
- 🟠 Rate-limit: better-auth (`storage:'database'`) + `@nestjs/throttler` en login legacy (verificado 429 al 6º intento). `synchronize` solo en no-producción. `createServiceApiKey` restringe `targetUserId` (super-admin o misma org, verificado 403).
- 🟡/🔵 Anti-enumeración en login legacy, `useSecureCookies`+https en prod, `helmet`, CORS validado, sin logs de PII.
- **Deuda:** `lpr/.env` estaba trackeado con secretos (JWT legacy + `WORKER_MANAGER_SECRET`) → **desregistrado**, pero siguen en el historial de git → **ROTAR esos secretos**. Diferido: cajón `null` de tenant, Jest/ESM (bloquea tests), ~880 issues ESLint preexistentes.

## 16. Tarea #20 — Frontend a cookies httpOnly ✅ (2026-07-12, verificado)
Cutover del frontend de JWT/localStorage a **cookies httpOnly de better-auth**.
- **Prerequisito resuelto:** `seed-admin.js` ahora provisiona la cuenta better-auth (`account` credential) además de `user.password`, para que el admin de dev loguee por cookie. Los usuarios de onboarding la obtienen al activarse (reset flow).
- **Frontend:** `axios` con `withCredentials` (sin Bearer/localStorage); login → `POST /api/auth/sign-in/email` (cookie); logout → `sign-out`; `getUser` por `/api/v1/auth/user` (cookie vía guard dual-mode); vistas reset/confirm leen el token opaco de la URL. `usePermissions`/`ProtectedRoute` intactos.
- **Regresión arreglada:** `CameraPlayer` (WHEP) y `useNotifications`/`WebSocketService` ya no usan `AUTH_TOKEN` — van por cookie (`withCredentials`). Cero usos de `AUTH_TOKEN` en el frontend.
- **Verificado por Nova en el navegador:** login `ben.munozm` → redirige (sin `AUTH_TOKEN` en localStorage, cookie httpOnly no legible por JS) → `/dashboard` ("Dashboard Ejecutivo") carga con RBAC por cookie, sin errores en consola.
- **Deuda (fuera de #20):** el frontend tiene ~11 errores `tsc` PREEXISTENTES (NotificationDetailModal `user` no definido, UserForm, useAuditLogs, etc.) que bloquean `vite build` de producción — corre en dev igual. El gateway de notificaciones NO valida la sesión (registra por `userId` del cliente) — hueco pre-existente a cerrar. `.claude/launch.json` creado (local) para el preview.

## 🏁 Fase 0 COMPLETA (7/7): #15 POC · #16 User unificado · #17 guard dual-mode · #18 flujos+apiKey · #19 multi-tenant · #20 frontend cookies · #21 hardening. Mejor migrarlo antes de mergear: rotar los secretos de `lpr/.env` (estaban en git).

## 18. Titular del hogar, invitaciones con aprobación y onboarding del residente (entrega 3.A)

Contrato: `contracts/resident-onboarding.json`. Migración `1791770000000-ResidentOnboarding`.

- **Titular:** `families.headUserId` (FK a `user`, `ON DELETE SET NULL`). Lo fija la administración (`PATCH /families/:id/head`, o `isHouseholdHead` al crear la cuenta) y se limpia al salir de la familia, deshabilitar, anonimizar o eliminar la familia; el cambio y la limpieza van en la misma transacción. Los helpers viven en `families/family-head.ts`.
- **Solicitudes de invitación (requieren aprobación del administrador):** el titular (permiso `families.invite-own-member` + ser el titular) NO crea cuentas: `POST /families/mine/invitations` deja una SOLICITUD `pending` (tabla `household_invitations`, nunca se borra; estados `pending | approved | rejected | cancelled | expired`). El administrador (permiso `users.create`, acotado a su condominio) la lista (`GET /families/invitations`; cada fila trae `household: { currentMembers, maxMembers, pendingInvitations } | null`, la ocupación del hogar con el mismo cálculo del tope, en una sola consulta para toda la página, `null` si la familia ya no existe) y la aprueba con un clic (`POST /families/invitations/:id/approve`) o la rechaza (`.../reject`). Recién al aprobar se crea la cuenta por el camino normal del administrador (`createAccountByAdminWithStatus`: rol Residente, familia de la solicitud, `users.invitedByUserId` = titular; `RoleAssignmentPolicy` se aplica al administrador que aprueba) y sale el correo de activación. Una solicitud pendiente no ocupa el RUT ni el correo de nadie; el titular no puede averiguar si un dato existe en otro hogar (el único 409 es por duplicado dentro de su propio hogar). Aprobar toma el lock de la FAMILIA (`FOR NO KEY UPDATE NOWAIT`; no `FOR UPDATE`: la cuenta se inserta por otra conexión y su FK a la familia pide `FOR KEY SHARE`, que `FOR UPDATE` bloquea sin que Postgres lo detecte como deadlock) y, bajo ese lock, revalida que la solicitud siga pendiente, que quien la pidió siga siendo el titular activo de ese hogar y que el hogar exista y esté activo (409 "Quien pidió esta solicitud ya no es titular de ese hogar"). La cuenta se crea sin enviar el correo; solo después de confirmar la aprobación sale el correo de activación (`activationEmailSent: false` si falla: la aprobación vale y se reenvía). Si la aprobación no llega a confirmarse, la cuenta recién creada se descarta (no queda cuenta huérfana ni correo enviado). Dos aprobaciones simultáneas crean una sola cuenta: la otra recibe 409 al instante (NOWAIT, no espera ni retiene una conexión del pool). No es una única transacción de BD (la cuenta y su membresía se confirman por conexiones propias y se compensan con borrado). Las solicitudes pendientes se cancelan solas (con registro de auditoría de sistema, `INVITATION_CANCEL`) cuando el titular deja de serlo, se elimina la familia o se depuran datos por privacidad; restaurar una familia no las revive. El titular puede cancelar una pendiente (`DELETE /families/mine/invitations/:id`). Una pendiente con más de 30 días pasa a `expired` (cron horario `household-invitations.expire`).
- **Tope del hogar (`FAMILY_MAX_MEMBERS`):** cuentan los miembros vigentes (activos y pendientes de activación; no los deshabilitados) MÁS las solicitudes pendientes. `GET /families/mine` devuelve `currentMembers` con ese cálculo. Superarlo responde **400** (no 409).
- **Reenvío de activación del titular:** `POST /families/mine/members/:userId/resend-activation` (solo cuentas aprobadas y aún pendientes de su hogar): 60 s entre envíos, 3 por 24 h y 5 en total por cuenta (429). Cada enlace nuevo invalida los anteriores de la cuenta; también se invalidan al cambiar el correo (perfil y administración).
- **Enlace de activación de una semana:** `ACTIVATION_LINK_TTL_HOURS` (168 por defecto, 1 a 336) solo para el enlace de activación de una cuenta nueva: el hook `sendResetPassword` (`auth/reset-password-hook.ts`) extiende ese token con un `UPDATE` acotado a su `identifier` (`reset-password:<token>`); `resetPasswordTokenExpiresIn` queda en 1 hora para "olvidé mi contraseña". El correo dice el plazo real (7 días / 1 hora).
- **Permisos de sistema:** viven en el código y `DataInitializationService` los sincroniza en cada arranque. `families.invite-own-member` está en Residente, Administrador y Desarrollador (`RoleAssignmentPolicy` exige que quien asigna un rol tenga todos sus permisos; ojo: al Desarrollador le siguen faltando otros permisos del rol Residente, así que no puede asignarlo por ese otro motivo).
- **Auditoría (módulo `FAMILIES`, `entityType HouseholdInvitation`):** `INVITATION_REQUEST` (actor = titular), `INVITATION_CANCEL`, `INVITATION_APPROVE` (actor = administrador; newValue con `requestedById`, `decidedById`, `createdUserId`), `INVITATION_REJECT`, `INVITATION_EXPIRE` (sin actor); la cancelación automática (cambio de titular, familia eliminada, depuración por privacidad) es `INVITATION_CANCEL` sin actor con `newValue.reason` = `head-changed | family-deleted | privacy-purge`. Aprobar también deja `USERS/CREATE` sobre la cuenta creada (aparece al filtrar por usuarios); un super-administrador queda en la bitácora del condominio de la solicitud. Reenvío de activación: `FAMILIES/ACTIVATION_RESEND` (User, acción propia y filtrable); cambio de titular: `FAMILIES/UPDATE` (Family); aceptación de la política: `PRIVACY/UPDATE` (entityId = el propio usuario; versión, IP y user-agent); cierre del onboarding: `AUTH/UPDATE`. La redacción de datos personales se respeta (el correo del invitado sale enmascarado; RUT, teléfono, edad, nombre y motivo no se guardan en la bitácora).
- **Avisos (catálogo de notificaciones):** `household-invitation.requested` (solo a quienes pueden aprobar: regla `user-managers` = permiso `users.create`; ruta `/settings/families?invitation=<id>`) y `household-invitation.decided` (al titular, si su cuenta sigue activa, al aprobar, rechazar o vencer; ruta `/resident?household=1`). Ninguno lleva el nombre del invitado ni el motivo del rechazo: la notificación vive 90 días y no se depura con la solicitud.
- **Onboarding:** `users.onboardingCompletedAt`, `privacyPolicyAcceptedVersion`, `privacyPolicyAcceptedAt`; `POST /auth/onboarding/accept-privacy` (solo la versión vigente, `CURRENT_PRIVACY_POLICY_VERSION` en `privacy/privacy-policy-version.ts`; 400 con otra) y `/complete` (409 si la versión aceptada no es la vigente); `GET /auth/user` trae `currentPrivacyPolicyVersion`. El backend no bloquea rutas: el frontend redirige. La aceptación de la política solo se exige en el cliente (el backend no condiciona nada a ella) y quien ya terminó el onboarding NO es obligado todavía a re-aceptar una versión nueva (queda para la entrega siguiente). Un test compara `CURRENT_PRIVACY_POLICY_VERSION` con `contracts/resident-onboarding.json` y con `PRIVACY_POLICY_VERSION` del frontend.
- **Privacidad:** al anonimizar la cuenta del titular o del invitado, la fila de `household_invitations` pierde RUT, nombre, correo, teléfono, edad y motivo (nunca se borra) y una pendiente se cancela (con su auditoría). Retención: el barrido diario pone esos datos en NULL en las rechazadas, canceladas o vencidas con más de `RETENTION_INVITATIONS_CLOSED_DAYS` (90) y en las aprobadas con más de `RETENTION_INVITATIONS_APPROVED_DAYS` (30). Supresión a pedido: `POST /privacy/erasure` por RUT depura las solicitudes del condominio con ese RUT (no hay criterio por teléfono); la exportación de datos del titular incluye sus solicitudes (del invitado, solo el nombre).
- **Correo:** `MAIL_FROM` (obligatoria con `NODE_ENV=production`: el backend no arranca sin ella), `ACTIVATION_LINK_TTL_HOURS` y `FAMILY_MAX_MEMBERS`. `activationEmailSent` es `false` si no se pudo extender el enlace o falló el SMTP (better-auth descarta los errores del hook `sendResetPassword`, por eso el hook lo avisa por `markActivationEmailFailed`, en `AsyncLocalStorage`); "olvidé mi contraseña" no cambia su respuesta y, en una cuenta sin activar, invalida los enlaces anteriores antes de emitir uno nuevo.
- **Despliegue de esta entrega:** variables de entorno → backend → migración (`npm run migration:run:prod`) → frontend. Variables nuevas: `MAIL_FROM` (obligatoria en producción), `ACTIVATION_LINK_TTL_HOURS`, `FAMILY_MAX_MEMBERS`, `RETENTION_INVITATIONS_CLOSED_DAYS`, `RETENTION_INVITATIONS_APPROVED_DAYS` y los topes de conexión `DB_LOCK_TIMEOUT_MS` (15000), `DB_STATEMENT_TIMEOUT_MS` (60000) y `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` (60000), que rigen solo en el servidor (las migraciones no los aplican). La plantilla de activación dice el plazo real, nombra al titular que invita (nombres escapados y sin enlaces clicables) y la marca es Vigilia.

## 19. Cambio del correo propio con contraseña y confirmación

El correo es la identidad de login, así que cambiarlo equivale a entregar la cuenta (cambio + "olvidé mi contraseña"). `POST /auth/profile` ya no lo cambia (un `email` distinto del actual responde 400) ni `PATCH /users/:id` sobre la propia cuenta. El único camino es `POST /auth/email-change`: exige la contraseña actual, deja un cambio PENDIENTE (tabla `pending_email_changes`, token solo como hash, 1 hora) y recién al abrir el enlace de la dirección nueva (`POST /auth/email-change/confirm`, público) cambia el correo, invalida los enlaces de restablecimiento, cierra las demás sesiones y avisa a la dirección anterior. Respuestas sin enumeración. No se usó `user.changeEmail` de better-auth (sin contraseña, pendiente sin estado, exige abrir rutas de la lista blanca HTTP). Contrato: `contracts/account-email-change.json`; detalle y correos: `docs/modulos/correos.md`.

## Fuentes
Ver informe completo en la bitácora / memoria del research (`agent-memory/deep-web-researcher/better-auth-nestjs-migration-2026.md`). Docs oficiales: better-auth.com (NestJS integration, Organization, Admin, Database, Auth0 migration, Security update June 2026), repo `ThallesP/nestjs-better-auth`, skills.sh/better-auth.
