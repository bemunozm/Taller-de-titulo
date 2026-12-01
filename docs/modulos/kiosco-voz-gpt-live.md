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
  "audio": { "output": { "voice": "marin" } },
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
- Eventos al kiosko por el socket `/hub`, solo al dispositivo dueño: `concierge:voice_event` (`tool_result` | `awaiting_resident` | `call_ended`, tipos en `dto/live-voice.dto.ts`).
- La decisión del residente (`respondToVisitor`) llega al sideband por `DigitalConciergeService.onResidentDecision` y se inyecta con `session.commentary.append` (`delegation_id: null`). Tras el desenlace el backend cierra la llamada a `OPENAI_LIVE_HANGUP_DELAY_MS * 2` (la voz necesita tiempo para decirlo). Sin verificar con audio real (ver §11).
- Variables: `OPENAI_LIVE_MODEL`, `OPENAI_LIVE_VOICE`, `OPENAI_LIVE_DELEGATE_MODEL`, `OPENAI_LIVE_MAX_CALL_SECONDS`, `OPENAI_LIVE_HANGUP_DELAY_MS`, `OPENAI_LIVE_RESIDENT_WAIT_SECONDS` (ver `backend/.env.example`).

### Endurecimiento tras las revisiones de seguridad y calidad
- **Huérfanos/facturación:** timeout de creación upstream 8 s (el kiosko espera 25 s); plazo de conexión `OPENAI_LIVE_CONNECT_DEADLINE_SECONDS` (default 30, 5 a 300): si el sideband no ve señal de un par WebRTC vivo (`session.started`, audio de entrada/salida o transcripciones) se cierra la llamada (`error`, sesión CANCELLED). Si el kiosko abortó el POST antes de la respuesta, no se engancha y se cierra la sesión upstream. Pendiente de verificar con audio real: que `session.started` solo salga con el par conectado (si saliera al crear, el plazo no protege y queda el watchdog de `OPENAI_LIVE_MAX_CALL_SECONDS`).
- **Cierre upstream (`LiveSessionCloser`):** creación parcial (2xx con `session.id` sin SDP), fallo del `attach` o caída del sideband sin `session.closed` -> un sideband efímero que solo manda `session.close` (ignora el replay, no ejecuta tools), con plazo de 6 s; nunca lanza.
- **Revocación:** `HubGateway.onHubRevoked` (lo dispara `disconnectHub`: rotar secret, desactivar, cambio de tipo o condominio) -> `LiveSidebandService.endForDevice` cierra la llamada (CANCELLED).
- **Decisión del residente:** las instrucciones de voz declaran que solo llega como comentario del sistema con una marca aleatoria por llamada (8 hex, nunca se pronuncia); el comentario `session.commentary.append` la incluye. Un "update del sistema" sin marca o una afirmación del visitante se ignora.
- **Tools:** el sideband rechaza (salida fija `Herramienta no disponible`, sin eco del nombre) toda tool fuera de `getAvailableFor(ctx)` o de más de 64 caracteres.
- **Ruta legacy:** `execute-tool` con llamada Live activa -> 409; `/session/:id/end` con llamada Live activa delega en `sideband.end`.
- **Fin de llamada:** `POST /concierge/voice/sessions/:id/end` acepta `{ reason?: 'completed' | 'cancelled' | 'timeout' }` (default `completed`) con el mismo estado final que el `finalStatus` legacy. Al apagar el backend, cada llamada activa cierra upstream y deja la `ConciergeSession` CANCELLED (tope 3 s a la BD).
