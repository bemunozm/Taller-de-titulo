# Auditoría de dependencias npm (2026-12-31)

Alcance: `backend/` y `frontend/`, sobre `main` en `5953f5a`. Herramienta: `npm audit` (npm 10.9.2,
Node 22.14.0). Los conteos dependen de la base de avisos publicada el día de la medición: una
auditoría posterior puede mostrar avisos nuevos sin que el código haya cambiado.

## 1. Resultado

| Proyecto | Momento | Críticas | Altas | Moderadas | Bajas | Total |
|---|---|---:|---:|---:|---:|---:|
| backend  | antes   | 2 | 10 | 32 | 2 | 46 |
| backend  | después | 0 | 0  | 0  | 0 | 0  |
| frontend | antes   | 2 | 12 | 8  | 0 | 22 |
| frontend | después | 0 | 0  | 0  | 0 | 0  |

`npm audit --omit=dev` también queda en 0 en ambos. No quedan vulnerabilidades aceptadas ni
pendientes en estos dos proyectos.

## 2. Críticas y altas de partida

### Backend

| Paquete | Sev. | Tipo | Árbol | Observación de exposición |
|---|---|---|---|---|
| better-auth | crítica | directa | producción | Los avisos críticos y altos afectan a OAuth proxy, magic link, device login y teléfono; no usamos esos plugins. Se actualizó igual. |
| cross-spawn | crítica | transitiva | producción | Explotable en Windows; el contenedor de producción es Linux. |
| @nestjs/platform-express, multer | alta | directa / transitiva | producción | Denegación de servicio en subida de archivos. |
| axios, follow-redirects | alta | directa / transitiva | producción | |
| body-parser | alta | transitiva | producción | Denegación de servicio con cuerpos comprimidos. |
| ws, engine.io, socket.io-adapter | alta | directa / transitiva | producción | Denegación de servicio sobre WebSocket (tiempo real). |
| zod | alta | directa | producción | Agotamiento de memoria al validar arreglos grandes. |
| js-yaml | alta | transitiva | producción y desarrollo | |

### Frontend

| Paquete | Sev. | Tipo | Árbol | Observación de exposición |
|---|---|---|---|---|
| vite | crítica | directa | desarrollo | Solo el servidor de desarrollo expuesto en red; producción sirve estáticos con nginx. |
| cross-spawn | crítica | transitiva | desarrollo | Solo Windows. |
| axios, follow-redirects | alta | directa / transitiva | producción | |
| react-router, react-router-dom | alta | transitiva / directa | producción | Avisos de renderizado en servidor; la app es SPA. |
| es-toolkit | alta | transitiva | producción | |
| engine.io-client, ws | alta | transitiva | producción | `ws` no se usa en el navegador. |
| zod | alta | directa | producción | El frontend valida respuestas de la propia API: riesgo real bajo. |
| tar | alta | transitiva | herramienta de compilación | Llegaba por `@tailwindcss/oxide`. |
| js-yaml, parse5, undici | alta | transitiva | desarrollo | |

## 3. Qué se cambió

`npm audit fix` sin `--force` resolvió la mayoría dentro de los rangos ya declarados. El resto:

| Proyecto | Paquete | Antes | Después | Motivo |
|---|---|---|---|---|
| backend | better-auth | 1.6.23 | 1.7.32 | Avisos corregidos desde 1.7.16. |
| backend | @better-auth/api-key | 1.6.23 | 1.7.32 | Debe ir a la par de better-auth (evita dos copias de `@better-auth/core`). |
| backend | zod | 4.4.3 | 4.6.7 | |
| backend | axios | 1.20.0 | 1.23.0 | |
| backend | ws | 8.21.3 / 8.23.2 | 8.23.4 | |
| backend | nodemailer | 10.0.16 | 10.6.11 | |
| backend | @nestjs/platform-express | 11.2.7 | 11.2.16 | multer 2.4.0 a 2.5.0 |
| backend | @nestjs/swagger | 11.4.7 | 11.4.8 | |
| backend | glob (override) | 10.5.0 / 13.0.6 | 15.0.20 | Sin parche en las líneas 10 y 13. |
| backend | minimatch de test-exclude (override) | 10.2.6 | 11.0.31 | |
| frontend | zod | 3.25.76 | 4.6.7 | Cambio de versión mayor: no hay parche en 3.x. |
| frontend | tailwindcss, @tailwindcss/vite | 4.1.13 | 4.3.5 | Elimina `tar`. |
| frontend | axios | 1.20.0 | 1.23.0 | |
| frontend | react-router-dom | 7.18.4 | 7.18.8 | |
| frontend | vite | 7.3.7 | 7.3.8 | |
| frontend | es-toolkit | 1.42.0 | 1.54.0 | |

Se evitaron las versiones mayores que proponía `npm audit fix --force` para `typeorm` (1.x) y
`@nestjs/cli` (12.x).

### Cambios de código (solo frontend, por zod 4)

- En zod 4 una clave declarada con `z.unknown()` pasa a ser obligatoria. Se marcó como opcional en
  `types/faceReview.ts`. Sin esto, la revisión de rostros descartaba respuestas válidas.
- `z.ZodTypeDef` ya no existe: se ajustaron los tipos en `types/household.ts` y
  `types/notificationSettings.ts`.
- `ownerId` en `createVehicleSchema` sigue siendo una clave opcional en el tipo de salida.
- Un tipo auxiliar en `helpers/unitForm.test.ts`.

## 4. Verificación

| Comprobación | Resultado |
|---|---|
| backend `tsc --noEmit` y `npm run build` | correcto |
| backend `jest --coverage` | 9884 pruebas pasan, 282 omitidas; cobertura de líneas 89 % |
| backend e2e (PostgreSQL desechable) | 273 de 273 |
| backend migraciones y `migration:check` | correcto, sin diferencias |
| better-auth 1.7: esquema (`getMigrations`) | no pide tablas, columnas ni índices nuevos |
| better-auth 1.6 a 1.7: sesión, API key y contraseña creadas con 1.6 | siguen siendo válidas |
| frontend `tsc -b` y `npm run build` (con sus comprobaciones posteriores) | correcto |
| frontend vitest, sin `.env` | 7363 de 7363 |
| frontend eslint sobre los archivos modificados | correcto |
| `docker build` de backend y frontend (Linux, `npm ci` con los lockfiles nuevos) | correcto |

## 5. Riesgos y seguimiento

- El override de `glob` fuerza una versión mayor distinta de la que declara `typeorm` (10). Se probó
  la carga de migraciones y el arranque. Retirar el override al actualizar `typeorm`.
- zod 4 cambia reglas de validación (por ejemplo, `uuid()` es más estricto y los mensajes por
  defecto son otros). Las pruebas pasan, pero conviene revisar a mano formularios y la revisión de
  rostros antes de desplegar.
- Tailwind 4.3: conviene una revisión visual; las pruebas no miran estilos.
- better-auth 1.7 avisa que `user.rut` admite nulos en la base aunque el esquema lo declara
  obligatorio. Es un aviso, no un error (las cuentas anonimizadas guardan `rut` nulo).
- En CI `npm audit` sigue siendo informativo (no bloquea).
- `vigilia-hub/` está fuera de este cambio y no se modificó. Ese mismo día reporta 2 críticas
  (`cross-spawn`, `handlebars`, ambas transitivas), 12 altas, 8 moderadas y 1 baja. Requiere su
  propia pasada.
