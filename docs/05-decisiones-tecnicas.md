# 05 — Decisiones técnicas

Decisiones abiertas y en discusión. Formato mini-ADR. Estado: 🟢 decidido · 🟡 en discusión · 🔴 pendiente.

---

## D1 — Framework del agente (cerebro) 🟢 *implementado (F1)*
**Contexto:** hoy el agente está atado a OpenAI y duplicado en clientes. Se quiere un cerebro en el backend, provider-agnóstico.

**Propuesta de Benjamin:** [Vercel AI SDK](https://ai-sdk.dev/) + AI Gateway.

**Evaluación (Nova):** buena elección y apropiada.
- ✅ Provider-agnóstico (OpenAI, Anthropic, Google, etc.), tool-calling de primera clase, streaming, TypeScript-nativo → encaja directo en el backend NestJS.
- ✅ El AI Gateway agrega ruteo/fallback/observabilidad de proveedores, pero **es opcional**: el desacople de proveedor ya lo da el SDK a nivel de código (puedes usar los providers directo sin Gateway). Ojo: el Gateway es un servicio hosteado (dependencia + costo + los datos pasan por Vercel) — a considerar si algo debe ser on-prem/edge.
- 💡 **Alternativa a evaluar encima del AI SDK:** [Mastra](https://mastra.ai/) — framework de agentes construido sobre el propio Vercel AI SDK; añade agentes, workflows, memory y tools con más estructura. Si queremos scaffolding de agente listo, Mastra; si queremos control total y mínimas dependencias, AI SDK "core" (`streamText`/`generateText` + tools + loop propio).

**Lean:** AI SDK core como base; evaluar Mastra si necesitamos más andamiaje. Gateway opcional.

**DECISIÓN (Benjamin, 2026-07-12):** **AI SDK core**, y se **adelanta a Fase 1** (no Fase 2). Razón: el cerebro hoy vive en los clientes atado a OpenAI; llevarlo al backend es *reconstruir*, no mover → hacerlo sobre la base definitiva de una vez evita reescribir lo migrado. Multiagente/LangGraph/RAG solo si la métrica lo justifica (ver [modulos/agente-cerebro.md](modulos/agente-cerebro.md#9-cuándo-no-sobre-ingenierizar-criterios)). Diseño completo del módulo en [modulos/agente-cerebro.md](modulos/agente-cerebro.md).

**IMPLEMENTADO (F1):** `ai@7` + `@ai-sdk/openai` en el backend NestJS; catálogo `VigiliaTool<In,Out>` con **Zod in/out** + `ToolDispatcherService` (scope→Zod→ejecuta→Zod→audita) + `ToolLoopAgent`. Gateway **no** usado (providers directo). Multiagente/LangGraph/RAG: no fue necesario.

---

## D2 — Capa de voz en tiempo real 🟢 *opción (a) implementada desde F1*
**Contexto:** el cerebro (D1) razona con texto/tools; hablar con el visitante en el citófono necesita **speech-to-speech de baja latencia**. Son problemas distintos.

**Opciones:**
- (a) Mantener un **modelo realtime dedicado** (hoy OpenAI Realtime) como transporte de voz, y que sus tool-calls apunten al **cerebro del backend** (única fuente de verdad de tools/lógica).
- (b) Desacoplar STT → cerebro (AI SDK, cualquier modelo) → TTS: 100% provider-agnóstico pero **más latencia** (malo para una llamada).

**Lean:** (a) — voz realtime como transporte, tools resueltas por el backend. Reconcilia "cerebro agnóstico" con "mejor voz". Revisar si el AI SDK/Gateway ya expone una vía realtime aceptable.

**Alcance (2026-07-12):** la voz realtime se queda en **Fase 2** (no se adelanta como D1). En Fase 1 el core del agente (texto/tools sobre AI SDK) ya resuelve los tool-calls en el backend; hoy los resuelve el **cliente** (frontend SDK / vigilia-hub WS crudo) → mover esa resolución al backend es parte de F1, y consolidar el transporte de audio (WebRTC/WS) es F2. Ver [modulos/agente-cerebro.md](modulos/agente-cerebro.md#8-corte-fase-1-vs-fase-2).

**IMPLEMENTADO (desde F1):** opción **(a)** — OpenAI Realtime como transporte de voz en los clientes (kiosko web WebRTC / vigilia-hub WS crudo); los tool-calls se resuelven en el **backend** vía `execute-tool`, y el prompt + las definiciones de tools se sirven desde `agent-config`. El backend **no toca el audio**. Lo que resta (unificar el hub al SDK oficial) es refinamiento opcional.

**Voz en la Raspberry (decidido 🟢):** la RPi NO corre ASR. Es un **puente de audio delgado** (captura mic del citófono + reproduce respuesta); el speech-to-speech ocurre en la nube (modelo realtime). Lo único local: **VAD** liviano (`webrtcvad` / Silero) para turnos. Excepción: si no hay internet confiable en la conserjería, STT offline con **Vosk** (mejor que whisper.cpp en RPi, tiene español) — degrada UX, no es el default del piloto.

> Nota: "AI Gateway" = el provider `@ai-sdk/gateway` del propio AI SDK (acceso multi-modelo + failover con una API key), no un producto edge aparte. Los datos pasan por el gateway hosteado (a considerar solo si algo debe ser 100% on-prem).

---

## D3 — Modelos de visión 🟡 *research hecho (2026-07-12); benchmark movido a Fase 5*
> **Research SOTA completo:** ver [modulos/vision.md](modulos/vision.md) (deep-research verificado). Resumen: YOLO26 (ene-2026) supersede a YOLO11; en RPi5 la palanca más grande es el **runtime** (NCNN/OpenVINO ~2× sobre ONNX), luego migrar a **YOLO26n** (+15% FPS); OCR → `cct-xs-v2` + charset chileno de 18 letras; VLM de anomalías → bajar a gpt-4o-mini/Gemini Flash (mantener en la nube); RF-DETR/transformers descartados en RPi5-CPU. **Condición:** ninguna cifra pública es sobre patentes chilenas → decidir con un benchmark propio sobre el piloto.
>
> **Reencuadre (2026-07-17):** la auditoría integral de `lpr/` ([modulos/vision-auditoria.md](modulos/vision-auditoria.md)) mostró que **medir/migrar modelos ahora es prematuro**: el pipeline emite detecciones sin filtrar y no puede reportar sus fallos, así que cualquier benchmark mediría ruido. Además el análisis edge confirmó que **"cuántos modelos hay" no es el cuello de botella** (los pesos son el ~4% de la RAM; torch+ultralytics el ~60%): la palanca es el **runtime ONNX** (`onnxruntime` ya está instalado vía `fast-plate-ocr[onnx]`), no fusionar modelos. Por eso: la **robustez del pipeline es Fase 3**, y el **runtime + reglas + benchmark propio es Fase 5**. El charset chileno (mejora de precisión a costo cero) se adelanta a Fase 3.A.
**Contexto:** hoy YOLOv11 + fast-plate-ocr (relativamente antiguos), para patentes, OCR y anomalías.

**Propuesta de Benjamin:** evaluar la última YOLO (variante nano) para detección de patentes, extracción de texto y anomalías/seguridad.

**Evaluación (Nova):**
- 👍 Buena idea evaluar, pero **medir, no cambiar a ciegas**. La versión exacta ("v26") hay que **verificar cuál es la vigente** de Ultralytics antes de comprometerla.
- El **detector** (YOLO) y el **OCR de patentes** son dos modelos distintos: mejorar uno no mejora el otro. El texto de la patente depende tanto o más del OCR.
- Para anomalías hay una segunda etapa (GPT-4o Vision). Evaluar si conviene un detector edge + verificación en la nube.

**Acción:** armar un **harness de benchmark** con patentes reales/etiquetadas del piloto y comparar objetivamente (precisión, latencia, tamaño) los candidatos. Se puede delegar una investigación del SOTA actual (deep-web-researcher) cuando lleguemos a Fase 3.

---

## D4 — Auth + Multi-tenant 🟢 (decidido: migrar a better-auth, es Fase 0)
**Contexto:** hoy JWT + RBAC propio (roles/permisos/service-token), **funcional**. Se quiere multi-tenant para SaaS.

**Propuesta de Benjamin:** migrar a [better-auth](https://www.better-auth.com/) (tiene plugins de organización/multi-tenant).

**Evaluación (Nova) — cuidado, trade-off real:**
- La **multi-tenancy es un problema de la capa de datos**, resoluble SIN cambiar de librería de auth (agregar `tenantId` a las entidades + guard/interceptor de scoping por tenant). Bajo riesgo, lo controlas tú.
- Migrar auth es un **rewrite significativo**: re-implementar el RBAC que ya funciona, y **verificar que better-auth encaje bien con NestJS** (better-auth está más orientado a Next.js/Hono; su fit con Nest no es de primera clase — a validar antes de comprometer).
- Better-auth sí vale la pena **si además** quieres sus otras features (OAuth social, orgs, 2FA, sesiones robustas), no solo por el multi-tenant.

**DECISIÓN (Benjamin, 2026-07-11):** migrar a **better-auth** y hacerlo **Fase 0 (fundacional)** para cerrar identidad robusta + multi-tenant desde el inicio, de modo que el agente-cerebro nazca tenant-aware. Aprovechar que **hoy hay ~cero datos (1 usuario)** → la migración es lo más barata que va a ser nunca.

**Razonamiento a favor:** mantener auth hecho a mano es un pasivo (sensible; ya tiene huecos: register deshabilitado, service-token sin enganchar, endpoints sin guard); better-auth trae identidad/sesiones/OAuth/2FA/organizaciones battle-tested; y multi-tenant es central a la tesis de emprendimiento.

**Guardias antes de comprometer la migración completa (POC/spike primero):**
1. **Fit con NestJS** — el core de better-auth es agnóstico (se monta su handler en una ruta), pero no es un módulo Nest nativo; validar que quede cableado limpio.
2. **Mapeo del RBAC fino (79 permisos)** — ver si el plugin organization/access-control lo modela, o dejar permisos app-side y usar better-auth solo para identidad/sesiones/orgs.
3. **Timebox** — es plumbing con librería; no debe comerse el runway de septiembre (donde vive el agente). Si amenaza, se recorta alcance.

**Riesgo asumido:** re-homar los flujos actuales (register/confirm/forgot/reset/profile/service-token/email) al modelo de better-auth. Bounded, y más barato ahora que con datos.

**Resultado del research (jul-2026) — camino elegido:**
- **Stack:** lib community `@thallesp/nestjs-better-auth` (v2.7.0, activa) **+** las skills de skills.sh (agent-skills, se usan junto con la lib). NO montar el handler vanilla.
- **Enfoque híbrido (confirmado por el mapa de auth):** better-auth para identidad/sesión/**organización (=condominio)**/roles gruesos; el **RBAC fino (79 permisos) queda app-side intacto** (`AuthorizationGuard` + `@RequirePermissions`, 114 usos, no se tocan). Poblar permisos en la sesión con `customSession`.
- **Diseño + plan completo:** ver [modulos/auth-multitenant.md](modulos/auth-multitenant.md). Decisiones abiertas ahí: modelo User (A vs C), sesión (cookies vs stateless), service-token, teams.

---

## D5 — Cloud vs Edge (define el modelo de negocio) 🟡
**Contexto:** ¿qué corre en la nube y qué en el sitio? Clave por los modelos de IA que procesan cámaras.

**Evaluación (Nova):**
- **Edge (en el condominio):** el `vigilia-hub` (obligado, está en el hardware) y **la inferencia de visión** (LPR/anomalías) cerca de las cámaras → NO subir video crudo a la nube (ancho de banda, latencia, privacidad), enviar solo **eventos**. El `lpr/` ya es worker por-cámara → encaja. Requiere un **equipo edge** con cómputo (mini-PC / Jetson; la RPi sola es lenta para YOLO).
- **Cloud:** cerebro (agente), DB, app web, dashboard, orquestación multi-condominio.
- **Modelo de negocio derivado:** suscripción SaaS por condominio (cloud) + **appliance edge** (venta/arriendo del equipo). Limpio y defendible.

**Restricción de presupuesto:** NO hay plata para Jetson/mini-PC. El edge debe caber en una **Raspberry Pi 5** o irse a la nube donde salga más barato. Análisis:
- **LPR en RPi5: plausible por-evento** (no 24/7): motion-trigger en el portón → YOLO **nano optimizado** (NCNN/ONNX) a pocos FPS → OCR. Un auto en el portón es lento, no se necesitan 30 FPS.
- **Anomalías/seguridad: NO continuo en RPi** (modelo más pesado + ya se usa GPT-4o Vision). Hacerlo **cloud-on-trigger** (solo frames gatillados).
- **Regla de oro:** el edge manda **eventos/frames**, NUNCA video crudo continuo a la nube (eso dispara ancho de banda + GPU 24/7 y mata el margen del SaaS).
- **Modelo de negocio derivado:** SaaS por condominio (cloud) + la RPi5 como appliance edge barato (puente citófono + LPR gatillado).

**Lean:** edge (RPi5) para hub + LPR gatillado; cloud para cerebro/datos/app + Vision-on-trigger. **Pendiente:** números reales (FPS de YOLO nano en RPi5, costo de inferencia cloud, inversión por condominio) → investigar con deep-web-researcher.

**Actualización (2026-10-16): arquitectura híbrida con números reales.** La investigación se hizo con precios de Chile al 16-oct-2026.

**Perfil de cómputo del código actual:**
- Hay 1 proceso por cámara y por modo, con torch, de ~800 MB cada uno.
- Corre a ≤1 FPS en CPU.
- Cada worker abre su propio RTSP, así que hay hasta 3 decodificaciones por cámara.
  - **Decisión (2026-12-10): los workers leen del MediaMTX central, no de la Raspberry.** Con cada worker abriendo su RTSP contra el relay, una cámara HD cruzaba internet 2–3 veces (Guardián, patente HD y subflujo). Ahora el backend entrega a `lpr` una URL `rtsp://vigilia-vision:…@mediamtx:8554/<mount>` (más el path `<mount>__sub` para el subflujo del LPR) y MediaMTX, que ya tira de la Raspberry una sola vez por path, comparte esa conexión entre los lectores. Va detrás del interruptor `WORKERS_READ_FROM_MEDIAMTX` (apagado por defecto) para poder volver atrás sin tocar código: encenderlo exige `MEDIAMTX_VISION_SECRET`, y el hook de auth solo deja a ese usuario leer por RTSP las cámaras activas. Costo: MediaMTX pasa a ser punto único de falla de la visión. **La credencial es por cámara y path:** la contraseña del lector es `HMAC-SHA256(MEDIAMTX_VISION_SECRET, "<id de la cámara>:<path>")` (el id no se recicla; los mounts sí) y solo se acepta desde la IP fija del contenedor `lpr`; el secreto maestro nunca sale del backend. Un secreto global entregado a quien configura una cámara (p. ej. un administrador con API key de servicio) le permitiría apuntar el origen de su cámara al propio MediaMTX y ver cámaras de otro condominio.
  - **Decisión (2026-12-11): el mosaico de la app usa el sub-stream y la HD se pide al abrir una cámara sola.** Reutiliza el path compañero `<mount>__sub` del LPR (mismo derivado de la URL de origen `-hd`): el navegador manda `quality: 'main' | 'sub'` en `POST /streams/whep` y cada cámara lleva `hasSubStream`. El registro del compañero deja de depender del LPR: se crea para toda cámara activa con sub derivable cuando está encendida la vista previa (`CAMERAS_PREVIEW_SUB_STREAM`, default `true`) **o** el LPR lo necesita; la decisión vive en una sola función (`companionSubSource`) que usan el registro, el resync, `hasSubStream`, el forward WHEP y el hook de auth. Si el sub no existe o falla, se sirve la HD sin error (la respuesta informa la calidad servida). El hook solo deja al backend leer `<mount>__sub` por WebRTC con la vista previa encendida; `vigilia-vision` no cambió. Interruptor apagado = todos vuelven a HD. Costo: un segundo path por cámara en MediaMTX (una conexión más al relay si nadie lo había abierto).
- Las 11 cámaras **no caben en 8 GB** con el código actual. Tras la optimización de la Fase 5 (un solo proceso, ONNX/OpenVINO, YOLO26n a 640 px y motion-gating) la estimación baja a ~1–2 GB.

**No hace falta GPU para inferir.** La demanda es de unas 10–20 inferencias por segundo. La GPU solo sirve para entrenar.

**IA en la nube: descartada para el piloto.**
- Exige subir el video del condominio 24/7, unos 13 Mbps continuos.
- La latencia a Alemania es de ~205 ms.
- Las vCPU compartidas se limitan con carga sostenida.

**Nube, solo para lo liviano:** backend, Postgres y el MediaMTX central que reparte el video a los residentes. Benjamin ya tiene un **Hetzner CAX21** (ARM, 8 GB) por ~US$13 al mes.

**Edge para la inferencia: mini PC x86 en vez de Raspberry Pi 5.**
- Al precio real chileno, la Pi 5 de 8 GB con un Hailo-8L supera los CLP 460 mil.
- Un **Dell OptiPlex 3000 Micro reacondicionado (i5-12500T, 16 GB, NVMe) cuesta ~CLP 400 mil** y rinde ~70 inferencias por segundo (estimado):
  - su iGPU UHD 770 tiene soporte vigente de OpenVINO;
  - decodifica los 11 streams por hardware con QuickSync;
  - no obliga a compilar los modelos a HEF.
- Gasta más luz que la Pi, ~CLP 50 mil al año, pero la diferencia es menor que la fricción técnica que se ahorra.

Esto cambia la restricción anterior de "no hay plata para un mini PC": a este precio cuesta lo mismo que la Pi 5 con Hailo.

**Compra:** se decide después del benchmark de la Fase 5. Mientras tanto, la Pi 3B solo retransmite y la IA corre en el PC de Benjamin.

**Frigate:** se evaluará en el mismo benchmark como reemplazo de los workers del edge, no de MediaMTX. Adoptarlo queda como decisión de Benjamin.

---

## D6 — Sistema de cámaras del condominio 🟢 *acceso obtenido (2026-10-16)*
**Lo que había antes:** San Lorenzo tiene cámaras Hikvision visibles desde una app móvil, con la hipótesis de **RTSP nativo** (`rtsp://user:pass@ip:554/Streaming/Channels/101`).

**Confirmado (2026-10-16):**
- **Equipos:** NVR **Hikvision DS-7616NI-K2/16P**, de 16 canales con PoE propio, con **11 cámaras**. Quedan 5 canales libres. Benjamin tiene acceso al NVR, las IPs, las credenciales y Hik-Connect.
- **Red:** las cámaras viven en la red PoE interna del NVR, así que el RTSP se toma del NVR (`/Streaming/Channels/{ch}01|02`). La administración **no abrió puertos ni dio VPN**.
- **Hik-Connect** es P2P propietario y no entrega RTSP a terceros.

**Decisión: relay de borde.** Una **Raspberry Pi 3B** en la conserjería corre MediaMTX v1.15.2 en modo pull **on-demand**, sin transcodificar ni grabar. Lo envía por **Tailscale** (decisión de Benjamin), sin abrir puertos, al PC de desarrollo y más adelante al MediaMTX central del VPS. Así cada cámara cruza internet una sola vez.

**Seguridad del relay:**
- ACL de Tailscale por tags, porque UFW no filtra el tailnet.
- Un usuario del NVR con solo "vista en vivo remota".
- Credenciales fuera del repo.
- API de MediaMTX autenticada.

Kit y runbook en [`edge/camera-relay/`](../edge/camera-relay/README.md).

**Implicancia para la tesis:** ninguna cámara mira hacia afuera del portón. Las dos relevantes miran desde adentro, una a la puerta y otra al portón. Con ellas **el LPR solo puede registrar entradas y salidas, no abrir el portón**.
- Para la apertura automática hace falta una cámara exterior. La propuesta es la Hikvision DS-2CD2643G2-IZS: 4 MP, varifocal motorizado, ~CLP 200–235 mil con IVA, más la instalación.
- O bien redefinir el objetivo del LPR.

Queda como decisión de Benjamin y su profesor guía.

---

## D7 — LPR robusto por cámara 🟢 *implementado (2026-10-20); falta gate completo y PR*
**Contexto.** Con la cámara real del portón (`porton-hd`, 1920x1080 HEVC, por el relay de [D6](#d6--sistema-de-cámaras-del-condominio--acceso-obtenido-2026-10-16)) el LPR de producción **leyó 0 de 8 patentes** en la evaluación offline del 2026-10-20 (detalle y metodología en [modulos/vision.md](modulos/vision.md#evaluación-lpr-sobre-cámara-real-porton-hd)). Las causas, verificadas en el código:
- **El filtro de forma botaba todas las patentes.** Era `ratio ≥ 2.0` y estaba hardcodeado. La cámara ve la patente inclinada ~20–25°, así que su caja alineada a los ejes sale casi cuadrada (ratio mediana ~1.33).
- **El detector corría a 640**, porque `cli.py` no pasaba `imgsz`, y el worker procesaba a **1 fps**.
- **`plausible_plate` aceptaba cualquier `[A-Z0-9]{3,8}`.**
- **La confirmación contaba textos, no vehículos**, y además aceptaba una sola lectura tras 5 s.

Ninguna cámara mira hacia afuera del portón (D6), así que `porton-hd` solo puede **registrar** entradas y salidas, no abrir. Esta decisión cierra lo que [D3](#d3--modelos-de-visión--research-hecho-2026-07-12-benchmark-movido-a-fase-5) dejó pendiente para el LPR: un benchmark propio sobre datos del piloto. No cambia el modelo (sigue YOLOv11 + `fast-plate-ocr`): lo que cambia es el pipeline alrededor.

**Decisión** (plan aprobado, D1–D11 del plan, tal como quedaron en el código):

| # | Tema | Cómo quedó |
|---|---|---|
| 1 | Dónde vive la config | Columna **jsonb `Camera.lprSettings`**, nullable (migración `1791580000000-CameraLprSettings`). `null` = defaults del env del worker. Sigue el precedente de `guardianZones`. `PATCH /cameras/:id/lpr-settings` **reemplaza** la config, no la mezcla; `{}` la deja en `null`. Requiere `cameras.enable-ia` y es `@Auditable`. La lectura es `GET /cameras/:id/lpr-settings` con `cameras.read` |
| 2 | Qué es por cámara y qué es global | **Por cámara** (escena y política): `action` (`register` \| `access`), `direction` (`entry` \| `exit` \| `both`), `zone`, `detectorImgsz` (640/960/1280/1920), `sampleFps` (1–15), `crop` {`minWidth`, `maxWidth`, `minRatio`, `maxRatio`}, `confirmReads` (1–10). **Global, en el env del host:** `LPR_DEVICE`, `LPR_OCR_DEVICE` (hardware), `LPR_MIN_WINNER_SHARE` (0.6), `LPR_TRACK_MAX_GAP_SECONDS` (1.5) y el formato de patente. Los defaults del env reproducen el comportamiento previo (640, 1 fps, recorte 30 px / ratio 2–12): una cámara sin `lprSettings` no cambia de golpe |
| 3 | Cómo llega al worker | **Pull.** El worker llama a `GET /workers/cameras/:id/lpr-settings` (`ServiceApiKeyGuard`, condominio de la key, 404 si la cámara es ajena), que responde `{cameraId, enableLpr, lprSettings}`. Lo hace al arrancar, antes de abrir la captura, y después cada `LPR_ZONES_REFETCH_SECONDS` (60 s) en un hilo aparte. `apply_camera_settings` fusiona sobre la config **base** del env (función pura). `cfg` y el tracker se publican juntos bajo un lock, y el tracker solo se rehace si cambian N, la dirección o el hueco. **Si el backend falla, se conserva la última config válida.** La parte HTTP es `fetch_camera_json` en `lpr/api/client.py`, que comparten el Guardián y el LPR: nunca lanza, no sigue redirects y no loguea el cuerpo |
| 4 | Zona de detección | El detector ve solo el **rectángulo envolvente** de la zona, con 5 % de margen y a resolución nativa. `imgsz` se escala al recorte (`scaled_imgsz`) para que la patente conserve su tamaño en píxeles. Las cajas se re-proyectan al cuadro y se descarta toda caja cuyo **centro quede fuera del polígono**. La geometría se extrajo a `lpr/utils/zones.py` y la usa también el Guardián. **Zona fail-closed:** una zona que llega rota conserva la última válida; si nunca hubo una, `detection_blocked=True` y la cámara **no detecta nada** (con log de error) en vez de ensancharse a todo el cuadro. `zone: []` quita la zona a propósito |
| 5 | Formato de patente | Módulo puro `lpr/processor/plate_format.py`: `LLLL##` con las 18 letras (BCDFGHJKLPRSTVWXYZ) y `LL####`, con **corrección posicional** letra↔dígito según la clase de cada posición (0/O/D, 1/I/L, 2/Z, 4/A, 5/S, 6/G, 8/B). Endurecido contra textos que no son patentes: máximo 2 correcciones, a lo más 1 dígito en el grupo de letras y al menos la mitad del grupo de dígitos deben ser dígitos reales. Si empatan los dos formatos, gana el moderno. Una letra fuera del set se sustituye solo si el OCR dudó de ese carácter (conf < 0.6). Es el default de `resolve_plate`; `LPR_PLATE_REGEX` sigue siendo el override |
| 6 | Seguimiento + voto | Módulo puro `lpr/processor/plate_tracker.py`. Asocia cajas entre cuadros por distancia de centros, con un umbral proporcional al tamaño de la caja y a lo que alcanzó a moverse. Cierra el seguimiento tras 1.5 s sin ver la patente. Dentro del seguimiento hay un **voto por texto completo ponderado por `ocr_conf`**, y se **emite una vez por vehículo** cuando el ganador suma N lecturas y al menos el 60 % del peso (`winner_share`). Con `direction=both` la dirección se infiere por la tendencia del ancho (crece = entra, decrece = sale, plana = `unknown`); `entry`/`exit` la fijan. El historial por seguimiento tiene un tope de 200 |
| 7 | Qué reemplaza | Se reemplazaron `plate_sightings` + `should_confirm` (incluida la rama de 1 lectura tras 5 s), el filtro de calidad de caracteres y el gate de confianza; sus variables de env quedan declaradas sin efecto, para no romper un `.env` existente. Se mantiene el **dedupe deslizante de 120 s por patente**, que ahora se consume **solo si el POST se aceptó, o si pudo haber llegado**. Ver "POST ambiguo" abajo |
| 8 | Modo "solo registrar" | Lo aplica el **backend** (`DetectionsService.createDetection`), que es quien abre el portón. Con `action='register'` se guarda la `PlateDetection` y un `AccessAttempt` con decisión **`Registrado`**, y nada más: sin búsqueda de vehículo o visita, sin `sendDoorOpen`, sin escalar al conserje, sin `applyVisitPassage` y sin notificación. El `method` toma la dirección (`Patente - Entrada`, `Patente - Salida` o `Patente - Registro`) y `responseTimeMs` queda `null`, para que no entre en las métricas de SLA. **Fail-closed** (`isRegisterOnly`): solo `null`, `action` ausente o `'access'` conservan el control de acceso; cualquier otro valor, incluido un jsonb corrupto, se trata como "solo registrar". La salida temprana va antes de cualquier efecto |
| 9 | Regresión con datos reales | `lpr/tools/replay_eval.py` corre los clips por **el mismo camino que el worker** (`pipeline.process_frame`: zona → forma → OCR → formato → seguimiento + voto), sin POST, y compara contra un CSV de verdad terreno. Devuelve código 2 si hubo alguna patente incorrecta, así que sirve como gate. Enmascara las patentes del reporte. Los datos viven fuera del repo (`lpr/eval-data/`, ignorado) |
| 10 | UI | `GuardianZoneEditor` pasó a un **`ZoneEditor`** reutilizable, con paletas `guardian` y `lpr`. En el menú de cada cámara, **"Configurar LPR"** abre `LprSettingsDialog`, con las secciones Política, Detección, Recorte de la patente, Confirmación y la zona dibujada sobre el video en vivo; la validación es zod con `zodResolver`. Sin `cameras.enable-ia` el diálogo es solo de lectura. La trazabilidad muestra la decisión `Registrado` y la dirección del intento |
| 11 | Normalización en la ingesta | `createDetection` aplica `normalizeChileanPlate` a `dto.plate` antes de persistir y de buscar el vehículo, porque el match es por igualdad exacta. Si el texto cambia, conserva el recibido en `plate_raw`. Una patente que queda vacía responde 400 |

**Reglas transversales:**
- **Contrato compartido.** Las reglas de `lprSettings` viven en [`contracts/lpr-settings.cases.json`](../contracts/lpr-settings.cases.json): rangos, enums, pares del recorte, límites de la zona, propiedades desconocidas y `null` explícito rechazados, y casos válidos e inválidos. Lo consumen tres tests, uno por capa: el DTO del backend (`lpr-settings.contract.spec.ts`), el zod del frontend (`lprContract.test.ts`) y el worker (`test_lpr_settings_contract.py`). Si cambia una regla, cambia el archivo y las tres capas deben seguir en verde. El worker **vuelve a validar** lo que recibe (defensa en profundidad): ignora con un warning el campo inválido y no el resto, y un par del recorte incoherente se descarta solo él.
- **Mínimo de lecturas en modo acceso.** `confirmReads < 3` se rechaza cuando la acción es `access` o no se indica. La regla está en el DTO, en zod y en el worker, y solo `register` puede bajar de 3.
- **POST ambiguo.** `classify_post_exception` separa dos casos:
  - `STATUS_NOT_SENT` (DNS, conexión rechazada, timeout al conectar, TLS): se reintenta y **no** consume el dedupe.
  - `STATUS_MAYBE_SENT` (timeout leyendo la respuesta, conexión cortada a mitad): el backend pudo haber abierto el portón, así que **no** se reintenta y **sí** consume el dedupe. Es más seguro perder un evento que reabrir.

  Los POST usan `allow_redirects=False`, para que el `x-api-key` no termine en otro host.
- **Logs sin patentes.** El worker enmascara las patentes en todos sus logs con `lpr/utils/pii.py` (`AB**12`, misma regla que `maskPlate` del backend). El payload al backend sí lleva la patente real.

**Alternativas descartadas:**
- **ByteTrack para patentes.** `ultralytics` no se instala en CI (`requirements-ci.txt`), así que el seguimiento no sería testeable allí. Un tracker propio en Python puro sí lo es al 100 % y es justo el que se validó offline. El Guardián sigue con ByteTrack para personas.
- **Superresolución o preprocesado del recorte.** El benchmark probó upscale x2/x3, padding, CLAHE, sharpening y rotación con 3 modelos de OCR (210 lecturas sobre patentes de ~40 px). Ninguna combinación dio la misma lectura en dos cuadros: el OCR redimensiona todo a 128x64, y agrandar no agrega la información que el sensor y el códec no capturaron. Una superresolución aprendida suma costo y el riesgo de "inventar" caracteres, inaceptable en algo que puede abrir un portón. La palanca real es más píxeles por patente, es decir, la cámara.
- **Bajar N para ganar latencia.** Con N=2 se leyeron 7/8 con **1 incorrecta**; con N=1, 5/8 con **4 incorrectas**. Los errores del OCR están correlacionados, porque cuadros consecutivos son casi idénticos: repetir la misma lectura equivocada 2 veces es fácil. N=3 suma ~0.6 s a la latencia mediana y es el menor N sin incorrectas.
- **Columnas escalares en vez de jsonb.** Escalares darían restricciones en la BD, pero una migración por campo y un esquema rígido para algo que todavía se está calibrando. jsonb sigue el precedente de `guardianZones` y se resuelve con una sola migración. La falta de restricciones en la BD se compensa con el DTO, el contrato compartido, la revalidación del worker y el fail-closed de `isRegisterOnly`.
- **Push de la config por argv del manager.** Obligaría a reiniciar el worker en cada cambio y choca con el `already_running` del manager. Además el argv ya es deuda, porque lleva credenciales RTSP. El pull reutiliza el patrón del Guardián y aplica los cambios en caliente.

**Consecuencias:**
- ✅ Con la configuración recomendada, la evaluación pasó de **0/8 a 8/8, sin incorrectas**, con la zona dibujada o sin ella. Cada cámara se ajusta desde la UI, sin reiniciar el worker (≤ 60 s).
- ✅ Una cámara en modo `register` **no puede abrir el portón por construcción**: lo decide el backend, no el worker.
- ⚠️ La configuración recomendada (cuadro completo a 1920 y 8 fps) **requiere GPU**. En CPU, 1920 cuesta ~153 ms por cuadro, más que los 125 ms disponibles a 8 fps. La zona baja el costo. Esto condiciona el equipo edge de [D5](#d5--cloud-vs-edge-define-el-modelo-de-negocio-): el benchmark de la Fase 5 debe medirlo en el hardware candidato.
- ⚠️ **El límite es físico.** El OCR es confiable desde ~55–60 px de ancho de patente, y `porton-hd` entrega entre ~40 y ~94 px según la distancia. Para **abrir** el portón hace falta la cámara dedicada que propone D6.
- ⚠️ **La muestra es chica:** 8 pasadas, de día y con el mismo ángulo. Por la regla del 3, 0 errores en 8 es compatible con una tasa real de hasta ~37 %. Antes del piloto hay que medir de noche, con motos y con lluvia.

**Deuda (fuera de alcance):**
- Usar `direction` en el check-in/out de visitas (`applyVisitPassage`).
- Mostrar `meta.track` en `AttemptDetails`.
- WebSocket de detecciones y unificar el tipo `PlateDetection` duplicado en el frontend.
- Conflicto `ultralytics 8.3.0` vs `numpy` en `requirements.txt` (preexistente).
- Credenciales RTSP en el argv del worker (preexistente).
- Formatos de patente de moto y especiales.
- **Reconciliación periódica del manager.** Si `enableLpr` pasa a `false`, el worker solo lo deja en el log: el manager reconcilia únicamente al arrancar, así que el worker sigue corriendo hasta que alguien lo detenga.

---

## D8 — Dirección por trayectoria del vehículo y pasadas multicámara 🟢 *implementado (2026-10-21); falta gate completo y PR*
**Contexto.** Con el LPR de [D7](#d7--lpr-robusto-por-cámara--implementado-2026-10-20-falta-gate-completo-y-pr) corriendo en local sobre las cámaras reales salieron tres problemas:
- **La dirección era débil.** Se infería por la tendencia del ancho de la patente dentro del seguimiento (`plate_tracker.infer_direction`). En el portón acertó 5/8 y dejó 3 en `unknown`: falla con autos que pasan de lado o se detienen.
- **No había deduplicación entre cámaras.** El dedupe de 120 s vive en la memoria de cada worker, y cada cámara es un proceso aparte. El backend creaba siempre una `PlateDetection` y un `AccessAttempt` nuevos, sin locks. **Dos cámaras que leían a un residente casi al mismo tiempo producían dos `Permitido` y dos `sendDoorOpen`.** Benjamin lo exigió para cualquier combinación de cámaras LPR, presente o futura (por ejemplo, una de entrada y otra de salida).
- **Bug al editar la URL de una cámara.** En `CamerasPanel.tsx` el campo enmascarado no se podía editar y el submit reenviaba la URL vieja. Además, con una URL nueva el manager respondía `already_running` y el worker LPR/Guardián seguía leyendo la anterior.

**Decisión** (plan aprobado, E1–E10, tal como quedaron en el código):

| # | Tema | Cómo quedó |
|---|---|---|
| E1 | Seguimiento para la dirección | Se sigue el **vehículo**, no la patente, con **ByteTrack** de ultralytics (`lpr/processor/vehicle_tracker.py`): `model.track(persist=True, tracker='bytetrack.yaml')` con clases COCO auto, moto, bus y camión, a imgsz 640, sobre el **mismo rectángulo de la zona** que ve el detector de patentes (`pipeline.zone_crop`). Las cajas se re-proyectan al cuadro y de cada `track_id` se guarda la trayectoria del **borde inferior central** de la caja (donde el auto toca el piso), con un tope de 400 puntos y TTL de 10 s. Hay una instancia por worker, creada **solo si hace falta** (`wants_vehicle_tracking`: la cámara tiene `directionLine` válida, su dirección no está fijada en `entry`/`exit` y la detección no está bloqueada). **Sin descargas en runtime:** el modelo es el `lpr/yolo11n.pt` local (o la ruta de `LPR_VEHICLE_MODEL`); si el archivo no existe o no carga, el tracker queda `available=False` y la dirección cae a los respaldos, sin tumbar el worker. Antes de importar ultralytics se fija `YOLO_AUTOINSTALL=False` (respetando lo que defina el operador). Si la línea cambia, se descartan las trayectorias acumuladas |
| E2 | Patente ↔ vehículo | Cada lectura se asigna al vehículo cuya caja **contiene el centro de la patente** (`pipeline.assign_vehicle`); con varios candidatos gana el que contiene más área de la patente y, si empatan, la caja más chica. El `PlateTracker` asocia primero por `vehicle_id` y, de respaldo, por distancia, pero **nunca entre dos vehículos distintos**. El voto por texto de D7 (N=3, `winner_share` ≥ 0.6) no cambia: el vehículo solo aporta la trayectoria |
| E3 | Cálculo de la dirección | Lógica **pura** en `lpr/utils/direction.py` (sin cv2 ni ultralytics, testeable en CI). `lprSettings.directionLine = {from, to, exitSide}`, normalizada 0–1; `exitSide` es el lado hacia el que se mueve el vehículo al **salir**, mirando de `from` a `to`. **Cruce del segmento** (no de la recta infinita, con 5 % de tolerancia en los extremos) y **margen anti-ruido**: solo cuentan los puntos a ≥ 2 % de la diagonal del cuadro, para que el jitter de un auto detenido sobre la línea no genere cruces. Si cruza varias veces manda el último cruce. Si no hubo cruce, respaldos en orden: `motion` (desplazamiento neto sobre la normal de la línea, ≥ 15 % del ancho del cuadro), la dirección fija de la cámara (`camera`), `width` (tendencia del ancho, solo con `direction=both`, como en D7) y `none`. **Lo medido gana a lo supuesto**: con línea, el seguimiento del vehículo corre aunque la cámara tenga dirección fija, y esa dirección fija solo decide si no hubo ni cruce ni movimiento (ajuste del 2026-10-21, pedido por Benjamin) |
| E4 | Cuándo se emite | La patente se confirma con N lecturas como antes. Si la cámara tiene línea, no fija la dirección y la patente está ligada a un vehículo, la emisión **espera** hasta que el vehículo cruce la línea o hasta `LPR_DIRECTION_WAIT_SECONDS` (default 4 s, rango 0–30, solo por env). Vencida la espera emite con el mejor respaldo. Un seguimiento que se cierra mientras espera emite con lo que tiene: la lectura nunca se pierde. Al detener el worker, `flush_pending` emite las confirmadas que seguían esperando (SIGTERM se convierte en `SystemExit` para que corra), y el harness hace lo mismo al final de cada clip |
| E5 | Fuente de verdad de la dirección | El worker envía `meta.direction_source` ∈ `camera`, `line`, `motion`, `width`, `none`. Prioridad: `line` > `motion` > `camera` > `width` > `none` (lo medido gana a lo supuesto; con dirección fija `entry`, la regresión con clips reales sigue en 8/8 de dirección y 0 equivocadas). **El backend no confía en la fuente declarada** (`verifyReadingSource`): `camera` solo vale si la cámara tiene esa misma dirección fija, y `line` solo si la cámara tiene `directionLine`; si no, baja a `width`. Una lectura sin `direction_source` (worker anterior) con dirección conocida cuenta como `width` |
| E6 | Pasadas multicámara | Entidad nueva **`VehiclePassage`** (tabla `vehicle_passages`, migración `1791590000000-VehiclePassages`): las lecturas de **una patente** en **un condominio**, vistas por **cualquier cámara**, dentro de una ventana **deslizante** de `LPR_PASSAGE_WINDOW_SECONDS` (60 s) son una sola pasada. `plate_detections.passageId` enlaza la evidencia y `access_attempts.passageId` el intento, con un **índice único parcial: una pasada tiene a lo sumo un intento**, y la BD lo garantiza. Ambas FK son `ON DELETE SET NULL`. Detalle en las reglas de abajo |
| E7 | Consumidores | `GET /detections/plates/attempts` adjunta a cada intento su `passage` (dirección, fuente, `firstSeenAt`/`lastSeenAt`, `sightingCount` y las **últimas 10 lecturas** con cámara, hora, dirección, fuente e imagen; el recorte base64 solo viaja si la lectura no tiene un frame https). Son dos consultas en total, sin importar cuántos intentos haya. La herramienta del agente `consultar_accesos_recientes` pide `withPassages: false` y no las carga. El dashboard sigue contando detecciones (avistamientos) por cámara y las métricas de acceso cuentan intentos. Retención y supresión: ver [privacidad-ley-21719.md §3](modulos/privacidad-ley-21719.md#3-retención-p7-retentionservice) |
| E8 | Contrato | `directionLine` está en las cuatro capas: `backend/src/cameras/lpr-settings.ts` + DTO, `contracts/lpr-settings.cases.json`, `lpr/settings.py` y el zod del frontend. Coordenadas 0–1, largo ≥ 0.05, `exitSide` ∈ `left`/`right`, sin propiedades extra. **Contrato nuevo** [`contracts/direction-line.cases.json`](../contracts/direction-line.cases.json): fija la convención de lado (coordenadas de imagen, y hacia abajo; `cross = d.x·v.y − d.y·v.x`, `< 0` = `left`) y casos de cruce. Lo prueban el worker (`test_direction_contract.py`) y el frontend (`directionLineContract.test.ts`), para que la flecha del editor y el cálculo del worker no diverjan. El worker revalida: una línea inválida conserva la previa y, si no había, se ignora (a diferencia de la zona, no es fail-closed: sin línea solo se pierde precisión de dirección) |
| E9 | Dependencia | `lapx==0.10.0` declarado en `lpr/requirements.txt`. ByteTrack lo necesita y, sin declararlo, ultralytics lo auto-instalaba con pip en runtime (el Guardián ya dependía de eso) |
| E10 | Edición de la URL | **Frontend:** el campo muestra la máscara solo mientras no se toca; al escribir, el `value` es lo tecleado y el submit envía eso. **Backend:** en el `PATCH`, si cambia `sourceUrl` y la cámara tiene LPR o Guardián, se da de baja el worker (`unregisterCamera`) antes de registrarlo de nuevo, y el manager lo relanza con la URL nueva |

**Reglas de la pasada** (`VehiclePassagesService`):
- **Serialización.** El reclamo corre en una transacción con `pg_advisory_xact_lock(hashtext(condominio), hashtext(patente))`. Dos peticiones concurrentes de la misma patente no pueden crear dos pasadas: la primera crea y confirma; la segunda espera el lock, ve la pasada confirmada (READ COMMITTED) y queda como evidencia. Son dos claves `int4`, así que otros condominios nunca comparten clave, y una colisión de hash solo serializa de más: nunca deja pasar dos aperturas. El lock cubre solo el reclamo y el guardado del intento; la búsqueda de vehículo y visita, las notificaciones y la apertura corren fuera.
- **Líder y token.** Quien crea la pasada es el **líder** y recibe un `leaderToken` (uuid). `saveAttempt` vuelve a tomar el lock y **solo escribe si el token sigue siendo el vigente**. Únicamente si `written: true` se notifica, se abre el portón o se escala al conserje. Las demás lecturas suman `sightingCount`, mueven `lastSeenAt` y quedan como evidencia.
- **Promoción registro → acceso.** Si una cámara de **acceso** lee una pasada abierta por una de **solo registro** (`decidesAccess = false`), la promueve con un UPDATE condicional bajo el lock (solo una gana), toma el liderazgo y decide **una sola vez sobre el mismo intento**, que pasa de `Registrado` a la decisión de acceso. Si la promoción falla, `demote` la devuelve a solo registro.
- **Pasada huérfana.** Una pasada sin intento cuyo líder la tomó hace más de `LPR_PASSAGE_ORPHAN_SECONDS` (30 s) cede el liderazgo a la siguiente lectura. Un líder lento que vuelve después ya no tiene el token: no escribe ni abre. Si el líder falla antes de guardar, `release` borra la pasada (solo si sigue sin intento y con su token).
- **Dirección.** Una lectura con una fuente de mayor prioridad corrige la dirección de la pasada y, si el `method` del intento sigue a la dirección (residentes y solo registro), también el método.
- **Cuándo se parte una pasada.** Solo **`line`** puede abrir una pasada nueva dentro de la ventana: ambas direcciones conocidas y opuestas, **ambas** medidas por línea, y al menos `LPR_PASSAGE_REVERSE_MIN_SECONDS` (15 s) desde el inicio de la abierta (el auto que entra y sale enseguida). `camera` no la parte: el auto que entra y es visto por la cámara de salida del mismo portón no es una segunda pasada.
- **Variantes de OCR entre cámaras.** Dos cámaras pueden leer el mismo auto con un carácter distinto y, agrupando por texto exacto, abrir dos pasadas. Si una lectura no encuentra pasada exacta, se busca (`LPR_PASSAGE_FUZZY_SECONDS`, 30 s desde la última lectura de la pasada; `0` la desactiva) una pasada abierta del mismo condominio con una patente **del mismo largo que difiere en exactamente un carácter** (sin inserciones ni borrados) y dirección compatible (igual, o alguna `unknown`). Reglas:
  - **Solo una cámara de solo registro puede sumarse como variante.** Una cámara de acceso nunca: su lectura siempre decide por sí misma (ni siquiera busca candidatas), aunque la pasada ya esté `Permitido`. Así, si la primera lectura era errónea y se denegó, la correcta aún puede abrir, y esta ruta no puede suprimir una decisión de acceso. Por eso el default de 30 s es seguro.
  - **Ambigüedad:** si hay candidatas de patentes distintas, no se agrupa (pasada nueva).
  - **Guarda de cámara:** solo se agrupa si la cámara entrante es distinta de todas las que ya tienen lecturas en esa pasada; una variante leída por la misma cámara no se agrupa (el voto por vehículo del worker ya resuelve las variantes de un mismo auto en una cámara, así que ahí lo probable es otro auto).
  - **Solo cuenta y enlaza:** la variante suma `sightingCount`/`lastSeenAt` y enlaza la detección, pero NO cambia la dirección ni la fuente de la pasada ni el `method` del intento, y no crea intento, notificación ni apertura. Guarda en `meta.plate_variant_of_passage` el id de la pasada (no la patente, para no replicar un dato personal en `meta`).
  - **Locks** (orden fijo): 1) condominio `hashtext(condominio), hashtext('~fuzzy')`, 2) patente entrante, 3) solo si hay candidata, patente destino; luego se relee la pasada (existe, sin enmascarar, vigente y compatible). Solo `claim` toma el de condominio, así que las `claim` se serializan entre sí; `saveAttempt`/`release`/`demote` toman un único lock de patente y nunca esperan otro advisory lock, sin ciclos. Un índice parcial `(organizationId, lastSeenAt) WHERE anonymizedAt IS NULL` sirve la consulta.
  - **Privacidad (Ley 21.719):** la supresión por patente del titular de la pasada anonimiza también las lecturas enlazadas como variante a sus pasadas; la supresión de la patente de una lectura variante no enmascara la pasada si la patente de esta no es la del titular. La retención por edad no cambia.
  - **Riesgo residual:** dos autos distintos con patentes a un carácter, en cámaras distintas de solo registro y en menos de 30 s, se fusionan en la lectura de registro (que no decide acceso; el acceso lo siguen decidiendo las cámaras de acceso por su cuenta). Carrera de milisegundos aceptada: dos lecturas simultáneas de A y A' en cámaras de acceso, antes de que A guarde su intento, deciden por separado, igual que antes de esta regla.

**Alternativas descartadas:**
- **Seguir el vehículo entre cámaras (ByteTrack o ReID) en vez de usar la patente.** ByteTrack da ids locales a un stream; unirlos entre cámaras exige un modelo de apariencia (ReID), relojes sincronizados y calibración entre vistas, con más costo y otra fuente de error. La patente ya está normalizada, es lo que decide el acceso y agrupar por (condominio, patente, ventana) es determinista y auditable. ByteTrack se usa **dentro** de cada cámara, solo para la trayectoria.
- **Dirección solo por cámara fija.** Se mantiene como opción (`camera` manda), pero no sirve para una cámara que ve los dos sentidos, como `porton-hd`. Y como no mide el movimiento, no puede partir una pasada (hallazgo MEDIO de ciberseguridad, corregido).
- **Dedupe en el worker** (caché compartida entre procesos). Exige infraestructura nueva y deja la garantía fuera de quien abre el portón. La BD ya es el punto de serialización y el índice único lo hace cumplir. El dedupe de 120 s por worker sigue como primera barrera.
- **Una fila por cámara y deduplicar al leer.** Duplicaría intentos en el dashboard, el agente, el SLA y la cola del conserje, y no impide la doble apertura, que ocurre al escribir. Un intento por pasada sí.
- **`SELECT … FOR UPDATE` en vez del advisory lock.** Cuando la pasada aún no existe no hay fila que bloquear, y ese es justo el caso de la carrera.
- **Seguir con el ancho de la patente como única fuente.** 5/8 y 3 `unknown` en el portón.

**Consecuencias:**
- ✅ **Dirección 8/8, 0 equivocadas y 0 `unknown`** sobre los 9 clips del portón (antes 5/8 y 3 `unknown`): 6 por `line` y 2 por `motion`. Las patentes siguen en 8/8 y 0 incorrectas. Detalle en [modulos/vision.md](modulos/vision.md#dirección-por-trayectoria-bytetrack--línea).
- ✅ **Nunca dos aperturas por pasada.** Probado contra Postgres real: 10 POST simultáneos de la misma patente dan 1 pasada, 1 intento y 1 apertura; una huérfana con un líder lento da 1 apertura.
- ✅ La trazabilidad muestra la dirección, su fuente y "Cámaras que vieron este paso", con la imagen de cada una.
- ✅ Las cámaras se reapuntan desde la UI y el worker toma la URL nueva.
- ⚠️ **Costo.** Con el tracker de vehículos, ~33–48 ms por cuadro en GPU (antes ~13–21). En CPU o en una RPi es un segundo modelo por cuadro: hay que medirlo en el benchmark de la Fase 5 (D5). Sin línea configurada no corre.
- ⚠️ **Latencia.** La espera de dirección sube la mediana a ~4.6 s (máximo 6.5 s), frente a 4.2–4.3 s en D7.
- ⚠️ **La muestra sigue siendo chica** (8 pasadas, de día, un ángulo; regla del 3). Que 2 de 8 se resolvieran por `motion` dice que la posición de la línea importa: debe atravesar el tramo que el auto recorre completo dentro de la zona.

**Riesgos y deuda:**
- **Costo en CPU/RPi** del tracker de vehículos (ver arriba). Opciones si no alcanza: bajar su fps o resolución, o no configurar línea en esa cámara (cae a `width`).
- **Ventana de visitas ante un líder lento.** La transición de la visita (`applyVisitPassage`: check-in o check-out) ocurre **antes** de `saveAttempt`. Si el líder tarda más de `LPR_PASSAGE_ORPHAN_SECONDS`, otra lectura toma la huérfana y también decide; el token garantiza una sola apertura, pero la visita podría recibir dos transiciones. Pendiente: aplicar la transición después de ganar `saveAttempt`, o condicionarla al token.
- **Reconciliación del manager** (deuda de D7). El relanzamiento por cambio de URL depende de que el `PATCH` alcance al manager; si estaba caído, el worker sigue con la URL vieja hasta que se reinicie.
- **Re-registro con `CAMERAS_STRICT_REGISTRATION=true`.** La rama estricta del `update` (transacción con MediaMTX) no notifica al manager, así que E10 solo cubre la rama por defecto.
- **Patente mal leída en una cámara.** Crea una pasada aparte con la patente equivocada. No abre dos veces la misma patente, pero el voto N=3 de D7 sigue siendo la defensa contra lecturas erróneas.
- **Supresión inmediata con la pasada abierta.** Si se suprime una patente mientras su pasada sigue dentro de la ventana, se anonimizan las detecciones pero no `vehicle_passages.plate`, y como la detección ya quedó anonimizada, ninguna corrida posterior vuelve a esa pasada. Es un caso borde (ventana de 60 s), pendiente de cerrar con un barrido propio de pasadas.

---

## D9 — Voto de patente por vehículo y seguimiento robusto 🟢 *implementado (2026-10-21)*
**Contexto.** En vivo, un mismo vehículo (un solo id de ByteTrack) produjo **dos emisiones con 9 s de diferencia**, con textos que diferían en el último carácter (una lectura errónea y luego la correcta), cada una con `reads=3 votes=3 share=1.0`. La causa: la unidad de voto de [D7](#d7--lpr-robusto-por-cámara--implementado-2026-10-20-falta-gate-completo-y-pr)/[D8](#d8--dirección-por-trayectoria-del-vehículo-y-pasadas-multicámara--implementado-2026-10-21-falta-gate-completo-y-pr) era la pista de la **patente**, que se cerraba tras `LPR_TRACK_MAX_GAP_SECONDS` (1,5 s) sin verla. La siguiente lectura del mismo auto abría una pista nueva que votaba sola y emitía otra vez, y el dedupe del worker (`emitted_cache`) compara solo por texto exacto, así que no lo cubría.

**Decisión** (plan aprobado, V2–V10):

| # | Tema | Cómo quedó |
|---|---|---|
| V2 | Seguimiento siempre activo | El `VehicleTracker` corre mientras el modelo esté disponible, con o sin línea de dirección (solo se apaga si la detección está bloqueada). La línea sigue sirviendo solo para la dirección. Sin modelo se degrada como antes (un log) y no hay voto por vehículo |
| V3 | Configuración propia de ByteTrack | `lpr/processor/bytetrack_vigilia.yaml` con los umbrales explícitos (los defaults de ultralytics). `track_buffer = ceil(LPR_VEHICLE_LOST_SECONDS × sample_fps)` (mínimo 1): se resuelve al iniciar y se escribe a un yaml temporal (nombre por contenido, escritura atómica) que se pasa en `tracker=`. Si cambia el `track_buffer` efectivo (`sample_fps`), el worker **no recarga el modelo**: reconfigura **en sitio** el tracker de ultralytics (`track_buffer`, `max_time_lost` y `reset()`, sin tocar los callbacks: borrar `predictor.trackers` registraría otro par y ByteTrack avanzaría 2 cuadros por llamada). Los ids canónicos salen de un contador interno monotónico (nunca repite, ni tras un reinicio); las pistas confirmadas pendientes se emiten y el resto se cierra. El yaml vive en `<tmp>/vigilia-lpr/` (0700), escrito con `mkstemp` (0600) y `os.replace` atómico |
| V4 | Reenganche de ids | ByteTrack puede abrir un id nuevo para el mismo auto (oclusión, baja confianza). Si nace un id crudo y otro se perdió hace ≤ `LPR_VEHICLE_RELINK_SECONDS` (2 s), el nuevo **hereda el id canónico** si su centro cae a ≤ 1 diagonal de la última caja del perdido, el área está entre 0,5× y 2× y la clase coincide. Además el borde inferior de la caja nueva debe caer a ≤ 1 diagonal de la posición **predicha** del perdido (última posición + velocidad media × tiempo perdido); solo cuenta la predicha, a propósito: un auto que frena justo antes de perderse puede no reengancharse y dar una segunda emisión (si el texto coincide la filtra el dedupe por texto), y se prefiere eso a mezclar los votos de dos autos (igual con el cambio de id de un vehículo ya consumido). Guardas: nunca se hereda un id que sigue vivo en el mismo cuadro ni uno cuyo vehículo ya **emitió** (consumido: el auto que aparece donde se fue otro no es el mismo), gana el candidato más cercano y un id perdido se hereda **una sola vez**. Dos ids crudos vivos en un cuadro nunca comparten canónico: si el viejo reaparece, lo conserva el heredero y el viejo recibe un canónico nuevo del contador Trayectorias, asociación y voto usan ids canónicos; se guardan los ids crudos por canónico como telemetría |
| V5 | Tolerancia de asociación | Si el centro de la patente no cae en ninguna caja de vehículo, se reintenta con las cajas ampliadas 10 % por lado. Las reglas de desempate no cambian |
| V6 | Una pista por vehículo | Una lectura con vehículo se acumula en **la** pista de ese vehículo, que no se cierra por el hueco de la patente mientras el vehículo esté vivo (siga en `paths`, es decir, sin expirar por el TTL de 10 s). Una pista que nació sin vehículo y luego recibe uno lo adopta o, si ya existe la del vehículo, se fusiona en ella. Las lecturas sin vehículo conservan la asociación por distancia y el cierre por hueco |
| V7 | Vehículo consumido | Tras emitir, el vehículo queda **consumido**: sus lecturas posteriores (también pasado el hueco) nunca emiten otra vez. Siguen votando solo para avisar: si cambia el ganador con ≥ N votos y participación ≥ 0,6 se registra un WARNING *posible lectura corregida* (patentes enmascaradas) y no se reenvía nada |
| V8 | Texto decidido al emitir | N lecturas siguen siendo la puerta para confirmar que hay patente. Si al confirmar la participación del ganador es < 0,8 y el vehículo sigue vivo, se espera hasta `LPR_VOTE_SETTLE_SECONDS` (1 s) por más lecturas (se emite antes si la participación llega a 0,8). Convive con la espera de dirección de D8: se emite cuando ambas se cumplen o vencen sus plazos. La evidencia (cuadro y caja) es la de la mejor lectura del texto **final** |
| V9 | Sin dedupe por texto parecido | El `emitted_cache` por texto no cambia. Un dedupe difuso (distancia de edición) fusionaría patentes distintas de autos distintos que difieren en un carácter, justo lo que la regla de 120 s por texto exacto evita; el caso real se corrige en el origen, con una sola emisión por vehículo |
| V10 | Telemetría | `meta.track` suma `vehicle_uid` (canónico), `vehicle_ids` (crudos), `reads` (total del vehículo) y `settled` (si usó la espera). Las claves previas no cambian |

**Congelar el texto tras el asentamiento** (`LPR_VOTE_FREEZE_AFTER_SETTLE`, por defecto `true`). El diseño inicial dejaba votar también las lecturas de la espera de dirección. En el replay con la zona del portón esa variante dio **1 patente incorrecta**: el OCR leía bien (W) en las primeras lecturas y se sesgaba (H) en las tardías, con el auto más cerca; ganó el texto equivocado con 10 de 16 votos. Antes, el candidato quedaba fijo al confirmar. Con el freeze, el texto se decide con las lecturas hasta la confirmación más la ventana de asentamiento, y las de la espera de dirección solo alimentan el WARNING de corrección. Con `false` votan todas.

**Evidencia** (replay de las 8 pasadas del portón, 1920 / 8 fps / N=3, misma línea y zona de [D8](#d8--dirección-por-trayectoria-del-vehículo-y-pasadas-multicámara--implementado-2026-10-21-falta-gate-completo-y-pr)):

| | T1 base (sin zona) | D9 con zona, votan todas las lecturas | **D9 con zona + freeze (defecto)** |
|---|---|---|---|
| Patentes correctas / incorrectas | 8/8 / 0 | 7/8 / **1** | **8/8 / 0** |
| Dirección correcta | 8/8 | 7/7 | **8/8** |
| Emisiones duplicadas | 0 | 0 | **0** |
| Pasadas con un solo id | 8/8 | 8/8 | **8/8** |
| Lecturas asociadas a un vehículo | 97,8 % | 100 % | **100 %** |
| Latencia mediana / máx. | 8,2 / 9,5 s | 7,9 / 9,2 s | **8,2 / 10,5 s** |
| ms por cuadro (de ellos, tracker) | 28,6 (12,5) | 35,0 (13,4) | **42,4 (16,4)** |

La latencia máxima sube ~1 s por la espera de asentamiento; los ms por cuadro varían con la carga de la GPU y no son del todo comparables entre corridas. Sin zona, D9 también da 8/8.

**Barrido de umbrales de ByteTrack** (con zona y freeze, 3 configuraciones): los defaults (`track_high_thresh` 0,5 / `new_track_thresh` 0,6) dan 8/8 sin fragmentación; `0,4 / 0,5` da lo mismo pero crea muchos más ids fantasma (ids hasta 33 frente a 18), sin beneficio; `0,3 / 0,4` **regresa**: una pasada se fragmenta en 2 ids y emite un duplicado. Se dejan los defaults.

**Variables de entorno nuevas** (solo `lpr/settings.py`, no por cámara; documentadas en `lpr/.env.example`):

| Variable | Defecto | Efecto |
|---|---|---|
| `LPR_VEHICLE_LOST_SECONDS` | 3,0 | Segundos que ByteTrack conserva un vehículo perdido (`track_buffer = ceil(s × sample_fps)`) |
| `LPR_VEHICLE_RELINK_SECONDS` | 2,0 (0 = apagado) | Ventana para que un id nuevo cercano herede el canónico de uno perdido |
| `LPR_VOTE_SETTLE_SECONDS` | 1,0 (0 = apagado) | Espera máxima por más lecturas si la participación al confirmar es < 0,8 |
| `LPR_VOTE_FREEZE_AFTER_SETTLE` | `true` | El texto se decide sin las lecturas de la espera de dirección |

**Consecuencias:**
- ✅ Una emisión por vehículo aunque la patente desaparezca más de 1,5 s; ya no depende de que el dedupe por texto coincida.
- ✅ Sin regresión de patentes ni de dirección sobre las 8 pasadas, con 100 % de lecturas asociadas.
- ⚠️ **Costo.** El modelo de vehículos corre ahora en todas las cámaras, no solo en las que tienen línea: ~13–18 ms por cuadro extra en la GPU. En CPU o RPi hay que medirlo en el benchmark de la Fase 5 (D5).
- ⚠️ **Un error de lectura temprano ya no se corrige.** Si las N primeras lecturas concuerdan mal (participación 1,0) se emite ese texto; solo queda el WARNING. El asentamiento ayuda únicamente cuando la participación inicial es < 0,8.

**Riesgos y deuda:**
- **Noche y segunda cámara sin validar.** Todo el replay es de día y de un ángulo. Los valores de reenganche (2 s, 1 diagonal) y `LOST_SECONDS` son los de partida, no calibrados con tráfico denso ni con baja visibilidad.
- **TTL de 10 s.** Una pista con vehículo puede seguir abierta hasta 10 s después de la última lectura; no hay riesgo de re-emisión (el vehículo está consumido), pero sí de acumular lecturas de otro auto si se reutilizara el id (ByteTrack no lo hace).
- **Costo de GPU/CPU** del seguimiento siempre activo (ver arriba).
- **Plan de validación.** Repetir el replay con los clips nocturnos y los de Estacionamiento 03 que se están grabando, y ajustar `LOST_SECONDS`/`RELINK_SECONDS` si aparece fragmentación (una misma pasada, por ejemplo `XX**NN`, con dos ids).

## D10 — Giro del recorte de la patente (`plateRotationDeg`) 🟢 *implementado (2026-10-22)*

**Contexto.** En la cámara del portón (`porton-hd`) las patentes aparecen inclinadas ~15–30° y el OCR (`cct-s-v1-global`) espera patentes horizontales. El análisis de la mañana del 2026-10-22 mostró confusiones sistemáticas W→H, T→L, Z→2 y B→8.

| # | Decisión | Elegido |
|---|---|---|
| 1 | Dónde se corrige | **Por cámara**, en `lprSettings.plateRotationDeg` (número, -45 a 45, decimales permitidos; ausente o 0 = sin giro; `null` se rechaza). Es la escena de cada cámara: Estacionamiento 03 no lo necesita y se queda en 0. Contrato en las cuatro capas (`contracts/lpr-settings.cases.json`, DTO del backend, zod del frontend, `apply_camera_settings` del worker). Un valor fuera de rango o no numérico no se aplica |
| 2 | Qué se gira | Solo el **recorte que va al OCR** (`lpr/utils/images.py::rotated_plate_crop`): se rota una región alrededor de la caja (lado = su dimensión mayor, para no cortar esquinas) con `getRotationMatrix2D` y se recorta de vuelta a la extensión propia de la placa (se resuelve `W`, `H` de `bw = W·cos t + H·sin t`, `bh = W·sin t + H·cos t`). Positivo = antihorario (convención OpenCV). El **filtro de forma** y la **caja de evidencia** siguen usando la caja original del detector; `deg = 0` devuelve exactamente el recorte de siempre |
| 3 | Valor para el portón | **15°**. Replay de las 24 pasadas de la mañana del portón (config del portón, GPU): 0° = 20 correctas / 0 incorrectas; 10° = 21 / 1; **15° = 22 / 0**; 20° = 23 / 1 (un sesgo H→R consistente, 12 de 14 votos). Se prefiere 0 incorrectas a una correcta más. Regresión: los 8 pasos diurnos siguen 8/8 con 0 incorrectas y dirección 8/8; Estacionamiento 03 con 0° no cambia (21/1/3 con el recorte vigente, 23/1/1 con `60,250,0.8,6`) |

⚠️ **Riesgos.** Con una camioneta con logo en la caja el giro hizo legibles textos del logo como "patentes" (empate de votos que impidió la emisión en una pasada a 15°). El ángulo se calibró con 24 pasadas de una sola mañana; conviene revisarlo si cambia el montaje de la cámara. La herramienta de replay lo prueba con `--plate-rotation DEG`.


## D12 — Modo reposo del LPR (CPU compartida) 🟢 *implementado (2026-10-25); flag apagado por defecto*

**Contexto.** El worker LPR decodificaba el 100 % del stream HD (HEVC 1080p, 25 fps, keyframe cada 2 s) con `cv2.VideoCapture` y analizaba 8 fps todo el día, aunque un auto pasa solo unos pocos % del tiempo. En un VPS compartido (CAX31, 8 vCPU ARM) eso consume CPU que necesitan el backend, el agente y los demás workers. Objetivo: que el LPR cueste casi nada mientras no pasa nadie, sin perder el inicio de ningún paso.

| # | Decisión | Elegido |
|---|---|---|
| 1 | Cómo se mira la escena en reposo | **Sub-stream 640×360** (la misma ruta sin `-hd`, derivada de la URL HD) decodificado y muestreado a **2 fps** (`LPR_REST_SUB_FPS`). Sin sufijo `-hd` o sin PyAV, el modo no arranca |
| 2 | Qué se hace con el HD en reposo | Se **demuxa sin decodificar** (PyAV) a un **anillo de paquetes** (`PacketRing`) alineado a keyframe, que cubre ≥ 5 s (≥ 2 GOPs; `LPR_REST_RING_SECONDS`) y está acotado por bytes. Un GOP gigante vacía el anillo y se espera el próximo keyframe |
| 3 | Pre-filtro | `ChangeDetector`: diferencia de cuadros (160×90, gris) dentro del rectángulo de la zona. Solo corre YOLO si hay cambio (≥ 1,5 % de píxeles), hasta 2 s después del último cambio, o en una ráfaga de 2 cuadros cada 5 s |
| 4 | Qué cuenta como disparo | `MotionGate` sobre las cajas de un `yolo11n` propio (`VehicleBoxDetector`): borde inferior central dentro de la zona, alto ≥ 12 % del cuadro y desplazamiento > 3 % del ancho. El movimiento se mide contra cajas **estáticas de verdad** (vistas quietas dos veces en ≤ 1,5 s), no contra la estela de otros autos; no usa tracker porque a 2 fps ByteTrack pierde el id |
| 5 | Activación | Se decodifica el HD **desde el último keyframe del anillo** (no se pierde el inicio del paso) y se sigue en vivo. Los cuadros del anillo se muestrean **por timestamp** con el `FrameScheduler` de siempre y esperan al cuadro anterior en vez de descartarse |
| 6 | Vuelta a reposo | Tras `LPR_REST_IDLE_SECONDS` (4) sin vehículo en movimiento en la zona (sub-stream **o** seguimiento HD), se llama a `flush_pending()` y se deja de decodificar el HD. El reloj del pipeline comprime los huecos de reposo (puente ≥ 1 s), así un auto estacionado en la zona no se re-emite en cada activación |
| 7 | Red de seguridad | Un cambio grande (≥ 3 %) y **sostenido** (2 chequeos seguidos) activa aunque YOLO no devuelva cajas. Cuesta alguna activación de más |
| 8 | Fallbacks | Con `LPR_REST_MODE` apagado, sin `-hd`, sin PyAV, sin modelo de vehículos, o si la **primera** apertura del sub-stream o del HD falla (p. ej. 400 por `maxReaders`): bucle de captura normal, reabriendo cv2 si hizo falta, con un WARNING. Una caída posterior sigue con reconexión con backoff y `exit(1)` para el supervisor, como hoy |

**Evidencia (replays con GPU, normal vs reposo; datos reales solo en el scratchpad).**

| Conjunto | Normal | Reposo | Tiempo activo |
|---|---|---|---|
| Mañana, Portón (24 pasadas) | 22 correctas / 0 incorrectas / 2 perdidas | idéntico | 27 % |
| Mañana, Estacionamiento 03 (25 pasadas) | 23 / 1 / 1 | idéntico | 33 % |
| 9 clips diurnos | 8 de 8, dirección 8 de 8 | 8 de 8, dirección 8 de 8, latencia mediana 8,3 s contra 8,2 s | 36 % (2523 de 6960 cuadros) |
| Nocturno (20 episodios de movimiento real, 16 clips) | — | activó con 17; la primera caja de patente sobre un vehículo en movimiento quedó cubierta en 10 de 11 | 25 % |

Las emisiones (texto y dirección) coinciden en los 83 clips de la mañana. Los clips ya son eventos con 30 s de margen, así que en producción el % activo será bastante menor. De noche las lecturas son ~0 en ambos modos: lo medido es la cobertura del disparo.

**CPU en reposo (smoke en vivo, sub-stream del portón, 50 s).** Demux ~0,004 cores; decodificar el sub-stream ~0,02 cores; con YOLO en CPU de esta máquina (Windows, no ARM) y el pre-filtro: **0,15 cores** (sin pre-filtro, 1,3–1,45). Se midió antes de agregar la retención de 2 s y la ráfaga de refresco, por lo que el valor actual puede ser algo mayor.

**Limitaciones (aceptadas).**
- No hay detección de HD congelado (imagen repetida): solo los timeouts de lectura del demux. El sub-stream sí la tiene.
- Calentamiento: un auto detenido en la zona al arrancar el worker (o al cambiar la zona) se aprende como estático durante ~1 s y no dispara; uno que ya se movía puede tardar ~1 s.
- Un auto que se arrastra a menos de ~3 % del ancho cada 0,4 s no dispara.
- La red de seguridad puede activar de más (viento, personas).

**Riesgos abiertos.**
- Vehículos lejanos y pequeños (≈ 56×38 px en el sub-stream) no los ve YOLO ni el cambio de píxeles: 2 episodios nocturnos sin activación; en modo normal tampoco produjeron caja de patente.
- Un caso nocturno con una caja de patente ~2 s antes de la activación (se perdería esa caja, no la pasada).
- Umbrales del pre-filtro calibrados con una escena del portón; falta validar de noche con IR y en el VPS ARM, y medir el CPU en reposo allí.
- La rueda `av==19.0.2` debe confirmarse en ARM64. `cli.py` abre primero un `cv2.VideoCapture` HD que el worker suelta antes de abrir PyAV; hay una conexión extra transitoria contra el límite de lectores del relay.

**Cómo activarlo y qué vigilar.** `LPR_REST_MODE=true` en el env del worker (por defecto `false`), con la URL HD terminada en `-hd` y PyAV instalado. Probar primero en una sola cámara. En el log, cada 60 s aparece una línea `Reposo: estado=… activo=…% de 60s hd_decodificados=… sub_decodificados=… activaciones=…`; revisar que el % activo sea bajo y que no haya activaciones sin vehículo en bucle, y los avisos `Reposo -> ACTIVO` / `ACTIVO -> reposo`. Un WARNING al arrancar indica que cayó al bucle normal (sin sub-stream, sin PyAV, sin modelo o apertura fallida). Variables en [`docs/modulos/vision.md`](modulos/vision.md).

---

## D11 — Guardián: reglas puras, IA asíncrona y presupuesto 🟢 *implementado (2026-10-22, rama `feature/guardian-people-vision`); falta medir con verdad terreno y PR*

**Contexto.** El Guardián (intrusión y merodeo de personas) perdía avisos y no se podía medir:
- `POST /anomalies` esperaba a GPT-4o y el worker cortaba a los 10 s (31 de 50 envíos con timeout el 21-oct);
- el merodeo ignoraba las zonas y el motion gating lo dejaba ciego con la persona quieta;
- ByteTrack cambiaba el id y se re-disparaban alertas o el contador volvía a cero;
- las anomalías no se podían revisar y `isFalsePositive` de la IA se tiraba;
- las reglas vivían mezcladas con captura y red, sin tests ni forma de comparar cambios.

**Decisión.**
- **Reglas puras.** `GuardianRules` (`lpr/processor/guardian_rules.py`) no hace I/O: recibe detecciones con un reloj inyectado. `GuardianPipeline` (gating + YOLO + reglas) lo comparten el worker y el replay (`lpr/tools/guardian_replay.py`), así que lo medido es lo desplegado.
- **Zonas tipadas** `{points, type: intrusion|loitering, loiterSeconds}`, con el formato legacy aceptado y normalizado al guardar.
- **Intrusión por cualquier punto de la caja** (cabeza, centro o pies).
- **No re-disparar:** cooldown por track y por (zona, tipo) con supresión espacial (**20 s para intrusión, 60 s para merodeo**), más re-enlace de tracks perdidos ≤ 5 s.
- **Gating con retención** para no cegar el merodeo.
- **IA asíncrona:** el backend guarda con `aiStatus='pending'`, responde 201 y analiza en segundo plano (fire-and-forget con `.catch`), con timeout de 20 s, y emite `security:anomaly_updated`. Un barrido marca `failed` los `pending` huérfanos.
- **Presupuesto de IA:** tope global de 3 análisis en vuelo, token bucket por condominio (`AI_VISION_RATE_PER_MINUTE`, 10) y tope diario (`AI_VISION_DAILY_CAP`, 300). Excedido, la anomalía se guarda igual con `aiStatus='skipped'`: perder el análisis es mejor que perder el aviso.
- **Revisión humana:** `status` de la anomalía con permiso propio `anomalies.resolve` (Administrador y Conserje; en la operación real quien revisa es el Administrador). `ANOMALY_TYPES` en lista blanca en la ingesta, porque el tipo se interpola en el prompt de Vision.

**Alternativas descartadas.**
- **Intrusión solo por pies o por pose.** Descartada por Benjamin: hay cámaras de muro donde los pies no se ven. Se acepta el costo en falsas alarmas (una cabeza que asoma por el borde de una zona).
- **Reconocimiento facial para distinguir residentes de intrusos.** Descartado por Benjamin tras el deep research (**superado en sombra por la actualización de 2026-12-11, ver abajo**): la Ley 21.719 trata el rostro como dato biométrico (sensible), hay problemas de licencias de los modelos y la precisión en cámaras de exterior es insuficiente.
- **Esperar a la IA en el POST con un timeout mayor.** Sigue atando el aviso a la latencia de un tercero y mantiene abiertas las conexiones del worker.
- **`@Cron` para el barrido.** Un `@Cron` en un provider con dependencias request-scoped se descarta en silencio; se usa `setTimeout` + `unref`, como el resync de MediaMTX.
- **Presupuesto en BD o en Redis.** Más infraestructura para una red de contención de costo; en memoria alcanza mientras haya un solo proceso.
- **ReID entre cámaras o por apariencia** para el cambio de id: más costo y otra fuente de error; se usa re-enlace espacial y temporal por cámara.

**Consecuencias.**
- ✅ El aviso ya no depende de OpenAI; la IA se ve como "Analizando…" y luego se completa.
- ✅ Cada cambio de reglas se puede comparar antes/después con el replay.
- ⚠️ **Sin cifras de precisión.** No hay verdad terreno aún; la Fase 0 del plan la produce.
- ⚠️ **Dos personas juntas = una alerta por 20 s (intrusión) o 60 s (merodeo)** (supresión espacial por (zona, tipo)). La cifra de intrusión se midió con verdad terreno de 71 clips de Acceso a 1 fps: con 60 s, 33/54 intrusiones (29 falsas alarmas); con 30 s, 37/54 (34); con **20 s, 44/54 intrusiones y 41 falsas alarmas**, frente a **48/54 y 65** de las reglas anteriores (9 duplicados del legacy contra 1 con 20 s). Con 60 s se suprimía la entrada real de visitas que antes esperaron pegadas a la reja.
- ⚠️ **Despliegue ordenado:** el worker nuevo antes o junto con el backend; las cámaras con zonas legacy pierden el merodeo hasta marcar una zona como Merodeo.
- ⚠️ El presupuesto vive en memoria: se reinicia con el proceso y no se comparte entre instancias.
- ⚠️ La foto y el texto de la IA salen a OpenAI: ver [privacidad §9](modulos/privacidad-ley-21719.md).

**Pendiente (fuera de esta decisión).** Horarios por zona, rol de cámara, cascada de IA, correlación con el conserje digital. La bitácora peatonal quedó en [D13](#d13--bitácora-peatonal-línea-de-paso-y-tabla-propia). **Sin interruptor de IA por condominio:** Benjamin decidió (2026-10-28) mantener el análisis encendido como antes; el control es el presupuesto por condominio y el DPA con OpenAI sigue pendiente.

**Actualización 2026-12-11 (entrega 3.C): el reconocimiento facial deja de estar descartado, solo en sombra.** La alternativa «Reconocimiento facial para distinguir residentes de intrusos» se descartó en octubre; desde la entrega 3.B ([biometría](modulos/biometria.md)) el residente registra su rostro con consentimiento explícito y la 3.C lo usa **en sombra**. Decisión de Benjamin:
- **Alcance: piloto académico, en sombra, sin efecto.** El worker compara a quien cruza una cámara en nivel `shadow` (`guardianFaceMode`) contra los rostros registrados y manda el resultado con el paso. El backend lo guarda en `face_identifications` y **solo lo lee la revisión de la administración** (`biometrics.review`, solo Administrador). No abre puertas, no notifica, no decide nada, y las lecturas normales del paso (que ve el Conserje) no traen nada de esto. Ponerlo en `shadow` exige `cameras.enable-ia` **y** `biometrics.manage`, y el interruptor `FACE_ENROLLMENT_ENABLED` encendido (409 si no). La galería de vectores exige una llave de servicio con el permiso propio `face:gallery`, que solo emite el super-administrador, y cada entrega completa se audita (solo metadatos). Confirmar una identificación exige una persona con rostro registrado, y revocar borra los resultados asociados.
- **Minimización.** De quien no es identificado no se guarda a qué residente se parecía: solo que no hubo identificación y números de parecido. El código de rostro de una persona no registrada se calcula en memoria en el worker y se descarta; nunca llega al backend. Los resultados se borran con la foto del paso (`RETENTION_IMAGES_DAYS`) y se desvinculan de la persona al revocar, deshabilitar, anonimizar o suprimir.
- **Para qué.** Medir con revisión humana (confirmar a mano) cuánto acierta el sistema, calibrar el umbral con datos del piloto y detectar rostros duplicados entre cuentas. Sin esas cifras no hay base para decidir nada más.
- **Condiciones para pasar a MOSTRAR el resultado a alguien (conserje, residente) o a darle algún efecto**, todas necesarias y ninguna implementada: (1) cifras de la revisión con volumen suficiente y umbral calibrado, incluyendo falsas identificaciones; (2) los controles de [biometría §6](modulos/biometria.md#6-para-la-política-de-privacidad) (verificación presencial del enrolamiento, vivacidad, duplicados resueltos, plazo de respaldos); (3) aviso visible en el acceso y política de privacidad con el texto exacto de la autorización; (4) opinión jurídica sobre la base de licitud para comparar a personas que **no** se registraron; (5) una decisión nueva y explícita de Benjamin y, para `identify`, una versión nueva del texto de la autorización. **Nunca abrir solo por rostro.**
- **Pendientes operativos antes del piloto real:** aviso visible en el acceso, empezar con voluntarios y esa opinión jurídica.

---

## D13 — Bitácora peatonal: línea de paso y tabla propia 🟢 *implementado (2026-12-04, rama `feature/guardian-pedestrian-log`); falta medir con verdad terreno y PR*

**Contexto.** Quien administra el condominio quiere saber cuántas personas entran y salen por una puerta y a qué hora, con una foto de respaldo para auditar. El Guardián ya sigue personas, pero solo emite anomalías (intrusión y merodeo) por `POST /anomalies`: cada una pasa por la IA de visión, consume su presupuesto, se emite por WebSocket y se revisa a mano. Una persona que entra por la puerta de siempre no es una alerta.

**Decisión.**
- **Línea con sentido, no zona.** La cámara guarda una **línea de paso** (`Camera.guardianPassageLine`, jsonb nullable; `null` = sin bitácora) con la misma forma y validación que `lprSettings.directionLine` (`{from, to, exitSide}`, 0–1, largo ≥ 0,05; `exitSide` = lado que queda afuera). El worker registra un paso cuando el recorrido de una persona cruza el segmento y deduce `entry`/`exit` del lado.
- **Tabla propia** `pedestrian_passages`, fuera del canal de anomalías: id, `organizationId`, `cameraId`, `direction`, `crossedAt`, `trackId`, `confidence`, `snapshotJpegB64`, `createdAt`. Sin IA, sin WebSocket, sin notificaciones, sin estado de revisión.
- **`cameraId` = id real (UUID) de la cámara**, con FK `ON DELETE CASCADE`. La ingesta acepta el UUID o el `mountPath` (y el sufijo `_guardia` del worker) pero siempre guarda el UUID: el mountPath cambia al renombrar la cámara y el listado quedaría huérfano. La cámara se resuelve acotada al condominio de la API key; ajena o inexistente = 403, sin guardar.
- **`timestamptz` en todo** (`crossedAt` y `createdAt`). `anomaly_events.timestamp` es `timestamp` sin zona y desfasa +3 h contra `now()`; no se repite. La ingesta recibe `crossedAt` en milisegundos epoch (entero) y acepta de 24 h atrás a 5 min adelante del reloj del servidor.
- **Ingesta defensiva.** `POST /pedestrian-passages` con la API key de servicio, DTO estricto (claves desconocidas = 400), snapshot solo JPEG en base64 de hasta 600.000 caracteres, límite de body de **1 MB** (verificado con la key antes de leerlo, como las otras rutas de ingesta) y rate limit **60 pasos por minuto por API key** (`pedestrian-passage-ingest`; el tracker pasó a contar por `key:<keyId>` en las rutas con service key). Un paso pesa hasta ~450 KB y un worker con un bug no debe poder llenar la BD; `/anomalies` y `/detections/plates` no tienen tope propio.
- **Lectura** con sesión humana, `detections.read` y alcance por condominio (un residente sin `condominium.view-all` no ve nada): `GET /pedestrian-passages` (misma paginación que `/anomalies` y filtros `cameraId`, `direction`, `from`, `to`; sin foto), `GET /pedestrian-passages/stats` y `GET /pedestrian-passages/:id` (con la foto).
- **Retención** con las variables existentes: la foto a `RETENTION_IMAGES_DAYS` y la fila a `RETENTION_ANOMALIES_DAYS` (ver [privacidad §10](modulos/privacidad-ley-21719.md)).
- **Despliegue.** Dos migraciones (`AddGuardianPassageLine` y `PedestrianPassages`) que corre `docker-entrypoint.sh` antes de arrancar el servidor. Orden: backend primero, después el worker y el frontend; el worker nuevo contra un backend viejo no manda pasos (no recibe `passageLine`) y el backend nuevo con un worker viejo no recibe ninguno.

**Alternativas descartadas.**
- **Guardar el paso como anomalía** (`anomalyType: 'passage'`). Reutiliza el endpoint, pero cada paso consumiría el presupuesto de IA y su rate limit, saldría por WebSocket al panel del conserje como si fuera una alerta, entraría al flujo de revisión y a la retención de 90 días, y mandaría la foto de cada persona que entra a OpenAI. Mezclar un registro rutinario con las alertas ensucia las dos cosas.
- **Zona de entrada y zona de salida** (dos polígonos). Un polígono da presencia, no sentido: el sentido sale de en qué orden se pisan dos zonas, que falla si la persona se detiene o la cámara solo ve una. La línea orientada ya existe para el LPR (D8), tiene su editor y su contrato de geometría.
- **Contar sin foto.** Más liviano y menos sensible, pero no se puede auditar un conteo dudoso. Se prefirió la foto con retención de 30 días, la misma que las demás imágenes.
- **Identificar a la persona** (reconocimiento facial, ReID) para no contar dos veces. Descartado como en D11 para el conteo (la identificación solo existe en sombra, ver la actualización de D11): dato biométrico bajo la Ley 21.719.
- **`cameraId` varchar sin FK** (como `anomaly_events`). Deja pasos huérfanos al borrar una cámara y obliga a resolver el nombre sin garantía.

**Consecuencias.**
- ✅ El conteo no depende de OpenAI, no consume presupuesto de IA y no ensucia el feed de alertas.
- ✅ Una cámara sin línea no cambia de comportamiento.
- ⚠️ **Es un conteo de cruces, no de personas:** si alguien duda en el umbral puede registrar varios pasos (el worker lo acota con un cooldown por track de 10 s) y dos personas pegadas pueden contar como una. Falta medirlo con verdad terreno.
- ⚠️ El contador del rate limit vive en la memoria del proceso: se reinicia con él y no se comparte entre instancias.
- ⚠️ La peor ráfaga que permite el tope (60 pasos/min con fotos de ~450 KB) son unos 27 MB por minuto por condominio; no hay tope diario.
- ⚠️ La foto de una persona identificable sigue siendo dato personal: ver [privacidad §10](modulos/privacidad-ley-21719.md).

> **Actualización (D14, 2026-12-05):** la foto del paso ya no vive en `pedestrian_passages.snapshotJpegB64` (base64 en la BD) sino en Cloudflare R2 (`snapshotKey`); el tope de la ingesta pasó a 3.000.000 caracteres de base64 y el body de la ruta a 4 MB, y la foto se pide a `GET /pedestrian-passages/:id/snapshot`. Las menciones de arriba a `snapshotJpegB64` y a 600.000 caracteres describen el estado de D13.

---

## D14 — Imágenes y archivos en Cloudflare R2 (bucket privado) 🟢 *implementado (2026-12-05, rama `feature/media-on-r2`); falta PR y el PR posterior que elimina las columnas legacy*

**Contexto.** Las imágenes vivían en cuatro lugares: base64 dentro de la BD (`anomaly_events.snapshotJpegB64`, `pedestrian_passages.snapshotJpegB64`, `plate_detections.meta.snapshot_jpeg_b64`), rutas en el disco del worker (`full_frame_path`), Cloudinary (frames del LPR y fotos de perfil) y reducidas por calidad/tamaño para ahorrar espacio. Eso infla la BD y sus respaldos, deja evidencia en discos sin control de retención y reparte datos personales entre dos terceros.

**Decisión del dueño (no negociable).** *Absolutamente todas* las imágenes o archivos que genere el sistema van a **un bucket privado de Cloudflare R2**. Nada de base64 en la BD, nada en disco, nada en Cloudinary. Toda foto de evidencia se guarda en **HD** (resolución nativa del cuadro, JPEG calidad 90). Contrato compartido por backend, worker y frontend: `contracts/media-storage.json`.

**Decisión de diseño.**
- **El backend es el único que habla con R2.** El worker sigue enviando las fotos en base64 dentro del POST de ingesta; el backend las valida (JPEG, ≤ 3.000.000 caracteres, si no 400) y las sube. Las credenciales `R2_*` viven solo en el backend.
- **La BD guarda solo la clave** (`snapshotKey`, `plateCropKey`, `fullFrameKey`, `profilePictureKey`). **La clave nunca sale** en una respuesta HTTP ni en un log; las respuestas traen un booleano (`hasSnapshot`, `hasCrop`, `hasFrame`, `hasProfilePicture`).
- **Claves opacas, generadas en un único lugar** (`storage/object-keys.ts`): `org/{organizationId}/…/{yyyy}/{mm}/{dd}/{uuid}.jpg` y `users/{userId}/profile/{uuid}.{ext}`. Sin patente ni nombre.
- **Se sirve por el backend, sin URLs públicas ni presignadas.** Un endpoint por imagen, con la misma autorización y alcance por condominio que el recurso dueño, `Cache-Control: private, no-store` y `nosniff`; un recurso ajeno o sin imagen responde 404. Así el permiso se evalúa en cada lectura y una URL filtrada no da acceso.
- **Cola de respaldo `media_outbox`.** Si subir a R2 falla o tarda más de 4 s en la ingesta, el registro se guarda igual con su clave y la imagen queda en la tabla (clave, content-type, bytes); un job con backoff la sube y la lectura de esa clave se sirve desde la cola mientras tanto. Una caída de R2 no pierde ni el registro ni la foto. Tope defensivo (2.000 filas / 512 MB): llena, se guarda el registro sin foto y se loguea el error. Es temporal por diseño.
- **Dos drivers** detrás de `StorageService`: R2 (API S3, `region: 'auto'`, `forcePathStyle`, timeouts y reintentos acotados) y uno local de desarrollo/tests. Las cuatro `R2_*` van todas o ninguna y son obligatorias en producción (el backend no arranca sin ellas).
- **Retención:** la aplica el backend (borra el objeto y luego limpia la clave; si el borrado remoto falla conserva la clave para reintentar). El **lifecycle del bucket** (borrar bajo `org/` a los 120 días) es solo una red de seguridad para huérfanos, no la política.
- **Traspaso idempotente** (`media-backfill`): al arrancar, en lotes chicos y sin bloquear, mueve a R2 lo existente (base64 de anomalías, pasos y recortes de patente; fotos de perfil descargándolas de Cloudinary por HTTPS) y deja el origen en null; limpia `full_frame_path` (ruta local sin archivo accesible). Es seguro correrlo dos veces y con varias instancias (UPDATE condicionado; el que pierde borra su objeto). Durante la transición las lecturas siguen sirviendo lo que aún esté en la columna legacy.
- **Sin caché de navegador (`Cache-Control: private, no-store`).** Con `max-age` el navegador serviría una foto a OTRO usuario que inicie sesión en el mismo equipo (PC de conserjería compartido) o tras una revocación/supresión, sin consultar al backend. El frontend guarda el Blob en memoria. Si el cliente corta la descarga, el stream de R2 se destruye (no deja sockets del pool ocupados).
- **La subida a R2 no retrasa la apertura del portón.** La ingesta asigna las claves, persiste y decide el acceso SIN esperar a R2; la subida corre en paralelo/segundo plano (si falla o tarda, a la cola de respaldo; si ni la cola la acepta, la fila suelta la clave). En anomalías y pasos, la subida arranca tras guardar la fila. Un reinicio del proceso con una subida en vuelo puede dejar una clave sin objeto (404; el lifecycle del bucket cubre huérfanos).
- **Borrados condicionados a la clave leída (sin huérfanos por carreras).** Todo UPDATE/DELETE que vacía o elimina una clave exige `IS NOT DISTINCT FROM <clave leída>` por fila (retención, supresión, anonimización de detecciones, baja de usuario bajo el lock de la fila, subida/borrado de foto de perfil); si la fila cambió entretanto no se da por limpia y se relee (rondas acotadas) o queda para el siguiente barrido. La supresión anula la imagen legacy en el MISMO UPDATE que da la fila por suprimida, y el traspaso solo actúa sobre filas "vivas" (no anonimizadas) y, si pierde, borra el objeto recién subido. El drenador de la cola confirma con `DELETE` que su fila seguía en la cola; si no, borra el objeto que acaba de subir.
- **Cloudinary se retira del backend** (módulo, dependencia y variables `CLOUDINARY_*`). Solo queda la descarga HTTPS de fotos de perfil viejas en el traspaso, limitada a `res.cloudinary.com`.

**Alternativas descartadas.**
- **URLs presignadas o bucket público.** Evitan pasar los bytes por el backend, pero sacan la autorización del sistema (una URL filtrada sigue valiendo) y obligarían a exponer claves.
- **Que el worker suba directo a R2.** Repartiría las credenciales por los equipos del condominio y duplicaría validación y manejo de fallos. El backend ya es el punto con la API key de servicio, el condominio verificado y la retención.
- **Dejar base64 en la BD y solo mover lo "pesado".** Contradice la decisión del dueño y deja datos personales en los respaldos de la BD.
- **Reducir calidad/tamaño para ahorrar espacio.** Descartado: la evidencia es HD, JPEG calidad 90.

**Consecuencias.**
- ✅ La BD vuelve a ser liviana; el borrado de imágenes es borrar objetos, verificable.
- ✅ Una caída de R2 degrada (cola) pero no pierde datos.
- ⚠️ **Hay un tercero más con datos personales:** Cloudflare es ahora encargado de almacenamiento de las imágenes de CCTV, patentes, bitácora peatonal (que antes no salía del backend) y fotos de perfil. Falta que el dueño defina la **jurisdicción/región del bucket** y revise el DPA de Cloudflare (ver [privacidad §8](modulos/privacidad-ley-21719.md)).
- ⚠️ Cada lectura de imagen pasa por el backend (ancho de banda y CPU del VPS); el caché privado de 5 min lo mitiga.
- ⚠️ La bitácora peatonal y las imágenes de patentes ahora quedan en el bucket hasta que el backend las borre (30 días) o venza el lifecycle (120 días).
- 🧹 **Pendiente (PR posterior):** eliminar las columnas legacy (`snapshotJpegB64`, `meta.snapshot_jpeg_b64`, `full_frame_path`, `user.profilePicture`) y el módulo de traspaso cuando no quede trabajo en producción.
- 🧹 **Limpieza manual:** las imágenes que ya estaban en Cloudinary (frames del LPR y fotos de perfil) **no se borran automáticamente**; hay que eliminarlas desde la consola de Cloudinary una vez confirmado el traspaso, y revocar la API key.

## D15 — Creación idempotente y apagado ordenado 🟢 *implementado (2026-12-13, rama `fix/visit-create-idempotency`)*

**Problema.** Un redespliegue coincidió con la creación de una visita desde el asistente de bienvenida: la visita se guardó, la respuesta se perdió, la persona vio un error, reintentó y quedaron dos visitas. El backend no se apagaba de forma ordenada (sin `enableShutdownHooks`, Node como PID 1 ignora SIGTERM y Docker lo mata a los 10 s con peticiones a medias) y las creaciones no toleraban un reintento.

**Decisión.**
- **Cabecera opcional `Idempotency-Key` (UUID)** en `POST /visits` y `POST /vehicles` (los dos que crean filas nuevas en el asistente). Contrato en [`contracts/idempotency.json`](../contracts/idempotency.json). La clave se guarda en la fila (`idempotencyKey`, `idempotencyActorId`, y `idempotencyBodyHash`: SHA-256 del cuerpo validado) con un índice único parcial `(organizationId, idempotencyActorId, idempotencyKey) NULLS NOT DISTINCT WHERE idempotencyKey IS NOT NULL` (migración `CreateIdempotencyKeys`). Repetir la misma clave (misma persona, mismo condominio) devuelve el registro existente con el mismo 201, sin volver a crear, notificar ni auditar como creación nueva, siempre que se cumplan las reglas siguientes. Dos peticiones simultáneas: la que pierde captura el 23505 y devuelve la ganadora (también cuando Postgres lo reporta por el índice de la patente). Una visita eliminada después (borrado lógico) responde 409: ni se muestra algo que ya no existe ni se vuelve a crear lo que la persona eliminó.
- **La repetición es una lectura y aplica el alcance de quien repite:** usa exactamente la misma regla de visibilidad que `GET /visits/:id` (condominio + alcance por familia) y `GET /vehicles/:id` (`findOneForActorOrFail`) para la persona en ese momento. Si ya no puede ver el registro (reasignado a otra familia, anfitrión de otra familia, `condominium.view-all` retirado) responde 409 con el mismo mensaje que un registro eliminado, sin revelar nada más.
- **Vencimiento de 24 h:** la repetición solo devuelve el registro si se creó hace 24 h o menos (`IDEMPOTENT_REPLAY_WINDOW_MS`); pasado ese plazo responde 409 «Esta solicitud ya se procesó.», sin devolverlo ni crear otro (una intención nueva usa una clave nueva).
- **Misma clave con otros datos:** la huella SHA-256 del cuerpo (DTO ya validado y transformado, claves ordenadas, sin campos indefinidos) se guarda en la fila; una repetición con otra huella responde **422** «Ya se guardó un registro con los datos del primer intento. Revisa tu lista y edítalo desde ahí.» (mismo contenido con otro orden de claves cuenta como igual). Orden de las comprobaciones: eliminado o fuera de alcance (409), vencida (409), otros datos (422).
- **Datos de la persona:** al anonimizar una cuenta (`anonymizeDisabledUser`) se ponen a NULL `idempotencyKey`, `idempotencyActorId` e `idempotencyBodyHash` de las filas cuyo autor es esa persona.
- **El paso "hogar" del asistente (`POST /families/mine/invitations`) no se tocó:** ya es seguro de reintentar, porque la BD tiene índices únicos parciales de solicitudes pendientes por correo y por RUT (un reintento no crea otra fila; responde 409, que el cliente debe leer como "ya enviada").
- **La clave nunca sale:** columnas `select: false`, se limpia de la entidad tras guardar, la exportación de datos del titular arma sus campos explícitamente y la auditoría no la ve.
- **Apagado ordenado:** `app.enableShutdownHooks()`; el estado «cerrando» se marca en el propio listener de SIGTERM/SIGINT (registrado antes que los hooks de Nest), así `/health` responde 503 y el servidor deja de aceptar conexiones desde el primer instante, antes de que `onModuleDestroy` (que Nest corre antes de `beforeApplicationShutdown`) alcance a otros módulos; `GracefulShutdownService` repite esa marca en `onModuleDestroy` (cierres sin señal), cierra las inactivas, espera hasta 15 s a las peticiones en curso y corta las que sigan (las de socket.io no cuentan: se reconectan solas); un vigilante fuerza la salida a los 25 s si algo se cuelga; `stop_grace_period: 30s` en el compose.
- **`GET /api/v1/health`** (público, sin datos, `SELECT 1` con tope de 2 s; **dos estados públicos**: 200 `{status:'ok'}` o 503 `{status:'unavailable'}`, sin distinguir hacia afuera si es BD caída o apagado — el motivo solo queda en logs; la consulta se comparte: una sola en vuelo y su resultado se reutiliza 2 s) y `healthcheck` del servicio `backend` en el compose de producción (misma sonda en el `HEALTHCHECK` del Dockerfile). `lpr` ya dependía de `backend: service_healthy`; `frontend` no espera al backend a propósito (solo sirve archivos estáticos).

**Alternativas descartadas.**
- **Deduplicar por contenido (mismo visitante, misma ventana):** bloquearía visitas legítimas repetidas (el mismo repartidor dos veces el mismo día) y no distingue un reintento de una segunda intención.
- **Guardar la clave en una tabla aparte con la respuesta cacheada:** más piezas (expiración, tamaño) para lo mismo; la fila creada ya es la respuesta.
- **Cabecera obligatoria:** rompería a los demás llamadores (conserje, agente, clientes viejos); por eso es opcional y sin ella nada cambia.

**Consecuencias.**
- ✅ Un reintento tras una respuesta perdida ya no duplica la visita ni el vehículo (y en vehículos tampoco da el 409 de patente repetida).
- ⚠️ La repetición no pisa nunca el primer registro: con otros datos da 422, y pasadas 24 h da 409. El cliente debe generar una clave por intención y reutilizarla solo en reintentos de esa misma intención con los mismos datos.
- ⚠️ Una petición que llegue a un proceso que ya se está apagando y no alcance a terminar en 15 s se corta igual: el cliente sigue debiendo tratar un corte de red como resultado incierto y reintentar con la misma clave.
