# Kiosco: voz con OpenAI gpt-live-1 (Live API) - notas de protocolo

Spike del 2026-11-17. Leyenda: **[V]** verificado contra la API real con la key del proyecto; **[D]** solo documentacion oficial (no ejercitado).
Ids y secretos redactados. Scripts del spike: scratchpad de la sesion (`gpt-live-spike/t1..t5.mjs`), no versionados.

## Fuentes
- https://developers.openai.com/api/docs/guides/live
- https://developers.openai.com/api/docs/guides/live-migration
- https://developers.openai.com/api/docs/guides/voice-webrtc?api=live
- https://developers.openai.com/api/docs/guides/voice-websockets?api=live
- https://developers.openai.com/api/docs/guides/voice-server-controls?api=live (sideband)
- https://developers.openai.com/api/docs/guides/live-delegation (.md)
- https://developers.openai.com/api/docs/guides/live-conversations (.md)
- https://developers.openai.com/api/docs/guides/live-prompting

## 1. Acceso [V]
- `GET /v1/models/gpt-live-1` con la `OPENAI_API_KEY` del backend: **200** (`owned_by: system`, `shutdown_date: null`). La key tiene acceso.
- Modelo de backend de la delegacion que funciona con esta key: `gpt-6-luna` (la doc lo recomienda como punto de partida; `gpt-6-sol` para tareas complejas). Ojo: la doc de voice-webrtc usa `gpt-5.6-terra` en su ejemplo; no probado.

## 2. Crear sesion con delegacion Responses [V]
Mismo objeto `session` en WebSocket (`session.start`) y en WebRTC (`POST /v1/live/sessions`).

```json
{
  "model": "gpt-live-1",
  "instructions": "<prompt corto de conversacion/voz de Sofia>",
  "audio": { "output": { "voice": "marin" } },  // en el spike; el default actual es calandria (§18)
  "delegation": {
    "type": "responses",
    "responses": {
      "model": "gpt-6-luna",
      "instructions": "<prompt del backend: reglas, cuando llamar tools>",
      "tools": [{
        "type": "function", "name": "buscar_residente",
        "description": "...",
        "parameters": { "type": "object", "properties": { "casa": { "type": "string" } }, "required": ["casa"], "additionalProperties": false },
        "strict": true
      }],
      "tool_choice": "auto",
      "parallel_tool_calls": false
    }
  }
}
```
- Tools en formato **Responses plano** (`type/name/description/parameters`, sin envoltorio `function:{}`). Sirve `z.toJSONSchema` actual.
- `session.started` devuelve la config resuelta; `audio.format` por defecto `{type:"audio/pcm", rate:24000}` (WS). En WebRTC no se envia formato (lo negocia el SDP).
- `session.id` tiene forma `live_u0_...` (WS) / `live_u2_...` (WebRTC). `expires_at` = +2 h aprox. (limite de duracion).
- Modelo, instrucciones, voz, formato y delegacion son fijos al inicio; cambiar delegacion exige sesion nueva [D].
- `session.input` (opcional al crear): hasta 128 mensajes / 8192 tokens, roles `developer|user|assistant`, partes `input_text` [D; el servidor lo acepto sin error en el test, no se vio efecto audible].

## 3. WebRTC: contrato de brokering SDP [V]
1. Navegador: crea `RTCPeerConnection`, agrega track de microfono, crea data channel **`oai-events`** (antes del offer), `createOffer`, envia el SDP a **nuestro backend** (sin API key).
2. Backend: `POST https://api.openai.com/v1/live/sessions` con `Authorization: Bearer <key>`, `Content-Type: application/json`:
   ```json
   { "session": { ...config de la seccion 2... }, "transport": { "type": "webrtc", "sdp": "<offer sdp>" } }
   ```
3. Respuesta **201** JSON: `{ "session": { "id": "live_u2_..." }, "transport": { "type": "webrtc", "sdp": "<answer sdp>" } }`. El answer es ICE-lite, `setup:passive`, opus/48000, `m=application webrtc-datachannel` sctp 5000. Sin header `Location` (el id viene en el body, a diferencia de Realtime `/calls`).
4. Backend devuelve al navegador el `answer sdp` (y guarda `session.id` para el sideband); el navegador hace `setRemoteDescription({type:"answer", sdp})`.
5. Navegador NO envia `session.start`; espera `session.started` por el data channel. No enviar `audio.format` ni `session.input_audio.append` (el audio va por el track).
- Offer sin seccion de audio -> **400** `invalid_offer`: "Offer did not have an audio media section." [V]
- Se verifico el 201 con un offer SDP sintetico (audio opus + datachannel, fingerprint falso); no se completo ICE/DTLS (no hay stack WebRTC en el spike) -> audio real por WebRTC **[D]**.
- Facturacion: crear sesion WebRTC cobra 15 s de voz al iniciar, abonados a la duracion posterior [D]. Header `OpenAI-Safety-Identifier` recomendado [D, solo documentado para Realtime].

## 4. Sideband (servidor) [V]
- `wss://api.openai.com/v1/live/sessions/{session_id}/attach` con `Authorization: Bearer <key>` (mismo proyecto). Sin query params.
- No enviar `session.start`. Al conectar **reproduce los eventos de los ultimos 3 s** (se vio un `session.started` re-emitido): conectar de inmediato tras el 201 y **deduplicar por `event_id`** para no ejecutar una tool dos veces.
- Recibe: transcripts (`session.input_transcript.delta`, `session.output_transcript.delta`), `session.delegation.created`, `response.event` (sobre con `delegation_id` y `event` anidado), audio reflejado (`session.input_audio.append`, `session.output_audio.delta`; filtrarlos, pesan), `session.*.appended`, `session.usage.updated`, `session.closed`, `error`.
- El sideband se uso con exito para: `session.instructions.append` (aceptado) y `session.close` -> `session.closed` con `reason: "close_requested"` [V].
- Regla: cada funcion se ejecuta una sola vez; el navegador no debe ejecutar tools (el backend las ejecuta por el sideband). El audio sigue solo por WebRTC.
- Si el cliente ademas abre su propia conexion por el data channel, tambien ve estos eventos; en nuestro diseno el navegador solo debe hacer audio + UI.

## 5. Round-trip de una tool (delegacion Responses) [V, via WebSocket primario; identico por sideband segun doc]
1. Entrada al backend: ver seccion 6 (texto) o audio del usuario.
2. `{"type":"session.delegation.created","delegation":{"id":"item_...","type":"delegation","response_id":"resp_...","target":"responses"},"client_event_id":"rc1"}`
3. Varios `response.event` (`delegation_id: "item_..."`, `event.type`): `response.created`, `response.in_progress`, `response.output_item.added` (function_call con `call_id` y `name`, arguments vacio), `response.function_call_arguments.delta` / `.done`, y finalmente:
   ```json
   { "type": "response.event", "delegation_id": "item_...",
     "event": { "type": "response.output_item.done",
       "item": { "id": "fc_...", "type": "function_call", "status": "completed",
                 "name": "buscar_residente", "call_id": "call_...", "arguments": "{\"casa\":\"15\"}" } } }
   ```
   Ejecutar la tool **solo** en `output_item.done` (`arguments.done` no trae name ni call_id).
4. Devolver el resultado (por CADA call pendiente) y luego continuar:
   ```json
   { "type": "response.item.create", "event_id": "tr1",
     "item": { "type": "function_call_output", "call_id": "call_...", "output": "{\"encontrado\":true,...}" } }
   { "type": "response.create", "event_id": "rc2" }
   ```
   Sin `response.create` el backend no continua. Faltan outputs -> `tool_outputs_required` [D].
5. El backend responde: `response.output_item.added` (message), `response.output_text.delta`..., `response.output_text.done` (texto final, p.ej. "La familia Perez de la casa 15 ya fue notificada."), `response.completed` (con `usage`; `response.output` viene vacio, leer los items). **Esto es el texto del backend; GPT-Live lo vocaliza** al usuario (con audio real).
- Con `gpt-6-luna` el modelo llamo la tool con `{"casa":"15"}` a partir de "Hola, vengo a la casa 15" y respondio en espanol.
- Latencia observada del round-trip de texto: ~1 s hasta el function_call, ~1 s la respuesta.

## 6. Entrada de texto (para pruebas sin audio) [V]
- Existe via `response.item.create` con `item:{type:"message",role:"user",content:[{type:"input_text",text:"..."}]}` + `response.create` (seccion "Accept typed input" de la doc). Funciona y dispara la delegacion/tool.
- Limitacion: ese texto va **al modelo backend**, no a GPT-Live; no se genera transcript de voz (`session.input_transcript.delta`) ni habla. No sirve para probar la voz de Sofia, solo el bucle de tools.

## 7. Inyectar mensajes/contexto desde el servidor (decision del residente)
Comandos (todos con `event_id`, `delegation_id`, `content` string <= 500 tokens) [V el envio, D el efecto]:
- `session.commentary.append`: informacion que GPT-Live puede decir en voz alta (parafraseada). Es el candidato para "el residente aprobo/rechazo".
- `session.thinking.append`: contexto silencioso. `session.instructions.append`: guia de comportamiento confiable.
- Con `delegation_id: null` = contexto de sesion. Con un id de delegacion **Responses** -> error **400** `Unknown client or Decision delegation` (`param: delegation_id`) [V]: los ids no nulos solo valen para delegaciones de cliente. Usar `null`.
- Acks: `session.commentary.appended` etc., con `client_event_id`. **Solo se emiten cuando la linea de tiempo de la sesion alcanza el punto estimado de inyeccion** (avanza con audio). En el spike, sin audio, nunca llego el ack y al cerrar salio `error {code:"context_injection_incomplete", message:"The session closed before the estimated context injection completed."}`. No es fallo del comando; **la reproduccion hablada real queda por verificar con audio** [D].
- Alternativa para "resultado asincrono": mantener la tool abierta (no devolver `function_call_output` hasta que el residente decida) o devolver "pendiente" y luego inyectar commentary. Decidir en implementacion; el comportamiento de tool abierta mucho tiempo no se probo.

## 8. Cierre y uso [V]
- `{"type":"session.close","event_id":"..."}` desde WS primario o sideband. Instalar el listener de `session.closed` antes; mantener la conexion hasta recibirlo; luego cerrar el socket.
- `session.closed`: `{reason, session:{...}, usage:{seconds}}`. Razones: `close_requested`, `expired`, `content`, `remote_hangup`, `connection_lost` [D].
- Cierre cancela respuestas en cola y rechaza comandos; una respuesta esperando function_result no continua.
- `session.usage.updated {usage:{seconds}}` es acumulado, no incremental. Costo $0.05/min [dato del encargo].
- Gotcha: en dos de las sesiones WS de texto el cierre llego con `reason:"expired"` aunque se envio `session.close` (la sesion no tenia audio/timeline); en la sesion WebRTC y en una WS posterior salio `close_requested`. Tratar ambos como cierre terminal.
- Hay endpoint de "hangup" mencionado en la doc (`close_requested: ... o llamo al hangup endpoint`), forma no verificada [D].
- Con WebRTC: enviar `session.close`, esperar `session.closed` (timeout 15 s sugerido), luego cerrar el peer connection y los tracks del microfono [D].

## 9. Diferencias con la integracion actual (Realtime / `@openai/agents/realtime`)
- Ya no hay `client_secret` efimero ni el SDK `RealtimeSession`: el backend media el SDP (servidor con key) y el navegador solo hace WebRTC "a mano" (RTCPeerConnection + data channel `oai-events`).
- Eventos: `session.input_audio.append`, `session.output_audio.delta`, `session.input_transcript.delta`, `session.output_transcript.delta` (sin evento de fin de turno ni de fin de reproduccion; agrupar por tiempo/`start_ms`,`end_ms`).
- Tools: ya no las ejecuta el navegador; llegan como `response.event` anidado al sideband -> ToolDispatcher del backend.
- GPT-Live decide cuando hablar (sin `response.create` de voz ni commits manuales).
- Hace falta un registro `session.id -> estado de visita` en el backend para el sideband y para inyectar la decision del residente.

## 10. Gotchas resumidos
1. Tools en formato Responses plano; `strict:true` con `additionalProperties:false` funciona.
2. `delegation_id` no nulo en appends solo para delegacion cliente; en Responses usar `null`.
3. Acks y reproduccion de appends dependen de la linea de tiempo del audio; sin audio salen como `context_injection_incomplete` al cerrar.
4. Sideband reproduce 3 s de historial: dedupe por `event_id` (riesgo de ejecutar `output_item.done` dos veces; el spike no lo reprodujo para tools, si para `session.started`).
5. Los `response.event` incluyen todo el objeto `response` (varios KB) en `created/in_progress/completed`: filtrar en el servidor.
6. `response.completed.response.output` viene vacio; leer `output_item.done`.
7. Offer WebRTC debe traer m=audio; sin ella 400 `invalid_offer`.
8. Presupuesto del spike: 4 sesiones (3 WS texto, 1 WebRTC sintetica + sideband), todas cerradas, ~0 s facturados de voz (sin audio) salvo los 15 s iniciales de la sesion WebRTC [D].

## 11. Pendiente por verificar (requiere audio real / navegador)
- Audio bidireccional real por WebRTC (ICE/DTLS) y llegada del data channel `oai-events`.
- Que `session.commentary.append` con la decision del residente se hable de forma natural, y tiempo hasta que suena.
- Transcript (`session.output_transcript.delta`) con voz real; idioma y acento (`voice: marin` aceptado; lista de voces no verificada).
- Comportamiento de una tool pendiente por largo tiempo (aprobacion del residente puede tardar minutos).
- Endpoint de hangup y limites de concurrencia/rate.

## 12. Implementación backend (paso 1)
- `POST /concierge/voice/sessions` (body `{ houseNumber, sdpOffer, socketId? }` -> 201 `{ sessionId, sdpAnswer, maxCallSeconds }`; 409 si el kiosko ya tiene una llamada) y `POST /concierge/voice/sessions/:sessionId/end` (204, idempotente). Solo dispositivos `web-kiosk` crean llamadas.
- `LiveVoiceSessionService` arma la sesión (voz + delegación Responses con las tools del canal del kiosko) y media el SDP; `LiveSidebandService` mantiene un WebSocket por llamada (en memoria del proceso: una sola instancia del backend), ejecuta las tools con `ToolDispatcherService`, dedupe por `event_id`/`call_id`, watchdog y cierre terminal ante cualquier `session.closed`.
- Eventos al kiosko por el socket `/hub`, solo al dispositivo dueño: `concierge:voice_event` (`tool_result` | `awaiting_resident` | `closing` | `closing_cancelled` | `call_ended`, tipos en `dto/live-voice.dto.ts`; `closing*` en §15).
- La decisión del residente (`respondToVisitor`) llega al sideband por `ResidentDecisionBus` y se inyecta con `session.commentary.append` (`delegation_id: null`) más un `response.item.create` sin `response.create` para el modelo de la delegación. Detalle del flujo posterior en "Estado real tras la integración". Sin verificar con audio real (ver §11).
- Variables: `OPENAI_LIVE_MODEL`, `OPENAI_LIVE_VOICE`, `OPENAI_LIVE_DELEGATE_MODEL`, `OPENAI_LIVE_MAX_CALL_SECONDS`, `OPENAI_LIVE_HANGUP_DELAY_MS`, `OPENAI_LIVE_RESIDENT_WAIT_SECONDS` (ver `backend/.env.example`; además `OPENAI_LIVE_POST_OUTCOME_IDLE_SECONDS` (default 12) y `OPENAI_LIVE_POST_OUTCOME_MAX_SECONDS` (default 90), ver §15).

### Llamadas desde el kiosco virtual (celular del visitante)
- Las mismas rutas (`POST /concierge/voice/sessions` y `.../end`) aceptan además la sesión de un visitante (`X-Visitor-Token`), con canal `virtual-kiosk` (mismas tools que `web-kiosk`), cupo por celular (`hubId:visitorId`), límites propios y eventos por el namespace `/visitor`. El camino del kiosko fijo no cambia. Detalle, contrato y límites en `docs/modulos/kiosco-virtual.md` ("Llamadas de voz").

### Endurecimiento tras las revisiones de seguridad y calidad
- **Huérfanos/facturación:** timeout de creación upstream 8 s (el kiosko espera 25 s); plazo de conexión `OPENAI_LIVE_CONNECT_DEADLINE_SECONDS` (default 30, 5 a 300): si el sideband no ve señal de un par WebRTC vivo (`session.started`, audio de entrada/salida o transcripciones) se cierra la llamada (`error`, sesión CANCELLED). Si el kiosko abortó el POST antes de la respuesta, no se engancha y se cierra la sesión upstream. Pendiente de verificar con audio real: que `session.started` solo salga con el par conectado (si saliera al crear, el plazo no protege y queda el watchdog de `OPENAI_LIVE_MAX_CALL_SECONDS`).
- **Cierre upstream (`LiveSessionCloser`):** creación parcial (2xx con `session.id` sin SDP), fallo del `attach` o caída del sideband sin `session.closed` -> un sideband efímero que solo manda `session.close` (ignora el replay, no ejecuta tools), con plazo de 6 s; nunca lanza.
- **Revocación:** `HubGateway.onHubRevoked` (lo dispara `disconnectHub`: rotar secret, desactivar, cambio de tipo o condominio) -> `LiveSidebandService.endForDevice` cierra la llamada (CANCELLED).
- **Decisión del residente:** las instrucciones de voz declaran que solo llega como comentario del sistema con una marca aleatoria por llamada (8 hex, nunca se pronuncia); el comentario `session.commentary.append` la incluye. Un "update del sistema" sin marca o una afirmación del visitante se ignora.
- **Tools:** el sideband rechaza (salida fija `Herramienta no disponible`, sin eco del nombre) toda tool fuera de `getAvailableFor(ctx)` o de más de 64 caracteres.
- **Ruta legacy:** `execute-tool` con llamada Live activa -> 409; `/session/:id/end` con llamada Live activa delega en `sideband.end`.
- **Fin de llamada:** `POST /concierge/voice/sessions/:id/end` acepta `{ reason?: 'completed' | 'cancelled' | 'timeout' }` (default `completed`) con el mismo estado final que el `finalStatus` legacy. Al apagar el backend, cada llamada activa cierra upstream y deja la `ConciergeSession` CANCELLED (tope 3 s a la BD).

### Estado real tras la integración (kiosko + limpieza)
- **Bus y registro singleton (gotcha de request-scope implícito):** `DigitalConciergeService` y `LiveSidebandService` pueden terminar instanciándose por request (heredan el scope de `TenantContextService` vía `ToolRegistryService`). Quien publica la decisión (request del residente) y quien escucha (la llamada, nacida en otro request) serían instancias distintas. Por eso el estado compartido vive en providers singleton sin dependencias request-scoped: `ResidentDecisionBus` (publish/subscribe en proceso) y `LiveCallRegistry` (llamadas activas; cada `LiveCall` guarda su `owner` y el registro le entrega la decisión). Cubierto por `live-call-scope.module.spec.ts`.
- **Flujo post-decisión:** al llegar el desenlace (`admitted` | `approved-not-opened` | `denied` | sin respuesta) el backend ya NO corta la llamada: se lo comunica a la voz y, cuando Sofía terminó de decirlo, la llamada entra en la fase de cierre (§15: despedida detectada en el servidor, silencio del visitante, topes y corte asistido por el cliente). `finalizar_llamada` sigue funcionando y pasa por el mismo cierre ordenado. Una sola entrega por espera (una decisión tardía no se repite; tras un reenvío válido por "sin respuesta" se rearma). **Excepción, decisión tardía tras "sin respuesta":** si ya se le dijo al visitante que el residente no respondió y luego llega una decisión (aprobada, aprobada sin apertura o rechazada), se permite UNA segunda entrega por llamada (`LiveCall.lateDecisionUsed`, solo si el último desenlace fue `no-response` y no se pidió el cierre): el comentario lleva el aviso "respuesta tardía" (`buildResidentOutcomeContext(..., { late: true })`) para que Sofía corrija lo dicho ("el residente acaba de responder"), y se rearman los timers post-desenlace. Un desenlace real previo (aprobada/rechazada) sigue sin repetirse. Tras el desenlace `notificar_residente` se rechaza con una salida fija y `reenviar_notificacion` solo vale como la única solicitud extra de la llamada (§16; nunca tras una aprobación).
- **Timers post-desenlace:** reemplazados por la fase de cierre de §15 (silencio solo del visitante 12/10/6 s, topes 90/60 s, despedida ordenada con respaldo de 8 s); cierran con motivo `finalized`. Tras el desenlace, `notificar_residente` queda vetada y `reenviar_notificacion` es la única solicitud extra de la llamada (§16).
- **Vigilante de delegación estancada:** si el visitante habló después de la última delegación y el modelo no generó una nueva, el backend manda un `session.instructions.append` pidiendo que delegue ahora (máx. 3 empujones por llamada; reintento cada 2 s mientras haya delegación o tool en curso, con tope de 15 s a una delegación "en curso" sin fin visto; no empuja mientras espera al residente, tras el desenlace ni durante el cierre). Es red de seguridad: OpenAI no documenta que se fuerce. Se registra como `Delegación estancada`.
- **Transcripción ordenada por `start_ms`:** los deltas de transcripción de entrada y salida llegan desordenados entre sí; el kiosko ordena los turnos por `start_ms` (`frontend/src/helpers/transcriptTurns.ts`). El backend usa el `end_ms` del visitante para el vigilante y el `start_ms` de la primera voz para el log `Primera voz`.
- **Logs operativos conservados:** `Primera voz`, `Delegación estancada`, `Tool ejecutada`, `Resultado de la espera inyectado`, `Cierre pedido`. Se eliminó el log temporal `[live-debug]` y la variable `OPENAI_LIVE_DEBUG_EVENTS`.

### Limpieza legacy (paso 3): qué se eliminó y qué se conservó
- **Eliminado (frontend):** la dependencia `@openai/agents` (package.json + lockfile; no tenía imports en `src`) y de `ConciergeAPI` los métodos `startSession`, `getAgentConfig`, `executeTool` y los tipos `ConciergeSessionResponse`, `ToolExecutionRequest`, `RealtimeToolDefinition`, `AgentConfigResponse`. El kiosko solo usa `voice/sessions`.
- **Conservado (backend), porque lo consume `vigilia-hub` (citófono Raspberry Pi, no migrado):** `POST /concierge/session/start` con el token efímero Realtime (`RealtimeVoiceTokenService`), `POST /concierge/agent-config/:houseNumber` y `POST /concierge/session/:id/execute-tool`, con sus DTOs, guard y rate-limit policies. Se retirarán cuando el hub migre a gpt-live-1.

### Revocación durante la reserva y cierres concurrentes
- **Reserva revocada:** `LiveCallRegistry.endForDevice` sobre un kiosko que solo tiene la reserva vacía (la llamada aún se crea: BD + OpenAI) marca la reserva como revocada. `attach` (y `register`) fallan con 403 sin abrir el socket; el `catch` del controller cierra upstream (`LiveSessionCloser`), libera el cupo y cancela la `ConciergeSession`. La marca se limpia al liberar o limpiar el cupo, así que no contamina la llamada siguiente.
- **Tools con el cierre pedido:** `runTool` no ejecuta nada si `closeRequested` (revocación, tope, kiosko colgó): responde solo un `function_call_output` de error ("La llamada se está cerrando"), sin `response.create` (no provoca más habla).
- **Caída del sideband tras `session.close`:** no se lanza el re-attach efímero (ya se pidió el cierre). Al apagar el backend con el socket sin abrir, `shutdownCall` usa el cierre upstream de respaldo (`LiveSessionCloser`) para no dejar la sesión facturando.
- **Cierre atómico de la sesión:** `DigitalConciergeService.endSessionIfActive` hace `UPDATE ... WHERE id AND status = 'active'` y solo aplica los efectos posteriores (expirar solicitud y notificaciones) si `affected === 1`: dos cierres concurrentes con estados distintos no se pisan.
- **Config cruzada (fail-closed al arrancar):** `OPENAI_LIVE_CONNECT_DEADLINE_SECONDS < OPENAI_LIVE_MAX_CALL_SECONDS` y `OPENAI_LIVE_POST_OUTCOME_IDLE_SECONDS <= OPENAI_LIVE_POST_OUTCOME_MAX_SECONDS`; si no se cumplen, el backend no arranca y el mensaje nombra ambas variables.

## 13. Despliegue y operación (antes de producción)
- **Una sola instancia del backend.** El registro de llamadas (`LiveCallRegistry`), el bus de decisiones (`ResidentDecisionBus`) y los timers viven en memoria del proceso. NO desplegar con PM2 en modo cluster ni con réplicas/escalado horizontal: la decisión del residente llegaría a una instancia que no tiene la llamada y el visitante quedaría sin respuesta, y el cupo por kiosko no sería único. Escalar exigiría sacar el sideband a un proceso dedicado o enrutar por sticky session.
- **Tope de gasto y alertas en OpenAI.** Cada llamada factura mientras está viva. Configurar un límite de gasto mensual (hard limit) y una alerta de uso en el panel del proveedor, además de los topes del backend (`OPENAI_LIVE_MAX_CALL_SECONDS`, un cupo por kiosko, `session.close` ante cualquier salida).
- **El nonce no es un control de acceso.** La marca por llamada (`outcomeNonce`) solo evita que la voz del visitante falsifique una "actualización del sistema" hablada; no autentica a nadie frente al backend ni sustituye a `ConciergeAuthGuard`, a los scopes de las tools ni a la validación del residente. No tratarlo como secreto de autorización.
- **Aviso de privacidad (Ley 21.719): pantalla previa con "Continuar" + saludo hablado + enlace a la política + cartel físico.** Al marcar la casa el kiosko muestra primero `KioskPrivacyNotice` (texto de `getKioskPrivacyNoticeParts`, QR y URL de la política, "Cancelar" y "Continuar"); el micrófono (`requestKioskMicrophone`) y la sesión de voz se piden recién con "Continuar", y "Cancelar", Escape o el reinicio por inactividad vuelven al teclado sin micrófono ni sesión. Esta pantalla se mantiene porque los textos legales publicados la exigen (`frontend/src/legal/documents/06-avisos-y-carteles.md` §C: "el micrófono solo se enciende después de tocar Continuar", y la mitigación de `docs/legal/08-evaluacion-de-impacto.md`); eliminarla requiere cambiar primero esos textos con el abogado. Además: (a) el saludo inicial de Sofía es corto y natural, sin explicaciones de privacidad (`buildSofiaGreeting`: "¡Hola! Soy Sofía, la conserje digital del condominio. Veo que vas a la casa {casa}. ¿Me dices tu nombre para dejar registro de tu visita?"; sin casa conocida, "... ¿Me dices tu nombre y a qué casa vas?"); no menciona IA, audio ni aviso de privacidad por iniciativa propia, pero si el visitante pregunta si habla con una persona, si lo graban o qué pasa con sus datos responde con honestidad en una frase y vuelve al trámite; (b) el inicio del kiosko (solo el teclado de casa, nunca durante una llamada) tiene el enlace "Ver aviso de privacidad", que abre la política vigente del centro legal en un diálogo dentro de la propia pantalla (scroll interno; se cierra solo si el kiosko vuelve a reposo); (c) antes de producción el cartel físico en el acceso debe mencionar: el proveedor de IA y la transferencia internacional de datos (la voz se procesa en OpenAI), la finalidad (autorizar el ingreso y registrar la visita), el plazo de conservación y la URL de la política de privacidad. Las pantallas (teclado, aviso previo, QR y código) son de alto fijo sin scroll de página y se verificaron en navegador en 360×740 y 360×640.

## 14. Datos que pide Sofía

Decisión de producto: Sofía pide **solo** (1) el nombre, (2) el RUT o pasaporte y (3) "¿vienes en vehículo?" y, únicamente si responde que sí, la patente. **No pide teléfono ni motivo de la visita**; tras el último dato pasa directo a buscar y avisar al residente.

- `guardar_datos_visitante` ya no expone `telefono` en el esquema que ve el modelo (ni en `saved`, ni como `campo` inválido). Un cliente con el catálogo antiguo que lo envíe no falla: el campo se descarta al validar (Zod no es estricto) y no se guarda. `motivo` sigue siendo opcional: si el visitante lo cuenta por su cuenta ("vengo a dejar un pedido") se acepta y se guarda, pero nunca se pide.
- Las columnas `visitorPhone` y `visitReason` de `concierge_sessions` se conservan (nullable, sin poblar).
- La solicitud de visita (`notifyResident`) solo exige nombre y casa. Ya no copia el teléfono de la sesión ni usa "Visita" como motivo de relleno: `Visit.reason` queda `null` si nadie lo contó.
- El envío del QR por SMS (`VISITOR_QR_SMS_ENABLED`) depende del teléfono de la visita, que el conserje ya no captura: queda inerte para visitas del conserje (se registra a nivel debug, no warn).
- El prompt de texto del hub físico y del kiosko, el de voz, el delegado y las listas de disparadores de `<|SpawnThinking|>` se actualizaron de forma coherente; la respuesta honesta a "¿qué pasa con mis datos?" enumera solo nombre, RUT o pasaporte y, si viene en vehículo, la patente.
- El `vigilia-hub` (Raspberry) no referencia `telefono` ni `motivo` en su código: recibe el prompt y las tools desde `agent-config`, así que el cambio le llega sin tocar el hub.

## 15. Cierre de la llamada (fase de cierre) y corte asistido por el cliente

Motivo: en una llamada real (16-dic) el visitante se despidió varias veces tras la decisión del residente y Sofía nunca colgó: el cierre dependía de que la voz delegara y el delegado llamara `finalizar_llamada`, y el silencio post-desenlace se reiniciaba con la propia voz de Sofía (solo cortaba el tope de 120 s).

**Restricción del protocolo [V, documentación oficial 2026-12-16]:** gpt-live NO tiene evento de turno completo, de inicio de habla del visitante ni de fin del audio de Sofía. Solo hay `session.input_transcript.delta` / `session.output_transcript.delta` (con `start_ms`/`end_ms` en la línea de tiempo de la sesión) y el audio reflejado `session.output_audio.delta` (sin campos de tiempo documentados). Por eso esas tres señales se ESTIMAN en el servidor (`backend/src/digital-concierge/services/live-call-closing.ts`) y el corte fino lo da el navegador, que es quien sabe de verdad cuándo terminó de sonar Sofía.

### Señales estimadas (constantes en código; son estimaciones, ajustables con el log de cierre)
| Señal | Cómo se estima | Constante |
|---|---|---|
| Turno completo del visitante | Se acumulan los deltas de entrada (texto solo en memoria, tope 200 caracteres). El turno se cierra tras 900 ms sin deltas de entrada, o cuando llega un delta de salida con `start_ms` >= el último `end_ms` del visitante (Sofía empezó a responder). Un fragmento rezagado (`end_ms` <= el fin del turno anterior) no abre otro turno. | `TURN_QUIET_MS` |
| Inicio de habla del visitante | El primer delta de entrada después de un turno cerrado (llega con la latencia de la transcripción). | — |
| Sofía terminó de hablar | Pasó `session.started` (reloj) + el mayor `end_ms` de salida (tope 15 s por delante del último delta) Y hay 800 ms sin deltas de salida (transcripción o audio reflejado). | `SOFIA_OUTPUT_QUIET_MS`, `MAX_TIMELINE_AHEAD_MS` |

### Máquina de estados (por llamada)
```
pre ──(desenlace entregado)──▶ announcing ──(Sofía habló y terminó, o 10 s sin habla)──▶ open
 ▲                                  │                                                   │
 │                                  └─(tope post-desenlace)──────────────┐               │ farewell / silencio / tope
 └──(reenvío o insistencia: vuelve a esperar)◀── open/announcing/wrapping │               ▼
                                                                          └──────────▶ wrapping ──(fin del audio + 1,2 s,
                                                                                          │        o /end del cliente,
                                    (visitante habla: closing_cancelled) ◀───────────────┘        o respaldo 8 s)──▶ done
```
- **pre**: antes del desenlace NUNCA hay cierre automático (ni por despedida ni por silencio: el visitante puede esperar al residente en silencio). Rigen solo el plazo del residente, el tope de la llamada, `finalizar_llamada` y colgar desde el dispositivo.
- **announcing**: desenlace entregado; se espera a que Sofía lo diga (si estaba hablando, se espera el fin de esa frase y luego una nueva). Respaldo: 10 s sin habla (`ANNOUNCE_FALLBACK_MS`).
- **open** (fase de cierre): se clasifica cada turno completo del visitante (`live-call-farewell.ts`):
  - `farewell` (chao, adiós, nos vemos, "que esté bien" al cerrar el turno; "nada más" y "eso es todo" solo si cierran un turno de ≤ 6 palabras) -> cierre ordenado;
  - `weak` ("gracias", "ok", "listo"... solo y ≤ 4 palabras) -> el siguiente silencio baja a 6 s;
  - `continue` (pregunta, "pero", "espera", "no se abrió"...; gana siempre) -> sigue abierta;
  - `none` -> sin efecto (anula un `weak`).
  - Silencio: solo del VISITANTE. Se arma cuando Sofía terminó de hablar y el visitante no habla; se reinicia solo con habla del visitante (si Sofía responde a su turno, recién al terminar ella). Umbrales abajo.
- **wrapping** (cierre ordenado): si Sofía no está hablando se le pide UNA frase corta de despedida (`session.instructions.append`, sin marca secreta); si ya estaba hablando no se inyecta nada. Se cuelga al terminar ese audio + 1,2 s de gracia (nunca con el visitante a mitad de frase), o cuando el cliente llama `/end` (corte asistido), o con el respaldo duro. `session.instructions.append` es acumulativo: al cancelar un cierre con despedida pedida, o al volver a esperar al residente, se envía una instrucción que la revoca ("Ignora la indicación anterior de despedirte: la conversación sigue"). Si el visitante vuelve a hablar durante la despedida o la gracia se cancela (`closing_cancelled`) y su turno se reclasifica (solo para despedida y silencio; el tope y `finalizar_llamada` no se cancelan).

### Umbrales (dónde se configuran)
| Caso | Valor | Dónde |
|---|---|---|
| Silencio del visitante tras aprobación | 12 s | `OPENAI_LIVE_POST_OUTCOME_IDLE_SECONDS` (default 12, rango 5 a 120) |
| Silencio tras rechazo o sin respuesta | 10 s | `NEGATIVE_IDLE_SECONDS` = min(10, variable anterior) |
| Silencio tras un `weak` | 6 s | `WEAK_IDLE_SECONDS` = min(6, variable anterior) |
| Tope duro tras aprobación | 90 s | `OPENAI_LIVE_POST_OUTCOME_MAX_SECONDS` (default 90, rango 30 a 300) |
| Tope duro tras rechazo o sin respuesta | 60 s | `NEGATIVE_MAX_SECONDS` = min(60, variable anterior) |
| Gracia tras el fin de la despedida | 1,2 s | `HANGUP_GRACE_MS` |
| Respaldo del cierre (despedida, silencio, tope) | 8 s | `WRAP_MAX_MS` |
| Respaldo de `finalizar_llamada` | 6 s | `OPENAI_LIVE_HANGUP_DELAY_MS` (sin cambios); si Sofía termina antes, corta antes |
El tope total de la llamada (`OPENAI_LIVE_MAX_CALL_SECONDS`) y colgar desde el dispositivo no cambian.

### Contrato `concierge:voice_event` (nuevo, mismo canal y mismo dueño de la llamada)
```ts
{ type: 'closing'; sessionId: string; reason: 'farewell' | 'silence' | 'max' | 'tool'; deadlineMs: number; expectFarewell: boolean }
{ type: 'closing_cancelled'; sessionId: string }
```
`deadlineMs`: el servidor corta solo a más tardar en ese plazo (8000, o `OPENAI_LIVE_HANGUP_DELAY_MS` con `tool`). `expectFarewell`: Sofía todavía va a decir la despedida. Tipos: backend `dto/live-voice.dto.ts` (`LiveVoiceClosingReason`), frontend espejo `helpers/conciergeVoiceEvent.ts` (valida y descarta lo que no cumple).

### Corte asistido por el cliente (`frontend/src/services/callClosingAssist.ts`)
Kiosco fijo y celular del visitante. Al conectar, mide con Web Audio (`AnalyserNode`, RMS cada 50 ms) el audio REMOTO (Sofía) y el MICRÓFONO, y calibra el ruido de fondo del micrófono en los primeros 3 s (umbral = máx(0,015, 2,5 × mediana)). Con un `closing` vigente cuelga con el endpoint de siempre (`POST /concierge/voice/sessions/:id/end`, `completed`) cuando: (a) si `expectFarewell`, ya oyó a Sofía después del aviso; (b) el remoto lleva ≥ 1,2 s en silencio; (c) el micrófono no tiene voz sostenida (≥ 300 ms sobre el umbral) y lleva ≥ 2,5 s sin voz (tiempo para que el servidor cierre el turno y, si corresponde, mande `closing_cancelled`). `closing_cancelled` aborta. Sin Web Audio, con el contexto suspendido o sin audio remoto, no hace nada y manda el respaldo del servidor. No graba: solo lee niveles. El `/end` durante un `closing` se registra como cierre ordenado completado por el cliente (`via=cliente`) y termina en `call_ended` con `finalized`.

Pantalla: mientras haya un `closing` vigente se muestra "La llamada terminará en unos segundos" (texto + barra, sin cuenta regresiva hablada); desaparece con `closing_cancelled` o al terminar. El botón de colgar sigue disponible.

### Observabilidad
Una línea por llamada, sin contenido: `Cierre de llamada: sesión <8> causa=<farewell|silence|weak_silence|post_outcome_max|tool|device|call_max|error> via=<cliente|servidor> desdeDesenlace=<s|n/d> despedidasCanceladas=<n>`. El texto del visitante nunca se loguea ni se audita: solo la clase y la causa.

### Prompt
Tras comunicar la decisión, Sofía pregunta UNA vez si necesita algo más y no alarga; ante una despedida (o el pedido del sistema) responde con una sola frase corta. Si el visitante dice que la puerta o el portón no se abrió: con aprobación sin apertura recuerda que conserjería ya fue avisada; con acceso abierto pide esperar unos segundos y, si sigue cerrado, pedir ayuda en conserjería o usar el citófono. No hay herramienta para avisar a conserjería desde la llamada: Sofía no dice que avisó si el sistema no lo hizo.

### Pendiente de verificar con audio real
Que la línea de tiempo (`start_ms`/`end_ms`) avance en tiempo real con el audio (si se pausa, el respaldo de 8 s y el cliente cubren); latencia real de los deltas de transcripción de entrada (define cuánto tarda en cancelarse una despedida); que `session.output_audio.delta` llegue por el sideband en WebRTC; el comportamiento de `session.instructions.append` como pedido de despedida; y el umbral del micrófono en la calle.

## 16. Insistencia tras un rechazo (una sola solicitud extra por llamada)

- **Regla:** máximo 2 solicitudes al residente por llamada: la original y UNA extra, sea un reenvío (durante la espera o tras "sin respuesta") o una insistencia tras un rechazo. Tras el segundo rechazo, o si ya se usó la extra, la decisión es final. Nunca tras una aprobación.
- **El servidor manda:** columna `concierge_sessions.residentRequestCount` (integer NOT NULL DEFAULT 0, y `residentRequestInsisted` boolean NOT NULL DEFAULT false; migración `1791910000000-ConciergeSessionResidentRequestCount`). No se deriva de datos existentes porque la sesión solo referencia la ÚLTIMA visita (`createdVisit`) y los avisos se cuentan por visita: no hay un dato fiable de cuántas solicitudes hubo en la llamada. `notifyResident` (original) y `resendNotification` (extra) la reservan con un UPDATE compare-and-set (`WHERE residentRequestCount = <leído>`) antes de crear o avisar, y la devuelven si la creación falla. Mensajes claros para Sofía: `REQUEST_ALREADY_SENT_MESSAGE`, `RESIDENT_REQUESTS_EXHAUSTED_MESSAGE`, `REQUEST_ALREADY_APPROVED_MESSAGE`, `INSIST_NEEDS_MESSAGE`.
- **Recordatorio vs. insistencia:** `reenviar_notificacion` sobre la MISMA solicitud que sigue esperando es un RECORDATORIO: sale con el texto normal y la clave de dedupe original (`intercom-call:<visitId>`). Dentro del enfriamiento (60 s) queda deduplicado y NO consume el cupo (el citófono físico la llama solo a los 30 s); pasado el enfriamiento sale y consume la única solicitud extra. Solo tras un RECHAZO se crea una solicitud NUEVA marcada como insistencia ("La visita insiste", `attempt: 2`, `visitorMessage`, clave `intercom-call:<visitId>:2`, columna `residentRequestInsisted`) y exige el mensaje de la visita (`visitReason`, guardado con `guardar_datos_visitante(motivo)`). Si la primera venció sin respuesta, la nueva sale como recordatorio (sin "insiste").
- **Por qué no se confunden las rondas:** la segunda solicitud es otra visita (`createdVisit` cambia); `respondToVisitor` exige el `visitId` vigente, así que una respuesta tardía a la primera da 409, no abre ni cuenta; además `persistResidentResponse` guarda la respuesta solo `WHERE createdVisit = <visitId respondido>`. El mensaje de la visita se limpia de caracteres de control, bidi y de ancho cero. La aprobación de la segunda pasa por el mismo `approve` + check-in + `emitDoorOpen` (interlock, tipo de acceso de la solicitud, auditoría `DoorOpenAuditor`) que la primera, con el claim atómico de siempre.
- **Sideband:** espejo en memoria (`resendUsed`) que veta `notificar_residente` tras un desenlace y una segunda `reenviar_notificacion`; una insistencia válida (`reenviado: true`) tras un rechazo vuelve a "esperando al residente" (`awaiting_resident: true`), cancela la fase de cierre (`closing_cancelled`) y en la espera rigen los plazos del residente (no el tope de 60 s). El desenlace de la segunda ronda vuelve a abrir la fase de cierre con los umbrales normales, y su comentario dice que es la decisión final.
- **Aviso al residente:** título "La visita insiste"; push con la app cerrada: nombre + "insiste en ingresar" + "Es la última solicitud" (nunca el mensaje); dentro de la app (notificación y `GET /concierge/session/:id/request`) `attempt: 2` y `visitorMessage` (sin caracteres de control, ≤ 140). La tarjeta de llegada y la de notificaciones muestran el mensaje y "Es la última solicitud de esta llamada".
- **Pantallas del visitante:** un `awaiting_resident: true` que llega después de una decisión es una ronda nueva: la decisión anterior deja de mostrarse y se espera la siguiente.
- **Citófono físico:** comparte las tools, así que el cupo del servidor también lo acota; su prompt legado cierra la llamada justo después de comunicar la decisión, así que en la práctica no insiste.

## 17. Llamada directa con el residente (audio, sin grabación)

Durante la llamada con Sofía (kiosco fijo o celular por QR), el residente puede hablar directamente con la visita. Plan: `~/.claude/plans/llamada-directa-visitante-residente.md`. Código: `backend/src/digital-concierge/direct-call/`.

**Quién inicia.** El RESIDENTE con "Hablar" en la tarjeta de la solicitud. La visita puede PEDIRLO a Sofía (`pedir_hablar_con_residente`, solo `web-kiosk` y `virtual-kiosk`): marca la solicitud (`visitorWantsToTalk`) y, solo si queda la solicitud extra de la llamada (el mismo cupo de 2 de `reenviar_notificacion`), re-notifica "La visita pide hablar contigo". Nunca conecta. Sofía no lo ofrece por iniciativa propia.

**Transporte.** El MediaMTX central hace de relé de audio (sin TURN ni componentes nuevos). Cada llamada tiene dos rutas efímeras: `call/<callId>/visitor` y `call/<callId>/resident` (`callId` = UUID v4). Cada lado PUBLICA su micrófono en su ruta (WHIP) y LEE la del otro (WHEP). La señalización pasa por el backend (igual que el WHEP de cámaras); el audio va por UDP 8189 al MediaMTX. Nada se graba (`record: no`).

### Máquina de estados

```
requested (solo la marca visitorWantsToTalk; no conecta nada)
   │  el residente toca "Hablar": POST /direct-call (claim atómico)
   ▼
ringing ── Sofía dice UNA frase ("Te comunico con el residente, un momento.") y se cierra su sesión con OpenAI
   │       (la ConciergeSession y la solicitud SIGUEN abiertas; plazo de espera del residente en pausa;
   │        el cupo del dispositivo queda retenido: no se puede abrir otra llamada de voz)
   │  ambos lados publicaron (WHIP 200)                       30 s sin conectar → ended(connect_timeout)
   ▼
connected                                                       3 min → ended(max_duration)
   │  colgar (cualquiera) / decisión del residente / revocación / la visita abandona la sesión
   ▼
ended(causa) ── sin decisión (resident_hangup, visitor_hangup, connect_timeout, max_duration): la solicitud
                queda PENDIENTE en la app del residente (Sofía no vuelve) SOLO 2 min desde el fin de la llamada
                (DIRECT_CALL_PENDING_DECISION_MS; menos si la solicitud vence antes). Pasado ese plazo la sesión se
                cierra como TIMEOUT por el camino de siempre (la solicitud expira; una aprobación tardía recibe el
                409 request_not_waiting y no abre). Con decisión (durante o después): la sesión se cierra
                COMPLETED. visitor_left / revoked / voice_gone / shutdown no dejan nada pendiente. Una sola
                llamada directa por sesión (también después de terminar).
```

Causas de `ended`: `resident_hangup`, `visitor_hangup`, `visitor_left`, `decided`, `connect_timeout`, `max_duration`, `revoked`, `voice_gone`, `shutdown`.

La decisión durante la llamada usa el MISMO `POST /concierge/session/:id/respond` → mismo bus → misma apertura (puerta o portón por tipo de visita, interlock, auditoría). La visita la recibe por `visitor:response` (Sofía ya no está); la llamada directa se cierra sola. Si la decisión llega DESPUÉS de un fin pendiente, se emite otro `ended` con `cause:'decided', requestPending:false` a la visita y a los residentes.

**Carrera decisión/claim.** Tras el claim confirmado en BD y ANTES del traspaso de Sofía, el backend relee la solicitud (`isRequestStillWaiting`: sesión ACTIVE, visita esperando aprobación, no vencida). Si ya se decidió, devuelve el claim (memoria y BD) y responde 409 `request_not_waiting` sin traspasar.

**Reinicio y apagado del backend.** Al arrancar (`onApplicationBootstrap`), las sesiones ACTIVE con `directCallStartedAt` y sin `directCallEndedAt` (traspasadas, sin nadie que las cierre) se marcan terminadas y se cierran CANCELLED con `endSessionIfActive` (la solicitud expira y se resuelven los avisos). Al apagar (`onModuleDestroy`): fin `shutdown` de las llamadas vivas, cierre CANCELLED de toda sesión traspasada (viva o pendiente) y espera de los `DELETE` a MediaMTX y de esos cierres con tope total de 2 s. Si MediaMTX responde sin `Location` válido se registra un warn (sin el valor).

### Contrato (para el frontend)

Rutas bajo `/api/v1`. Guard de transporte `ConciergeAuthGuard`: sesión humana (residente), kiosko web (`X-Hub-Secret` + `X-Hub-Id`) o celular del visitante (`X-Visitor-Token`). El LADO sale de la identidad autenticada, nunca del body: humano = residente, dispositivo dueño de la sesión = visita. Límite `concierge-direct-call`: 60/min por usuario o kiosko; en `end`, `whip` y `whep` el celular del visitante cuenta por `visitorId` + sesión (`@RateLimit(..., { visitorScope: 'session' })`), no por IP (muchas visitas comparten IP por CGNAT).

Todo 409 de estas rutas trae `{ statusCode: 409, message, code }` con `code` estable (`DIRECT_CALL_ERROR_CODES`, espejo en `frontend/src/helpers/directCall.ts`): `direct_call_taken`, `visitor_gone`, `request_not_waiting`, `peer_not_ready`. El cliente decide por `code`; el texto es solo respaldo. Si `direct_call_taken` le llega al MISMO residente que ya habló, el mensaje es "Ya hablaste con esta visita…" (nunca "otro residente").

| Método y ruta | Quién | Body | 2xx | Errores |
|---|---|---|---|---|
| `POST /concierge/session/:sessionId/direct-call` | Solo residente notificado y activo del condominio, o gestor (`digital-concierge.manage`) | — | 201 `{ sessionId, callId, side:'resident', phase:'ringing', connectTimeoutMs:30000, maxDurationMs:180000 }` | 401 sin sesión; 403 sin permiso, dispositivo o sesión sin condominio; 409 otro residente la tomó / la visita ya no está en la llamada / la solicitud ya no espera respuesta |
| `POST .../direct-call/whip` | Residente que la tomó o visita dueña | `{ callId, offer }` | 200 `{ answer }` | 400 SDP inválido; 403; 404 `callId` que no es el de la sesión; 409 llamada terminada; 502 MediaMTX rechazó; 503 MediaMTX sin configurar |
| `POST .../direct-call/whep` | Ídem | `{ callId, offer }` | 200 `{ answer }` | Ídem + 409 `{ code: 'peer_not_ready' }` mientras el otro lado o el propio no hayan publicado (nadie escucha antes de publicar su audio): reintentar cada 1,5 s dentro de los 30 s |
| `POST .../direct-call/end` | Residente que la tomó o visita dueña | — | 200 `{ ended: boolean }` (idempotente: `false` si ya había terminado) | 403; 404 la sesión no tuvo llamada directa |

`offer`: SDP de hasta 32 KB que empieza con `v=0`, con `m=audio` y SIN `m=video` ni `m=application` (solo audio). Sin trickle: el navegador espera a reunir los candidatos ICE antes de mandar la oferta (no hay `PATCH`, igual que el WHEP de cámaras). Un reintento del mismo lado reemplaza la sesión anterior.

Cómo se arma en el navegador (verificado en el spike, ver abajo):

```ts
// Publicar: el MISMO MediaStreamTrack del micrófono que usaba la voz (no pedir permiso otra vez).
const pub = new RTCPeerConnection();
pub.addTransceiver(micTrack, { direction: 'sendonly' });
await pub.setLocalDescription(await pub.createOffer());
await iceGatheringComplete(pub);            // tope ~3 s
const { answer } = await post(`/concierge/session/${sessionId}/direct-call/whip`, { callId, offer: pub.localDescription.sdp });
await pub.setRemoteDescription({ type: 'answer', sdp: answer });
// Escuchar al otro lado.
const sub = new RTCPeerConnection();
sub.addTransceiver('audio', { direction: 'recvonly' });
sub.ontrack = (e) => { audioEl.srcObject = new MediaStream([e.track]); audioEl.play(); };
// ...misma secuencia contra .../direct-call/whep, reintentando ante 409 peer_not_ready.
// Colgar: cerrar ambos peers (MediaMTX libera la ruta) y POST .../direct-call/end.
```

**Eventos a la visita** (`concierge:voice_event`, mismo canal y dueño que la voz: `/hub` o `/visitor`):

- `{ type:'call_ended', sessionId, reason:'handoff' }`: terminó SOLO la voz de Sofía. Cerrar el par de OpenAI conservando el micrófono; NO es el fin de la sesión.
- `{ type:'direct_call', sessionId, phase:'ringing', callId, connectTimeoutMs, maxDurationMs }`: empezar WHIP + WHEP (llega antes de que Sofía termine la frase; dejarla sonar).
- `{ type:'direct_call', sessionId, phase:'connected', callId, maxDurationMs }`.
- Al recibir `ringing` el cliente deja de enviarle audio a Sofía con `replaceTrack(null)` en el emisor de su par (`muteOutgoing`; no `track.enabled`, que también callaría el WHIP porque es la misma pista).
- Si `call_ended handoff` llega con la llamada directa ya terminada, la voz se cierra SIN conservar el micrófono.
- `{ type:'direct_call', sessionId, phase:'ended', callId, cause, requestPending, pendingDecisionMs? }`: cerrar los peers y detener el micrófono (no se conserva durante la espera). `requestPending` es `true` solo con `resident_hangup`, `visitor_hangup`, `connect_timeout` y `max_duration` sin decisión; entonces `pendingDecisionMs` (≤ 2 min) indica cuánto queda abierta la solicitud. Con `requestPending: true` mostrar "Esperando la decisión del residente" y seguir escuchando `visitor:response` (y `/status` de respaldo). No llamar `/voice/sessions/:id/end` salvo que la visita se vaya de verdad: eso termina la llamada directa y cierra la sesión (la solicitud expira).

**Eventos a los residentes** (socket raíz, `concierge:direct_call`, a cada residente notificado): `{ sessionId, callId, phase:'ringing'|'connected'|'ended', answeredByYou, cause?, pendingDecisionMs? }`. `answeredByYou: false` = otro residente la tomó (cerrar el aviso de "Hablar"). Con `pendingDecisionMs`, la tarjeta dice "La llamada terminó. Si no decides en 2 min, la solicitud vence." (sin cuenta regresiva).

**Detalle de la solicitud** (`GET /concierge/session/:id/request`) agrega `canTalk: boolean` (la solicitud espera respuesta, la visita sigue en la llamada de voz y nadie tomó una llamada directa) y `visitorWantsToTalk: boolean`. El aviso `intercom.call` de "pide hablar" trae `data.visitorWantsToTalk: true` y título "La visita pide hablar contigo".

### Frontend

- `frontend/src/helpers/directCall.ts`: espejo del contrato (eventos, causas, códigos de error, ventana de 2 min, parseo). `services/directCallTransport.ts`: WHIP (micrófono, `sendonly`) + WHEP (`recvonly`) con espera de ICE completa, reintento de `peer_not_ready` cada 1,5 s dentro de la ventana, `getStats` para saber si llega audio y quién habla; nunca detiene el micrófono (es de quien lo pidió).
- Visita: `services/visitorDirectCall.ts` (sin React) lo usan el kiosko fijo (`DigitalConciergeView`) y el celular (`visitorCallController`). `call_ended handoff` cierra el par de OpenAI con `close({ keepMicrophone: true })`; el residente suena en un `<audio>` propio (Sofía puede estar terminando su frase). "Colgar" con el residente en línea cuelga solo esa conversación (`direct-call/end`); después, "Colgar"/"Terminar llamada" sí cierra la sesión. Con `requestPending` se espera la decisión por `visitor:response` y `/status` de respaldo, ya sin micrófono. Si el navegador bloquea la reproducción del audio del residente, el kiosko fijo muestra el botón "Toca para escuchar".
- Residente: `services/residentDirectCall.ts` (store de la app, una llamada a la vez) + `ResidentDirectCallHost` (audio, `concierge:direct_call`, vibración ante "pide hablar"). "Hablar" en `ArrivalRequestCard` e `IntercomCard` solo con `canTalk`; dentro de la llamada "Dejar entrar", "Rechazar" (mismo `/respond`) y "Colgar". El micrófono se pide ANTES de tomar la llamada: un permiso denegado no le quita la llamada a otro residente. Si el audio no conecta, el residente cuelga solo (no deja a la visita esperando 30 s).

### MediaMTX

- `mediamtx-auth.service.ts` (lista blanca, fail-closed) agrega UNA rama: usuario `vigilia-call-<vence>` + `HMAC-SHA256(MEDIAMTX_AUTH_SECRET, "direct-call:<ruta>:<acción>:<vence>")` (`mediamtx/direct-call-credentials.ts`), solo WebRTC, solo `publish`/`read`, solo `call/<uuid>/visitor|resident` de una llamada VIVA (`DirectCallRegistry`), con vencimiento de 60 s. La credencial la acuña el backend por cada reenvío: `publish` solo de la ruta propia, `read` solo de la del otro (`signalingPathFor`). El navegador nunca la ve. Todo lo demás no cambia; el Basic del backend de cámaras ya no lee nada bajo `call/` (espacio reservado).
- `deploy/mediamtx.yml` con `logLevel: warn`: en `info`, MediaMTX registra cada sesión WebRTC con la IP del cliente, y aquí serían IPs de visitantes. El `mediamtx/mediamtx.yml` de desarrollo sigue en `info`.
- `deploy/mediamtx.yml` y `mediamtx/mediamtx.yml`: una entrada estática con regex `~^call/<uuid>/(visitor|resident)$`, `source: publisher`, `record: no`, `maxReaders: 2`. Las rutas de cámaras (registradas por la Control API) no cambian.
- Al terminar, el backend cierra las sesiones WHIP/WHEP en MediaMTX (`DELETE` del `Location`, verificado en v1.15.2 que no exige credencial); los navegadores también cierran sus peers.

### Despliegue

1. Migración `1791920000000-ConciergeSessionDirectCall` (4 columnas nullable/default, reversible).
2. **Reinicio manual de MediaMTX**: Dokploy NO recrea el contenedor `mediamtx` cuando solo cambia el `deploy/mediamtx.yml` montado. Tras desplegar: `docker restart <contenedor mediamtx>` y confirmar en su log que cargó la configuración (sin el reinicio, WHIP/WHEP de `call/...` responden "path is not configured" → 502 en el backend). Al reiniciar se cortan unos segundos las cámaras en vivo y el backend las vuelve a registrar.
3. Sin variables de entorno nuevas (usa `MEDIAMTX_URL` y `MEDIAMTX_AUTH_SECRET`).

### Cámaras de la entrada durante la llamada (video, sin grabación)

El residente que contestó ve en vivo las cámaras de la entrada del kiosco de la sesión y cambia entre ellas. Código: `backend/src/digital-concierge/entrance-cameras/` y la ruta `entrance-camera/whep` de `direct-call.controller.ts`; frontend `components/direct-call/EntranceCameraViewer.tsx`.

**Dónde vive la lista.** Columna `hubs."entranceCameraIds"` (`uuid[]`, orden = orden de los chips, la primera es la que se abre; máx. 6; vacía = sin visor). El kiosco (`web-kiosk` o `virtual-kiosk`) ES la entrada: la sesión ya trae su `hubId`, así que la autorización no necesita otra tabla. Sin FK (arreglo): al leerla se descartan cámaras inactivas, borradas o de otro condominio, en el orden guardado. La lista se congela al iniciar la llamada ("Hablar") como tope: una cámara agregada vale para la llamada siguiente; pero en CADA petición de video el backend revalida (`EntranceCamerasService.isStillEntranceCamera`, dos lecturas de una fila) que la cámara siga en la lista ACTUAL del kiosco, activa y sin borrar, así que quitarla o desactivarla corta el acceso de inmediato (403). Si esa lectura falla, se niega el video (503).

**Cómo la configura el Administrador.** Configuración › Acceso por QR, sección "Cámaras de la entrada": un editor por kiosco (fijo o QR impreso) con agregar, subir, bajar, quitar y Guardar. Mismo permiso que esa vista (`digital-concierge.virtual-access`, solo Administrador). Se audita el cambio (`DIGITAL_CONCIERGE`/`UPDATE`, entidad `Hub`, lista antes y después).

**Lo que el Administrador debe saber.** Una cámara de la lista la puede ver **cualquier residente que conteste una llamada de ese kiosco** (el que toma "Hablar", aunque no tenga permiso de cámaras), mientras dure esa llamada. Elegir solo cámaras que encuadren la entrada, no espacios comunes ni el interior de otras casas. La sección de configuración lo advierte en una línea.

**Aviso a la visita.** Mientras la llamada directa está viva (`ringing` o `connected`) y el kiosco tiene cámaras de la entrada, la pantalla de la visita muestra "El residente puede verte por la cámara de la entrada." (kiosco fijo: `KioskDirectCallStatus`; celular: `VisitorCallScreen`). El backend lo indica con `entranceCamerasVisible: boolean` en los eventos `direct_call` `ringing` y `connected` (calculado sobre la lista congelada al iniciar: si después se quita una cámara, el aviso sigue, del lado conservador). A la visita nunca le llegan ids ni nombres de cámaras. Al terminar la llamada el aviso desaparece.

**Pendiente para el paquete legal** (`docs/legal/`, Ley 21.719): revisar con el abogado si este aviso y el letrero de videovigilancia de la entrada bastan como información a la visita, y si el texto de privacidad del kiosco debe mencionar que un residente puede verla en vivo durante la llamada. Los textos legales (`frontend/src/legal/documents/*`, `kioskPrivacyNotice`) no se tocaron en este cambio.

| Método y ruta | Quién | Body | 2xx | Errores |
|---|---|---|---|---|
| `GET /concierge/entrance-cameras` | Administrador | — | 200 `{ kiosks: [{ id, type, location, active, cameraIds }], cameras: [{ id, name }] }` (solo activas del condominio) | 401; 403 |
| `PUT /concierge/entrance-cameras/:kioskId` | Administrador | `{ cameraIds: uuid[] }` (≤ 6, sin repetidas) | 200 el kiosco con su lista | 400 repetidas, más de 6 o cámara inactiva/ajena; 403; 404 kiosco de otro condominio o que no es kiosco |
| `POST /concierge/session/:sessionId/direct-call/entrance-camera/whep` | Solo el residente que contestó, con la llamada `connected` (los dos lados ya publican su audio) | `{ callId, cameraId, offer }` (`quality` se rechaza: 400) | 200 `{ answer, quality }` | 400 SDP inválido o campo extra; 403 visita, otro residente, sesión sin kiosco, cámara fuera de la lista congelada o ya no en la lista actual / inactiva / borrada; 404 `callId` ajeno o sesión sin llamada; 409 `peer_not_ready` (aún no conectada: el cliente reintenta en silencio cada 1,5 s) o llamada terminada; 502 MediaMTX no devolvió una sesión cerrable (sin `answer`) o como el WHEP de cámaras; 503 cámara sin stream o revalidación fallida |

- La respuesta de "Hablar" (`POST .../direct-call`) agrega `entranceCameras: [{ id, name }]` (vacío si el kiosco no tiene lista o si cargarla falla: la llamada de audio sigue igual).
- `offer`: SDP ≤ 32 KB, `v=0`, SOLO `m=video` (`recvonly`). Siempre el subflujo `sub` (~0,3-0,8 Mbps), forzado en el backend: el cliente no puede pedir el principal. Si la cámara no tiene `__sub` (o el sub falla), se cae al principal como en el mosaico. Sin botón de captura ni grabación.
- Solo con la llamada conectada (misma regla que escuchar el audio: el residente no ve a la visita antes de que ella lo oiga). Antes, `409 peer_not_ready`; el visor del residente muestra "El video se abre al conectar la llamada." sin negociar y, si igual recibe ese 409, reintenta en silencio a lo más durante la ventana de conexión.
- Fail-closed: si MediaMTX no devuelve un `Location` válido (`/<cámara>/whep/<uuid>`), `forwardOfferToMediaMtx(..., { requireSessionResource: true })` descarta la respuesta y responde 502 sin `answer` (log `warn` sin el `Location`): una sesión que el backend no puede cerrar podría sobrevivir a la llamada. No hay URL válida que cerrar; MediaMTX la descarta cuando vence su handshake WebRTC (el cliente nunca recibió la respuesta). `attachEntranceCamera` repite la regla como defensa: sin sesión cierra la cámara anterior de la llamada y responde 502.
- Transporte: el MISMO reenvío WHEP del mosaico (`StreamsService.forwardOfferToMediaMtx`, Basic del backend); el navegador nunca ve credenciales de MediaMTX. No cambia `mediamtx.yml` ni la lista blanca de `mediamtx-auth`.
- Una sesión de video por llamada: el backend guarda el `Location` de MediaMTX y lo cierra (`DELETE`, solo rutas `/<cámara>/whep/<uuid>`, nunca `call/`) al cambiar de cámara y al terminar la llamada por cualquier causa (colgar, decisión, vencimiento, revocación, apagado). Así el video no sobrevive aunque un cliente mantenga su peer abierto. Un WHEP que llega con la llamada recién terminada se cierra en el acto y responde 409.
- Límite `concierge-direct-call` (60/min por usuario, contador propio de esta ruta).
- Auditoría por cada cámara abierta: `STREAMS`/`READ`, entidad `Stream` = id de la cámara, `{ via: 'direct-call', conciergeSessionId, callId, cameraId }`. Nunca SDP ni credenciales.
- UI: visor arriba (alto `min(30svh, ancho·9/16)`), chips de cámara debajo (si hay más de una), luego el estado de la llamada y la fila Rechazar / Dejar entrar / Colgar (icono rojo con nombre accesible "Colgar"). Durante la llamada la tarjeta se reduce a nombre, unidad, patente, aviso QR y plazo. "Ocultar video" cierra el peer; "Ver la entrada" lo vuelve a abrir. Medido con Playwright (API simulada): botones visibles sin scroll en 390×844, 360×640 (kiosco fijo y QR) y 1440×900.
- Despliegue: migración `1791930000000-HubEntranceCameras` (columna con default `'{}'`, reversible). Sin variables nuevas y SIN reiniciar MediaMTX. Mientras el Administrador no configure la lista, nada cambia para el residente.
- No verificado: contra el MediaMTX v1.22.1 de producción (WHEP de cámara + `DELETE` del `Location` con Basic), celulares reales/4G ni la migración contra el Postgres de producción.

### Spike (2026-12-17, local, MediaMTX v1.15.2, dos Chromium headless)

WHIP de solo audio y WHEP cruzados por una ruta dinámica (`paths` con regex, `source: publisher`): las dos partes reciben Opus (`inbound-rtp` creciente, 0-2 paquetes perdidos, jitter 1-2 ms, RTT ~0-2 ms en loopback, jitter buffer ~160-225 ms) y cada una oye el tono del otro (440 Hz ↔ 880 Hz). Auth por ruta: publicar en el lado ajeno o sin credencial → rechazado; ruta fuera del patrón → "path is not configured"; WHEP antes de que el otro publique → 404 "no stream is available" (de ahí `peer_not_ready`). Producción corre v1.22.1: falta repetir la prueba allá (celulares, 4G, iOS).

### Riesgos y límites

- **Una sola instancia del backend**: el estado vivo está en memoria (igual que la voz). Un reinicio corta la llamada y, al volver a arrancar, la sesión huérfana se cierra CANCELLED; la columna `directCallStartedAt` impide una segunda llamada en la misma sesión.
- **UDP bloqueado** (redes corporativas, algunos Wi-Fi): sin TURN ni `webrtcLocalTCPAddress` no conecta; el cliente verá `connect_timeout`. Mitigación posterior: habilitar TCP de WebRTC en MediaMTX.
- **iOS / PWA**: la reproducción requiere un gesto previo ("Hablar" lo es para el residente; la visita ya tocó para iniciar la voz). Sin timbre real con la app cerrada (solo la push).
- La solicitud pendiente tras cortar sigue abriendo si el residente aprueba durante los 2 min siguientes al fin de la llamada (decisión de Benjamin). Pasado ese plazo vence, y una aprobación tardía no abre.
- Privacidad: se audita inicio, quién contestó, fin y causa; nunca SDP, credenciales ni audio. Es un tratamiento nuevo (conversación de voz entre personas, sin grabación): va a la lista del abogado.

## 18. Idioma y voz por defecto (2026-12-18)

En producción, en una llamada Sofía pasó a hablar en inglés, chino y japonés. Las instrucciones de voz mezclaban secciones en inglés y no fijaban el idioma; la doc de OpenAI pide escribir el prompt en el idioma de salida y anclarlo de forma explícita.

- **Voz** (`buildSofiaVoiceInstructions`, sección `# Idioma`, separada de `# Tono`): siempre español de Chile. No cambia de idioma por nombres, palabras sueltas, frases cortas, acento, muletillas, ruido, música ni conversaciones ajenas. Pasa a inglés solo si el visitante lo pide explícitamente; ningún otro idioma. Ante audio poco claro no adivina y pide en español que repita. El prompt no da indicaciones de acento (decisión de Benjamin): el sonido lo define la voz elegida.
- **Voz por defecto: `calandria`** (`DEFAULT_OPENAI_LIVE_VOICE`; antes `marin`, que es el default de la API). Está en la tabla "Voice options" de https://developers.openai.com/api/docs/guides/live-conversations: español, influencia regional argentina, femenina, natural. Esa tabla es de GPT-Live en general (no distingue entre `gpt-live-1` y `gpt-live-1.1`). No hay voces con influencia chilena; las otras en español son `luciernaga` (mexicana, femenina), `compas`, `hornero` (argentinas) y `destello` (mexicana), masculinas. [D] no ejercitada todavía con audio real. Se cambia con `OPENAI_LIVE_VOICE` sin tocar código.
- **Arranque** (`buildSofiaStartInstruction`) y **delegado** (`buildSofiaDelegateInstructions`): la llamada entera es en español; el delegado escribe siempre en español lo que la voz dice, también si el visitante pidió inglés (la voz se encarga).
- Se tradujo al español el texto bajo `# Interruption policy` y la segunda oración de la regla de espera. Se conservan tal cual los encabezados de la plantilla (`# Delegation policy`, `# Interruption policy`) y las frases de formato `Generate <|SpawnThinking|> when:`, `Do not generate <|SpawnThinking|> when:` y `Generate <|SpawnThinking|> before giving an answer that depends on backend work.`
- Fuentes: https://developers.openai.com/api/docs/guides/live-prompting ("Language and pronunciation", "Silence and background noise") y https://developers.openai.com/api/docs/guides/realtime-models-prompting ("Control language and accent separately").

### gpt-live-1 vs gpt-live-1.1 [D]
- `gpt-live-1` está deprecado: se apaga el **1-jun-2027** (https://developers.openai.com/api/docs/models/gpt-live-1). Su reemplazo, `gpt-live-1.1`, transcribe mejor y "maintains a more consistent accent and voice across languages".
- Protocolo: igual. Mismo endpoint `v1/live/sessions`, misma delegación `responses`, y la doc dice "GPT-Live-1.1 uses the same context events as GPT-Live-1" (`session.instructions.append`, `session.thinking.append`, `session.commentary.append`). Los eventos que maneja `live-sideband.service.ts` siguen documentados.
- **Prompt: distinto.** La guía de prompting dice que la plantilla es para `gpt-live-1.1` con la delegación "in plain language" (`Delegate to the backend when:` / `Do not delegate when:`), y que `<|SpawnThinking|>` es el formato de `gpt-live-1`. Por eso el default sigue en `gpt-live-1`: cambiar el modelo exige reescribir la política de delegación de la voz y probarla con audio real antes de producción. Pendiente antes del 1-jun-2027.
