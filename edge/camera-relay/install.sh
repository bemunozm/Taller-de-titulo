#!/usr/bin/env bash
# =============================================================================
# install.sh — instala el relay de cámaras de Vigilia en la Raspberry Pi 3B
# =============================================================================
# Raspberry Pi OS Lite 64-bit (Bookworm o Trixie). Idempotente: la segunda
# corrida no cambia nada que ya esté bien (cada paso compara antes de tocar).
#
#   sudo bash install.sh          (desde tu usuario: toma el admin de SUDO_USER)
#
# Hace, en orden:
# - paquetes: ffmpeg (por ffprobe), ufw y unattended-upgrades;
# - UFW ANTES que Tailscale, para que tailscaled use el modo iptables y ponga
#   ts-input primero;
# - Tailscale desde su repo apt oficial, con el keyring verificado por
#   fingerprint (sin curl|sh);
# - watchdog, journald, swap fuera de la SD, noatime, avahi/Bluetooth/Wi-Fi
#   apagados y unattended-upgrades (seguridad + Raspberry Pi, sin reinicio);
# - usuarios de sistema vigilia-relay (MediaMTX) y vigilia-probe (ffprobe),
#   ambos en /etc/cron.deny;
# - el kit en /opt/vigilia-relay (conserva mediamtx.prev) y MediaMTX v1.22.1
#   con SHA256 fijado (solo el binario: el tar trae un mediamtx.yml con todo
#   abierto);
# - /etc/vigilia-relay, las unidades systemd y sshd (solo clave, solo el
#   admin);
# - vigilia-relay-follow-nvr.timer: sigue la IP del NVR (DHCP) por su MAC;
# - cloud-init (Trixie): si ya terminó, lo deshabilita y borra las copias de la
#   clave del Wi-Fi y del hash de la clave: /boot/firmware/network-config y
#   user-data, /var/lib/cloud, sus logs y los perfiles Wi-Fi de NetworkManager
#   y netplan (nunca uno que configure eth0);
# - sudo: timestamp_type=tty (cada sesión pide su clave) y, al final, borra
#   /etc/sudoers.d/010_pi-nopasswd verificando con `sudo -l` que el admin
#   conserva sudo por grupo (si no, lo restaura).
#
# - OPCIONAL, solo si existe /etc/vigilia-relay/iot-bridge.conf: puente IoT. AP
#   Wi-Fi para los módulos ESP32 del portón y la puerta (NetworkManager) + nginx
#   que reenvía solo /socket.io/ y /api/v1/hubs/firmware/ al backend + tabla
#   nftables que aísla esa WLAN. Sin ese archivo no cambia nada (README, "Puente
#   IoT"). Con él, el Wi-Fi NO se apaga y el perfil del AP no se borra.
#
# NO corre `tailscale up` (es interactivo y no tiene timeout): lo imprime al
# final junto con los pasos siguientes.
#
# Actualización remota: ver README, "Actualizar el kit". systemd-run
# desacopla la instalación de la sesión SSH (si tailscaled se reinicia a
# mitad, sigue); el admin va en VIGILIA_RELAY_ADMIN_USER porque systemd-run
# no hereda SUDO_USER:
#   sudo systemd-run --unit=vigilia-relay-update --collect \
#       --setenv=VIGILIA_RELAY_ADMIN_USER="$USER" bash ~/vigilia-relay-kit/camera-relay/install.sh
# =============================================================================
set -euo pipefail

MEDIAMTX_VERSION="v1.22.1"
MEDIAMTX_TARBALL="mediamtx_${MEDIAMTX_VERSION}_linux_arm64.tar.gz"
# checksums.sha256 del release v1.22.1 (= digest del asset en la API de GitHub).
MEDIAMTX_SHA256="8e87db9faa4f875a1edbae708cfc817ded30ea24a0a249a7f30ae46015d53bf7"
# SHA256 del binario `mediamtx` dentro de ese tar: decide si ya está instalado
# (un --version se puede falsificar; el hash no).
MEDIAMTX_BINARY_SHA256="f02bca188f6faef3e226fa2dcbe9bc0a472b00d479d4172a600b1c590ba89c4b"
MEDIAMTX_URL="https://github.com/bluenviron/mediamtx/releases/download/${MEDIAMTX_VERSION}/${MEDIAMTX_TARBALL}"
EXPECTED_ARCH="aarch64"
EXPECTED_DPKG_ARCH="arm64"

# "Tailscale Inc. (Package repository signing key) <info@tailscale.com>",
# rsa4096 de 2020-02-25; mismo keyring para bookworm y trixie
# (pkgs.tailscale.com/stable/debian/<codename>.noarmor.gpg).
TAILSCALE_KEY_FINGERPRINT="2596A99EAAB33821893C0A79458CA832957F5868"
TAILSCALE_KEYRING="/usr/share/keyrings/tailscale-archive-keyring.gpg"
TAILSCALE_LIST="/etc/apt/sources.list.d/tailscale.list"

SERVICE_USER="vigilia-relay"
PROBE_USER="vigilia-probe"
OPT_DIR="/opt/vigilia-relay"
ETC_DIR="/etc/vigilia-relay"
CLI="/usr/local/bin/vigilia-relay"
SSHD_DROPIN="/etc/ssh/sshd_config.d/10-vigilia-relay.conf"
NOPASSWD_SUDOERS="/etc/sudoers.d/010_pi-nopasswd"
KIT_DIR="$(builtin cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Puente IoT (opcional; se activa con la existencia de IOT_CONF). Rutas en
# variables solo para que los tests apunten a una carpeta temporal.
IOT_CONF="$ETC_DIR/iot-bridge.conf"
IOT_PROFILE="vigilia-iot"                 # id del perfil NetworkManager del AP
IOT_ETC_DIR="/etc/vigilia-iot-bridge"     # nginx.conf y firewall.nft generados
IOT_SERVICE_USER="vigilia-iot"
IOT_RUN_DIR="/run/vigilia-iot-nginx"
IOT_LEGACY_UNIT="vigilia-iot-bridge.service" # el puente manual con socat
IOT_NGINX_UNIT="vigilia-iot-nginx.service"
IOT_FIREWALL_UNIT="vigilia-iot-firewall.service"
IOT_NFT_TABLE="vigilia_iot"
NGINX_BIN="/usr/sbin/nginx"
SYSTEMD_DIR="/etc/systemd/system"
POLICY_RC_D="/usr/sbin/policy-rc.d"
BOOT_CONFIG_FILES=(/boot/firmware/config.txt /boot/config.txt)
ROOT_UID=0                                 # dueño exigido a iot-bridge.conf y a la clave del AP
IOT_WAIT_SECONDS=15                        # espera a que nginx escuche tras arrancarlo
IOT_ENABLED=0
IOT_AP_PENDING=0                           # 1 si hay cambios del AP que aplican al reiniciarlo
IOT_AP_ISOLATION_PENDING=0                 # 1 si ap-isolation NO rige todavía en el AP en ejecución
CURL=(curl -fsSL --proto '=https' --proto-redir '=https' --tlsv1.2)

export DEBIAN_FRONTEND=noninteractive

# --- helpers (mismo estilo que vigilia-hub/install.sh) -------------------------------
if [[ -t 1 ]]; then
    RED=$'\033[0;31m'; GREEN=$'\033[0;32m'; YELLOW=$'\033[1;33m'; BOLD=$'\033[1m'; NC=$'\033[0m'
else
    RED=''; GREEN=''; YELLOW=''; BOLD=''; NC=''
fi

info() {
    echo "${GREEN}✓${NC} $1"
}

warn() {
    echo "${YELLOW}⚠${NC} $1"
}

error() {
    echo "${RED}✗${NC} $1" >&2
    exit 1
}

step() {
    echo ""
    echo "${BOLD}== $1${NC}"
}

CHANGES=0
NEEDS_REBOOT=0
RESTART_RELAY=0
SUDO_SUMMARY=""

changed() {
    CHANGES=$((CHANGES + 1))
    info "$1"
}

# install_file <origen> <destino> <modo>: copia solo si el contenido cambió.
# Devuelve 0 si escribió y 1 si ya estaba igual (usar dentro de un `if`).
install_file() {
    local source="$1" target="$2" mode="$3"
    if [[ -f "$target" ]] && cmp -s "$source" "$target"; then
        chmod "$mode" "$target"
        chown root:root "$target"
        return 1
    fi
    install -D -m "$mode" -o root -g root "$source" "$target"
    return 0
}

# Temporales en /var/tmp: /tmp puede estar montado noexec y ahí se ejecuta
# el binario descargado para leer su versión.
TEMP_DIR=""
temp_dir() {
    if [[ -z "$TEMP_DIR" ]]; then
        TEMP_DIR="$(mktemp -d -p /var/tmp vigilia-relay-install.XXXXXX)"
    fi
}
POLICY_RC_D_CREATED=0
cleanup() {
    if [[ -n "$TEMP_DIR" && -d "$TEMP_DIR" ]]; then
        rm -rf -- "$TEMP_DIR"
    fi
    # Si apt falló con el bloqueo de arranque de servicios puesto, no se queda.
    if [[ "$POLICY_RC_D_CREATED" == 1 ]]; then
        rm -f -- "$POLICY_RC_D"
    fi
}
trap cleanup EXIT

# --- 1. chequeos -------------------------------------------------------------------
check_platform() {
    step "Chequeos"
    if [[ "${EUID}" -ne 0 ]]; then
        error "Corre el instalador como root: sudo bash install.sh"
    fi
    # Mismo criterio que vigilia-hub (Fase 4 · P8.C): kernel Y userland de 64 bits.
    local arch dpkg_arch
    arch="$(uname -m)"
    dpkg_arch="$(dpkg --print-architecture 2> /dev/null || echo desconocida)"
    if [[ "$arch" != "$EXPECTED_ARCH" || "$dpkg_arch" != "$EXPECTED_DPKG_ARCH" ]]; then
        error "Sistema no soportado (uname -m: $arch, paquetes: $dpkg_arch). Usa Raspberry Pi OS Lite (64-bit) desde Raspberry Pi Imager."
    fi
    CODENAME="$(sed -n 's/^VERSION_CODENAME=//p' /etc/os-release | tr -d '"')"
    case "$CODENAME" in
        bookworm | trixie) ;;
        *) error "Versión de Raspberry Pi OS no soportada: '${CODENAME:-?}' (se espera bookworm o trixie)" ;;
    esac
    info "Raspberry Pi OS 64-bit ($arch/$dpkg_arch, $CODENAME)"

    # El admin (usuario de Raspberry Pi Imager): el único que entra por SSH de
    # la LAN. systemd-run no hereda SUDO_USER: ahí va VIGILIA_RELAY_ADMIN_USER.
    ADMIN_USER="${VIGILIA_RELAY_ADMIN_USER:-${SUDO_USER:-}}"
    if [[ -z "$ADMIN_USER" || "$ADMIN_USER" == "root" ]]; then
        error "No sé quién es el admin: corre 'sudo bash install.sh' desde tu usuario (no como root directo) o define VIGILIA_RELAY_ADMIN_USER."
    fi
    if [[ ! "$ADMIN_USER" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || ! getent passwd "$ADMIN_USER" > /dev/null; then
        error "El usuario admin '$ADMIN_USER' no existe o no es válido."
    fi
    info "Admin: $ADMIN_USER"

    for file in vigilia_relay.py netwatch.sh VERSION relay.env.example cameras.conf.example \
        systemd/vigilia-relay.service systemd/vigilia-relay-netwatch.service systemd/vigilia-relay-netwatch.timer \
        systemd/vigilia-relay-follow-nvr.service systemd/vigilia-relay-follow-nvr.timer \
        system/watchdog.conf system/journald.conf system/52vigilia-relay system/rpi-swap.conf \
        iot-bridge.conf.example system/iot-nginx.conf.tmpl system/iot-firewall.nft.tmpl \
        systemd/vigilia-iot-nginx.service systemd/vigilia-iot-firewall.service; do
        if [[ ! -f "$KIT_DIR/$file" ]]; then
            error "Falta $file en $KIT_DIR: copia el kit completo (carpeta camera-relay)"
        fi
    done
    info "Kit $(cat "$KIT_DIR/VERSION") en $KIT_DIR"
}

# UFW deja pasar SSH solo por eth0 (y tailscale0). Si esta sesión entró por
# otra interfaz (p. ej. Wi-Fi), habilitar UFW la cortaría.
check_ssh_interface() {
    local local_address iface
    while read -r local_address; do
        local_address="${local_address%:*}"
        local_address="${local_address#[}"
        local_address="${local_address%]}"
        local_address="${local_address%%\%*}"
        iface="$(ip -o addr show 2> /dev/null | awk -v addr="$local_address" '{ split($4, a, "/"); if (a[1] == addr) { print $2; exit } }' || true)"
        case "$iface" in
            eth0 | tailscale0 | lo | "") ;;
            *)
                if [[ "${VIGILIA_RELAY_FORCE_UFW:-0}" != "1" ]]; then
                    error "Hay una sesión SSH por $iface: UFW solo deja SSH por eth0 y te cortaría. Conéctate por Ethernet (o define VIGILIA_RELAY_FORCE_UFW=1)."
                fi
                ;;
        esac
    done < <(ss -Htn state established '( sport = :22 )' 2> /dev/null | awk '{ print $3 }')
}

# --- 2. paquetes --------------------------------------------------------------------
# Con pipefail, `cmd | grep -q` falla si grep corta antes de que cmd termine
# de escribir (SIGPIPE): la salida se captura primero y se busca después.
package_installed() {
    local status
    # shellcheck disable=SC2016 # ${Status} es un campo de dpkg-query, no de bash
    status="$(dpkg-query -W -f='${Status}' "$1" 2> /dev/null || true)"
    [[ "$status" == "install ok installed" ]]
}

unit_exists() {
    local listing
    listing="$(systemctl list-unit-files "$1" 2> /dev/null || true)"
    grep -q "^$1" <<< "$listing"
}

install_packages() {
    step "Paquetes"
    local packages=(ffmpeg ufw unattended-upgrades gpg ca-certificates curl iputils-ping iperf3 python3)
    if [[ $IOT_ENABLED -eq 1 ]]; then
        # dnsmasq-base: el modo `shared` de NetworkManager lo lanza para el DHCP del AP.
        packages+=(network-manager dnsmasq-base nftables nginx-light)
    fi
    local missing=() package
    for package in "${packages[@]}"; do
        if ! package_installed "$package"; then
            missing+=("$package")
        fi
    done
    if [[ ${#missing[@]} -eq 0 ]]; then
        info "Paquetes ya instalados"
        return
    fi
    apt-get update
    # El postinst de nginx lo arranca con su sitio por defecto en TODAS las
    # interfaces, y UFW aún no está configurado: policy-rc.d (101) impide arrancar
    # servicios durante esta instalación. Si ya había uno, no se toca.
    if [[ " ${missing[*]} " == *" nginx-light "* && ! -e "$POLICY_RC_D" ]]; then
        printf '#!/bin/sh\nexit 101\n' > "$POLICY_RC_D"
        chmod 0755 "$POLICY_RC_D"
        POLICY_RC_D_CREATED=1
    fi
    apt-get install -y --no-install-recommends "${missing[@]}"
    if [[ "$POLICY_RC_D_CREATED" == 1 ]]; then
        rm -f -- "$POLICY_RC_D"
        POLICY_RC_D_CREATED=0
    fi
    changed "Instalado: ${missing[*]}"
}

# --- 3. UFW (antes que Tailscale) -------------------------------------------------------
configure_ufw() {
    step "Firewall (UFW, antes que Tailscale)"
    local before after
    before="$(ufw status verbose 2> /dev/null || true)"
    ufw default deny incoming > /dev/null
    ufw default allow outgoing > /dev/null
    ufw default deny routed > /dev/null
    # El tailnet lo filtra la ACL de Tailscale (ts-input va antes que UFW).
    ufw allow in on tailscale0 comment 'vigilia-relay: tailnet (filtra la ACL)' > /dev/null
    ufw allow 41641/udp comment 'vigilia-relay: Tailscale directo' > /dev/null
    ufw allow in on eth0 to any port 22 proto tcp comment 'vigilia-relay: SSH local de respaldo' > /dev/null
    if [[ $IOT_ENABLED -eq 1 ]]; then
        # La WLAN de los módulos: solo DHCP y el puente hacia la Pi; sin reenvío
        # (routed deny ya lo bloquea; las reglas explícitas lo dejan a la vista).
        ufw allow in on "$IOT_IFACE" to any port 67 proto udp comment 'vigilia-iot: DHCP del AP' > /dev/null
        ufw allow in on "$IOT_IFACE" to "$IOT_AP_IP" port "$IOT_LISTEN_PORT" proto tcp comment 'vigilia-iot: puente a los modulos' > /dev/null
        ufw route deny in on "$IOT_IFACE" comment 'vigilia-iot: la WLAN no reenvia' > /dev/null
        ufw route deny out on "$IOT_IFACE" comment 'vigilia-iot: nada reenvia a la WLAN' > /dev/null
    fi
    # Solo si está inactivo: re-habilitarlo recargaría las reglas sin necesidad.
    local status
    status="$(ufw status 2> /dev/null || true)"
    if ! grep -q '^Status: active' <<< "$status"; then
        ufw --force enable > /dev/null
    fi
    after="$(ufw status verbose)"
    if [[ "$before" != "$after" ]]; then
        changed "UFW: deny incoming; tailscale0, 41641/udp y 22/tcp por eth0"
        if [[ $IOT_ENABLED -eq 1 ]]; then
            info "UFW: en $IOT_IFACE solo 67/udp (DHCP) y $IOT_LISTEN_PORT/tcp; sin reenvío"
        fi
    else
        info "UFW ya configurado"
    fi
}

# --- 4. Tailscale (repo apt oficial, keyring verificado) ----------------------------------
keyring_fingerprints() {
    local gnupg_home
    gnupg_home="$(mktemp -d -p /var/tmp vigilia-relay-gnupg.XXXXXX)"
    GNUPGHOME="$gnupg_home" gpg --batch --quiet --with-colons --show-keys --with-fingerprint "$1" 2> /dev/null |
        awk -F: '$1 == "pub" { want = 1; next } $1 == "fpr" && want { print $10; want = 0 }'
    rm -rf -- "$gnupg_home"
}

keyring_is_trusted() {
    local fingerprints
    fingerprints="$(keyring_fingerprints "$1")"
    # Exactamente una clave primaria, y es la de Tailscale.
    [[ "$fingerprints" == "$TAILSCALE_KEY_FINGERPRINT" ]]
}

install_tailscale() {
    step "Tailscale"
    if [[ ! -f "$TAILSCALE_KEYRING" ]] || ! keyring_is_trusted "$TAILSCALE_KEYRING"; then
        temp_dir
        local key="$TEMP_DIR/tailscale.noarmor.gpg"
        "${CURL[@]}" -o "$key" "https://pkgs.tailscale.com/stable/debian/${CODENAME}.noarmor.gpg"
        if ! keyring_is_trusted "$key"; then
            error "El keyring descargado de pkgs.tailscale.com NO tiene el fingerprint esperado ($TAILSCALE_KEY_FINGERPRINT): no se instala nada"
        fi
        install -D -m 0644 -o root -g root "$key" "$TAILSCALE_KEYRING"
        changed "Keyring de Tailscale verificado ($TAILSCALE_KEY_FINGERPRINT)"
    else
        info "Keyring de Tailscale ya verificado"
    fi

    local list_line="deb [signed-by=${TAILSCALE_KEYRING}] https://pkgs.tailscale.com/stable/debian ${CODENAME} main"
    if [[ ! -f "$TAILSCALE_LIST" ]] || [[ "$(cat "$TAILSCALE_LIST")" != "$list_line" ]]; then
        printf '%s\n' "$list_line" > "$TAILSCALE_LIST"
        chmod 0644 "$TAILSCALE_LIST"
        changed "Repo apt de Tailscale ($CODENAME)"
        apt-get update
    fi

    if ! package_installed tailscale; then
        apt-get install -y --no-install-recommends tailscale
        changed "Tailscale instalado"
    else
        info "Tailscale ya instalado ($(tailscale version 2> /dev/null | head -n 1))"
    fi
    if ! systemctl is-enabled --quiet tailscaled.service || ! systemctl is-active --quiet tailscaled.service; then
        systemctl enable --now tailscaled.service
        changed "tailscaled habilitado"
    fi
    if tailscale set --auto-update > /dev/null 2>&1; then
        info "tailscale set --auto-update"
    else
        warn "tailscale set --auto-update falló (normal antes de 'tailscale up'): córrelo después"
    fi
}

# --- 5. sistema ---------------------------------------------------------------------------
configure_system() {
    step "Sistema (watchdog, journald, swap, noatime, avahi, Bluetooth, Wi-Fi, actualizaciones)"

    if install_file "$KIT_DIR/system/watchdog.conf" /etc/systemd/system.conf.d/90-vigilia-relay-watchdog.conf 0644; then
        systemctl daemon-reexec
        changed "Watchdog: RuntimeWatchdogSec=15s, RebootWatchdogSec=2min (daemon-reexec)"
    else
        info "Watchdog ya configurado"
    fi

    if install_file "$KIT_DIR/system/journald.conf" /etc/systemd/journald.conf.d/90-vigilia-relay.conf 0644; then
        install -d -m 2755 -o root -g systemd-journal /var/log/journal
        systemctl restart systemd-journald.service
        changed "journald: persistente, SystemMaxUse=64M, 14 días"
    else
        info "journald ya configurado"
    fi

    if install_file "$KIT_DIR/system/52vigilia-relay" /etc/apt/apt.conf.d/52vigilia-relay 0644; then
        changed "unattended-upgrades: seguridad de Debian + Raspberry Pi, sin reinicio automático"
    else
        info "unattended-upgrades ya configurado"
    fi

    # Swap fuera de la SD: Bookworm usa dphys-swapfile; Trixie, rpi-swap.
    if command -v dphys-swapfile > /dev/null 2>&1; then
        if systemctl is-enabled --quiet dphys-swapfile.service 2> /dev/null || [[ -f /var/swap ]]; then
            dphys-swapfile swapoff || true
            dphys-swapfile uninstall || true
            systemctl disable --now dphys-swapfile.service > /dev/null 2>&1 || true
            changed "Swapfile de la SD desactivado (dphys-swapfile)"
        fi
    fi
    if [[ -f /etc/rpi/swap.conf ]]; then
        if install_file "$KIT_DIR/system/rpi-swap.conf" /etc/rpi/swap.conf.d/90-vigilia-relay.conf 0644; then
            NEEDS_REBOOT=1
            changed "rpi-swap: solo zram, sin archivo en la SD (al reiniciar)"
        fi
    fi
    local swaps root_options
    swaps="$(swapon --show=TYPE --noheadings 2> /dev/null || true)"
    if grep -qx file <<< "$swaps"; then
        warn "Sigue activo un swap en archivo (se va al reiniciar si es /var/swap): revisa 'swapon --show'"
    fi

    # noatime en la raíz (Raspberry Pi OS ya lo trae; se agrega si falta).
    root_options="$(findmnt -no OPTIONS / 2> /dev/null || true)"
    if ! tr ',' '\n' <<< "$root_options" | grep -qx noatime; then
        if awk '$2 == "/" { found = 1 } END { exit !found }' /etc/fstab; then
            cp -p /etc/fstab /etc/fstab.vigilia-relay.bak
            awk 'BEGIN { OFS = "\t" } $1 !~ /^#/ && $2 == "/" && $4 !~ /(^|,)noatime(,|$)/ { $4 = $4 ",noatime" } { print }' \
                /etc/fstab.vigilia-relay.bak > /etc/fstab.vigilia-relay.new
            mv -f /etc/fstab.vigilia-relay.new /etc/fstab
            mount -o remount,noatime /
            changed "noatime en / (respaldo: /etc/fstab.vigilia-relay.bak)"
        else
            warn "No encontré la raíz en /etc/fstab: agrega noatime a mano"
        fi
    fi

    # avahi y Bluetooth: superficie que el relay no usa.
    local unit
    for unit in avahi-daemon.socket avahi-daemon.service bluetooth.service hciuart.service; do
        if unit_exists "$unit"; then
            if [[ "$(systemctl is-enabled "$unit" 2> /dev/null || true)" != "masked" ]]; then
                systemctl disable --now "$unit" > /dev/null 2>&1 || true
                systemctl mask "$unit" > /dev/null 2>&1
                changed "$unit apagado y enmascarado"
            fi
        fi
    done
    configure_radio_overlays
}

# Bluetooth y Wi-Fi apagados en el firmware (radios que el relay no usa; para reactivar el Wi-Fi:
# borrar la línea disable-wifi y reiniciar). Con el puente IoT el Wi-Fi es el AP: solo Bluetooth.
configure_radio_overlays() {
    local boot_config="" candidate overlay
    for candidate in "${BOOT_CONFIG_FILES[@]}"; do
        if [[ -f "$candidate" ]]; then
            boot_config="$candidate"
            break
        fi
    done
    if [[ -n "$boot_config" ]]; then
        local missing_overlays=() wanted_overlays=(disable-bt disable-wifi)
        if [[ $IOT_ENABLED -eq 1 ]]; then
            # El Wi-Fi es el AP de los módulos ESP32: solo se apaga Bluetooth.
            wanted_overlays=(disable-bt)
            if grep -qx 'dtoverlay=disable-wifi' "$boot_config"; then
                cp -p "$boot_config" "$boot_config.vigilia-relay.bak"
                sed -i '/^dtoverlay=disable-wifi$/d' "$boot_config"
                NEEDS_REBOOT=1
                changed "Quitado dtoverlay=disable-wifi de $boot_config: el Wi-Fi es el AP IoT (al reiniciar; respaldo: $boot_config.vigilia-relay.bak)"
            fi
        fi
        for overlay in "${wanted_overlays[@]}"; do
            if ! grep -qx "dtoverlay=$overlay" "$boot_config"; then
                missing_overlays+=("$overlay")
            fi
        done
        if [[ ${#missing_overlays[@]} -gt 0 ]]; then
            {
                printf '\n# vigilia-relay: radios apagadas (ver README)\n[all]\n'
                for overlay in "${missing_overlays[@]}"; do
                    printf 'dtoverlay=%s\n' "$overlay"
                done
            } >> "$boot_config"
            NEEDS_REBOOT=1
            changed "${missing_overlays[*]} en $boot_config (al reiniciar)"
        fi
    fi
}

# --- 6. usuarios, kit y MediaMTX ---------------------------------------------------------------
create_users() {
    step "Usuarios de sistema"
    local user
    for user in "$SERVICE_USER" "$PROBE_USER"; do
        if getent passwd "$user" > /dev/null; then
            info "Usuario $user ya existe"
            continue
        fi
        useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$user"
        changed "Usuario de sistema $user"
    done
    # Los usuarios de servicio no programan nada (cron sin cron.allow lee cron.deny).
    local cron_deny=/etc/cron.deny added=()
    if [[ ! -f "$cron_deny" ]]; then
        install -m 0644 -o root -g root /dev/null "$cron_deny"
    elif [[ -s "$cron_deny" && -n "$(tail -c 1 "$cron_deny")" ]]; then
        printf '\n' >> "$cron_deny" # termina la última línea antes de agregar
    fi
    for user in "$SERVICE_USER" "$PROBE_USER"; do
        if ! grep -qx "$user" "$cron_deny"; then
            printf '%s\n' "$user" >> "$cron_deny"
            added+=("$user")
        fi
    done
    if [[ ${#added[@]} -gt 0 ]]; then
        changed "cron.deny: ${added[*]}"
    else
        info "cron.deny ya incluye $SERVICE_USER y $PROBE_USER"
    fi
}

install_kit() {
    step "Kit en $OPT_DIR"
    install -d -m 0755 -o root -g root "$OPT_DIR" "$OPT_DIR/bin"
    local any=0 file mode
    for file in vigilia_relay.py netwatch.sh VERSION README.md relay.env.example cameras.conf.example \
        tailscale-acl.example.hujson install.sh \
        systemd/vigilia-relay.service systemd/vigilia-relay-netwatch.service systemd/vigilia-relay-netwatch.timer \
        systemd/vigilia-relay-follow-nvr.service systemd/vigilia-relay-follow-nvr.timer \
        system/watchdog.conf system/journald.conf system/52vigilia-relay system/rpi-swap.conf \
        iot-bridge.conf.example system/iot-nginx.conf.tmpl system/iot-firewall.nft.tmpl \
        systemd/vigilia-iot-nginx.service systemd/vigilia-iot-firewall.service; do
        if [[ ! -f "$KIT_DIR/$file" ]]; then
            continue
        fi
        mode=0644
        case "$file" in
            *.py | *.sh) mode=0755 ;;
        esac
        # Corriendo desde /opt/vigilia-relay no hay nada que copiar.
        if [[ "$KIT_DIR/$file" -ef "$OPT_DIR/$file" ]]; then
            continue
        fi
        if install_file "$KIT_DIR/$file" "$OPT_DIR/$file" "$mode"; then
            any=1
        fi
    done
    if install_file "$KIT_DIR/vigilia_relay.py" "$CLI" 0755; then
        any=1
    fi
    if [[ $any -eq 1 ]]; then
        changed "Kit $(cat "$KIT_DIR/VERSION") copiado (CLI: $CLI)"
    else
        info "Kit ya al día"
    fi
}

sha256_of() {
    sha256sum "$1" | awk '{ print $1 }'
}

install_mediamtx() {
    step "MediaMTX $MEDIAMTX_VERSION"
    local binary="$OPT_DIR/bin/mediamtx"
    if [[ -f "$binary" ]] && [[ "$(sha256_of "$binary")" == "$MEDIAMTX_BINARY_SHA256" ]]; then
        info "MediaMTX $MEDIAMTX_VERSION ya instalado (SHA256 del binario verificado)"
        return
    fi
    # Antes de tocar el binario: la config activa tiene que poder migrarse a
    # esta versión. Si no, se aborta con el binario anterior todavía en su
    # lugar (el nuevo, con una config vieja, arrancaría con MoQ abierto o no
    # arrancaría).
    if [[ -x "$CLI" ]] && ! "$CLI" init --check; then
        error "La config actual no se puede migrar a MediaMTX $MEDIAMTX_VERSION: no se cambió el binario"
    fi
    temp_dir
    local tarball="$TEMP_DIR/$MEDIAMTX_TARBALL"
    if [[ -f "$KIT_DIR/$MEDIAMTX_TARBALL" ]]; then
        cp "$KIT_DIR/$MEDIAMTX_TARBALL" "$tarball"
        info "Usando $MEDIAMTX_TARBALL del kit (sin descarga)"
    else
        "${CURL[@]}" -o "$tarball" "$MEDIAMTX_URL"
    fi
    if [[ "$(sha256_of "$tarball")" != "$MEDIAMTX_SHA256" ]]; then
        error "SHA256 de $MEDIAMTX_TARBALL no coincide: no se instala"
    fi
    # Solo el binario: el mediamtx.yml del tar trae todo abierto.
    tar -xzf "$tarball" -C "$TEMP_DIR" --no-same-owner mediamtx
    if [[ "$(sha256_of "$TEMP_DIR/mediamtx")" != "$MEDIAMTX_BINARY_SHA256" ]]; then
        error "El binario extraído no tiene el SHA256 esperado: no se instala"
    fi
    local version
    version="$("$TEMP_DIR/mediamtx" --version)"
    if [[ "$version" != "$MEDIAMTX_VERSION" ]]; then
        error "El binario extraído dice $version y no $MEDIAMTX_VERSION"
    fi
    if [[ -f "$binary" ]]; then
        cp -p "$binary" "$OPT_DIR/bin/mediamtx.prev"
        info "Versión anterior en $OPT_DIR/bin/mediamtx.prev"
    fi
    install -m 0755 -o root -g root "$TEMP_DIR/mediamtx" "$binary.new"
    mv -f "$binary.new" "$binary"
    RESTART_RELAY=1
    changed "MediaMTX $MEDIAMTX_VERSION instalado (SHA256 del tar y del binario verificados)"
}

# --- 7. /etc/vigilia-relay -------------------------------------------------------------------
configure_etc() {
    step "Configuración en $ETC_DIR"
    install -d -m 0750 -o root -g "$SERVICE_USER" "$ETC_DIR"
    if [[ ! -f "$ETC_DIR/relay.env" ]]; then
        # umask 077: el archivo nunca existe con permisos abiertos.
        (umask 077 && cp "$KIT_DIR/relay.env.example" "$ETC_DIR/relay.env")
        changed "relay.env creado desde relay.env.example"
    fi
    local file
    for file in relay.env cameras.conf api.secret reader.hash; do
        if [[ -f "$ETC_DIR/$file" ]]; then
            chown root:root "$ETC_DIR/$file"
            chmod 600 "$ETC_DIR/$file"
        fi
    done
    # init comparte el lock con apply y follow-nvr (timer cada 5 min): si justo
    # hay uno en curso (código 8), se espera en vez de abortar con el binario
    # ya cambiado.
    local output status attempt
    for attempt in 1 2 3 4 5 6 7 8 9 10 11 12; do
        status=0
        output="$("$CLI" init)" || status=$?
        if [[ $status -ne 8 ]]; then
            break
        fi
        info "Otro comando de vigilia-relay está en curso: reintentando init ($attempt/12)"
        sleep 5
    done
    echo "  $output"
    if [[ $status -ne 0 ]]; then
        error "vigilia-relay init falló (código $status): revisa el mensaje de arriba y vuelve a correr install.sh"
    fi
    if [[ "$output" != *"sin cambios"* ]]; then
        CHANGES=$((CHANGES + 1))
    fi
}

# --- 8. unidades systemd --------------------------------------------------------------------
install_units() {
    step "Servicios systemd"
    local unit any=0 timer
    for unit in vigilia-relay.service vigilia-relay-netwatch.service vigilia-relay-netwatch.timer \
        vigilia-relay-follow-nvr.service vigilia-relay-follow-nvr.timer; do
        if install_file "$KIT_DIR/systemd/$unit" "/etc/systemd/system/$unit" 0644; then
            any=1
            if [[ "$unit" == "vigilia-relay.service" ]]; then
                RESTART_RELAY=1
            fi
        fi
    done
    # Donde `apply` (y follow-nvr) escriben el drop-in de IPAddressAllow; tiene
    # que existir para el ReadWritePaths de vigilia-relay-follow-nvr.service.
    if [[ ! -d /etc/systemd/system/vigilia-relay.service.d ]]; then
        install -d -m 0755 -o root -g root /etc/systemd/system/vigilia-relay.service.d
        any=1
    fi
    if [[ $any -eq 1 ]]; then
        systemctl daemon-reload
        changed "Unidades instaladas"
    fi
    if ! systemctl is-enabled --quiet vigilia-relay.service; then
        systemctl enable vigilia-relay.service > /dev/null 2>&1
        changed "vigilia-relay.service habilitado"
    fi
    for timer in vigilia-relay-netwatch.timer vigilia-relay-follow-nvr.timer; do
        if ! systemctl is-enabled --quiet "$timer"; then
            systemctl enable "$timer" > /dev/null 2>&1
            changed "$timer habilitado"
        fi
        if ! systemctl is-active --quiet "$timer"; then
            systemctl start "$timer"
        fi
    done
    if ! systemctl is-active --quiet vigilia-relay.service; then
        systemctl start vigilia-relay.service
        changed "vigilia-relay.service iniciado"
    elif [[ $RESTART_RELAY -eq 1 ]]; then
        systemctl restart vigilia-relay.service
        changed "vigilia-relay.service reiniciado (binario o unidad nuevos)"
    fi
    sleep 2
    if systemctl is-active --quiet vigilia-relay.service; then
        info "vigilia-relay.service activo"
    else
        warn "vigilia-relay.service no está activo: journalctl -u vigilia-relay -n 50"
    fi
}

# --- 8b. puente IoT (opcional): AP Wi-Fi de los módulos ESP32 + nginx + nftables ----------------------
# Se activa SOLO si existe $IOT_CONF (/etc/vigilia-relay/iot-bridge.conf). Sin él, nada de esto
# corre y el instalador se comporta como siempre. Los módulos ESP32 del portón y la puerta quedan
# sellados con el SSID, la clave y la dirección del AP: por eso este paso valida todo antes de
# tocar nada, nunca cambia esos tres valores de un AP existente sin VIGILIA_RELAY_IOT_FORCE=1 y
# el AP solo se reinicia si el operador lo pidió.

# Claves reconocidas de iot-bridge.conf (cualquier otra aborta: un typo no puede pasar de largo).
IOT_KEYS=(IOT_SSID IOT_PSK_FILE IOT_ADDRESS IOT_LISTEN_PORT IOT_UPSTREAM IOT_CHANNEL IOT_COUNTRY IOT_IFACE)
# Puertos que usa el kit: el puente no puede ocuparlos.
IOT_RESERVED_PORTS=(8554 9997 41641)
# Clave de un AP NUEVO: 24 a 63 caracteres.
IOT_PSK_PATTERN='^[A-Za-z0-9._~+=@#%^&*()!,:;<>?/-]{24,63}$'
# Clave de un AP que YA existe: cualquier largo válido de WPA2 (8 a 63). Los módulos ESP32 quedaron
# sellados con ella y no se puede cambiar sin reflashearlos; solo se acepta si es la del perfil actual.
IOT_PSK_PATTERN_EXISTING='^[A-Za-z0-9._~+=@#%^&*()!,:;<>?/-]{8,63}$'

iot_reset_config() {
    IOT_SSID="Vigilia-IoT"
    IOT_PSK_FILE="$ETC_DIR/iot-psk"
    IOT_ADDRESS="10.42.0.1/24"
    IOT_LISTEN_PORT="8080"
    IOT_UPSTREAM=""
    IOT_CHANNEL=""
    IOT_COUNTRY=""
    IOT_IFACE="wlan0"
    IOT_PSK=""
    IOT_PSK_SHORT=0
}

# Lee CLAVE=valor sin ejecutar nada (nunca `source`: el archivo es de root, pero es config, no código).
iot_read_conf() {
    local file="$1" line key value lineno=0 known k
    local -A seen=()
    while IFS= read -r line || [[ -n "$line" ]]; do
        lineno=$((lineno + 1))
        line="${line%$'\r'}"
        line="${line#"${line%%[![:space:]]*}"}"
        line="${line%"${line##*[![:space:]]}"}"
        if [[ -z "$line" || "$line" == \#* ]]; then
            continue
        fi
        if [[ ! "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=(.*)$ ]]; then
            error "$file línea $lineno: se espera CLAVE=valor (no se muestra el contenido)"
        fi
        key="${BASH_REMATCH[1]}"
        value="${BASH_REMATCH[2]}"
        value="${value#"${value%%[![:space:]]*}"}"
        value="${value%"${value##*[![:space:]]}"}"
        known=0
        for k in "${IOT_KEYS[@]}"; do
            if [[ "$k" == "$key" ]]; then
                known=1
            fi
        done
        if [[ $known -eq 0 ]]; then
            if [[ "$key" == IOT_PSK ]]; then
                error "$file línea $lineno: la clave del AP NO va en este archivo: ponla en un archivo 600 y apúntalo con IOT_PSK_FILE"
            fi
            error "$file línea $lineno: clave desconocida '$key' (válidas: ${IOT_KEYS[*]})"
        fi
        if [[ -n "${seen[$key]:-}" ]]; then
            error "$file línea $lineno: $key está repetida"
        fi
        seen[$key]=1
        if [[ "$value" == *[\"\'\\\`\$]* ]]; then
            error "$file línea $lineno: el valor de $key no admite comillas, barra invertida, \$ ni acento grave"
        fi
        # Vacío = valor por defecto (IOT_UPSTREAM no tiene: es obligatorio).
        if [[ -n "$value" ]]; then
            printf -v "$key" '%s' "$value"
        fi
    done < "$file"
}

ipv4_to_int() {
    local ip="$1" octet n=0
    if [[ ! "$ip" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
        return 1
    fi
    for octet in "${BASH_REMATCH[@]:1:4}"; do
        if [[ ! "$octet" =~ ^(0|[1-9][0-9]{0,2})$ ]] || ((octet > 255)); then
            return 1
        fi
        n=$((n * 256 + octet))
    done
    echo "$n"
}

iot_validate_address() {
    local ip_int mask net broadcast
    if [[ ! "$IOT_ADDRESS" =~ ^([0-9.]+)/([0-9]{1,2})$ ]]; then
        error "IOT_ADDRESS inválida: se espera a.b.c.d/prefijo (ej.: 10.42.0.1/24)"
    fi
    IOT_AP_IP="${BASH_REMATCH[1]}"
    IOT_AP_PREFIX=$((10#${BASH_REMATCH[2]}))
    if ! ip_int="$(ipv4_to_int "$IOT_AP_IP")"; then
        error "IOT_ADDRESS inválida: '$IOT_AP_IP' no es una IPv4"
    fi
    if ((IOT_AP_PREFIX < 16 || IOT_AP_PREFIX > 29)); then
        error "IOT_ADDRESS inválida: el prefijo debe estar entre /16 y /29"
    fi
    # Red privada (RFC 1918): el AP no puede pisar rutas públicas.
    if ! ((ip_int >> 24 == 10 || ip_int >> 20 == 2753 || ip_int >> 16 == 49320)); then
        error "IOT_ADDRESS inválida: debe ser una red privada (10/8, 172.16/12 o 192.168/16)"
    fi
    mask=$(((0xFFFFFFFF << (32 - IOT_AP_PREFIX)) & 0xFFFFFFFF))
    net=$((ip_int & mask))
    broadcast=$((net | (~mask & 0xFFFFFFFF)))
    if ((ip_int == net || ip_int == broadcast)); then
        error "IOT_ADDRESS inválida: $IOT_AP_IP es la dirección de red o de broadcast de $IOT_ADDRESS"
    fi
    IOT_AP_INT=$ip_int
}

# CIDRs de eth0 (la LAN del NVR). Función aparte para que los tests la reemplacen.
iot_lan_cidrs() {
    ip -4 -o addr show dev eth0 2> /dev/null | awk '{ print $4 }'
}

# La red del AP no puede solaparse con la de eth0: la Pi no sabría por dónde ir a una u otra.
iot_check_lan_overlap() {
    local cidr lan_ip lan_prefix lan_int common mask
    while read -r cidr; do
        if [[ ! "$cidr" =~ ^([0-9.]+)/([0-9]+)$ ]]; then
            continue
        fi
        lan_ip="${BASH_REMATCH[1]}"
        lan_prefix=$((10#${BASH_REMATCH[2]}))
        lan_int="$(ipv4_to_int "$lan_ip")" || continue
        common=$((lan_prefix < IOT_AP_PREFIX ? lan_prefix : IOT_AP_PREFIX))
        mask=$(((0xFFFFFFFF << (32 - common)) & 0xFFFFFFFF))
        if (((lan_int & mask) == (IOT_AP_INT & mask))); then
            error "IOT_ADDRESS ($IOT_ADDRESS) se solapa con la red de eth0 ($cidr): elige otra (ej.: 10.42.0.1/24)"
        fi
    done < <(iot_lan_cidrs)
}

# ¿El host es una IPv4 literal de una red que no es Internet (CGNAT de Tailscale, RFC 1918, loopback) o
# un nombre *.ts.net (MagicDNS: siempre dentro del tailnet)? Solo hacia esos vale http://.
iot_host_is_private() {
    local host="$1" ip_int
    if [[ "$host" =~ ^[0-9.]+$ ]]; then
        ip_int="$(ipv4_to_int "$host")" || return 1
        ((ip_int >> 22 == 401 || ip_int >> 24 == 10 || ip_int >> 20 == 2753 || ip_int >> 16 == 49320 || ip_int >> 24 == 127))
        return
    fi
    [[ "$host" == ?*.ts.net ]]
}

# IOT_UPSTREAM = esquema://host[:puerto], sin ruta, sin credenciales.
iot_validate_upstream() {
    local url="$IOT_UPSTREAM" host port
    if [[ -z "$url" ]]; then
        error "Falta IOT_UPSTREAM en $IOT_CONF (el backend: http://100.x.y.z:3000 por Tailscale o https://api.tu-dominio.cl)"
    fi
    url="${url%/}"
    url="${url,,}" # esquema y host no distinguen mayúsculas
    if [[ ! "$url" =~ ^(https?)://([A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)(:([0-9]{1,5}))?$ ]]; then
        error "IOT_UPSTREAM inválido: se espera http://host[:puerto] o https://host[:puerto], sin ruta, sin credenciales y sin IPv6 literal"
    fi
    IOT_UP_SCHEME="${BASH_REMATCH[1]}"
    host="${BASH_REMATCH[2]}"
    port="${BASH_REMATCH[5]:-}"
    if [[ "$host" == *..* ]]; then
        error "IOT_UPSTREAM inválido: el host tiene '..'"
    fi
    # Si parece una IPv4 (solo dígitos y puntos), tiene que serlo de verdad.
    if [[ "$host" =~ ^[0-9.]+$ ]] && ! ipv4_to_int "$host" > /dev/null; then
        error "IOT_UPSTREAM inválido: '$host' no es una IPv4"
    fi
    # El hubSecret (CONNECT de socket.io y X-Hub-Secret de la descarga OTA) viaja por este tramo: en
    # claro solo si el tramo es una red privada o el tailnet (WireGuard); cualquier otro host, https.
    if [[ "$IOT_UP_SCHEME" == http ]] && ! iot_host_is_private "$host"; then
        error "IOT_UPSTREAM http:// hacia '$host' no se acepta: el secreto del módulo (X-Hub-Secret) viajaría en claro. http:// solo vale hacia una IP de Tailscale (100.64.0.0/10), privada (10/8, 172.16/12, 192.168/16), loopback o un nombre *.ts.net; para cualquier otro host usa https://"
    fi
    if [[ -z "$port" ]]; then
        if [[ "$IOT_UP_SCHEME" == https ]]; then
            port=443
        else
            port=80
        fi
    fi
    port=$((10#$port))
    if ((port < 1 || port > 65535)); then
        error "IOT_UPSTREAM inválido: puerto fuera de 1-65535"
    fi
    IOT_UP_HOST="$host"
    IOT_UPSTREAM="${IOT_UP_SCHEME}://${host}:${port}"
    # Host de la cabecera Host: sin el puerto si es el del esquema.
    if [[ ("$IOT_UP_SCHEME" == https && $port -eq 443) || ("$IOT_UP_SCHEME" == http && $port -eq 80) ]]; then
        IOT_UP_AUTHORITY="$host"
    else
        IOT_UP_AUTHORITY="$host:$port"
    fi
    if [[ "$host" == "$IOT_AP_IP" && "$port" == "$IOT_LISTEN_PORT" ]]; then
        error "IOT_UPSTREAM apunta al propio puente ($IOT_AP_IP:$IOT_LISTEN_PORT): sería un bucle"
    fi
}

# La clave del AP: archivo 600 de root, una línea, 24 a 63 caracteres (8 a 63 si es la de un AP que
# ya existe: lo decide iot_ap_plan). Nunca se imprime ni se pasa como argumento de un proceso (se
# escribe al archivo de NetworkManager con builtins).
iot_read_psk() {
    local file="$IOT_PSK_FILE" owner mode content
    if [[ "$file" != /* ]]; then
        error "IOT_PSK_FILE debe ser una ruta absoluta"
    fi
    if [[ ! -f "$file" ]]; then
        error "No existe $file (IOT_PSK_FILE). Créalo con permisos 600 y la clave en una línea; si el AP ya existe, usa su clave actual (README, \"Puente IoT\")"
    fi
    owner="$(stat -c %u "$file")"
    mode="$(stat -c %a "$file")"
    if [[ "$owner" != "$ROOT_UID" ]]; then
        error "$file debe ser de root (dueño actual: uid $owner)"
    fi
    if ((8#$mode & 8#077)); then
        error "$file tiene permisos $mode: la clave del AP no puede ser legible por otros (sudo chmod 600 $file)"
    fi
    content="$(cat "$file")"
    content="${content%$'\r'}"
    if [[ "$content" == *$'\n'* ]]; then
        error "$file debe tener UNA sola línea (la clave)"
    fi
    IOT_PSK_SHORT=0
    if [[ ! "$content" =~ $IOT_PSK_PATTERN ]]; then
        if [[ ! "$content" =~ $IOT_PSK_PATTERN_EXISTING ]]; then
            error "La clave de $file no sirve: 24 a 63 caracteres de [A-Za-z0-9] y . _ ~ + = @ # % ^ & * ( ) ! , : ; < > ? / - (sin espacios, comillas ni barra invertida). No se muestra"
        fi
        # Menos de 24: solo vale si es la clave del AP que ya existe (iot_ap_plan).
        IOT_PSK_SHORT=1
    fi
    IOT_PSK="$content"
}

iot_validate_config() {
    local port
    if [[ ! "$IOT_SSID" =~ ^[A-Za-z0-9._-]{1,32}$ ]]; then
        error "IOT_SSID inválido: 1 a 32 caracteres de [A-Za-z0-9._-]"
    fi
    if [[ ! "$IOT_IFACE" =~ ^[a-z][a-z0-9]{0,14}$ ]]; then
        error "IOT_IFACE inválida (ej.: wlan0)"
    fi
    if [[ ! "$IOT_LISTEN_PORT" =~ ^[0-9]{1,5}$ ]] || ((10#$IOT_LISTEN_PORT < 1024 || 10#$IOT_LISTEN_PORT > 65535)); then
        error "IOT_LISTEN_PORT inválido: un número entre 1024 y 65535"
    fi
    IOT_LISTEN_PORT=$((10#$IOT_LISTEN_PORT))
    for port in "${IOT_RESERVED_PORTS[@]}"; do
        if ((IOT_LISTEN_PORT == port)); then
            error "IOT_LISTEN_PORT $port lo usa otro servicio del relay"
        fi
    done
    if [[ -n "$IOT_CHANNEL" ]]; then
        if [[ ! "$IOT_CHANNEL" =~ ^[0-9]{1,2}$ ]] || ((10#$IOT_CHANNEL < 1 || 10#$IOT_CHANNEL > 11)); then
            error "IOT_CHANNEL inválido: 1 a 11 (los ESP32 son 2,4 GHz)"
        fi
        IOT_CHANNEL=$((10#$IOT_CHANNEL))
    fi
    if [[ -n "$IOT_COUNTRY" && ! "$IOT_COUNTRY" =~ ^[A-Z]{2}$ ]]; then
        error "IOT_COUNTRY inválido: dos letras mayúsculas (ej.: CL)"
    fi
    iot_validate_address
    iot_check_lan_overlap
    iot_validate_upstream
    iot_read_psk
}

# --- perfil NetworkManager del AP (keyfile) ---
# nm_keyfile_get <archivo> <clave> <sección>...: valor de la clave en la primera sección que la tenga
# (NetworkManager escribe `wifi`, pero también lee `802-11-wireless`).
nm_keyfile_get() {
    local file="$1" key="$2" section value
    shift 2
    for section in "$@"; do
        if value="$(awk -v sec="[$section]" -v key="$key" '
            /^[[:space:]]*\[/ { s = $0; gsub(/[[:space:]]/, "", s); in_sec = (s == sec); next }
            in_sec && index($0, "=") {
                name = substr($0, 1, index($0, "=") - 1); gsub(/[[:space:]]/, "", name)
                if (name == key) {
                    v = substr($0, index($0, "=") + 1); gsub(/^[[:space:]]+|[[:space:]]+$/, "", v)
                    print v; found = 1; exit
                }
            }
            END { exit !found }' "$file")"; then
            printf '%s\n' "$value"
            return 0
        fi
    done
    return 1
}

# Archivo del perfil del AP (por el id, no por el nombre del archivo).
iot_find_profile() {
    local file
    if [[ ! -d "$NM_CONNECTIONS_DIR" ]]; then
        return 0
    fi
    for file in "$NM_CONNECTIONS_DIR"/*; do
        if [[ -f "$file" && "$(nm_connection_key "$file" id)" == "$IOT_PROFILE" ]]; then
            printf '%s\n' "$file"
            return 0
        fi
    done
}

iot_new_uuid() {
    cat /proc/sys/kernel/random/uuid
}

# iot_render_profile <uuid> <canal> <banda>: el keyfile completo. La clave sale por printf (builtin).
iot_render_profile() {
    local uuid="$1" channel="$2" band="$3"
    printf '%s\n' '# vigilia-iot: AP de los modulos ESP32 (lo escribe install.sh del relay). NO cambies' \
        '# el SSID, la clave ni la direccion: los modulos sellados no se pueden reconfigurar.'
    printf '[connection]\nid=%s\nuuid=%s\ntype=wifi\ninterface-name=%s\nautoconnect=true\nautoconnect-priority=100\n\n' \
        "$IOT_PROFILE" "$uuid" "$IOT_IFACE"
    printf '[wifi]\nmode=ap\nssid=%s\nband=%s\n' "$IOT_SSID" "${band:-bg}"
    if [[ -n "$channel" ]]; then
        printf 'channel=%s\n' "$channel"
    fi
    printf 'ap-isolation=1\n\n'
    # pmf=1 (tramas de gestión protegidas DESACTIVADAS): con el valor por defecto de NetworkManager
    # el AP de la Pi 3B (brcmfmac) las anuncia y los módulos ESP32 no logran asociarse. Sin esta
    # línea el AP levanta bien y el portón queda sin red (pasó en el condominio, 2026-12-10).
    printf '[wifi-security]\nkey-mgmt=wpa-psk\nproto=rsn\npairwise=ccmp\ngroup=ccmp\npmf=1\npsk=%s\n\n' "$IOT_PSK"
    printf '[ipv4]\nmethod=shared\naddress1=%s\n\n[ipv6]\nmethod=disabled\n\n[proxy]\n' "$IOT_ADDRESS"
}

# iot_profile_diff <archivo>: llena IOT_DIFF_CRITICAL (lo que dejaría sin red a los módulos sellados)
# e IOT_DIFF_SOFT (endurecimiento y preferencias: no cortan a nadie). Compara sin imprimir valores.
iot_profile_diff() {
    local file="$1" value
    IOT_DIFF_CRITICAL=()
    IOT_DIFF_SOFT=()
    value="$(nm_keyfile_get "$file" ssid wifi 802-11-wireless || true)"
    [[ "$value" == "$IOT_SSID" ]] || IOT_DIFF_CRITICAL+=("SSID")
    value="$(nm_keyfile_get "$file" mode wifi 802-11-wireless || true)"
    [[ "$value" == ap ]] || IOT_DIFF_CRITICAL+=("modo (debe ser ap)")
    value="$(nm_keyfile_get "$file" key-mgmt wifi-security 802-11-wireless-security || true)"
    [[ "$value" == wpa-psk ]] || IOT_DIFF_CRITICAL+=("seguridad (debe ser wpa-psk)")
    value="$(nm_keyfile_get "$file" psk wifi-security 802-11-wireless-security || true)"
    [[ "$value" == "$IOT_PSK" ]] || IOT_DIFF_CRITICAL+=("clave WPA2")
    value="$(nm_keyfile_get "$file" method ipv4 || true)"
    [[ "$value" == shared ]] || IOT_DIFF_CRITICAL+=("ipv4.method (debe ser shared)")
    value="$(nm_keyfile_get "$file" address1 ipv4 || true)"
    [[ "${value%%,*}" == "$IOT_ADDRESS" ]] || IOT_DIFF_CRITICAL+=("dirección del AP")

    value="$(nm_keyfile_get "$file" ap-isolation wifi 802-11-wireless || true)"
    [[ "$value" == 1 || "$value" == true ]] || IOT_DIFF_SOFT+=("ap-isolation")
    value="$(nm_keyfile_get "$file" autoconnect connection || echo true)"
    [[ "$value" == true || "$value" == 1 ]] || IOT_DIFF_SOFT+=("autoconnect")
    value="$(nm_keyfile_get "$file" autoconnect-priority connection || true)"
    [[ "$value" == 100 ]] || IOT_DIFF_SOFT+=("autoconnect-priority")
    value="$(nm_keyfile_get "$file" interface-name connection || true)"
    [[ "$value" == "$IOT_IFACE" ]] || IOT_DIFF_SOFT+=("interface-name")
    # NetworkManager escribe estas tres como listas ("rsn;"): el ';' final no es una diferencia.
    value="$(nm_keyfile_get "$file" proto wifi-security 802-11-wireless-security || true)"
    [[ "${value%;}" == rsn ]] || IOT_DIFF_SOFT+=("proto=rsn")
    value="$(nm_keyfile_get "$file" pairwise wifi-security 802-11-wireless-security || true)"
    [[ "${value%;}" == ccmp ]] || IOT_DIFF_SOFT+=("pairwise=ccmp")
    value="$(nm_keyfile_get "$file" group wifi-security 802-11-wireless-security || true)"
    [[ "${value%;}" == ccmp ]] || IOT_DIFF_SOFT+=("group=ccmp")
    value="$(nm_keyfile_get "$file" pmf wifi-security 802-11-wireless-security || true)"
    [[ "$value" == 1 ]] || IOT_DIFF_SOFT+=("pmf=1")
    value="$(nm_keyfile_get "$file" method ipv6 || true)"
    [[ "$value" == disabled || "$value" == ignore ]] || IOT_DIFF_SOFT+=("ipv6")
    if [[ -n "$IOT_CHANNEL" ]]; then
        value="$(nm_keyfile_get "$file" channel wifi 802-11-wireless || true)"
        [[ "$value" == "$IOT_CHANNEL" ]] || IOT_DIFF_SOFT+=("channel")
        value="$(nm_keyfile_get "$file" band wifi 802-11-wireless || true)"
        [[ "$value" == bg ]] || IOT_DIFF_SOFT+=("band")
    fi
}

join_by_comma() {
    local IFS=,
    echo "$*"
}

# Plan del AP, SOLO lectura: si el perfil existe y difiere en algo crítico, aborta antes de tocar nada.
iot_ap_plan() {
    local current_psk
    IOT_AP_FILE="$(iot_find_profile)"
    IOT_DIFF_CRITICAL=()
    IOT_DIFF_SOFT=()
    if [[ -z "$IOT_AP_FILE" ]]; then
        if [[ "$IOT_PSK_SHORT" == "1" ]]; then
            error "La clave de $IOT_PSK_FILE tiene menos de 24 caracteres: para un AP nuevo se exigen 24 a 63. No se tocó nada"
        fi
        return 0
    fi
    if [[ "$IOT_PSK_SHORT" == "1" ]]; then
        # Una clave corta nunca se ESCRIBE en un AP (ni con FORCE): solo se conserva la que ya tiene.
        current_psk="$(nm_keyfile_get "$IOT_AP_FILE" psk wifi-security 802-11-wireless-security || true)"
        if [[ "$current_psk" != "$IOT_PSK" ]]; then
            error "La clave de $IOT_PSK_FILE tiene menos de 24 caracteres y no es la del AP '$IOT_PROFILE' que ya existe: una clave de ese largo solo se acepta para conservar la actual. No se tocó nada"
        fi
        warn "La clave del AP '$IOT_PROFILE' tiene menos de 24 caracteres. Se conserva porque los módulos ESP32 están sellados con ella; al reflashearlos, usa una de 24 o más"
    fi
    iot_profile_diff "$IOT_AP_FILE"
    if ((${#IOT_DIFF_CRITICAL[@]} > 0)) && [[ "${VIGILIA_RELAY_IOT_FORCE:-0}" != "1" ]]; then
        error "El perfil '$IOT_PROFILE' del AP ya existe y difiere de $IOT_CONF en: $(join_by_comma "${IOT_DIFF_CRITICAL[@]}"). Cambiar el SSID, la clave o la dirección del AP deja SIN RED a los módulos ESP32 ya sellados (portón y puerta): no se pueden reconfigurar sin reflashearlos. No se tocó nada. Si el archivo está mal, corrígelo para que coincida con el AP actual (README, \"Puente IoT\"). Si de verdad quieres cambiarlo (y vas a reflashear los módulos), repite con VIGILIA_RELAY_IOT_FORCE=1"
    fi
}

# Perfil del AP sin iot-bridge.conf: install.sh apagaría el Wi-Fi y borraría el perfil, y el portón
# dejaría de abrir desde la app. Se aborta salvo VIGILIA_RELAY_IOT_DISABLE=1.
iot_guard_orphan() {
    if [[ "${VIGILIA_RELAY_IOT_DISABLE:-0}" == "1" ]]; then
        return 0
    fi
    local reason=""
    if [[ -n "$(iot_find_profile)" ]]; then
        reason="existe el perfil NetworkManager '$IOT_PROFILE' (el AP de los módulos ESP32)"
    elif systemctl is-active --quiet "$IOT_LEGACY_UNIT" 2> /dev/null; then
        reason="está activo $IOT_LEGACY_UNIT (el puente de los módulos ESP32)"
    elif systemctl is-active --quiet "$IOT_NGINX_UNIT" 2> /dev/null; then
        reason="está activo $IOT_NGINX_UNIT (el puente de los módulos ESP32)"
    fi
    if [[ -n "$reason" ]]; then
        error "Falta $IOT_CONF pero $reason: sin ese archivo el instalador apagaría el Wi-Fi y borraría el perfil, y el portón/la puerta dejarían de abrir desde la app (los módulos sellados no se reconfiguran). Crea el archivo (iot-bridge.conf.example; README, \"Puente IoT\") o, si de verdad quitas el puente, define VIGILIA_RELAY_IOT_DISABLE=1"
    fi
}

# Primer paso de main (después de check_platform): valida todo antes de tocar el sistema.
iot_load_config() {
    IOT_ENABLED=0
    if [[ ! -e "$IOT_CONF" ]]; then
        iot_guard_orphan
        return 0
    fi
    step "Puente IoT: configuración"
    if [[ ! -f "$IOT_CONF" ]]; then
        error "$IOT_CONF no es un archivo regular"
    fi
    if [[ "$(stat -c %u "$IOT_CONF")" != "$ROOT_UID" ]]; then
        error "$IOT_CONF debe ser de root"
    fi
    chmod 0600 "$IOT_CONF"
    iot_reset_config
    iot_read_conf "$IOT_CONF"
    iot_validate_config
    iot_ap_plan
    IOT_ENABLED=1
    info "Puente IoT activo: AP '$IOT_SSID' ($IOT_ADDRESS en $IOT_IFACE) -> $IOT_UPSTREAM por ${IOT_AP_IP}:${IOT_LISTEN_PORT}"
}

# --- piezas del sistema (funciones aparte para que los tests las reemplacen) ---
nm_reload() {
    nmcli connection reload
}

nm_activate() {
    nmcli --wait 30 connection up "$1" > /dev/null
}

# 0 = activo, 1 = no activo, 2 = no se pudo saber (nmcli falló). Con 2 nunca se activa nada: un
# `connection up` sobre un AP sano lo reiniciaría y cortaría a los módulos.
nm_profile_active() {
    local active
    if ! active="$(nmcli -t -f NAME connection show --active 2> /dev/null)"; then
        return 2
    fi
    if grep -qx "$1" <<< "$active"; then
        return 0
    fi
    return 1
}

# Estado EFECTIVO de ap-isolation en el AP en ejecución (no el del archivo): NetworkManager expone por
# D-Bus la conexión aplicada al dispositivo (Device.GetAppliedConnection), que es lo que corre.
# Imprime active, inactive o unknown. Se usa también suelto:
#   sudo bash -c 'source /opt/vigilia-relay/install.sh && iot_report_isolation'
iot_ap_isolation_effective() {
    local iface="${IOT_IFACE:-wlan0}" reply path applied value
    if ! reply="$(busctl --json=short call org.freedesktop.NetworkManager /org/freedesktop/NetworkManager \
        org.freedesktop.NetworkManager GetDeviceByIpIface s "$iface" 2> /dev/null)"; then
        echo unknown
        return 0
    fi
    path="$(python3 -c 'import json, sys; print(json.load(sys.stdin)["data"][0])' <<< "$reply" 2> /dev/null || true)"
    if [[ -z "$path" ]] || ! applied="$(busctl --json=short call org.freedesktop.NetworkManager "$path" \
        org.freedesktop.NetworkManager.Device GetAppliedConnection u 0 2> /dev/null)"; then
        echo unknown
        return 0
    fi
    # Sin 802-11-wireless/ap-isolation en la conexión aplicada (o -1/0) el aislamiento NO está activo.
    value="$(python3 -c '
import json, sys
settings = json.load(sys.stdin)["data"][0]
wifi = settings.get("802-11-wireless", {})
print(wifi.get("ap-isolation", {}).get("data", 0))' <<< "$applied" 2> /dev/null || echo error)"
    case "$value" in
        1) echo active ;;
        error) echo unknown ;;
        *) echo inactive ;;
    esac
}

iot_report_isolation() {
    case "$(iot_ap_isolation_effective)" in
        active) echo "ap-isolation: ACTIVO en el AP en ejecución" ;;
        inactive)
            echo "ap-isolation: NO activo en el AP en ejecución (aplica con: sudo nmcli connection down ${IOT_PROFILE:-vigilia-iot}; sudo nmcli connection up ${IOT_PROFILE:-vigilia-iot})"
            return 1
            ;;
        *)
            echo "ap-isolation: no se pudo comprobar (¿el AP no está activo o NetworkManager no responde por D-Bus?)"
            return 2
            ;;
    esac
}

# Aviso destacado al final de la instalación si el aislamiento entre clientes de la WLAN aún no rige.
iot_print_isolation_warning() {
    if [[ "${IOT_AP_ISOLATION_PENDING:-0}" != 1 ]]; then
        return 0
    fi
    warn "AISLAMIENTO ENTRE CLIENTES DE LA WLAN IoT: NO ACTIVO TODAVÍA. El perfil '$IOT_PROFILE' ya tiene ap-isolation=1, pero el AP en ejecución no lo aplica hasta reiniciarse; mientras tanto un módulo comprometido puede hacer ARP spoofing a otro."
    cat << EOF
     Aplícalo en una ventana de mantenimiento (CORTA A LOS MÓDULOS ESP32 unos segundos, hasta que reconecten):
       sudo nmcli connection down $IOT_PROFILE; sudo nmcli connection up $IOT_PROFILE
     Comprueba el estado en ejecución:
       sudo bash -c 'source /opt/vigilia-relay/install.sh && iot_report_isolation'
EOF
}

# nginx -t como el usuario del servicio (así los directorios temporales quedan suyos).
iot_nginx_check() {
    setpriv --reuid="$IOT_SERVICE_USER" --regid="$IOT_SERVICE_USER" --clear-groups "$NGINX_BIN" -e stderr -t -c "$1"
}

iot_nft_check() {
    nft -c -f "$1"
}

iot_firewall_loaded() {
    nft list table inet "$IOT_NFT_TABLE" > /dev/null 2>&1
}

iot_listening() {
    local listing address="${IOT_AP_IP//./\\.}"
    listing="$(ss -Htln "sport = :$IOT_LISTEN_PORT" 2> /dev/null || true)"
    grep -Eq "(^|[[:space:]])${address}:${IOT_LISTEN_PORT}([[:space:]]|$)" <<< "$listing"
}

iot_wait_listening() {
    local waited=0
    while ((waited < IOT_WAIT_SECONDS)); do
        if iot_listening; then
            return 0
        fi
        sleep 1
        waited=$((waited + 1))
    done
    iot_listening
}

iot_ensure_country() {
    if [[ -z "$IOT_COUNTRY" ]]; then
        return 0
    fi
    local current
    current="$(iw reg get 2> /dev/null | awk '/^country/ { sub(":", "", $2); print $2; exit }' || true)"
    if [[ "$current" == "$IOT_COUNTRY" ]]; then
        return 0
    fi
    # Cambiar el país puede reiniciar la radio: con el AP activo (o sin saberlo) solo con FORCE.
    local state=0
    nm_profile_active "$IOT_PROFILE" || state=$?
    if [[ $state -ne 1 && "${VIGILIA_RELAY_IOT_FORCE:-0}" != "1" ]]; then
        warn "El país del Wi-Fi es '${current:-?}' y IOT_COUNTRY pide $IOT_COUNTRY: no se cambia con el AP activo (la radio puede reiniciarse y cortar a los módulos). Hazlo en una ventana de mantenimiento: sudo raspi-config nonint do_wifi_country $IOT_COUNTRY"
        return 0
    fi
    if command -v raspi-config > /dev/null 2>&1; then
        raspi-config nonint do_wifi_country "$IOT_COUNTRY"
        changed "País del Wi-Fi: $IOT_COUNTRY"
    else
        warn "No pude fijar el país del Wi-Fi a $IOT_COUNTRY (no hay raspi-config): sin país el AP puede no levantar (sudo iw reg set $IOT_COUNTRY)"
    fi
}

# render_template <plantilla> CLAVE=valor...: reemplaza @CLAVE@ (sin sed: sin escapes que romper).
render_template() {
    local text pair key template="$1"
    shopt -u patsub_replacement 2> /dev/null || true
    text="$(cat "$template")"
    shift
    for pair in "$@"; do
        key="${pair%%=*}"
        text="${text//"@${key}@"/"${pair#*=}"}"
    done
    if grep -Eq '@[A-Z_]+@' <<< "$text"; then
        error "Error interno: quedaron @MARCAS@ sin reemplazar en $template"
    fi
    printf '%s\n' "$text"
}

# iot_render_nginx <listen>
iot_render_nginx() {
    local tls=""
    if [[ "$IOT_UP_SCHEME" == https ]]; then
        tls="$(printf '%s\n' \
            '        # Upstream https: certificado verificado contra las CA del sistema.' \
            '        proxy_ssl_server_name on;' \
            "        proxy_ssl_name $IOT_UP_HOST;" \
            '        proxy_ssl_verify on;' \
            '        proxy_ssl_verify_depth 4;' \
            '        proxy_ssl_trusted_certificate /etc/ssl/certs/ca-certificates.crt;' \
            '        proxy_ssl_protocols TLSv1.2 TLSv1.3;')"
    fi
    render_template "$KIT_DIR/system/iot-nginx.conf.tmpl" \
        "LISTEN=$1" "LISTEN_ADDRESS=$IOT_AP_IP" "LISTEN_PORT=$IOT_LISTEN_PORT" "SSID=$IOT_SSID" \
        "UPSTREAM=$IOT_UPSTREAM" "UPSTREAM_AUTHORITY=$IOT_UP_AUTHORITY" "UPSTREAM_TLS=$tls"
}

iot_render_firewall() {
    render_template "$KIT_DIR/system/iot-firewall.nft.tmpl" "IFACE=$IOT_IFACE" "PORT=$IOT_LISTEN_PORT" "SSID=$IOT_SSID"
}

iot_create_user() {
    if getent passwd "$IOT_SERVICE_USER" > /dev/null; then
        info "Usuario $IOT_SERVICE_USER ya existe"
    else
        useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$IOT_SERVICE_USER"
        changed "Usuario de sistema $IOT_SERVICE_USER (nginx del puente IoT)"
    fi
    if [[ -f /etc/cron.deny ]] && ! grep -qx "$IOT_SERVICE_USER" /etc/cron.deny; then
        printf '%s\n' "$IOT_SERVICE_USER" >> /etc/cron.deny
    fi
}

# Valida la config de nginx SIN tocar el servicio: el candidato se prueba con un socket unix (nginx -t
# hace bind, y la IP del AP puede no existir todavía) y recién entonces se promueve.
IOT_NGINX_CHANGED=0
iot_stage_nginx() {
    local check="$IOT_ETC_DIR/nginx.check.conf" new="$IOT_ETC_DIR/nginx.conf.new" target="$IOT_ETC_DIR/nginx.conf" output
    iot_render_nginx "unix:$IOT_RUN_DIR/check.sock" > "$check"
    chmod 0644 "$check"
    if ! output="$(iot_nginx_check "$check" 2>&1)"; then
        rm -f -- "$check" "$IOT_RUN_DIR/check.sock"
        printf '%s\n' "$output" >&2
        error "nginx -t rechaza la configuración del puente (no se activó ni se tocó ningún servicio). Si el destino es un nombre, la Pi necesita DNS ahora mismo para validarlo"
    fi
    rm -f -- "$check" "$IOT_RUN_DIR/check.sock"
    iot_render_nginx "${IOT_AP_IP}:${IOT_LISTEN_PORT}" > "$new"
    if [[ -f "$target" ]] && cmp -s "$new" "$target"; then
        rm -f -- "$new"
        info "Config de nginx del puente ya al día"
    else
        chmod 0644 "$new"
        mv -f "$new" "$target"
        IOT_NGINX_CHANGED=1
        changed "Config de nginx del puente: solo /socket.io/ y /api/v1/hubs/firmware/ hacia $IOT_UPSTREAM, escucha en ${IOT_AP_IP}:${IOT_LISTEN_PORT}"
    fi
}

IOT_FIREWALL_CHANGED=0
iot_stage_firewall() {
    local new="$IOT_ETC_DIR/firewall.nft.new" target="$IOT_ETC_DIR/firewall.nft"
    iot_render_firewall > "$new"
    if ! iot_nft_check "$new"; then
        rm -f -- "$new"
        error "nft rechaza las reglas del firewall IoT (no se activó nada)"
    fi
    if [[ -f "$target" ]] && cmp -s "$new" "$target"; then
        rm -f -- "$new"
    else
        chmod 0644 "$new"
        mv -f "$new" "$target"
        IOT_FIREWALL_CHANGED=1
    fi
}

IOT_UNITS_CHANGED=0
iot_install_units() {
    local unit
    for unit in vigilia-iot-firewall.service vigilia-iot-nginx.service; do
        if install_file "$KIT_DIR/systemd/$unit" "$SYSTEMD_DIR/$unit" 0644; then
            IOT_UNITS_CHANGED=1
        fi
    done
    if [[ $IOT_UNITS_CHANGED -eq 1 ]]; then
        systemctl daemon-reload
        changed "Unidades del puente IoT instaladas"
    fi
}

# La tabla nftables va ANTES que el AP: nunca hay clientes en la WLAN sin las reglas.
iot_apply_firewall() {
    if ! systemctl is-enabled --quiet "$IOT_FIREWALL_UNIT" 2> /dev/null; then
        systemctl enable "$IOT_FIREWALL_UNIT" > /dev/null 2>&1
    fi
    if ! systemctl is-active --quiet "$IOT_FIREWALL_UNIT" 2> /dev/null; then
        systemctl start "$IOT_FIREWALL_UNIT"
        changed "Firewall de la WLAN IoT cargado (tabla inet $IOT_NFT_TABLE: sin reenvío, solo DHCP y $IOT_LISTEN_PORT/tcp)"
    elif [[ $IOT_FIREWALL_CHANGED -eq 1 || $IOT_UNITS_CHANGED -eq 1 ]]; then
        systemctl reload "$IOT_FIREWALL_UNIT"
        changed "Firewall de la WLAN IoT recargado (en una sola transacción)"
    else
        info "Firewall de la WLAN IoT ya cargado"
    fi
    if ! iot_firewall_loaded; then
        error "La tabla nftables inet $IOT_NFT_TABLE no quedó cargada: no se sigue (revisa journalctl -u vigilia-iot-firewall)"
    fi
}

# AP con NetworkManager. Nunca reinicia un AP sano: un reinicio corta a los módulos.
iot_apply_ap() {
    local rendered file uuid="" channel="$IOT_CHANNEL" band="" activate=0 forced=0 prev=""
    temp_dir
    rendered="$TEMP_DIR/iot-profile.nmconnection"
    iot_ensure_country
    file="${IOT_AP_FILE:-}"
    if [[ -z "$file" ]]; then
        file="$NM_CONNECTIONS_DIR/$IOT_PROFILE.nmconnection"
        iot_render_profile "$(iot_new_uuid)" "$channel" "" > "$rendered"
        install_file "$rendered" "$file" 0600 || true
        nm_reload
        activate=1
        changed "AP '$IOT_SSID': perfil NetworkManager '$IOT_PROFILE' creado (WPA2-PSK, ap-isolation, $IOT_ADDRESS)"
    else
        # Se conservan el uuid y, si el operador no fijó IOT_CHANNEL, el canal y la banda actuales.
        uuid="$(nm_keyfile_get "$file" uuid connection || true)"
        if [[ -z "$channel" ]]; then
            channel="$(nm_keyfile_get "$file" channel wifi 802-11-wireless || true)"
            band="$(nm_keyfile_get "$file" band wifi 802-11-wireless || true)"
        fi
        if [[ -z "$uuid" ]]; then
            uuid="$(iot_new_uuid)"
        fi
        if ((${#IOT_DIFF_CRITICAL[@]} > 0)); then
            # iot_ap_plan ya exigió VIGILIA_RELAY_IOT_FORCE=1.
            forced=1
            prev="$IOT_ETC_DIR/$IOT_PROFILE.nmconnection.prev"
            install -D -m 0600 -o root -g root "$file" "$prev"
            warn "VIGILIA_RELAY_IOT_FORCE=1: se cambia $(join_by_comma "${IOT_DIFF_CRITICAL[@]}") del AP '$IOT_PROFILE' y se reinicia; los módulos con la config anterior perderán la red (respaldo del perfil: $prev)"
            iot_render_profile "$uuid" "$channel" "$band" > "$rendered"
            install_file "$rendered" "$file" 0600 || true
            nm_reload
            activate=1
            changed "AP '$IOT_PROFILE' reescrito (forzado)"
        elif ((${#IOT_DIFF_SOFT[@]} > 0)); then
            iot_render_profile "$uuid" "$channel" "$band" > "$rendered"
            install_file "$rendered" "$file" 0600 || true
            nm_reload
            IOT_AP_PENDING=1
            changed "AP '$IOT_PROFILE': ajustes guardados ($(join_by_comma "${IOT_DIFF_SOFT[@]}")); NO se reinició el AP para no cortar a los módulos: aplican en el próximo reinicio del AP o de la Pi"
        else
            chmod 0600 "$file"
            info "AP '$IOT_PROFILE' ya configurado (sin cambios, sin reiniciar)"
        fi
    fi
    if [[ $activate -eq 1 ]]; then
        if ! nm_activate "$IOT_PROFILE"; then
            if [[ $forced -eq 1 ]]; then
                install_file "$prev" "$file" 0600 || true
                nm_reload
                nm_activate "$IOT_PROFILE" || true
                error "El AP no levantó con la configuración nueva: se restauró el perfil anterior ($prev)"
            fi
            warn "No pude activar el AP ahora (¿país del Wi-Fi sin definir, wlan0 ausente o bloqueada por rfkill?). NetworkManager lo reintenta solo: nmcli connection up $IOT_PROFILE"
        fi
    else
        local state=0
        nm_profile_active "$IOT_PROFILE" || state=$?
        if [[ $state -eq 1 ]]; then
            if ! nm_activate "$IOT_PROFILE"; then
                warn "El AP '$IOT_PROFILE' no está activo y no pude activarlo: nmcli connection up $IOT_PROFILE"
            fi
        elif [[ $state -eq 2 ]]; then
            warn "No pude saber si el AP '$IOT_PROFILE' está activo (nmcli falló): no lo toco"
        else
            # AP sano y sin tocar: ¿rige ya ap-isolation en ejecución? (el archivo puede decir una cosa y el AP otra)
            case "$(iot_ap_isolation_effective)" in
                inactive) IOT_AP_ISOLATION_PENDING=1 ;;
                unknown)
                    warn "No pude comprobar el ap-isolation efectivo del AP en ejecución (busctl/D-Bus): compruébalo a mano (README, \"Puente IoT\")"
                    if [[ " ${IOT_DIFF_SOFT[*]:-} " == *" ap-isolation "* ]]; then
                        IOT_AP_ISOLATION_PENDING=1
                    fi
                    ;;
                *) ;;
            esac
        fi
    fi
}

# nginx.service de la distro (sitio por defecto en todas las interfaces): fuera.
iot_disable_distro_nginx() {
    if ! unit_exists nginx.service; then
        return 0
    fi
    if [[ "$(systemctl is-enabled nginx.service 2> /dev/null || true)" != "masked" ]]; then
        systemctl disable --now nginx.service > /dev/null 2>&1 || true
        systemctl mask nginx.service > /dev/null 2>&1
        changed "nginx.service de la distro apagado y enmascarado (el puente usa $IOT_NGINX_UNIT)"
    fi
}

iot_legacy_present() {
    local body
    if ! unit_exists "$IOT_LEGACY_UNIT"; then
        return 1
    fi
    body="$(systemctl cat "$IOT_LEGACY_UNIT" 2> /dev/null || true)"
    grep -q socat <<< "$body"
}

iot_legacy_same_port() {
    local body
    body="$(systemctl cat "$IOT_LEGACY_UNIT" 2> /dev/null || true)"
    grep -Eq ":${IOT_LISTEN_PORT}([^0-9]|$)" <<< "$body"
}

# Arranca el puente nginx. Con el socat manual activo en el mismo puerto: lo para y levanta nginx de
# inmediato (la ventana sin servicio es de un segundo); si nginx no escucha, vuelve a arrancar el
# viejo y aborta. El viejo se deshabilita SOLO después de verificar a nginx.
iot_start_bridge() {
    local legacy=0 legacy_active=0
    if iot_legacy_present; then
        legacy=1
        if systemctl is-active --quiet "$IOT_LEGACY_UNIT" 2> /dev/null; then
            legacy_active=1
        fi
    fi
    if ! systemctl is-enabled --quiet "$IOT_NGINX_UNIT" 2> /dev/null; then
        systemctl enable "$IOT_NGINX_UNIT" > /dev/null 2>&1
        changed "$IOT_NGINX_UNIT habilitado"
    fi
    if systemctl is-active --quiet "$IOT_NGINX_UNIT" 2> /dev/null; then
        if [[ $IOT_UNITS_CHANGED -eq 1 ]]; then
            systemctl restart "$IOT_NGINX_UNIT"
            changed "$IOT_NGINX_UNIT reiniciado (unidad nueva)"
        elif [[ $IOT_NGINX_CHANGED -eq 1 ]]; then
            systemctl reload "$IOT_NGINX_UNIT"
            changed "$IOT_NGINX_UNIT recargado (config nueva)"
        else
            info "$IOT_NGINX_UNIT ya activo y al día (sin reiniciar)"
        fi
    elif [[ $legacy_active -eq 1 ]] && iot_legacy_same_port; then
        systemctl stop "$IOT_LEGACY_UNIT"
        if systemctl start "$IOT_NGINX_UNIT" && iot_wait_listening; then
            changed "Puente migrado: nginx sirve ${IOT_AP_IP}:${IOT_LISTEN_PORT} (el socat manual quedó detenido)"
        else
            systemctl stop "$IOT_NGINX_UNIT" > /dev/null 2>&1 || true
            systemctl start "$IOT_LEGACY_UNIT" || true
            error "nginx no quedó escuchando en ${IOT_AP_IP}:${IOT_LISTEN_PORT}: se volvió a arrancar $IOT_LEGACY_UNIT y el puente sigue como antes. Revisa: journalctl -u $IOT_NGINX_UNIT -n 50"
        fi
    else
        if systemctl start "$IOT_NGINX_UNIT" && iot_wait_listening; then
            changed "$IOT_NGINX_UNIT iniciado: escucha en ${IOT_AP_IP}:${IOT_LISTEN_PORT}"
        else
            warn "$IOT_NGINX_UNIT no escucha todavía en ${IOT_AP_IP}:${IOT_LISTEN_PORT} (¿el AP aún no tiene su IP?). Reintenta solo cada 5 s; revisa: journalctl -u $IOT_NGINX_UNIT -n 50"
        fi
    fi
    if [[ $legacy -eq 1 ]]; then
        if [[ $legacy_active -eq 1 ]] && ! iot_legacy_same_port; then
            warn "$IOT_LEGACY_UNIT sigue activo en OTRO puerto y expone toda la API del backend a la WLAN: detenerlo y deshabilitarlo a mano"
        elif systemctl is-enabled --quiet "$IOT_LEGACY_UNIT" 2> /dev/null; then
            systemctl disable "$IOT_LEGACY_UNIT" > /dev/null 2>&1
            changed "$IOT_LEGACY_UNIT (socat) deshabilitado: lo reemplaza nginx. El archivo de la unidad queda (bórralo cuando quieras)"
        fi
    fi
}

configure_iot_bridge() {
    if [[ $IOT_ENABLED -ne 1 ]]; then
        return 0
    fi
    step "Puente IoT (AP $IOT_SSID, nginx, nftables)"
    iot_create_user
    install -d -m 0755 -o root -g root "$IOT_ETC_DIR"
    install -d -m 0750 -o "$IOT_SERVICE_USER" -g "$IOT_SERVICE_USER" "$IOT_RUN_DIR"
    iot_stage_nginx
    iot_stage_firewall
    iot_install_units
    iot_apply_firewall
    iot_apply_ap
    iot_disable_distro_nginx
    iot_start_bridge
}

# --- 9. sshd (SSH de la LAN: solo clave, solo el admin) ------------------------------------------
configure_sshd() {
    step "SSH por la LAN (sshd)"
    if ! command -v sshd > /dev/null 2>&1; then
        warn "sshd no está instalado: se omite (Tailscale SSH no lo necesita)"
        return
    fi
    temp_dir
    local generated="$TEMP_DIR/sshd-vigilia-relay.conf"
    {
        printf '# %s (lo genera install.sh del relay; se reescribe en cada corrida)\n' "$SSHD_DROPIN"
        printf '# SSH por la LAN (eth0:22, respaldo local): solo clave pública y solo el admin.\n'
        printf '# Tailscale SSH no pasa por sshd: lo controla la ACL del tailnet.\n'
        printf 'PasswordAuthentication no\n'
        printf 'KbdInteractiveAuthentication no\n'
        printf 'PermitRootLogin no\n'
        printf 'AllowUsers %s\n' "$ADMIN_USER"
    } > "$generated"
    local wrote=0
    if install_file "$generated" "$SSHD_DROPIN" 0644; then
        wrote=1
    fi
    # sshd -t/-T necesitan el directorio de privilegios separados.
    install -d -m 0755 /run/sshd
    if ! sshd -t 2> /dev/null; then
        if [[ $wrote -eq 1 ]]; then
            rm -f -- "$SSHD_DROPIN"
        fi
        error "sshd -t rechaza la configuración: se quitó $SSHD_DROPIN; revisa /etc/ssh/sshd_config"
    fi
    local effective expected
    effective="$(sshd -T 2> /dev/null)"
    for expected in "passwordauthentication no" "kbdinteractiveauthentication no" "permitrootlogin no" "allowusers $ADMIN_USER"; do
        if ! grep -qx "$expected" <<< "$effective"; then
            error "sshd no quedó con '$expected' (otro archivo de /etc/ssh/sshd_config.d lo pisa?): revisa 'sshd -T'"
        fi
    done
    if [[ $wrote -eq 1 ]]; then
        if systemctl is-active --quiet ssh.service; then
            systemctl reload ssh.service
        fi
        changed "sshd: solo clave pública, sin root, AllowUsers $ADMIN_USER"
    else
        info "sshd ya configurado (verificado con sshd -T)"
    fi
}

# --- 9b. cloud-init (Trixie): la clave del Wi-Fi quedó en la partición de arranque y en el rootfs ---
# Tipos de interfaz de netplan que NO son Wi-Fi: un YAML que tenga alguno no se borra.
NETPLAN_OTHER_DEVICES='^[[:space:]]*(ethernets|bonds|bridges|vlans|tunnels|modems|nm-devices|vrfs|dummy-devices|virtual-ethernets):'
# Lo que netplan tiene que ver igual antes y después de borrar un YAML de solo Wi-Fi.
NETPLAN_KEYS=(renderer ethernets bonds bridges vlans tunnels modems nm-devices vrfs dummy-devices virtual-ethernets)
WIFI_LEFT=0 # 1 si quedó alguna copia de la clave del Wi-Fi sin borrar (con aviso)
# Rutas (variables solo para que los tests apunten a una carpeta temporal).
CLOUD_STATE_DIR=/var/lib/cloud
CLOUD_LOGS=(/var/log/cloud-init.log /var/log/cloud-init-output.log)
NM_CONNECTIONS_DIR=/etc/NetworkManager/system-connections
NETPLAN_DIR=/etc/netplan
NETPLAN_OTHER_DIRS=(/run/netplan /lib/netplan) # netplan también lee estas

configure_cloud_init() {
    step "cloud-init"
    if ! command -v cloud-init > /dev/null 2>&1; then
        info "cloud-init no está instalado"
        return
    fi
    local status
    status="$(cloud-init status 2> /dev/null || true)"
    # Solo con el primer arranque ya terminado ("done"), o si ya se deshabilitó.
    if ! grep -Eq '^status: (done|disabled)$' <<< "$status"; then
        warn "cloud-init no terminó (${status:-sin estado}): no se toca; corre install.sh de nuevo después"
        return
    fi
    local before=$CHANGES
    if [[ ! -f /etc/cloud/cloud-init.disabled ]]; then
        install -D -m 0644 -o root -g root /dev/null /etc/cloud/cloud-init.disabled
        changed "cloud-init deshabilitado (/etc/cloud/cloud-init.disabled)"
    fi
    local file
    for file in /boot/firmware/network-config /boot/firmware/user-data; do
        if [[ -f "$file" ]]; then
            rm -f -- "$file"
            changed "Borrado $file (traía la clave del Wi-Fi o el hash de la clave del usuario, en texto plano)"
        fi
    done
    remove_cloud_init_data
    remove_wifi_profiles
    if ((CHANGES == before && WIFI_LEFT == 0)); then
        info "cloud-init ya deshabilitado y sin copias de la clave del Wi-Fi (/boot/firmware, /var/lib/cloud, NetworkManager, netplan)"
    fi
}

# Datos de la instancia (user-data, network-config, obj.pkl) y logs de cloud-init:
# copias de la clave del Wi-Fi y del hash. cloud-init.disabled queda en /etc/cloud.
remove_cloud_init_data() {
    if [[ -d "$CLOUD_STATE_DIR" ]] && [[ -n "$(find "$CLOUD_STATE_DIR" -mindepth 1 -maxdepth 1 -print -quit)" ]]; then
        if find "$CLOUD_STATE_DIR" -mindepth 1 -delete; then
            changed "Borrada la caché de cloud-init ($CLOUD_STATE_DIR: datos de la instancia, con copias de network-config y user-data)"
        else
            warn "No se pudo vaciar $CLOUD_STATE_DIR: revísalo a mano"
        fi
    fi
    local log
    for log in "${CLOUD_LOGS[@]}"; do
        if [[ -f "$log" ]]; then
            rm -f -- "$log"
            changed "Borrado $log (registra la config de red y de usuarios de cloud-init)"
        fi
    done
}

# nm_connection_key <archivo> <clave>: valor de <clave> en la sección [connection].
nm_connection_key() {
    awk -v key="$2" '
        /^[[:space:]]*\[/ { section = $0; gsub(/[[:space:]]/, "", section); next }
        section == "[connection]" && index($0, "=") {
            name = substr($0, 1, index($0, "=") - 1); gsub(/[[:space:]]/, "", name)
            if (name == key) { value = substr($0, index($0, "=") + 1); gsub(/^[[:space:]]+|[[:space:]]+$/, "", value); print value; exit }
        }
    ' "$1"
}

# eth0 con IPv4 y la ruta por defecto por eth0: borrar el Wi-Fi no corta el acceso.
eth0_is_primary() {
    local routes addresses
    routes="$(ip -4 route show default 2> /dev/null || true)"
    addresses="$(ip -4 -o addr show dev eth0 2> /dev/null || true)"
    [[ -n "$addresses" ]] && grep -Eq '(^|[[:space:]])dev eth0([[:space:]]|$)' <<< "$routes"
}

netplan_available() {
    command -v netplan > /dev/null 2>&1
}

# netplan_rest <raíz>: la config de red que NO es Wi-Fi, como la ve netplan.
netplan_rest() {
    local root="$1" key value
    for key in "${NETPLAN_KEYS[@]}"; do
        value="$(netplan get --root-dir "$root" "$key" 2> /dev/null)" || return 1
        printf '%s: %s\n' "$key" "$value"
    done
}

# copy_netplan_tree <destino>: copia de los YAML de netplan para simular un borrado.
copy_netplan_tree() {
    local dest="$1" dir
    for dir in "$NETPLAN_DIR" "${NETPLAN_OTHER_DIRS[@]}"; do
        if [[ -d "$dir" ]]; then
            mkdir -p "$dest$(dirname "$dir")"
            cp -a -- "$dir" "$dest$dir"
        fi
    done
}

# Perfiles Wi-Fi del rootfs con la clave en claro (cloud-init los genera desde
# network-config). Prioridad: NUNCA cortar eth0. No se borra:
# - un perfil de NetworkManager que no sea Wi-Fi (o que nombre a eth0);
# - un YAML de netplan que, además del Wi-Fi, configure eth0 u otra interfaz
#   (se avisa y se explica cómo quitar solo el Wi-Fi);
# - nada, si eth0 no es la interfaz principal (el Wi-Fi podría ser la conexión).
# /run (RAM) no se toca: no queda en la SD.
remove_wifi_profiles() {
    local nm_dir="$NM_CONNECTIONS_DIR" file kind iface
    local -a nm_wifi=() netplan_wifi=() netplan_mixed=()
    if [[ -d "$nm_dir" ]]; then
        for file in "$nm_dir"/*; do
            [[ -f "$file" ]] || continue
            kind="$(nm_connection_key "$file" type)"
            iface="$(nm_connection_key "$file" interface-name)"
            if [[ "$kind" == wifi || "$kind" == 802-11-wireless ]] && [[ "$iface" != eth0 ]]; then
                # El perfil del AP IoT es el único Wi-Fi que se conserva: sus módulos
                # sellados no pueden reconfigurarse. Cualquier otro perfil se borra.
                if [[ $IOT_ENABLED -eq 1 && "$(nm_connection_key "$file" id)" == "$IOT_PROFILE" ]]; then
                    continue
                fi
                nm_wifi+=("$file")
            fi
        done
    fi
    for file in "$NETPLAN_DIR"/*.yaml "$NETPLAN_DIR"/*.yml; do
        [[ -f "$file" ]] || continue
        grep -Eq '^[[:space:]]*wifis:' "$file" || continue
        if grep -Eq "$NETPLAN_OTHER_DEVICES" "$file" || grep -q 'eth0' "$file"; then
            netplan_mixed+=("$file")
        else
            netplan_wifi+=("$file")
        fi
    done
    for file in "${netplan_mixed[@]}"; do
        WIFI_LEFT=1
        warn "No se toca $file: además del Wi-Fi configura eth0 u otra interfaz. Para quitar solo el Wi-Fi: README, A2 («Copias de la clave del Wi-Fi»)"
    done
    if ((${#nm_wifi[@]} + ${#netplan_wifi[@]} == 0)); then
        return
    fi
    if ! eth0_is_primary; then
        WIFI_LEFT=1
        warn "eth0 no tiene IPv4 o la ruta por defecto no sale por eth0: no se borran los perfiles Wi-Fi (podrían ser tu conexión)"
        return
    fi
    for file in "${nm_wifi[@]}"; do
        rm -f -- "$file"
        changed "Borrado el perfil Wi-Fi de NetworkManager $file (traía la clave del Wi-Fi en texto plano)"
    done
    remove_netplan_wifi "${netplan_wifi[@]}"
}

# remove_netplan_wifi <yaml>...: borra cada YAML de solo Wi-Fi si netplan confirma
# que sin él la config que no es Wi-Fi (eth0, el renderer global) queda igual.
remove_netplan_wifi() {
    (($# > 0)) || return 0
    local file
    if ! netplan_available; then
        # Sin netplan nadie lee /etc/netplan; igual, nada con renderer (podría ser global).
        for file in "$@"; do
            if grep -Eq '^[[:space:]]*renderer:' "$file"; then
                WIFI_LEFT=1
                warn "No se toca $file: fija un renderer y sin netplan no se puede verificar que no afecta a eth0"
            else
                rm -f -- "$file"
                changed "Borrado $file (solo Wi-Fi, con la clave del Wi-Fi en texto plano)"
            fi
        done
        return
    fi
    temp_dir
    local root="$TEMP_DIR/netplan-root" before after
    copy_netplan_tree "$root"
    if ! before="$(netplan_rest "$root")"; then
        WIFI_LEFT=1
        warn "netplan no pudo leer la config de red: no se tocan $*"
        return
    fi
    for file in "$@"; do
        rm -f -- "$root$file"
        if after="$(netplan_rest "$root")" && [[ "$after" == "$before" ]]; then
            rm -f -- "$file"
            changed "Borrado $file (solo Wi-Fi, con la clave en texto plano; netplan verificó que eth0 y el resto no cambian)"
        else
            cp -a -- "$file" "$root$file"
            WIFI_LEFT=1
            warn "No se toca $file: sin él cambiaría la config de red que no es Wi-Fi (p. ej. el renderer global). Para quitar solo el Wi-Fi: README, A2 («Copias de la clave del Wi-Fi»)"
        fi
    done
}

# --- 9c. sudo: la autorización no se comparte entre sesiones --------------------------------------
configure_sudo_tty() {
    step "sudo por sesión (timestamp_type=tty)"
    local target=/etc/sudoers.d/020_vigilia-tty generated
    temp_dir
    generated="$TEMP_DIR/020_vigilia-tty"
    {
        printf '# %s (lo genera install.sh del relay)\n' "$target"
        printf '# Raspberry Pi OS trae 010_global-tty (timestamp_type=global): un sudo en una\n'
        printf '# sesión autoriza a todas. Así cada sesión (cada ssh) pide su clave.\n'
        printf 'Defaults timestamp_type=tty\n'
    } > "$generated"
    if [[ -f "$target" ]] && cmp -s "$generated" "$target"; then
        chmod 0440 "$target"
        chown root:root "$target"
        info "sudo ya pide clave por sesión ($target)"
        return
    fi
    if ! visudo -cf "$generated" > /dev/null 2>&1; then
        error "visudo -cf rechaza $generated: no se instala"
    fi
    install -m 0440 -o root -g root "$generated" "$target"
    if ! visudo -c > /dev/null 2>&1; then
        rm -f -- "$target"
        error "visudo -c falla con $target instalado: se quitó"
    fi
    changed "sudo: timestamp_type=tty en $target (cada sesión pide su clave)"
}

# --- 10. sudo con clave (último paso) ---------------------------------------------------------
remove_nopasswd_sudo() {
    step "sudo con clave"
    if [[ ! -f "$NOPASSWD_SUDOERS" ]]; then
        info "sudo ya pide clave ($NOPASSWD_SUDOERS no existe)"
        SUDO_SUMMARY="sudo pide la clave de $ADMIN_USER (ya estaba así)."
        return
    fi
    # Sin clave usable el admin perdería sudo: no se toca.
    local status
    status="$(passwd -S "$ADMIN_USER" 2> /dev/null | awk '{ print $2 }')"
    if [[ "$status" != "P" ]]; then
        warn "$ADMIN_USER no tiene una clave usable ($status): define una con 'sudo passwd $ADMIN_USER' y corre install.sh de nuevo"
        SUDO_SUMMARY="sudo SIGUE sin pedir clave: $ADMIN_USER no tiene clave (sudo passwd $ADMIN_USER y repite install.sh)."
        return
    fi
    if ! visudo -c > /dev/null 2>&1; then
        error "visudo -c falla ANTES de tocar sudoers: revisa /etc/sudoers.d a mano"
    fi
    temp_dir
    cp -p "$NOPASSWD_SUDOERS" "$TEMP_DIR/010_pi-nopasswd"
    rm -f -- "$NOPASSWD_SUDOERS"
    local restore_reason="" rules
    if ! visudo -c > /dev/null 2>&1; then
        restore_reason="visudo -c falla tras borrarlo"
    else
        # El admin debe conservar sudo por grupo (en Raspberry Pi OS, %sudo
        # ALL=(ALL:ALL) ALL). Se captura primero y se busca después (pipefail).
        rules="$(sudo -l -U "$ADMIN_USER" 2> /dev/null || true)"
        if ! grep -Eq '^[[:space:]]*\(ALL( ?: ?ALL)?\)[[:space:]]+ALL[[:space:]]*$' <<< "$rules"; then
            restore_reason="$ADMIN_USER se quedaría sin sudo (sudo -l no muestra una regla (ALL) ALL: ¿está en el grupo sudo?)"
        fi
    fi
    if [[ -n "$restore_reason" ]]; then
        install -m 0440 -o root -g root "$TEMP_DIR/010_pi-nopasswd" "$NOPASSWD_SUDOERS"
        error "$restore_reason: se restauró $NOPASSWD_SUDOERS (sudo sigue sin clave)"
    fi
    changed "Borrado $NOPASSWD_SUDOERS: sudo ahora pide la clave de $ADMIN_USER"
    SUDO_SUMMARY="sudo AHORA PIDE la clave de $ADMIN_USER (se borró $NOPASSWD_SUDOERS): si alguien entra con tu sesión, no es root sin la clave. Verifica: sudo -k; sudo true"
}

# --- 11. pasos siguientes ---------------------------------------------------------------------
print_next_steps() {
    step "Listo"
    if [[ $CHANGES -eq 0 ]]; then
        info "Sin cambios: todo ya estaba instalado y configurado"
    else
        info "$CHANGES cambio(s) aplicado(s)"
    fi
    if [[ -n "$SUDO_SUMMARY" ]]; then
        warn "$SUDO_SUMMARY"
    fi
    if [[ $NEEDS_REBOOT -eq 1 || -f /var/run/reboot-required ]]; then
        warn "Hace falta reiniciar para aplicar todo: sudo reboot"
    fi
    local tailscale_state
    tailscale_state="$(tailscale status --json --peers=false 2> /dev/null | grep -Eo '"BackendState"[^,]*' | head -n 1 || true)"
    cat << EOF

Pasos siguientes (ver $OPT_DIR/README.md):

  1. Unir la Pi al tailnet (interactivo; abre el link en el navegador):
       sudo tailscale up --ssh --hostname=vigilia-relay --advertise-tags=tag:vigilia-relay --accept-dns=false
     Sin navegador: una auth key de un solo uso, etiquetada tag:vigilia-relay, en un archivo 600:
       sudo install -m 600 /dev/null /root/tailscale-authkey && sudo nano /root/tailscale-authkey
       sudo tailscale up --ssh --hostname=vigilia-relay --advertise-tags=tag:vigilia-relay --accept-dns=false --auth-key=file:/root/tailscale-authkey
     Y después:  sudo tailscale set --auto-update
     (estado actual: ${tailscale_state:-desconocido})

  2. Lectores: la IP 100.x de tu PC en $ETC_DIR/relay.env (READER_ALLOWED_IPS).

  3. NVR (en la conserjería, por Tailscale SSH):
       sudo vigilia-relay set-nvr
       sudo vigilia-relay probe --channels 1-16
       sudo nano $ETC_DIR/cameras.conf      # ej.: porton nvr:3
       sudo vigilia-relay apply

  4. Clave del lector y URLs para ver desde casa:
       sudo vigilia-relay rotate-password
       sudo vigilia-relay urls
       sudo vigilia-relay status
EOF
    if [[ $IOT_ENABLED -eq 1 ]]; then
        cat << EOF

  5. Puente IoT ($IOT_SSID -> $IOT_UPSTREAM). Comprobar en la Pi:
       sudo nft list table inet $IOT_NFT_TABLE          # firewall de la WLAN cargado
       systemctl is-active $IOT_NGINX_UNIT $IOT_FIREWALL_UNIT
       curl -s -o /dev/null -w '%{http_code}\n' http://${IOT_AP_IP}:${IOT_LISTEN_PORT}/    # 404 (solo hay 2 rutas)
     Para apuntar a otro backend: edita IOT_UPSTREAM en $IOT_CONF y vuelve a correr install.sh.
     NO cambies SSID, clave ni dirección: los módulos sellados quedarían sin red (README, "Puente IoT").
EOF
        iot_print_isolation_warning
        if [[ $IOT_AP_PENDING -eq 1 ]]; then
            warn "Hay ajustes del AP guardados que aplican al reiniciar el AP o la Pi (no se reinició para no cortar a los módulos ESP32)."
        fi
    fi
}

main() {
    check_platform
    iot_load_config
    check_ssh_interface
    install_packages
    configure_ufw
    install_tailscale
    configure_system
    create_users
    install_kit
    install_mediamtx
    configure_etc
    install_units
    configure_iot_bridge
    configure_sshd
    configure_cloud_init
    configure_sudo_tty
    remove_nopasswd_sudo
    print_next_steps
}

# Solo al ejecutarlo (los tests del kit lo cargan con `source` para probar funciones).
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
    main "$@"
fi
