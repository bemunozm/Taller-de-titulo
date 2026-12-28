# Métricas LPR de la tesis: lectura de patentes y respuesta del portón

Las dos métricas del LPR que mide el informe de tesis, con su definición exacta, de dónde sale
cada dato y qué NO miden. Contratos: `contracts/vehicle-crossings.json`, `contracts/metrics-lpr.json`,
`contracts/plate-track-meta.json` (`timing`) y `contracts/lpr-settings.cases.json` (`countsTraffic`).

| Métrica | Meta | Sección de `GET /dashboard/metrics/overview` |
| --- | --- | --- |
| Lectura de patentes diurna | >= 80 % de los vehículos contados | `plateReadRate` |
| Tiempo de respuesta de apertura del portón (desde la aparición y desde el cruce de la línea) | <= 5000 ms (95 % de las aperturas) | `gateResponse` |

La sección que ya existía (`response`) NO cambia de forma ni de nombre en el cable. Mide otra
cosa (de la emisión de la patente a la decisión del sistema) y la pantalla la rotula
**"Decisión del sistema"** para no confundirla con `gateResponse`.

## 1. Por qué hacía falta un "cruce"

Antes solo había registro de un vehículo si se le leía la patente: el worker seguía a un vehículo
desde una patente y el backend exigía patente en todas sus tablas. Un auto que entraba sin patente
legible se perdía sin rastro, así que no existía el total de vehículos y no se podía calcular un
porcentaje de lectura.

Un **cruce** es un vehículo que cruzó la línea de dirección de una cámara LPR, medido sobre el track
del VEHÍCULO (ByteTrack), no sobre el de la patente. Vive en la tabla nueva `vehicle_crossings`;
`plate_detections` y `vehicle_passages` siguen exigiendo patente (no se relajó nada).

## 2. El worker (`lpr/`)

* **Geometría**: la misma de la dirección (`lpr/utils/direction.py`, `detect_line_crossing`): borde
  inferior central de la caja del vehículo contra la línea de la cámara, con segmento (no recta
  infinita) y margen anti-ruido del 2 % de la diagonal. Un vehículo cruza una vez por id canónico
  (`processor/vehicle_crossings.py`).
* **Solo vehículos que pisaron la zona**: `firstSeenAt` es el primer cuadro con el borde inferior
  dentro de la zona de la cámara (sin zona, el primer cuadro en que se le siguió). Un vehículo que
  nunca pisó la zona no cruza.
* **Antirrebote**: si ByteTrack abre un id nuevo para el mismo auto justo después de cruzar (relink
  fallido) y "cruza" otra vez en el mismo sentido y lugar dentro de 3 s, no se emite de nuevo.
* **Todas las cámaras LPR con línea** emiten cruces (sirve de diagnóstico por cámara); solo las
  marcadas `countsTraffic` definen el total. **Sin línea válida no hay cruces.**
* **Envío asíncrono** (`VehicleCrossingSender`): cola acotada (8) y un hilo propio que codifica las
  fotos y hace el POST. Nunca bloquea el pipeline: con la cola llena el cruce se descarta y se
  cuenta (`dropped`, con aviso en el log). Antes de enviar espera 3 s y adjunta la patente que el
  worker haya emitido para ese vehículo en el intervalo (incluso si la emisión se descartó por el
  dedupe de 120 s: el vehículo sí leyó su patente).
* **Fotos**: recorte del vehículo y cuadro con la caja dibujada, por el mismo camino que las
  detecciones (JPEG nativo, el backend las sube a R2). Una foto inválida no pierde el cruce.
* **Timing de las lecturas** (`meta.timing`): `firstSeenAt`, `wokeAt`, `firstPlateReadAt`,
  `crossedAt` en ms epoch, monótonos por construcción (`firstSeenAt <= firstPlateReadAt <=
  detectionTimestamp`). `wokeAt` es el despertar del modo reposo (`RestController`) que cubrió al
  vehículo (nació hasta 20 s después del despertar o hasta el largo del anillo antes).
* **Apagado**: `LPR_EMIT_VEHICLE_CROSSINGS=false`. No altera la lectura de patentes ni la apertura.

## 3. La cámara que cuenta (`lprSettings.countsTraffic`)

Solo **Portón HD** cuenta los vehículos del acceso: las exteriores ven la calle y contarían autos que
pasan. `countsTraffic` es una regla del BACKEND (el worker la ignora). Se activa por endpoint, no a
mano en la BD. `PATCH /api/v1/cameras/:id/lpr-settings` **reemplaza** toda la configuración LPR
(`{}` la resetea), así que hay que enviar la configuración vigente completa más la bandera:

```
GET   /api/v1/cameras/<id>/lpr-settings        # copiar lprSettings
PATCH /api/v1/cameras/<id>/lpr-settings        # el mismo objeto + "countsTraffic": true
```

Mientras ninguna cámara la tenga, los cruces se guardan con `counted = false` y `plateReadRate`
sale vacío con `countingCameras: []` (la pantalla lo explica).

**Recálculo del histórico** (`CrossingRecountService`). Mientras una cámara cuenta, todos sus
cruces no anonimizados deben estar contados. El recálculo corre en segundo plano al guardar la
configuración con `countsTraffic: true` y al arrancar el backend (para las cámaras que ya la
tienen): marca `counted = true` y vincula con la regla de la sección 4, primero los cruces con
patente y luego el resto en orden cronológico, por lotes. Es idempotente y reanudable (un cruce
se marca después de vincularlo); un cruce que llegue justo mientras se enciende la bandera se
recoge en el siguiente arranque o al volver a guardar.

**Re-vinculación al arrancar.** Además, una vez por arranque y por cámara que cuenta, se reintenta
vincular los cruces ya contados que siguen sin pasada (no anonimizados), primero los que traen
patente. Así un cambio de la ventana de vinculación se aplica también al histórico. Es idempotente:
lo ya enlazado no se toca.

**Apagar la bandera** no borra ni des-cuenta: el histórico queda como está y solo los cruces
nuevos dejan de contar. Al volver a encenderla, los del intervalo apagado también se cuentan.

## 4. Vinculación cruce <-> lectura de patente

Solo los cruces contados se vinculan; los de otras cámaras quedan `counted = false` y nunca consumen
una pasada (`readBy = self` si traen patente, `none` si no).

Ventana **asimétrica**: la cámara que lee (exterior al entrar, estacionamiento al salir) ve al
vehículo antes de que cruce el portón, y la espera (aprobación del conserje, recorrido interno) puede
durar minutos; casi nunca lee mucho después.

- `LPR_CROSSING_MATCH_BEFORE_SECONDS` (default 180, máx. 900): la **última** lectura de la pasada
  (`lastSeenAt`) puede ser hasta ese tiempo anterior a la primera vista del cruce (`firstSeenAt`).
- `LPR_CROSSING_MATCH_AFTER_SECONDS` (default 30, máx. 300): la **primera** lectura de la pasada
  puede ser hasta ese tiempo posterior al cruce (`crossedAt`). `LPR_CROSSING_MATCH_SECONDS` es su
  nombre antiguo y solo rige si la nueva no está definida.

Con varias candidatas gana la de menor distancia a `crossedAt`; a igual distancia, la anterior más
reciente.

1. Con patente en el evento: `readBy = self`, enlazado a la pasada de esa patente (mismo condominio,
   sentido igual o `unknown`) dentro de la ventana. Si la
   pasada aún no existe queda `passageId = null` y se enlaza cuando llegue.
2. Sin patente: la pasada del mismo condominio y **mismo sentido** más cercana a `crossedAt`, leída
   por cualquier cámara y que ningún otro cruce tenga. Si alguna lectura de la pasada vino de la
   misma cámara del cruce: `self`; si no: `other_camera`.
3. Si no hay candidata: `none` (vehículo identificado, patente no leída).
4. **Re-vinculación tardía**: al crear o actualizar una pasada se reintenta con los cruces contados
   pendientes (`none -> other_camera/self`, `self` sin pasada -> `self` con pasada).
5. **Una pasada, un solo cruce**: lo garantiza la BD (índice único parcial sobre `passageId`) y el
   candado de fila (`FOR UPDATE SKIP LOCKED`) de la pasada en cada enlace.

**Riesgo conocido (autos seguidos).** La vinculación de un cruce sin patente es por tiempo y
sentido, no por identidad. Cuanto más ancha la ventana, más fácil que la patente se atribuya al cruce
equivocado del mismo sentido (dos autos seguidos, o alguien leído en la calle que no llegó a entrar).
Si hay tantas pasadas como cruces, el total y el % de lectura no cambian (solo cambia a qué cruce
quedó cada una); si hay más cruces que pasadas, o pasadas que nunca cruzaron, un cruce no leído puede
figurar como `other_camera` y **subir** el % de lectura. Contrastar con el conteo manual (sección 8).

Un cruce sin patente solo se reserva una pasada si no hay otro cruce con patente propia esperándola
(un cruce con patente enlaza antes por patente).

## 5. Métrica 1: lectura de patentes (`plateReadRate`)

* **Unidad**: un cruce con `counted = true`, agrupado por `crossedAt` en `America/Santiago`.
* **Leído** = `readBy IN ('self', 'other_camera')`; **no leído** = `none`.
* **% de lectura** = leídos / cruces x 100 (1 decimal; `null` si no hay cruces).
* **Franja diurna** = `METRICS_DAYTIME_START <= hora local < METRICS_DAYTIME_END` (inicio inclusivo,
  fin exclusivo; default 07:00-20:00; HH:MM; **opcionales**, no cambian el arranque). Nocturno = el
  resto. Inicio >= fin o un formato inválido hace fallar la validación del entorno.
* **Meta**: 80 % sobre la franja diurna (`daytime.meetsTarget`).
* **Salida**: totales (con `bySelf` y `byOtherCamera`), diurno y nocturno, serie por día (con su
  diurno), heatmap de 168 celdas (día de la semana x hora; el % lo calcula la UI) y lectura por
  cámara lectora (la cámara que leyó la patente: la del cruce si `self`, la de la primera lectura de
  la pasada si `other_camera`).
* **Exportación**: `GET /dashboard/metrics/plate-read-rate/detailed` (una fila por cruce, sin patente
  en ninguna forma; auditada como `DATA_EXPORT`). La lista de trazabilidad se exporta con
  `GET /detections/vehicle-crossings/export` (mismo ítem y alcance que la lista, tope 5000). El CSV lo arma el frontend.

### Limitaciones

* **Cruces no detectados**: un vehículo que el tracker no sigue (muy rápido, ocluido, de noche con
  poca exposición, en la zona solo unos cuadros) no genera cruce y queda fuera del denominador: el
  % puede salir inflado. Se mide con la auditoría manual (sección 8).
* **Cruces espurios**: un vehículo que cruza la línea sin entrar ni salir (maniobra, estaciona sobre
  la línea) cuenta. El margen anti-ruido y el antirrebote lo reducen, no lo eliminan.
* **El instante del cruce** es el del cuadro en que se confirma (el borde inferior debe quedar a
  >= 2 % de la diagonal de la línea): puede ir 0,1-0,3 s detrás del cruce real. No cambia los
  conteos, sí la hora de borde de la franja diurna.
* **Vinculación por ventana**: dos autos a menos de 30 s, uno sin patente leída, pueden intercambiar
  pasada; el cruce con patente propia enlaza primero por patente, pero un cruce sin patente que
  llega antes que el del otro auto puede tomar su pasada (sobrestima la lectura). La ventana es
  configurable.
* **Dedupe de patentes** (120 s): una patente repetida no genera lectura nueva; el cruce igual la
  lleva (`self`) porque el worker la recuerda por vehículo.
* Los cruces anteriores al despliegue no existen: la serie empieza el día del despliegue.
* Los cruces recalculados se vinculan con las pasadas que existan al recalcular (las anonimizadas
  no participan).

## 6. Métrica 2: respuesta de apertura (`gateResponse`)

* **Definición**: desde que el vehículo **aparece** en la zona de la cámara hasta que el **ESP32
  confirma el pulso del relé** (`relay_pulsed`). Total = `openConfirmedAt - vehicleFirstSeenAt`.
* **Unidad**: un `access_attempt` con decisión `Permitido` abierto **automáticamente** por la patente
  (sin `respondedAt`), con `openConfirmedAt` en el rango y la cadena completa y monótona
  `vehicleFirstSeenAt <= firstPlateReadAt <= emittedAt <= decidedAt <= openOrderedAt <= openConfirmedAt`.
  Un intento Registrado que una cámara de acceso promueve a Permitido conserva el timing de la lectura que lo promovió. Las aprobaciones del conserje, las aperturas manuales y los pendientes no cuentan. Los
  automáticos confirmados sin timing completo o con la cadena rota se cuentan en `excluded`.
* **Tramos** (nombres estables) y de dónde sale cada instante:

| Tramo | Cálculo | Fuente |
| --- | --- | --- |
| `appear_to_first_read` | `firstPlateReadAt - vehicleFirstSeenAt` | worker: primer cuadro en zona / primera lectura válida (incluye el despertar del reposo) |
| `first_read_to_emit` | `emittedAt - firstPlateReadAt` | worker: voto, espera de dirección y asentamiento; `emittedAt` = `detectionTimestamp` |
| `emit_to_decision` | `decidedAt - emittedAt` | backend: POST, pasada, búsqueda de vehículo/visita y decisión |
| `decision_to_order` | `openOrderedAt - decidedAt` | backend: notificaciones e interlock de la puerta peatonal hasta enviar `hub:door_open` |
| `order_to_confirm` | `openConfirmedAt - openOrderedAt` | red + hub + ESP32 hasta `relay_pulsed` |
| `appear_to_confirm` (total) | `openConfirmedAt - vehicleFirstSeenAt` | suma de los cinco |

* **Estadística**: `n`, mediana y p95 (`PERCENTILE_CONT(0.5)` / `(0.95)`) del total y de cada
  tramo, promedio, `% <= meta` (`withinTargetPct`) y meta (`targetMs` = 5000, `targetRate` = 95 %).
  Las medianas de los tramos **no suman** la mediana del total: la barra apilada usa los
  promedios (que sí suman) y muestra las medianas como cifra secundaria.
* **Relojes**: worker y backend corren en el mismo VPS, así que los instantes comparten reloj. El
  ESP32 solo aporta el evento: el instante de la confirmación lo toma el backend al recibirla.
* **Exportación**: `GET /dashboard/metrics/gate-response/detailed` (total y los cinco tramos por
  apertura, sin patente en ninguna forma).
* `responseTimeMs` y la sección `response` se conservan intactos (compatibilidad).

### Segunda medida: desde el cruce de la línea (`sinceCrossing`)

* **Definición**: desde que el vehículo **cruza la línea** de la cámara hasta que el ESP32 confirma
  el pulso: `crossingToConfirm = openConfirmedAt - crossedAt` (`crossedAt` lo informa el worker en
  `meta.timing`).
* **Por qué existe**: en la entrada el sistema **espera a propósito el cruce** antes de abrir, y lo
  que pasa antes de la línea depende de cómo conduce la persona (se detiene, avanza lento), no del
  sistema.
* **Las dos se conservan**: la medida desde la aparición **no cambia** (mismos campos y mismo
  cálculo); esta se agrega al lado, con la misma meta (`targetMs`, `targetRate`).
* **Qué entra**: solo aperturas que ya entran a `n` y además cumplen
  `vehicleFirstSeenAt <= crossedAt <= emittedAt`. El resto se informa en
  `sinceCrossing.withoutCrossing` (`sinceCrossing.n + withoutCrossing = n`).
* **Estadística**: `n`, mediana, p95, promedio, `withinTarget` y `withinTargetPct`; con `n = 0`, las
  medianas y porcentajes son `null`.
* **Día y noche** (ambas medidas): `daytime` y `nighttime` (`n`, mediana, `withinTarget`,
  `withinTargetPct`) según la hora local de `openConfirmedAt` y la franja `METRICS_DAYTIME_*` de la
  sección 5 (07:00 es diurno, 20:00 es nocturno). `daytime.n + nighttime.n = n`.
* **Exportación** (campos nuevos por fila): `crossedAt` (ISO UTC), `crossingToConfirmMs` y
  `withinTargetSinceCrossing` (`crossingToConfirmMs <= targetMs`); los tres son `null` sin cruce
  válido.
* **Límites**:
  * Las aperturas sin cruce válido quedan fuera de esta medida (no de la original), así que las dos
    pueden calcularse sobre conjuntos distintos.
  * El resultado depende de **dónde se dibuje la línea**: moverla cambia la serie.
  * Si la patente se confirma **después** del cruce, ese tiempo **sí cuenta**.

### Limitaciones

* **`vehicleFirstSeenAt` es el primer cuadro dentro de la zona**, no el primer píxel del vehículo en
  la cámara: si la zona no cubre la aproximación, el tiempo medido es menor al que percibe el
  conductor.
* **El interlock** de la puerta peatonal puede retener la apertura (hasta su plazo): ese tiempo está
  en `decision_to_order` y es parte del tiempo de respuesta real.
* La correlación orden -> confirmación (`commandId` -> intento) vive en memoria de un singleton
  (`OpenConfirmationRecorder`, acotado a 500 órdenes): un reinicio del backend en esos segundos
  deja esa apertura sin `openConfirmedAt`.
* Las aperturas anteriores a la corrección de la confirmación (PR #148 guardaba la suscripción en
  un servicio request-scoped y nunca se ejecutaba) no tienen `openConfirmedAt` y no entran en la
  métrica: la serie de `gateResponse` empieza el día en que se despliega la corrección.
* Solo se mide la apertura automática por patente: las aperturas con visita/QR/manuales no.

## 7. Retención y privacidad (Ley 21.719)

Igual que `plate_detections` (`docs/modulos/privacidad-ley-21719.md`):

* Fotos de cruces (`snapshotKey`, `frameKey`): se borran del bucket y se vacían las claves a los
  `RETENTION_IMAGES_DAYS` (categoría `vehicleCrossingImages`).
* La patente de un cruce se enmascara (`******`) a los `RETENTION_ACCESS_LOG_DAYS`
  (`vehicleCrossingsAnonymize`); la fila **no se borra**, así las métricas siguen contando.
* Supresión por patente: `findCrossings`/`anonymizeCrossings` encuentran los cruces con esa patente
  o cuya pasada enlazada la tiene, borran sus fotos (muestran el vehículo) y enmascaran la patente,
  antes de enmascarar las pasadas.
* Alcance: `GET /detections/vehicle-crossings` exige `detections.read`, filtra por condominio y solo
  responde a quien ve **todo** el condominio (`condominium.view-all`); un residente con alcance de
  familia recibe una página vacía. La patente nunca sale en estas respuestas ni en las exportaciones
  de cruces.
* Límites de la supresión y de la exportación del titular, finalidad y volumen: ver el [anexo de privacidad §12](privacidad-ley-21719.md#12-anexo-cruces-de-vehículos-y-métricas-lpr-2026-12-18). Hay que revisar la EIPD (§7) y el cartel (§6) de ese documento.

## 8. Auditoría manual (validación de la tesis)

`lpr/tools/audit_crossings.py` compara un conteo hecho a mano sobre una grabación diurna de Portón HD
con los cruces que registró el sistema en la misma hora:

```
python -m lpr.tools.audit_crossings --crossings export.json --manual manual.csv \
    --date 2026-12-18 --from 2026-12-18T10:00:00-03:00 --to 2026-12-18T11:00:00-03:00
```

1. Elegir 1-2 h diurnas con la grabación y anotar cada vehículo que entra o sale en un CSV
   (`hora,sentido,patente_leida`: `hora` ISO con zona o `HH:MM:SS` de Chile con `--date`, o segundos
   de video con `--clip-start`; `sentido`: `entra`/`sale`; `patente_leida`: `si`/`no` según si la
   patente se alcanza a leer en la imagen).
2. Exportar los cruces de esa ventana (`plate-read-rate/detailed`, JSON).
3. Ejecutar la herramienta. Reporta el error del conteo automático (faltantes = vehículos que el
   sistema no registró, sobrantes = cruces sin vehículo), el sentido acertado y el **% de lectura
   real frente al que reporta el sistema**. Con `--manual-total N --manual-read M` compara solo
   totales. El emparejamiento es 1 a 1 por cercanía (`--tolerance`, default 8 s).
4. Repetir tras cambios de cámara, zona o línea. Los CSV (patentes, personas) no se versionan.

## 9. Variables de entorno

| Variable | Dónde | Default | Efecto |
| --- | --- | --- | --- |
| `LPR_EMIT_VEHICLE_CROSSINGS` | worker (`lpr/`, compose `${VAR:-true}`) | `true` | apaga el envío de cruces |
| `LPR_CROSSING_MATCH_BEFORE_SECONDS` | backend | `180` (1-900) | cuánto antes del cruce puede haber leído la pasada |
| `LPR_CROSSING_MATCH_AFTER_SECONDS` | backend | `30` (1-300) | cuánto después (alias antiguo: `LPR_CROSSING_MATCH_SECONDS`) |
| `METRICS_DAYTIME_START` / `METRICS_DAYTIME_END` | backend | `07:00` / `20:00` | franja diurna (HH:MM, Chile); opcionales |

## 10. Despliegue

1. Migración `1792000000000-VehicleCrossingsAndGateTiming` (aditiva: tabla `vehicle_crossings` y
   ocho columnas nulas en `access_attempts`). `down` la revierte entera.
2. Desplegar backend y luego el worker (un worker nuevo contra un backend viejo recibe 404 en
   `vehicle-crossings` y 400 por `meta.timing`; ambos se degradan sin perder la patente: el cliente
   reintenta sin las fotos y el `timing` solo lo rechaza el DTO viejo, por eso el orden importa).
3. `PATCH` de `countsTraffic: true` en Portón HD (sección 3).
4. Observar un día y auditar una hora contra conteo manual (sección 8). Verificar que
   `openConfirmedAt` llega en las aperturas reales.
