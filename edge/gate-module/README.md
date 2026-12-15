# Módulo de acceso (ESP32) — portón y puerta

Firmware de producción para los dos módulos de acceso de Vigilia. Cada ESP32 maneja **un** relé cableado como contacto seco en paralelo al pulsador existente. El mismo binario sirve para ambos: el rol (`accessType`) se configura, no se compila.

| Módulo | `accessType` | Evento que acepta |
| --- | --- | --- |
| Portón vehicular | `vehicular` | `hub:door_open` con `type: "vehicular"` |
| Puerta peatonal | `pedestrian` | `hub:door_open` con `type: "pedestrian"` |

Versión actual: **1.1.0** (OTA firmado, frescura de comandos, `hub:config`, `hub:reboot`, tabla de particiones propia con partición `cfg`).

## Cableado

ESP32 DevKit clásico (ESP32-D0WD) + módulo de 2 relés con optoacoplador JQC3F-05VDC-C, **activo en LOW** (LOW = contacto cerrado). Solo se usa el canal 1.

| Módulo de relé | ESP32 |
| --- | --- |
| RY-VCC | VIN (5 V) |
| VCC | 3V3 (jumper JD-VCC retirado) |
| GND (ambos) | GND |
| IN1 | GPIO 26 |

Botón de prueba local: el botón BOOT de la placa (GPIO 0), solo durante los primeros 10 minutos tras un encendido o un reset por EN (ver "Seguridad del relé").

## Antes de instalar

- [ ] Borrar el segundo perfil de red en ambos módulos (`clear net2_ssid`, `clear net2_psk`, `clear net2_host`, `clear net2_port`): net2 es solo para pruebas de banco.
- [ ] `net1_host` / `net2_host` deben ser **IP literal IPv4** (p. ej. `10.42.0.1`): con un nombre de host la resolución DNS bloquea sin control dentro de la conexión y la librería trata un error de resolución como éxito. `set` rechaza nombres.
- [ ] Provisionar **un módulo a la vez** y confirmar en el log del backend que quedó conectado antes de seguir con el otro. El limitador de fallos de autenticación es por IP (20 fallos / 5 min) y las dos placas comparten IP: credenciales erróneas en una bloquean a ambas.
- [ ] Confirmar que las **dos claves privadas de firma** (principal y respaldo) están guardadas fuera del repo y respaldadas (ver "Custodia de las claves"), y que cada una corresponde a la pública embebida: `node tools/sign-firmware.mjs pubhex --key <clave-privada.pem>` debe imprimir exactamente los 130 hex de `OTA_PUBKEY_PRIMARY` / `OTA_PUBKEY_BACKUP` en `ota_pubkeys.h` (además, `sign` se niega a firmar con una clave que no esté en `ota_pubkeys.h`). Después de sellar el módulo, esa es la única vía para actualizarlo.
- [ ] Seguir el "Plan de banco y versión que se sella" y las "Pruebas en banco antes de sellar".
- [ ] Leer "Lo que no se puede cambiar en un módulo sellado".

## Compilar

Requiere `arduino-cli` (el perfil `gate-module` de `sketch.yaml` fija el core `esp32:esp32 3.3.12`, `WebSockets 2.7.2` y `ArduinoJson 7.4.3`). La tabla de particiones es `partitions.csv` de esta carpeta: el core la copia sobre la del esquema `min_spiffs` del `fqbn` (hook `prebuild.3` de `platform.txt`), y el `fqbn` solo aporta el mismo tope de subida (1.966.080 bytes).

```bash
./build.sh                    # genera build/gate-module-<version>.bin (versión según version.h)
GATE_VERSION=1.1.2 ./build.sh # compila otra versión sin editar nada a mano
```

`GATE_VERSION` se pasa al compilador como `-DFIRMWARE_VERSION_TEXT`: `version.h` nunca se edita (una interrupción no puede dejarlo con otra versión) y el marcador `VIGILIA_FW=` y el nombre del `.bin` siguen a esa versión (el script comprueba que el binario lleve el marcador correcto). `build.sh` falla si la imagen no cabe en el slot OTA (0x1E0000 = 1.966.080 bytes) e imprime tamaño y margen.

**El build no es reproducible bit a bit** (fechas y rutas quedan dentro del binario): se firma y se publica **exactamente el mismo archivo** que produjo `build.sh`; no se recompila "la misma versión" para firmarla.

Tabla de particiones (`partitions.csv`, **no se puede cambiar por OTA**; está fijada antes de sellar):

| Nombre | Tipo | Offset | Tamaño | Uso |
| --- | --- | --- | --- | --- |
| nvs | data/nvs | 0x9000 | 0x5000 | NVS por defecto: valores mutables (`pulseMs`, piso de versión, calibración PHY). El core la formatea sola si la ve rota. |
| otadata | data/ota | 0xe000 | 0x2000 | slot OTA activo |
| app0 | app/ota_0 | 0x10000 | 0x1E0000 | firmware |
| app1 | app/ota_1 | 0x1F0000 | 0x1E0000 | firmware |
| **cfg** | data/nvs | **0x3D0000** | 0x10000 | **aprovisionamiento** (`hubId`, `hubSecret`, `accessType`, perfiles de red). Nadie la borra automáticamente. |

Sin partición `coredump` (un panic no gasta segundos escribiendo 64 KB en flash con el pin del relé en juego). 0x3E0000–0x400000 queda libre.

¿Por qué `cfg`? Al arrancar, `initArduino()` del core borra la partición NVS **por defecto** completa si `nvs_flash_init()` devuelve `NO_FREE_PAGES` o `NEW_VERSION_FOUND`, antes de `setup()`. Si el aprovisionamiento viviera ahí, un módulo sellado perdería `hubId`, `hubSecret` y WiFi y quedaría fuera de línea para siempre. `cfg` la inicializa el firmware con `nvs_flash_init_partition`; si **esa** inicialización falla, **no se borra**: se informa (`cfgStorage: "error"` en el heartbeat y en el log), no se escribe en ella y el módulo sigue leyendo la copia de la NVS por defecto; las escrituras de aprovisionamiento se rechazan.

**Doble copia del aprovisionamiento.** El aprovisionamiento vive en **dos** lugares: `cfg` y la NVS por defecto (mismo namespace y claves que el firmware 1.0.x). Regla de lectura: se usa `cfg` si está completa; si `cfg` está incompleta o en error y la copia de la NVS por defecto está completa, se usa **siempre** esa copia (sin mirar la marca `migrated`); solo si ninguna está completa el equipo está sin aprovisionar. `set`/`clear` por consola escriben primero `cfg` y luego la NVS por defecto (si la segunda falla se informa pero el comando no falla). Al arrancar, si una zona está completa y la otra incompleta o distinta, se repara la incompleta copiando desde la completa (relee y compara; si ambas están completas y difieren, manda `cfg`), como máximo una vez por arranque y **sin borrar nunca nada**; nunca se escribe en `cfg` si está en `error`. Con ambas iguales no hay ninguna escritura al arrancar. El heartbeat y `show` informan `cfgSource` (`cfg` o `legacy`: de dónde se cargó realmente en este arranque) y `cfgCopies` (0, 1 o 2 copias completas tras la reparación); `cfgStorage` conserva sus valores.

Archivos que genera el build (en `build/`):

| Archivo | Offset de grabado | Uso |
| --- | --- | --- |
| `gate-module.ino.bootloader.bin` | 0x1000 | USB |
| `gate-module.ino.partitions.bin` | 0x8000 | USB |
| `boot_app0.bin` (del core: `…/hardware/esp32/3.3.12/tools/partitions/boot_app0.bin`) | 0xe000 | USB (reinicia `otadata`) |
| `gate-module.ino.bin` | 0x10000 | USB |
| `gate-module-<version>.bin` | — | copia de la app para OTA (se firma) |
| `gate-module.ino.merged.bin` | 0x0 | solo equipo nuevo |

El `.bin` para OTA es `build/gate-module-<version>.bin` y **debe firmarse** (ver "OTA firmado"). `build.sh` no firma: la clave privada vive fuera del repositorio.

Herramienta de firma (Node 22, sin dependencias) y sus tests:

```bash
node --test tools/sign-firmware.test.mjs
node tools/sign-firmware.mjs check --bin build/gate-module-<version>.bin   # magic, tamaño, marcador
```

## Grabar por USB

Primero: mantén presionado BOOT, toca EN (reset) y suelta BOOT (la placa CH9102 no tiene auto-reset).

**Módulo ya provisionado.** Graba las piezas por separado; **nunca** el `merged.bin` desde 0x0 ni nada en `0x9000` (nvs) ni en `0x3D0000` (**cfg**): son las dos zonas con datos que no se deben pisar al regrabar:

```bash
esptool --chip esp32 --port COMx --baud 115200 write-flash \
  0x1000  build/gate-module.ino.bootloader.bin \
  0x8000  build/gate-module.ino.partitions.bin \
  0xe000  <core>/tools/partitions/boot_app0.bin \
  0x10000 build/gate-module-<version>.bin
```

Antes de grabar, comprueba la imagen que vas a poner en 0x10000 (el mismo archivo con nombre de versión que luego se firma): `node tools/sign-firmware.mjs check --bin build/gate-module-<version>.bin` (magic, tamaño, marcador). `gate-module.ino.bin` es el mismo contenido, pero no lleva la versión en el nombre.

Esto deja la NVS y `cfg` intactas y reinicia `otadata` (arranca desde `app0`). **Migración**: un módulo provisionado antes de que existiera `cfg` (la puerta peatonal) guarda su aprovisionamiento en la NVS por defecto. Con la tabla nueva, en el primer arranque, si `cfg` no tiene aprovisionamiento completo y la NVS antigua sí, el firmware lo copia a `cfg`, lo relee y compara, deja una marca `migrated` (informativa) y desde entonces usa `cfg`, manteniendo la copia original (doble copia, ver arriba). El original **no se borra**. Si `cfg` está vacía y no hay nada que migrar, el equipo está sin aprovisionar (como hoy). Con la tabla **antigua** (sin `cfg`) el firmware sigue funcionando y guarda en la NVS por defecto (`cfgStorage: "legacy_table"`), pero su slot OTA es solo de 0x140000: `otaSlotBytes` en el heartbeat permite detectarlo desde el backend.

**Equipo nuevo** (sin nada que conservar): usa el merged, que incluye bootloader, tabla, `boot_app0` y app (y borra todo lo demás):

```bash
esptool --chip esp32 --port COMx --baud 115200 write-flash 0x0 build/gate-module.ino.merged.bin
```

y luego provisiona por consola serial.

Un cable USB defectuoso causó grabaciones parciales en la bancada; si pasa, graba en trozos (una dirección por comando) o cambia el cable.

## Provisionar por consola serial

Terminal serial a 115200. El módulo **no se conecta** hasta tener `hubId`, `hubSecret`, `accessType` y al menos un perfil de red completo (`ssid`, `psk`, `host` IPv4, `port`). Los valores se validan y se guardan (el aprovisionamiento en `cfg`, `pulseMs` en la NVS por defecto); aplican tras `reboot`.

```text
set accessType vehicular
set hubId <HUB_ID>
set hubSecret <HUB_SECRET>
set net1_ssid Vigilia-IoT
set net1_psk <WIFI_PSK>
set net1_host 10.42.0.1
set net1_port 8080
set net2_ssid <WIFI_DE_PRUEBA>
set net2_psk <WIFI_PSK_2>
set net2_host <IP_DEL_PC>
set net2_port 3000
set pulseMs 500
show
reboot
```

Comandos: `help`, `show` (psk y secret enmascarados), `set <clave> <valor>`, `clear <clave>`, `pulse` (pulso local de prueba), `reboot`.

**Ventana de 10 minutos**: `set`, `clear`, `pulse` y `reboot` (igual que el botón BOOT) solo funcionan durante los 10 minutos posteriores a un encendido o un reset por EN; `help` y `show` siempre. Tras un reinicio por software (`reboot`, `hub:reboot`, OTA), panic, watchdog o brownout la ventana **no** se abre. Para reconfigurar por serial hay que reiniciar el equipo con el botón EN o cortando su alimentación y escribir dentro de los 10 minutos. Qué reset genera abrir el puerto con esptool/pyserial (que conmuta DTR/RTS): esta placa CH9102 **no tiene auto-reset**, así que abrir el puerto no reinicia nada; un reset por EN (botón o RTS) suele reportarse como `poweron` (`rst:0x1`) en el ESP32, y eso abre la ventana. Se debe verificar en el equipo: `show` imprime `last reset` y si la ventana está `OPEN` o `locked`.

Con dos perfiles, el módulo escanea y se une a la red configurada con mejor señal; conecta al `host:port` de **esa** red. No soporta SSID ocultos. El `hubId`/`hubSecret` los entrega el backend al crear el hub (`POST /api/v1/hubs`); nunca van en el código ni en el repositorio.

## Lo que no se puede cambiar en un módulo sellado

Una vez sellado no hay USB ni consola serial (y fuera de la ventana de 10 minutos la consola está bloqueada de todos modos). Quedan **fijos** (solo cambian regrabando por USB, abriendo la caja):

- SSID y PSK de la WiFi.
- IP y puerto del puente (`host:port`, hoy `10.42.0.1:8080`).
- `hubId` y `hubSecret`.
- `accessType`.
- La tabla de particiones (incluida la ubicación de `cfg`) y las claves públicas de firma que tenga la imagen instalada (estas últimas solo se renuevan con un OTA firmado).

Consecuencia: **una Raspberry de reemplazo debe recrear la red con los mismos SSID y PSK y el puente en `10.42.0.1:8080`**, y el backend debe seguir reconociendo el mismo `hubId`/`hubSecret`. Si cambia cualquiera de ellos, el módulo queda inalcanzable (se reinicia cada 6 h intentando reconectar, pero no puede aprender los valores nuevos). Solo `pulseMs` es ajustable en caliente (`hub:config`).

## OTA firmado

El módulo **solo instala firmware firmado**. No existe ninguna bandera de compilación, comando serial ni ruta alternativa que lo evite.

### Flujo de publicación

1. Subir `FIRMWARE_VERSION_TEXT` en `version.h` (o usar `GATE_VERSION=… ./build.sh`; solo se acepta una versión mayor que `max(versión compilada, piso persistido)`) y compilar: `./build.sh` → `build/gate-module-<X.Y.Z>.bin`.
2. Firmar con la clave privada (guardada fuera del repo, p. ej. `C:\Users\<usuario>\vigilia-secrets\ota-signing-primary.pem`):

   ```bash
   node tools/sign-firmware.mjs sign --key <ota-signing-primary.pem> --bin build/gate-module-<X.Y.Z>.bin
   node tools/sign-firmware.mjs verify --pub <clave-publica.pem|hex> --bin build/gate-module-<X.Y.Z>.bin
   ```

   Antes de firmar, la herramienta comprueba que la clave privada corresponde a una de las dos públicas de `ota_pubkeys.h` (si no, se niega; `--skip-key-check` existe solo para tests), el magic `0xE9`, el tamaño (100 KiB a 0x1E0000) y que el binario contenga el marcador `VIGILIA_FW=<versión>` igual a la versión del nombre de archivo; si algo no coincide, se niega a firmar. Escribe `build/gate-module-<X.Y.Z>.bin.sig` (base64 DER en una línea) e imprime el sha256.

   Si la clave privada está cifrada (PKCS#8, recomendado), la contraseña se pide por la terminal sin eco, o se toma de la variable de entorno `VIGILIA_OTA_KEY_PASSPHRASE`. Las claves sin cifrar siguen funcionando. Los `*.pem` y `*.key` están en el `.gitignore` de este directorio.
3. Copiar **ambos** archivos (`gate-module-<X.Y.Z>.bin` y `gate-module-<X.Y.Z>.bin.sig`) al directorio `HUB_FIRMWARE_DIR` del backend.
4. Disparar el OTA desde el backend. Este emite `hub:ota` con `{version, file, sha256, size, signature}`.

### Qué hace el módulo (en orden)

1. En el callback del socket solo comprueba el **formato** y encola: firma presente, base64 estándar (≤ 128 caracteres), DER estricto de ECDSA (`SEQUENCE { INTEGER r, INTEGER s }`, sin bytes sobrantes); `version` `X.Y.Z` mayor que la compilada (si no: `version is not newer than the running firmware`) y mayor que el piso persistido (si no: `below_version_floor`); `file` = `gate-module-<version>.bin`; `sha256` en hex de 64 caracteres; tamaño entre 100 KiB y 0x1E0000. Sin firma → `hub:error` `ota failed` con `reason: "signature_missing"`.
2. Se rechaza con `reason: "rollback_pending"` mientras haya una imagen pendiente de confirmar, con `crypto_selftest_failed` si el autotest criptográfico falló (antes se **vuelve a ejecutar**, a lo más cada 10 s, y se decide con el resultado nuevo), y con `ota_rate_limited` si hubo otro OTA aceptado hace menos de 10 s.
3. En `loop()` (una sola vez por OTA) se verifica **la firma, antes de descargar nada**: depende solo de `version` y `sha256` del payload, así que un OTA sin firma válida ni siquiera abre la red ni toca la flash. Inválida → `ota failed` con `reason: "signature_invalid"`. Es válida si verifica con **cualquiera** de las dos claves públicas embebidas (`ota_pubkeys.h`: principal y respaldo). Solo después de verificar apaga el relé (un `hub:ota` mal firmado no corta un pulso en curso) y emite `ota_downloading` 0 %.
4. Descarga `http://<host>:<port>/api/v1/hubs/firmware/<file>` con `X-Hub-Id` y `X-Hub-Secret` (una petición por conexión, sin reutilizarla). `Content-Length` debe ser `size` y `X-Firmware-Sha256` debe igualar el `sha256` del payload. Plazo total de 5 minutos para el cuerpo; 15 s sin datos (incluidas lecturas de 0 bytes) abortan. **Límite conocido**: `http.GET()` (conexión + cabeceras) tiene 5 s + 10 s con un servidor normal, pero `HTTPClient` reinicia su temporizador con cada línea de cabecera; un servidor que gotea cabeceras puede retenerlo hasta que el watchdog de 30 s reinicie el módulo. Es un reinicio recuperable (todavía no se escribió nada), nunca un estado permanente.
5. Escribe en la partición OTA inactiva calculando SHA-256 en streaming; antes de `Update.end` el sha256 calculado debe coincidir con el payload y con la cabecera. Si algo falla, aborta y la imagen en ejecución queda intacta (un corte de luz o de WiFi a mitad de descarga deja la imagen anterior y el OTA se puede reintentar).
6. Con todo verificado, apaga el relé y reinicia.

`ota failed` y `ota_rebooting` incluyen `minStackFree` (pila libre mínima de la tarea del loop, en bytes).

### Mensaje firmado

Bytes ASCII exactos, **sin salto de línea final**:

```text
vigilia-gate-ota-v1\n<version>\n<sha256 hex en minúsculas>
```

La firma es ECDSA P-256 sobre el SHA-256 de ese mensaje, codificada en DER y luego en base64 estándar. Como la versión va dentro del mensaje, un binario viejo ya firmado no se puede re-etiquetar como una versión mayor. Vector de prueba (clave efímera) en `tools/ota-test-vector.json`, para contrastar backend y firmware.

### Autotest criptográfico y piso de versión

- En cada arranque el módulo ejecuta un vector de prueba embebido (`ota_selftest_vector.h`: clave de prueba distinta de las de producción, una firma válida y una inválida) **por el mismo código que verifica un OTA real** (base64/DER, armado del mensaje, mbedtls). El resultado va en el log serial y en el heartbeat (`cryptoSelfTest: true|false`). Si falla: no se confirma una imagen pendiente (el rollback la revierte), se emite `hub:error` `crypto_selftest_failed` y los OTA vuelven a ejecutar el autotest antes de decidir (un fallo no queda cacheado para siempre).
- **Piso de versión persistente**: al confirmar una imagen nueva se guarda en NVS (namespace `gatefw`, partición NVS por defecto) la versión más alta confirmada, y se informa en el heartbeat (`versionFloor`). Un OTA debe ser mayor que `max(versión compilada, piso)`. Un rollback no baja el piso, porque la versión abandonada nunca se confirmó. Una imagen no pendiente (grabada por USB o ya confirmada) repara el piso en su primer `hub:connected` si un corte de luz impidió escribirlo. El piso vive en la NVS por defecto: si el core la formatea, se pierde (la protección contra retroceso se reduce a la versión compilada).
- El binario contiene el texto `VIGILIA_FW=<versión>` (búscalo con `strings`) para comprobar qué versión es un `.bin`.

### Custodia de las claves

- Hay **dos** claves ECDSA P-256: principal (releases normales) y respaldo (guardada offline, solo para emergencias o para rotar la principal). Las públicas están en `ota_pubkeys.h` y en el repo; las **privadas nunca** van al repo, al backend ni a un chat.
- Guardar cada privada cifrada en al menos dos lugares independientes (gestor de contraseñas / disco cifrado + respaldo físico), la de respaldo separada de la principal.
- **Perder ambas privadas = el módulo no se puede actualizar nunca más** (sellado, sin USB). Filtrar la principal: firmar una versión nueva con la de respaldo que reemplace la clave en `ota_pubkeys.h`.
- Rotar una clave exige un firmware firmado por una clave que el módulo ya conoce.

### Avance, rollback y reintentos

Avance y fallos por `hub:stateChanged` (`ota_downloading` 0/25/50/75 %, `ota_rebooting`) y `hub:error` (`ota failed` con `reason`). Tras el reinicio la imagen queda pendiente de verificación y se confirma recién cuando llega `hub:connected` **y** pasó el autotest; si en 5 minutos no ocurre, el módulo apaga el relé y vuelve a la imagen anterior (una versión nueva que no logra hablar con el backend nunca se confirma). `rollbackPending` solo se limpia si la confirmación de ESP-IDF devolvió `ESP_OK`; si no, se reintenta en el siguiente `hub:connected` (`hub:error` `confirm_failed`). Si la llamada de rollback retorna (error), el módulo apaga el relé y reinicia, porque cualquier reinicio mientras la imagen está pendiente también revierte. En un arranque normal esto no aplica.

### Qué NO cubre

- **Sin TLS**: el tramo WiFi entre el módulo y el backend va en claro (HTTP / WebSocket) dentro de una red WPA2 aislada. La firma impide instalar firmware ajeno, pero no oculta el tráfico ni autentica al backend ante el módulo: quien pueda interponerse en la red podría, por ejemplo, desfasar el reloj que el módulo usa para la frescura de comandos. TLS y el fijado de BSSID se entregarán después por OTA firmado.
- Un módulo ya sellado no se puede reflashear por USB: un firmware firmado y confirmado con un defecto lógico solo se corrige publicando una versión mayor.

## Frescura y deduplicación de `hub:door_open`

Payload: `{ type, commandId, issuedAt, visitId?, plate? }` (`commandId` UUID ≤ 64 caracteres, `issuedAt` epoch en ms). El módulo pulsa **solo si**:

- `type` coincide con su `accessType`;
- tiene la hora sincronizada: toma `serverTime` de `hub:connected` (número epoch en ms o string ISO-8601 UTC) y lo refresca con la respuesta (ack) de cada heartbeat, para que no derive en conexiones de semanas; guarda `offset = serverTime - uptime` en 64 bits;
- trae `commandId` e `issuedAt`, y `|ahora_estimado - issuedAt| <= 15 s`;
- el `commandId` no está entre los últimos 16 aceptados.

Cada rechazo emite `hub:error` con `reason` e incluye el `commandId`: `missing_freshness`, `clock_unsynced`, `stale_command`, `duplicate_command`; además `busy_ota` (comando recibido durante una actualización) y `type_mismatch`. Un `commandId` aceptado se recuerda aunque el relé esté ocupado o en enfriamiento: un reintento debe usar un `commandId` nuevo. `relay_pulsed` y `pulse_rejected` (`hub:stateChanged`) incluyen el `commandId` cuando viene del backend. El botón BOOT y el comando serial `pulse` no pasan por esta regla.

## Ajuste remoto: `hub:config`

`hub:config` con `{ pulseMs }` (entero 100–1000, los mismos límites que `set pulseMs`; el tope duro de 1000 ms del relé no cambia). Se valida y se aplica **en RAM al instante**; responde `hub:stateChanged` `{state:"config_updated", pulseMs}` o `hub:error` con `reason: "config_invalid"`. **Ninguna otra clave** se puede cambiar por esta vía (red, `hubId`, secreto y `accessType` solo por consola serial).

Para no desgastar la flash, la persistencia en NVS tiene presupuesto: solo se escribe tras **60 s sin cambios** del valor y como máximo **1 escritura cada 10 minutos**; si la escritura falla, se reintenta en la siguiente ventana permitida en vez de perder el valor. Se aceptan como máximo **6 `hub:config` por minuto**; el resto se rechaza con `reason: "config_rate_limited"`. **Si el módulo se reinicia antes de persistir, vale el valor guardado anterior** (el backend debe reenviar `hub:config` tras cada `hub:connected` si quiere un valor distinto del guardado).

## Reinicio remoto: `hub:reboot`

Evento sin parámetros; salvavidas para un módulo sellado en un estado atascado. Se acepta solo con uptime ≥ 10 minutos, sin OTA en curso y sin rollback pendiente: apaga el relé, emite `hub:stateChanged` `rebooting` y reinicia (desde `loop()`, tras dejar salir el evento). Si no se acepta, `hub:error` con `reason: "reboot_rejected"` y el motivo en `error`. Un reinicio por software **no** abre la ventana local de 10 minutos.

## Recuperación y robustez

- Reconexión de WiFi y socket con backoff exponencial (1 s a 30 s) sin límite de intentos: tras una caída de horas o días de la Raspberry el módulo vuelve solo.
- Escalado de recuperación sin enlace (ver "Recuperación del enlace WiFi"): reinicio del radio WiFi, luego reinicio del módulo con umbral creciente; el reinicio de **6 horas** sin `hub:connected` queda como red de seguridad final (tope del umbral).
- Todos los temporizadores usan aritmética sin signo sobre `millis()` (o el contador de 64 bits), seguros ante el desborde de ~49 días.
- `loop()` cede el CPU (`delay(1)`) en cada vuelta.
- Heartbeat cada 60 s con versión, uptime, RSSI, `freeHeap`, `minFreeHeap`, `maxAllocHeap`, `minStackFree` (pila libre mínima de la tarea del loop, en bytes), `resetReason` (p. ej. `poweron`, `task_wdt`, `panic`, `brownout`, `software`), `timeSynced`, `cryptoSelfTest`, `versionFloor`, `otaSlotBytes` (tamaño del siguiente slot OTA; 0x1E0000 = 1966080 con la tabla actual, 0x140000 con la antigua) `wifiRecoveries`, `linkRebootStreak`, `lastScanCount`, `lastDisconnectReason` (ver "Recuperación del enlace WiFi"), `cfgStorage` (`ok`, `legacy_table` o `error`), `cfgSource` (`cfg` o `legacy`) y `cfgCopies` (0, 1 o 2).

## Recuperación del enlace WiFi

Incidente que lo originó (portón, 1.1.2, RSSI -74 dBm junto al motor): tras un reinicio por `task_wdt` y otro por `poweron` (probable caída de alimentación al arrancar el motor), el módulo quedó encendido pero **no intentó asociarse durante 3 h 10 min**: `HubLink` solo reintentaba escanear con backoff y nunca reiniciaba el radio; salió al pulsar EN. Ahora, medido con el uptime de 64 bits desde la última vez que el enlace estuvo `Ready` (o desde el arranque):

1. **Nivel 1: reinicio del radio WiFi, solo cuando no hay WiFi** (no asociado / no ve la red). Se reinicia a los **30 s, 1 min y 2 min** de perder el WiFi, y después **cada 2 min** mientras no se llegue al nivel 2; o antes, tras **3 escaneos seguidos** sin ver una red configurada (cuenta tanto el radio mudo, 0 redes, como "veo otras redes pero no la mía" y los escaneos que fallan o expiran), con un mínimo de **30 s** entre dos reinicios de radio. Si el WiFi está asociado pero el socket con el backend no conecta (p. ej. backend reiniciándose) **no** se toca el radio: solo aplica el nivel 2. Cada reinicio hace `WiFi.disconnect(true)` + `WiFi.mode(WIFI_OFF)`, pausa de 300 ms y se reaplica todo lo del arranque (`persistent(false)`, modo STA, `setAutoReconnect(false)`, `setSleep(false)`, hostname). Solo entre intentos (nunca a mitad de un escaneo o una asociación). No hay ajuste explícito de potencia de transmisión que reaplicar.
2. **Nivel 2: reinicio del módulo** (relé apagado antes) si tras **5 min** sigue sin `hub:connected`. Mismas exclusiones que antes (no durante un OTA ni con un rollback pendiente) y además **no mientras la ventana de acceso local de 10 min esté abierta** (así un técnico con el backend caído no pierde la consola serial): el primer nivel 2 tras un encendido llega a los ~10 min. El nivel 1 sí actúa con la ventana abierta. Para no entrar en un bucle rápido si la Raspberry está apagada de verdad, el umbral **se duplica por cada reinicio consecutivo por esta causa** (5 min, 10, 20, 40, 80, 160, 320, tope 6 h) y el contador se pone en 0 al lograr `hub:connected` (y en un encendido). El contador vive en **memoria RTC** (`RTC_NOINIT_ATTR` con marca mágica y palabra de comprobación; sobrevive a reinicios por software, panic y watchdog, pero no a un corte de alimentación), no en NVS: no gasta flash.
3. **Red de seguridad final**: el reinicio tras 6 h sin `hub:connected` (es el tope del umbral del nivel 2).

**Diagnóstico** (heartbeat y `show`): `wifiRecoveries` (reinicios de radio desde el arranque), `linkRebootStreak` (contador del nivel 2), `lastScanCount` (redes vistas en el último escaneo; -1 si falló), `lastDisconnectReason` (`wifi_err_reason_t` del último `STA_DISCONNECTED`, registrado con `WiFi.onEvent` sin trabajo en el callback). Al reconectar tras una recuperación (reinicio de radio y/o reinicio de nivel 2) se emite `hub:stateChanged` `{state:"link_recovered", downMs, wifiRecoveries, linkRebootStreak, lastScanCount, lastDisconnectReason}`; tras un reinicio `downMs` es el tiempo desde el arranque (la caída anterior no se conoce).

**Bloqueos del loop con un enlace muy malo** (watchdog de 30 s, que no se tocó): `NetworkClient::write` puede bloquear ~10 s por llamada (10 reintentos × 1 s de `select`) sobre un TCP estancado, y `WebSockets::write` reintenta hasta 5 s sin progreso. En una misma pasada del loop se encadenan varios envíos (ping del websocket, `online`, `link_recovered`, heartbeat, `relay_pulsed`…), así que 3 escrituras fallidas suman > 30 s: es un bloqueo plausible del `task_wdt` con RSSI -74. Mitigación: se alimenta el watchdog antes de cada `emit` (cada envío por separado queda acotado a ~10-15 s) y un envío fallido marca el socket como perdido (no se hacen más escrituras hasta reconectar). Los escaneos son asíncronos y `WiFi.begin` no bloquea; con IP literal no hay DNS que bloquee; la conexión TCP está acotada a 5 s por la biblioteca. Lo que no se puede acotar desde el firmware es un único `write` o el ping interno de la biblioteca: pueden bloquear ~10 s cada uno dentro de `socket_.loop()`.

## Plan de banco y versión que se sella

Las imágenes de banco firmadas con las claves de producción son válidas **para siempre** y suben el piso de versión del módulo que las confirma. Procedimiento para que ninguna imagen firmada exista con una versión mayor que la instalada en producción:

1. Compilar y grabar por USB la versión **1.1.0** en el módulo de banco (`./build.sh`).
2. En banco, OTA a **1.1.1** firmado con la clave **principal** (`GATE_VERSION=1.1.1 ./build.sh`, mismo código, solo cambia la versión), y luego a **1.1.2** firmado con la clave de **respaldo** (`GATE_VERSION=1.1.2 ./build.sh`). Así quedan probadas las dos claves de punta a punta.
3. La versión que queda en producción es la **última de banco: 1.1.2**. El otro módulo se graba por USB con esa misma imagen (`GATE_VERSION=1.1.2 ./build.sh`, o el mismo archivo ya construido: no se recompila, el build no es reproducible bit a bit). Así 1.1.2 es la mayor firmada.
4. A partir de ahí, cualquier release real debe ser > 1.1.2.

## Pruebas en banco antes de sellar

En orden, con el módulo conectado a un backend de prueba. **Antes de empezar, revisa `versionFloor` en el heartbeat**: si ya es ≥ 1.1.1 (por ejemplo de un banco anterior), los OTA de 1.1.1 se rechazarán con `below_version_floor`.

1. Heartbeat llega con `timeSynced: true`, `cryptoSelfTest: true`, `otaSlotBytes: 1966080`, `cfgStorage: "ok"`, `cfgSource`/`cfgCopies: 2`, `resetReason` y versión; `strings gate-module-<v>.bin | grep VIGILIA_FW=` muestra la versión correcta.
2. `hub:door_open` fresco pulsa y devuelve `relay_pulsed` con `commandId`. El mismo `commandId` otra vez → `duplicate_command`.
3. `issuedAt` 30 s en el pasado y 30 s en el futuro → `stale_command`; sin `commandId` o sin `issuedAt` → `missing_freshness`. Ninguno mueve el relé.
4. Con el backend recién iniciado y sin `serverTime` en `hub:connected` → `clock_unsynced` (no abre).
5. `hub:config` con 300 → `config_updated` y el siguiente pulso dura 300 ms (medir); con 50 y con 5000 → `config_invalid`; 7 en un minuto → el 7.º `config_rate_limited`. Reiniciar a los 30 s del cambio: vuelve el valor guardado antes; esperar más de 60 s y reiniciar: queda el nuevo.
6. OTA sin `signature` → `signature_missing`; con la firma de otra versión o de otra clave → `signature_invalid`; confirmar en el log del backend que **no hubo descarga**; un `hub:ota` mal firmado durante un pulso no lo corta. Dos OTA seguidos en menos de 10 s → el segundo `ota_rate_limited`.
7. OTA válido 1.1.0 → 1.1.1 firmado con la clave **principal** y 1.1.1 → 1.1.2 con la de **respaldo** (ver "Plan de banco"). Confirmar con `pubhex --key` que cada clave privada corresponde a su pública en `ota_pubkeys.h`. Intentar volver a 1.1.1 → `below_version_floor`.
8. Cortar el WiFi a mitad de una descarga: el módulo sigue en la versión anterior y el OTA se puede reintentar. Con una imagen pendiente, un `hub:ota` → `rollback_pending`.
9. Rollback, con la propia 1.1.1 (sin firmar ninguna versión extra): OTA 1.1.0 → 1.1.1, apagar el backend justo tras el reinicio; a los 5 min vuelve a 1.1.0 y `versionFloor` no sube. Encender el backend, repetir el OTA a 1.1.1 y esta vez dejar que se confirme.
10. Apagar la Raspberry/backend durante al menos 30 min y encenderla: el módulo reconecta solo.
11. BOOT: dentro de los 10 min de un encendido (o EN), una pulsación sostenida ≥ 300 ms pulsa una vez; un toque breve no. Tras un `hub:reboot` o `reboot` por software, no hace nada. Pasados 10 min, tampoco. Comprobar qué `resetReason` y qué estado de ventana (`show`) produce tu método de reset (EN, corte de alimentación, DTR/RTS de esptool).
12. `hub:reboot`: antes de 10 min de uptime → `reboot_rejected`; después, reinicia y el heartbeat muestra `resetReason: software`.
13. **Panic durante un pulso (relé)**: con un build de banco que haga `abort()` (o un acceso nulo) a mitad de un pulso, medir con osciloscopio o multímetro rápido en el contacto: debe abrirse en unos pocos milisegundos y no volver a cerrarse en el reinicio. Es la prueba del manejador de panic.
14. Aprovisionamiento (doble copia): en un módulo con la tabla nueva, `set`/`show` y reiniciar conserva todo; en el módulo migrado (puerta peatonal) el log dice `provisioning migrated` una vez, `show` indica `storage: ok (migrated…)` y la NVS antigua sigue intacta.
15. Recuperación de enlace (en la puerta, apagando el AP de la Raspberry): con el AP apagado, el heartbeat posterior (al volver) o `show` por serial muestran `wifiRecoveries` ≥ 1 ya a los ~30 s (log `resetting the WiFi radio`; luego a 1 min, 2 min y cada 2 min); al volver el AP se asocia solo y llega `link_recovered` con `downMs` coherente. Con el AP apagado >5 min, el módulo se reinicia (`linkRebootStreak` 1), y tras 10 min más una segunda vez (streak 2); al volver el AP el streak vuelve a 0.
16. Dejar el módulo conectado de un día para otro y repetir el paso 2 (comprueba que la hora no deriva).

## Seguridad del relé

- Al encender, el nivel inactivo (HIGH) se fija con la API GPIO de ESP-IDF (`gpio_set_level` con pull-up) **antes** de habilitar el driver de salida; en arduino-esp32 3.x `digitalWrite` sobre un pin que aún no es salida no hace nada, así que no se confía en él. El contacto no cierra en el arranque.
- Pulso de 500 ms por defecto (configurable 100–1000 ms) con **tope duro de 1000 ms en código**, sin importar la configuración.
- Enfriamiento de 2 s entre pulsos; un pulso en curso o en enfriamiento se rechaza y se informa (`pulse_rejected`).
- El apagado lo agenda un temporizador independiente del `loop()`, de modo que una espera de red no puede dejar el contacto cerrado. El relé se fuerza a apagado ante errores, antes de un OTA (después de verificar su firma) y antes de reiniciar; además un manejador de apagado de ESP-IDF lo abre en cualquier reinicio ordenado (`ESP.restart`, OTA, rollback).
- **Panic y watchdog de tarea**: un panic (excepción, `abort()`, watchdog de tareas o de interrupciones) termina en un reset de CPU que **no** reinicia el dominio GPIO: sin más, el pin seguiría en LOW (contacto cerrado) durante la impresión del panic, el bootloader y el arranque, segundos por encima del tope de 1000 ms. Por eso el firmware registra `set_arduino_panic_handler()` (core 3.3.12, `esp32-hal-misc.c`: el core lo llama desde `__wrap_esp_panic_handler`, en contexto de panic, justo después de un recorrido breve de la pila): un callback en IRAM que escribe el nivel inactivo directo en `GPIO_OUT_W1TS_REG`, sin llamadas que bloqueen ni tomen locks. Sin partición `coredump`, el panic tampoco gasta segundos escribiendo flash. **Límite**: un brownout o un reset por watchdog de hardware (RTC) reinician el dominio GPIO por sí mismos (el pin vuelve a entrada flotante) y no pasan por el callback; con el módulo de relé usado una entrada flotante no activa el optoacoplador, pero no se ha medido en el equipo real.
- Solo se pulsa con `hub:door_open` cuyo `type` coincide con `accessType` **y** que es reciente y no repetido (ver "Frescura"); cualquier otro se ignora y se reporta por `hub:error`.
- **Botón BOOT (GPIO 0)** y comandos seriales que actúan o mutan (`pulse`, `set`, `clear`, `reboot`): la ventana de 10 minutos solo se abre tras un reset por encendido o por EN (`ESP_RST_POWERON` / `ESP_RST_EXT`), no tras reinicios por software, OTA, panic, watchdog ni brownout (junto al motor puede haber ruido eléctrico o humedad). Exige nivel bajo continuo ≥ 300 ms con muestreo cada 10 ms; si el `loop()` se bloquea más de 50 ms entre muestras, la cuenta se reinicia, y un pin que ya estaba en bajo al arrancar no pulsa hasta verse en alto. Una pulsación = un pulso.
- Watchdog de tarea de 30 s: un cuelgue reinicia el módulo.
- Tras cada pulso se emite `hub:stateChanged` con `{state:"relay_pulsed", accessType, durationMs, source, commandId?}`; `source` es `backend` o `local`.
