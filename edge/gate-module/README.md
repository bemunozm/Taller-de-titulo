# Módulo de acceso (ESP32) — portón y puerta

Firmware de producción para los dos módulos de acceso de Vigilia. Cada ESP32 maneja **un** relé cableado como contacto seco en paralelo al pulsador existente. El mismo binario sirve para ambos: el rol (`accessType`) se configura, no se compila.

| Módulo | `accessType` | Evento que acepta |
| --- | --- | --- |
| Portón vehicular | `vehicular` | `hub:door_open` con `type: "vehicular"` |
| Puerta peatonal | `pedestrian` | `hub:door_open` con `type: "pedestrian"` |

## Cableado

ESP32 DevKit clásico (ESP32-D0WD) + módulo de 2 relés con optoacoplador JQC3F-05VDC-C, **activo en LOW** (LOW = contacto cerrado). Solo se usa el canal 1.

| Módulo de relé | ESP32 |
| --- | --- |
| RY-VCC | VIN (5 V) |
| VCC | 3V3 (jumper JD-VCC retirado) |
| GND (ambos) | GND |
| IN1 | GPIO 26 |

Botón de prueba local: el botón BOOT de la placa (GPIO 0).

## Antes de instalar

- [ ] Borrar el segundo perfil de red en ambos módulos (`clear net2_ssid`, `clear net2_psk`, `clear net2_host`, `clear net2_port`): net2 es solo para pruebas de banco.
- [ ] Provisionar **un módulo a la vez** y confirmar en el log del backend que quedó conectado antes de seguir con el otro. El limitador de fallos de autenticación es por IP (20 fallos / 5 min) y las dos placas comparten IP: credenciales erróneas en una bloquean a ambas.
- [ ] No disparar OTA en producción mientras no exista firma de firmware (hoy solo hay SHA-256 sobre HTTP plano).

## Compilar

Requiere `arduino-cli` (el perfil `gate-module` de `sketch.yaml` fija el core `esp32:esp32 3.3.12`, `WebSockets 2.7.2` y `ArduinoJson 7.4.3`).

```bash
./build.sh        # genera build/gate-module-1.0.0.bin (nombre según version.h)
```

El `.bin` listo para OTA es `build/gate-module-<version>.bin`; el que se graba por USB es el mismo archivo de la app, o `gate-module.ino.merged.bin` desde el offset 0x0.

## Grabar por USB

1. Mantén presionado BOOT, toca EN (reset) y suelta BOOT (la placa CH9102 no tiene auto-reset).
2. Graba la imagen completa con esptool, por ejemplo:

```bash
esptool --chip esp32 --port COMx --baud 115200 write-flash 0x0 build/gate-module.ino.merged.bin
```

Un cable USB defectuoso causó grabaciones parciales en la bancada; si pasa, graba en trozos (escritura por partes con esptool) o cambia el cable.

## Provisionar por consola serial

Terminal serial a 115200. El módulo **no se conecta** hasta tener `hubId`, `hubSecret`, `accessType` y al menos un perfil de red completo (`ssid`, `psk`, `host`, `port`). Los valores se validan y se guardan en NVS; aplican tras `reboot`.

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

Con dos perfiles, el módulo escanea y se une a la red configurada con mejor señal; conecta al `host:port` de **esa** red. No soporta SSID ocultos. El `hubId`/`hubSecret` los entrega el backend al crear el hub (`POST /api/v1/hubs`); nunca van en el código ni en el repositorio.

## OTA

1. El backend emite `hub:ota` con `{version, file, sha256, size}`.
2. El módulo valida el payload: `file` debe ser exactamente `gate-module-<major>.<minor>.<patch>.bin` y coincidir con `version`; `sha256` en hex de 64 caracteres; tamaño entre 100 KiB y 1,25 MiB.
3. Descarga `http://<host>:<port>/api/v1/hubs/firmware/<file>` con las cabeceras `X-Hub-Id` y `X-Hub-Secret`, de la red a la que está unido. La respuesta debe traer `Content-Length` igual a `size` y `X-Firmware-Sha256` igual al `sha256` del payload.
4. Escribe en la partición OTA inactiva calculando SHA-256 en streaming; si no coincide con el payload **y** con la cabecera, aborta y la imagen en ejecución queda intacta.
5. Con todo verificado, confirma, apaga el relé y reinicia.

Avance y fallos se reportan por `hub:stateChanged` (`ota_downloading` 0/25/50/75 %, `ota_rebooting`) y `hub:error` (`ota failed` con `reason`). Solo se acepta una versión estrictamente mayor que la que corre. El rollback automático está activo: tras un OTA la imagen queda pendiente de verificación y se confirma recién cuando llega `hub:connected`; si en 5 minutos no ocurre, el módulo apaga el relé y vuelve a la imagen anterior. En un arranque normal (USB o ya confirmado) esto no aplica.

## Seguridad del relé

- El pin se pone en HIGH antes de configurarlo como salida: sin pulso al encender.
- Pulso de 500 ms por defecto (configurable 100–1000 ms) con **tope duro de 1000 ms en código**, sin importar la configuración.
- Enfriamiento de 2 s entre pulsos; un pulso en curso o en enfriamiento se rechaza y se informa (`pulse_rejected`).
- El apagado lo agenda un temporizador independiente del `loop()`, de modo que una espera de red no puede dejar el contacto cerrado. El relé se fuerza a apagado ante errores, antes de un OTA y antes de reiniciar.
- Solo se pulsa con `hub:door_open` cuyo `type` coincide con `accessType`; cualquier otro se ignora y se reporta por `hub:error`.
- Watchdog de tarea de 30 s: un cuelgue reinicia el módulo. Reconexión de WiFi y socket con backoff exponencial (1 s a 30 s).
- Tras cada pulso se emite `hub:stateChanged` con `{state:"relay_pulsed", accessType, durationMs, source}`; `source` es `backend` o `local`. Heartbeat cada 60 s con versión, uptime, RSSI y heap libre.
