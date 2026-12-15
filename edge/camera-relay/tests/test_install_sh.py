"""install.sh: limpieza de las copias de la clave del Wi-Fi y de cloud-init, y puente IoT.

Carga install.sh con `source` (no corre main) en bash, con las rutas apuntando a
una carpeta temporal y las dependencias del sistema reemplazadas por funciones:
eth0_is_primary (ip route), netplan, systemctl, nmcli, ufw, nft. La prueba con el
netplan real y systemd es la del contenedor (README, "Desarrollo"). Todas las
claves son FALSAS.
"""

from __future__ import annotations

import os
import re
import shlex
import shutil
import stat
import subprocess
from dataclasses import dataclass
from pathlib import Path

import pytest

KIT = Path(__file__).resolve().parents[1]
INSTALL = KIT / "install.sh"
BASH = shutil.which("bash")

pytestmark = pytest.mark.skipif(os.name != "posix" or BASH is None, reason="install.sh: solo POSIX con bash")

WIFI_PSK = "wifi-FALSA-de-prueba"

# Un netplan de mentira para la verificación: `get --root-dir R clave` devuelve las
# líneas de esa clave a nivel `network:` (2 espacios) de los YAML bajo R.
FAKE_NETPLAN = r"""
netplan() {
    [[ "$1" == get && "$2" == --root-dir ]] || return 2
    if [[ -n "${NETPLAN_BROKEN:-}" ]]; then return 1; fi
    find "$3" -name '*.yaml' -exec grep -h -E "^  $4:" {} + 2> /dev/null | sort
    return 0
}
"""


def keyfile(path: Path, kind: str, *, iface: str | None = None, extra: str = "") -> Path:
    lines = ["[connection]", f"id={path.stem}", f"type={kind}"]
    if iface:
        lines.append(f"interface-name={iface}")
    path.write_text("\n".join(lines) + "\n" + extra, encoding="utf-8")
    return path


WIFI_ONLY = f"""network:
  version: 2
  wifis:
    NM-1234:
      renderer: NetworkManager
      access-points:
        "MiCasa":
          auth:
            password: "{WIFI_PSK}"
"""
WIFI_ONLY_PLAIN = f"""network:
  version: 2
  wifis:
    wlan0:
      access-points:
        "MiCasa":
          password: "{WIFI_PSK}"
"""
WIFI_WITH_GLOBAL_RENDERER = f"""network:
  version: 2
  renderer: NetworkManager
  wifis:
    wlan0:
      access-points:
        "MiCasa":
          password: "{WIFI_PSK}"
"""
MIXED = f"""network:
  version: 2
  ethernets:
    eth0:
      dhcp4: true
  wifis:
    wlan0:
      access-points:
        "MiCasa":
          password: "{WIFI_PSK}"
"""
ETH0_ONLY = """network:
  version: 2
  ethernets:
    eth0:
      dhcp4: true
"""


class Tree:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.nm = root / "etc" / "NetworkManager" / "system-connections"
        self.netplan = root / "etc" / "netplan"
        self.cloud = root / "var" / "lib" / "cloud"
        self.logs = [root / "var" / "log" / "cloud-init.log", root / "var" / "log" / "cloud-init-output.log"]
        for directory in (self.nm, self.netplan, self.cloud, self.logs[0].parent):
            directory.mkdir(parents=True, exist_ok=True)

    def run(self, script: str, *, eth0_primary: bool = True, netplan: bool = False, env: dict[str, str] | None = None) -> tuple[int, int, str]:
        q = shlex.quote
        prelude = "\n".join(
            [
                f"source {q(str(INSTALL))}",
                f"NM_CONNECTIONS_DIR={q(str(self.nm))}",
                f"NETPLAN_DIR={q(str(self.netplan))}",
                "NETPLAN_OTHER_DIRS=()",  # el /run/netplan o /lib/netplan del runner no cuentan
                f"CLOUD_STATE_DIR={q(str(self.cloud))}",
                f"CLOUD_LOGS=({' '.join(q(str(log)) for log in self.logs)})",
                "eth0_is_primary() { return %d; }" % (0 if eth0_primary else 1),
                "netplan_available() { return %d; }" % (0 if netplan else 1),
                FAKE_NETPLAN,
            ]
        )
        epilogue = '\necho "RESULT $CHANGES $WIFI_LEFT"\n'
        completed = subprocess.run(
            [BASH or "bash", "-c", prelude + "\n" + script + epilogue],
            capture_output=True,
            text=True,
            timeout=60,
            env={**os.environ, **(env or {})},
            check=False,
        )
        assert completed.returncode == 0, completed.stderr + completed.stdout
        result = [line for line in completed.stdout.splitlines() if line.startswith("RESULT ")][-1].split()
        return int(result[1]), int(result[2]), completed.stdout + completed.stderr


@pytest.fixture
def tree(tmp_path: Path) -> Tree:
    return Tree(tmp_path)


def test_nm_connection_key_reads_only_the_connection_section(tree: Tree) -> None:
    wifi = keyfile(tree.nm / "MiCasa.nmconnection", "wifi", iface="wlan0", extra=f"[wifi-security]\nkey-mgmt=wpa-psk\npsk={WIFI_PSK}\n")
    spaced = tree.nm / "spaced.nmconnection"
    spaced.write_text("[vpn]\ntype=wifi\n\n[ connection ]\n  type = 802-11-wireless \n", encoding="utf-8")
    vpn = tree.nm / "vpn.nmconnection"
    vpn.write_text("[connection]\ntype=vpn\n[vpn]\ntype=wifi\n", encoding="utf-8")
    script = "\n".join(f"echo \"[$(nm_connection_key {shlex.quote(str(p))} type)]\"" for p in (wifi, spaced, vpn))
    _, _, output = tree.run(script + f"\necho \"[$(nm_connection_key {shlex.quote(str(wifi))} interface-name)]\"")
    assert output.splitlines()[:4] == ["[wifi]", "[802-11-wireless]", "[vpn]", "[wlan0]"]


def test_wifi_copies_are_removed_and_eth0_survives(tree: Tree) -> None:
    wifi = keyfile(tree.nm / "MiCasa.nmconnection", "wifi", iface="wlan0", extra=f"[wifi-security]\npsk={WIFI_PSK}\n")
    legacy = keyfile(tree.nm / "preconfigured.nmconnection", "802-11-wireless", extra=f"[wifi-security]\npsk={WIFI_PSK}\n")
    wired = keyfile(tree.nm / "Wired connection 1.nmconnection", "ethernet", iface="eth0")
    odd = keyfile(tree.nm / "odd.nmconnection", "wifi", iface="eth0")  # nombra a eth0: no se toca
    vpn = tree.nm / "vpn.nmconnection"
    vpn.write_text("[connection]\ntype=vpn\n[vpn]\ntype=wifi\n", encoding="utf-8")
    wifi_only = tree.netplan / "90-NM-1234.yaml"
    wifi_only.write_text(WIFI_ONLY_PLAIN, encoding="utf-8")
    mixed = tree.netplan / "50-cloud-init.yaml"
    mixed.write_text(MIXED, encoding="utf-8")
    eth0 = tree.netplan / "01-eth0.yaml"
    eth0.write_text(ETH0_ONLY, encoding="utf-8")
    changes, left, output = tree.run("remove_wifi_profiles")
    assert not wifi.exists() and not legacy.exists() and not wifi_only.exists()
    assert wired.exists() and odd.exists() and vpn.exists() and mixed.exists() and eth0.exists()
    assert eth0.read_text(encoding="utf-8") == ETH0_ONLY and mixed.read_text(encoding="utf-8") == MIXED
    assert (changes, left) == (3, 1)
    assert f"No se toca {mixed}: además del Wi-Fi configura eth0" in output
    assert "Copias de la clave del Wi-Fi" in output
    assert WIFI_PSK not in output
    # Idempotente: la segunda corrida no borra nada más y sigue avisando del mixto.
    changes, left, output = tree.run("remove_wifi_profiles")
    assert (changes, left) == (0, 1) and f"No se toca {mixed}" in output


def test_nothing_is_removed_when_eth0_is_not_the_primary_interface(tree: Tree) -> None:
    wifi = keyfile(tree.nm / "MiCasa.nmconnection", "wifi", iface="wlan0")
    wifi_only = tree.netplan / "90-NM-1234.yaml"
    wifi_only.write_text(WIFI_ONLY, encoding="utf-8")
    changes, left, output = tree.run("remove_wifi_profiles", eth0_primary=False)
    assert wifi.exists() and wifi_only.exists()
    assert (changes, left) == (0, 1)
    assert "no se borran los perfiles Wi-Fi" in output


def test_without_netplan_a_wifi_yaml_with_a_renderer_is_kept(tree: Tree) -> None:
    global_renderer = tree.netplan / "10-global.yaml"
    global_renderer.write_text(WIFI_WITH_GLOBAL_RENDERER, encoding="utf-8")
    changes, left, output = tree.run("remove_wifi_profiles", netplan=False)
    assert global_renderer.exists() and (changes, left) == (0, 1)
    assert "fija un renderer" in output


def test_netplan_verifies_that_the_rest_of_the_config_does_not_change(tree: Tree) -> None:
    # 90-NM: su renderer es del dispositivo Wi-Fi -> se borra. 10-global: es el
    # renderer global del que depende 01-eth0 -> sin él cambiaría eth0 -> se queda.
    (tree.netplan / "01-eth0.yaml").write_text(ETH0_ONLY, encoding="utf-8")
    wifi_only = tree.netplan / "90-NM-1234.yaml"
    wifi_only.write_text(WIFI_ONLY, encoding="utf-8")
    global_renderer = tree.netplan / "10-global.yaml"
    global_renderer.write_text(WIFI_WITH_GLOBAL_RENDERER, encoding="utf-8")
    changes, left, output = tree.run("remove_wifi_profiles", netplan=True)
    assert not wifi_only.exists() and global_renderer.exists()
    assert (changes, left) == (1, 1)
    assert "netplan verificó que eth0 y el resto no cambian" in output
    assert f"No se toca {global_renderer}: sin él cambiaría la config de red" in output


def test_netplan_unreadable_config_removes_nothing(tree: Tree) -> None:
    wifi_only = tree.netplan / "90-NM-1234.yaml"
    wifi_only.write_text(WIFI_ONLY, encoding="utf-8")
    changes, left, output = tree.run("remove_wifi_profiles", netplan=True, env={"NETPLAN_BROKEN": "1"})
    assert wifi_only.exists() and (changes, left) == (0, 1)
    assert "netplan no pudo leer la config de red" in output


def test_cloud_init_data_and_logs_are_removed(tree: Tree) -> None:
    instance = tree.cloud / "instances" / "rpi-imager-1"
    instance.mkdir(parents=True)
    (instance / "user-data.txt").write_text("#cloud-config\npasswd: $6$FALSO\n", encoding="utf-8")
    (instance / "network-config.json").write_text(f'{{"password": "{WIFI_PSK}"}}', encoding="utf-8")
    (tree.cloud / "instance").symlink_to(instance)
    for log in tree.logs:
        log.write_text("log FALSO\n", encoding="utf-8")
    changes, _, _ = tree.run("remove_cloud_init_data")
    assert tree.cloud.is_dir() and list(tree.cloud.iterdir()) == []
    assert not any(log.exists() for log in tree.logs)
    assert changes == 3
    changes, _, output = tree.run("remove_cloud_init_data")
    assert changes == 0 and "Borrad" not in output


# =============================================================================
# Puente IoT (opcional): AP de los módulos ESP32 + nginx + nftables
# =============================================================================
# Los comandos del sistema (systemctl, nmcli, ufw, nft, nginx -t, apt) son funciones
# de bash que dejan un registro en CALLS y guardan su estado en archivos (STATE): así
# se prueban el orden, la idempotencia y los rollbacks sin tocar el sistema.
# Todas las claves son FALSAS.

PSK = "psk-FALSA-de-prueba-0123456789abcdef"
OTHER_PSK = "otra-psk-FALSA-0123456789abcdefgh"
UPSTREAM = "http://100.64.0.10:3000"
NGINX_UNIT = "vigilia-iot-nginx.service"
FIREWALL_UNIT = "vigilia-iot-firewall.service"
LEGACY_UNIT = "vigilia-iot-bridge.service"

IOT_STUBS = r"""
install() {
    local a=() skip=0 x
    for x in "$@"; do
        if ((skip)); then skip=0; continue; fi
        if [[ "$x" == -o || "$x" == -g ]]; then skip=1; continue; fi
        a+=("$x")
    done
    command install "${a[@]}"
}
chown() { :; }
sleep() { :; }
ufw() {
    echo "ufw $*" >> "$CALLS"
    if [[ "$1" == status ]]; then echo "Status: active"; fi
    return 0
}
apt-get() {
    echo "apt-get $*" >> "$CALLS"
    if [[ -e "$POLICY_RC_D" ]]; then echo "policy-rc.d presente" >> "$CALLS"; fi
    return 0
}
getent() { [[ -e "$STATE/users/$2" ]]; }
useradd() { echo "useradd $*" >> "$CALLS"; touch "$STATE/users/${*: -1}"; }
systemctl() {
    echo "systemctl $*" >> "$CALLS"
    local now=0 args=() a
    for a in "$@"; do
        case "$a" in
            --now) now=1 ;;
            --*) ;;
            *) args+=("$a") ;;
        esac
    done
    local cmd="${args[0]:-}" unit="${args[1]:-}"
    case "$cmd" in
        is-active) [[ -e "$STATE/active/$unit" ]] ;;
        is-enabled)
            if [[ -e "$STATE/masked/$unit" ]]; then echo masked; return 1; fi
            if [[ -e "$STATE/enabled/$unit" ]]; then echo enabled; return 0; fi
            echo disabled; return 1 ;;
        start | restart)
            if [[ "${FAIL_START:-}" == *"$unit"* ]]; then return 1; fi
            touch "$STATE/active/$unit"
            if [[ "$unit" == vigilia-iot-nginx.service && -z "${NGINX_NO_LISTEN:-}" ]]; then touch "$STATE/listening"; fi ;;
        stop)
            rm -f "$STATE/active/$unit"
            if [[ "$unit" == vigilia-iot-nginx.service ]]; then rm -f "$STATE/listening"; fi ;;
        reload) [[ -e "$STATE/active/$unit" ]] ;;
        enable) touch "$STATE/enabled/$unit"; if ((now)); then touch "$STATE/active/$unit"; fi ;;
        disable) rm -f "$STATE/enabled/$unit"; if ((now)); then rm -f "$STATE/active/$unit"; fi ;;
        mask) touch "$STATE/masked/$unit" ;;
        list-unit-files) if [[ -e "$STATE/exists/$unit" ]]; then echo "$unit enabled"; fi ;;
        cat) cat "$STATE/exists/$unit" ;;
        *) ;;
    esac
}
nm_reload() { echo "nm_reload" >> "$CALLS"; }
nm_activate() {
    echo "nm_activate $1" >> "$CALLS"
    if [[ -n "${FAIL_NM_ACTIVATE:-}" ]]; then return 1; fi
    touch "$STATE/ap_active"
}
nm_profile_active() {
    if [[ -n "${NM_ACTIVE_UNKNOWN:-}" ]]; then return 2; fi
    [[ -e "$STATE/ap_active" ]]
}
iot_ap_isolation_effective() { echo "${ISOLATION_STATE:-active}"; }
iot_nginx_check() {
    echo "nginx-check $1" >> "$CALLS"
    if [[ -n "${NGINX_T_FAIL:-}" ]]; then echo "[emerg] falso" >&2; return 1; fi
    [[ -s "$1" ]]
}
iot_nft_check() {
    echo "nft-check $1" >> "$CALLS"
    [[ -z "${NFT_FAIL:-}" ]]
}
iot_firewall_loaded() { [[ -e "$STATE/active/vigilia-iot-firewall.service" ]]; }
iot_listening() { [[ -e "$STATE/listening" ]]; }
iot_lan_cidrs() { echo "${LAN_CIDR:-192.168.1.20/24}"; }
iot_new_uuid() { echo "11111111-2222-3333-4444-555555555555"; }
eth0_is_primary() { return 0; }
netplan_available() { return 1; }
"""

LOAD_AND_CONFIGURE = "iot_load_config\nconfigure_iot_bridge"


@dataclass
class Outcome:
    rc: int
    out: str
    calls: list[str]
    changes: int
    enabled: int
    pending: int

    def index(self, call: str) -> int:
        return self.calls.index(call)


class Iot:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.etc = root / "etc" / "vigilia-relay"
        self.iot_etc = root / "etc" / "vigilia-iot-bridge"
        self.run_dir = root / "run" / "vigilia-iot-nginx"
        self.systemd = root / "etc" / "systemd" / "system"
        self.nm = root / "nm"
        self.boot = root / "boot"
        self.state = root / "state"
        self.scratch = root / "scratch"
        self.calls_file = root / "calls.log"
        self.policy_rc_d = root / "policy-rc.d"
        self.conf = self.etc / "iot-bridge.conf"
        self.psk_file = self.etc / "iot-psk"
        for directory in (self.etc, self.systemd, self.nm, self.boot, self.scratch):
            directory.mkdir(parents=True, exist_ok=True)
        for sub in ("active", "enabled", "masked", "exists", "users"):
            (self.state / sub).mkdir(parents=True, exist_ok=True)

    # --- archivos de entrada ---
    def write_psk(self, value: str = PSK, mode: int = 0o600) -> Path:
        self.psk_file.write_text(value + "\n", encoding="utf-8")
        self.psk_file.chmod(mode)
        return self.psk_file

    def write_conf(self, upstream: str | None = UPSTREAM, **extra: str) -> Path:
        lines = ["# prueba", f"IOT_PSK_FILE={self.psk_file}"]
        if upstream is not None:
            lines.append(f"IOT_UPSTREAM={upstream}")
        lines += [f"{key}={value}" for key, value in extra.items()]
        self.conf.write_text("\n".join(lines) + "\n", encoding="utf-8")
        self.conf.chmod(0o600)
        return self.conf

    def enable(self, **extra: str) -> None:
        self.write_psk()
        self.write_conf(**extra)

    @property
    def profile(self) -> Path:
        return self.nm / "vigilia-iot.nmconnection"

    def write_manual_profile(
        self,
        *,
        ssid: str = "Vigilia-IoT",
        psk: str = PSK,
        address: str = "10.42.0.1/24",
        channel: str | None = None,
        ap_isolation: bool = True,
        name: str = "vigilia-iot.nmconnection",
    ) -> Path:
        """Como lo deja `nmcli connection add` a mano: sin proto/pairwise/group ni prioridad."""
        text = (
            "[connection]\nid=vigilia-iot\nuuid=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\ntype=wifi\ninterface-name=wlan0\n\n"
            f"[wifi]\nmode=ap\nssid={ssid}\n"
            + (f"band=bg\nchannel={channel}\n" if channel else "")
            + ("ap-isolation=1\n" if ap_isolation else "")
            + f"\n[wifi-security]\nkey-mgmt=wpa-psk\npsk={psk}\n\n"
            f"[ipv4]\naddress1={address}\nmethod=shared\n\n[ipv6]\naddr-gen-mode=default\nmethod=ignore\n\n[proxy]\n"
        )
        path = self.nm / name
        path.write_text(text, encoding="utf-8")
        path.chmod(0o600)
        return path

    # --- estado simulado del sistema ---
    def unit_file(self, unit: str, body: str = "[Service]\nExecStart=/bin/true\n") -> None:
        (self.state / "exists" / unit).write_text(body, encoding="utf-8")

    def set_state(self, kind: str, unit: str, on: bool = True) -> None:
        marker = self.state / kind / unit
        if on:
            marker.touch()
        else:
            marker.unlink(missing_ok=True)

    def add_legacy(self, *, active: bool = True, enabled: bool = True, port: int = 8080) -> None:
        self.unit_file(LEGACY_UNIT, f"[Service]\nExecStart=/usr/bin/socat TCP-LISTEN:{port},bind=10.42.0.1,fork,reuseaddr TCP:100.64.0.10:3000\n")
        self.set_state("active", LEGACY_UNIT, active)
        self.set_state("enabled", LEGACY_UNIT, enabled)

    def active(self, unit: str) -> bool:
        return (self.state / "active" / unit).exists()

    def enabled(self, unit: str) -> bool:
        return (self.state / "enabled" / unit).exists()

    # --- ejecución ---
    def prelude(self) -> str:
        q = shlex.quote
        return "\n".join(
            [
                f"source {q(str(INSTALL))}",
                f"STATE={q(str(self.state))}",
                f"CALLS={q(str(self.calls_file))}",
                f"ETC_DIR={q(str(self.etc))}",
                f"IOT_CONF={q(str(self.conf))}",
                f"IOT_ETC_DIR={q(str(self.iot_etc))}",
                f"IOT_RUN_DIR={q(str(self.run_dir))}",
                f"SYSTEMD_DIR={q(str(self.systemd))}",
                f"NM_CONNECTIONS_DIR={q(str(self.nm))}",
                f"BOOT_CONFIG_FILES=({q(str(self.boot / 'config.txt'))})",
                f"POLICY_RC_D={q(str(self.policy_rc_d))}",
                f"NETPLAN_DIR={q(str(self.root / 'netplan'))}",
                "NETPLAN_OTHER_DIRS=()",
                f"TEMP_DIR={q(str(self.scratch))}",
                "ROOT_UID=\"$(id -u)\"",
                "IOT_WAIT_SECONDS=2",
                IOT_STUBS,
            ]
        )

    def run(self, script: str, env: dict[str, str] | None = None) -> Outcome:
        self.calls_file.write_text("", encoding="utf-8")
        epilogue = '\necho "RESULT $CHANGES $IOT_ENABLED $IOT_AP_PENDING"\n'
        completed = subprocess.run(
            [BASH or "bash", "-c", self.prelude() + "\n" + script + epilogue],
            capture_output=True,
            text=True,
            timeout=60,
            env={**os.environ, **(env or {})},
            check=False,
        )
        out = completed.stdout + completed.stderr
        changes = enabled = pending = -1
        for line in out.splitlines():
            if line.startswith("RESULT "):
                _, changes_s, enabled_s, pending_s = line.split()
                changes, enabled, pending = int(changes_s), int(enabled_s), int(pending_s)
        calls = self.calls_file.read_text(encoding="utf-8").splitlines()
        return Outcome(completed.returncode, out, calls, changes, enabled, pending)

    def ok(self, script: str, env: dict[str, str] | None = None) -> Outcome:
        outcome = self.run(script, env)
        assert outcome.rc == 0, outcome.out
        return outcome

    def fails(self, script: str, expected: str, env: dict[str, str] | None = None) -> Outcome:
        outcome = self.run(script, env)
        assert outcome.rc != 0, outcome.out
        assert expected in outcome.out, outcome.out
        return outcome


@pytest.fixture
def iot(tmp_path: Path) -> Iot:
    return Iot(tmp_path)


def no_secret(outcome: Outcome, *secrets: str) -> None:
    for secret in secrets or (PSK,):
        assert secret not in outcome.out
        assert all(secret not in call for call in outcome.calls)


# --- paso inactivo = comportamiento de siempre -------------------------------------------------------


def test_iot_inactive_without_conf_changes_nothing(iot: Iot) -> None:
    outcome = iot.ok("iot_load_config\nconfigure_iot_bridge\nconfigure_ufw")
    assert outcome.enabled == 0 and outcome.changes == 0
    # Solo mira si el puente manual corre (is-active); no cambia nada ni abre nada en wlan0.
    assert not any("wlan0" in call or ("vigilia-iot" in call and "is-active" not in call) for call in outcome.calls)
    assert "ufw default deny routed" in outcome.calls
    assert not iot.iot_etc.exists() and not iot.run_dir.exists()


def test_iot_inactive_packages_are_the_original_list(iot: Iot) -> None:
    outcome = iot.ok("IOT_ENABLED=0\npackage_installed() { return 1; }\ninstall_packages")
    install = next(call for call in outcome.calls if call.startswith("apt-get install"))
    assert install == "apt-get install -y --no-install-recommends ffmpeg ufw unattended-upgrades gpg ca-certificates curl iputils-ping iperf3 python3"
    assert "policy-rc.d presente" not in outcome.calls


def test_iot_inactive_radios_are_switched_off_exactly_as_before(iot: Iot) -> None:
    config = iot.boot / "config.txt"
    config.write_text("# base\n", encoding="utf-8")
    iot.ok("IOT_ENABLED=0\nconfigure_radio_overlays")
    assert config.read_text(encoding="utf-8") == (
        "# base\n\n# vigilia-relay: radios apagadas (ver README)\n[all]\ndtoverlay=disable-bt\ndtoverlay=disable-wifi\n"
    )
    assert not (iot.boot / "config.txt.vigilia-relay.bak").exists()


def test_iot_inactive_still_deletes_every_wifi_profile_when_explicitly_disabled(iot: Iot) -> None:
    ap = iot.write_manual_profile()
    client = keyfile(iot.nm / "MiCasa.nmconnection", "wifi", iface="wlan0", extra=f"[wifi-security]\npsk={WIFI_PSK}\n")
    outcome = iot.ok("IOT_ENABLED=0\nremove_wifi_profiles", env={"VIGILIA_RELAY_IOT_DISABLE": "1"})
    assert not ap.exists() and not client.exists()
    assert outcome.changes == 2


def test_iot_orphan_ap_profile_aborts_instead_of_wiping_the_gate(iot: Iot) -> None:
    ap = iot.write_manual_profile()
    outcome = iot.fails("iot_load_config", "Falta " + str(iot.conf))
    assert "VIGILIA_RELAY_IOT_DISABLE=1" in outcome.out and "dejarían de abrir" in outcome.out
    assert ap.exists()
    # Con el override explícito sigue como antes.
    assert iot.ok("iot_load_config", env={"VIGILIA_RELAY_IOT_DISABLE": "1"}).enabled == 0


def test_iot_orphan_running_bridge_also_aborts(iot: Iot) -> None:
    iot.add_legacy()
    iot.fails("iot_load_config", LEGACY_UNIT)
    iot.add_legacy(active=False)
    iot.set_state("active", NGINX_UNIT)
    iot.fails("iot_load_config", NGINX_UNIT)


# --- activación y validaciones --------------------------------------------------------------------


def test_iot_activation_uses_the_defaults(iot: Iot) -> None:
    iot.enable()
    outcome = iot.ok(
        'iot_load_config\necho "VARS $IOT_SSID $IOT_ADDRESS $IOT_LISTEN_PORT $IOT_IFACE $IOT_UPSTREAM $IOT_UP_AUTHORITY $IOT_AP_IP"'
    )
    assert outcome.enabled == 1
    assert "VARS Vigilia-IoT 10.42.0.1/24 8080 wlan0 http://100.64.0.10:3000 100.64.0.10:3000 10.42.0.1" in outcome.out
    no_secret(outcome)
    assert outcome.calls == []  # leer y validar no toca nada


def test_iot_upstream_is_normalised(iot: Iot) -> None:
    iot.enable(upstream="https://api.example.cl/")
    outcome = iot.ok('iot_load_config\necho "UP $IOT_UPSTREAM $IOT_UP_AUTHORITY $IOT_UP_SCHEME"')
    assert "UP https://api.example.cl:443 api.example.cl https" in outcome.out


@pytest.mark.parametrize(
    ("psk", "mode", "expected"),
    [
        ("a" * 23, 0o600, "menos de 24 caracteres"),
        ("a" * 7, 0o600, "no sirve"),
        ("con espacios " + "x" * 20, 0o600, "no sirve"),
        ("x" * 64, 0o600, "no sirve"),
        ("x" * 30, 0o644, "permisos 644"),
        ("x" * 30, 0o640, "permisos 640"),
        (PSK + "\n" + PSK, 0o600, "UNA sola línea"),
    ],
)
def test_iot_psk_validation(iot: Iot, psk: str, mode: int, expected: str) -> None:
    iot.write_psk(psk, mode)
    iot.write_conf()
    outcome = iot.fails("iot_load_config", expected)
    assert psk not in outcome.out and outcome.calls == [] and not iot.iot_etc.exists()


def test_iot_psk_of_24_characters_is_enough_and_missing_file_is_an_error(iot: Iot) -> None:
    iot.write_psk("k" * 24)
    iot.write_conf()
    assert iot.ok("iot_load_config").enabled == 1
    iot.psk_file.unlink()
    iot.fails("iot_load_config", "No existe")


@pytest.mark.parametrize(
    ("upstream", "expected"),
    [
        (None, "Falta IOT_UPSTREAM"),
        ("ftp://100.64.0.10:3000", "IOT_UPSTREAM inválido"),
        ("100.64.0.10:3000", "IOT_UPSTREAM inválido"),
        ("http://100.64.0.10:3000/api", "sin ruta"),
        ("http://user:pass@100.64.0.10:3000", "sin credenciales"),
        ("https://[::1]:3000", "sin IPv6 literal"),
        ("http://", "IOT_UPSTREAM inválido"),
        ("http://999.1.1.1:3000", "no es una IPv4"),
        ("http://100.64.0.10:70000", "puerto fuera de 1-65535"),
        ("http://100.64.0.10:0", "puerto fuera de 1-65535"),
        ("http://a..b:3000", "'..'"),
        ("http://10.42.0.1:8080", "bucle"),
        ("http://host;rm:3000", "IOT_UPSTREAM inválido"),
    ],
)
def test_iot_upstream_validation(iot: Iot, upstream: str | None, expected: str) -> None:
    iot.write_psk()
    iot.write_conf(upstream=upstream)
    outcome = iot.fails("iot_load_config", expected)
    assert outcome.calls == [] and not iot.iot_etc.exists()


@pytest.mark.parametrize(
    ("extra", "expected"),
    [
        ({"IOT_LISTEN_PORT": "80"}, "IOT_LISTEN_PORT inválido"),
        ({"IOT_LISTEN_PORT": "abc"}, "IOT_LISTEN_PORT inválido"),
        ({"IOT_LISTEN_PORT": "99999"}, "IOT_LISTEN_PORT inválido"),
        ({"IOT_LISTEN_PORT": "8554"}, "otro servicio del relay"),
        ({"IOT_ADDRESS": "8.8.8.8/24"}, "red privada"),
        ({"IOT_ADDRESS": "10.42.0.1/33"}, "prefijo"),
        ({"IOT_ADDRESS": "10.42.0.0/24"}, "dirección de red o de broadcast"),
        ({"IOT_ADDRESS": "10.42.0.1"}, "a.b.c.d/prefijo"),
        ({"IOT_ADDRESS": "192.168.1.1/24"}, "se solapa con la red de eth0"),
        ({"IOT_SSID": "mi red"}, "IOT_SSID inválido"),
        ({"IOT_SSID": "x" * 33}, "IOT_SSID inválido"),
        ({"IOT_CHANNEL": "12"}, "IOT_CHANNEL inválido"),
        ({"IOT_COUNTRY": "chile"}, "IOT_COUNTRY inválido"),
        ({"IOT_IFACE": "wlan0; reboot"}, "IOT_IFACE inválida"),
        ({"IOT_FOO": "1"}, "clave desconocida 'IOT_FOO'"),
        ({"IOT_PSK": "estoNoDebeIrAqui0123456789"}, "NO va en este archivo"),
        ({"IOT_SSID": '"Vigilia-IoT"'}, "no admite comillas"),
    ],
)
def test_iot_config_validation(iot: Iot, extra: dict[str, str], expected: str) -> None:
    iot.write_psk()
    iot.write_conf(**extra)
    outcome = iot.fails("iot_load_config", expected)
    assert "estoNoDebeIrAqui" not in outcome.out
    assert outcome.calls == [] and not iot.iot_etc.exists() and not iot.profile.exists()


def test_iot_conf_syntax_duplicates_and_ownership(iot: Iot) -> None:
    iot.write_psk()
    iot.conf.write_text(f"IOT_PSK_FILE={iot.psk_file}\nIOT_UPSTREAM={UPSTREAM}\nIOT_UPSTREAM={UPSTREAM}\n", encoding="utf-8")
    iot.fails("iot_load_config", "IOT_UPSTREAM está repetida")
    iot.conf.write_text("esto no es una clave\n", encoding="utf-8")
    outcome = iot.fails("iot_load_config", "se espera CLAVE=valor")
    assert "esto no es una clave" not in outcome.out
    iot.write_conf()
    iot.fails("ROOT_UID=4242\niot_load_config", "debe ser de root")


def test_iot_conf_is_never_sourced(iot: Iot) -> None:
    marker = iot.root / "pwned"
    iot.write_psk()
    iot.write_conf(IOT_SSID=f"$(touch {marker})")
    iot.fails("iot_load_config", "no admite comillas")
    iot.write_conf(IOT_UPSTREAM_X=f"x; touch {marker}")
    iot.fails("iot_load_config", "clave desconocida")
    assert not marker.exists()


# --- radios, perfiles Wi-Fi y paquetes con el paso activo ----------------------------------------------


def test_iot_active_keeps_wifi_on_and_bluetooth_off(iot: Iot) -> None:
    iot.enable()
    config = iot.boot / "config.txt"
    config.write_text("# base\n", encoding="utf-8")
    outcome = iot.ok("iot_load_config\nconfigure_radio_overlays")
    text = config.read_text(encoding="utf-8")
    assert "dtoverlay=disable-bt" in text and "disable-wifi" not in text
    assert outcome.changes == 1


def test_iot_active_removes_an_existing_disable_wifi_with_backup(iot: Iot) -> None:
    iot.enable()
    config = iot.boot / "config.txt"
    original = "# base\n[all]\ndtoverlay=disable-bt\ndtoverlay=disable-wifi\n"
    config.write_text(original, encoding="utf-8")
    outcome = iot.ok("iot_load_config\nconfigure_radio_overlays\necho \"REBOOT $NEEDS_REBOOT\"")
    assert config.read_text(encoding="utf-8") == "# base\n[all]\ndtoverlay=disable-bt\n"
    assert (iot.boot / "config.txt.vigilia-relay.bak").read_text(encoding="utf-8") == original
    assert "REBOOT 1" in outcome.out
    # Idempotente.
    again = iot.ok("iot_load_config\nconfigure_radio_overlays")
    assert again.changes == 0


def test_iot_active_cleanup_keeps_only_the_ap_profile(iot: Iot) -> None:
    iot.enable()
    renamed = iot.write_manual_profile(name="Wired-AP-renombrado.nmconnection")  # se busca por id, no por nombre
    client = keyfile(iot.nm / "MiCasa.nmconnection", "wifi", iface="wlan0", extra=f"[wifi-security]\npsk={WIFI_PSK}\n")
    other = keyfile(iot.nm / "preconfigured.nmconnection", "802-11-wireless", extra=f"[wifi-security]\npsk={WIFI_PSK}\n")
    wired = keyfile(iot.nm / "Wired connection 1.nmconnection", "ethernet", iface="eth0")
    outcome = iot.ok("iot_load_config\nremove_wifi_profiles")
    assert renamed.exists() and wired.exists()
    assert not client.exists() and not other.exists()
    assert outcome.changes == 2
    assert WIFI_PSK not in outcome.out


def test_iot_active_packages_and_policy_rc_d(iot: Iot) -> None:
    iot.enable()
    outcome = iot.ok("iot_load_config\npackage_installed() { return 1; }\ninstall_packages")
    install = next(call for call in outcome.calls if call.startswith("apt-get install"))
    for package in ("network-manager", "dnsmasq-base", "nftables", "nginx-light"):
        assert f" {package}" in install
    assert "socat" not in install
    # nginx no puede arrancar con su sitio por defecto mientras UFW no está configurado.
    assert outcome.calls[outcome.calls.index(install) + 1] == "policy-rc.d presente"
    assert not iot.policy_rc_d.exists()


def test_iot_active_does_not_override_an_existing_policy_rc_d(iot: Iot) -> None:
    iot.enable()
    iot.policy_rc_d.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    iot.ok("iot_load_config\npackage_installed() { return 1; }\ninstall_packages")
    assert iot.policy_rc_d.read_text(encoding="utf-8") == "#!/bin/sh\nexit 0\n"


def test_iot_active_ufw_rules(iot: Iot) -> None:
    iot.enable()
    outcome = iot.ok("iot_load_config\nconfigure_ufw")
    calls = "\n".join(outcome.calls)
    assert "ufw allow in on wlan0 to any port 67 proto udp" in calls
    assert "ufw allow in on wlan0 to 10.42.0.1 port 8080 proto tcp" in calls
    assert "ufw route deny in on wlan0" in calls and "ufw route deny out on wlan0" in calls
    assert "ufw default deny routed" in calls
    # Nada abierto en wlan0 fuera de DHCP y el puente.
    assert [c for c in outcome.calls if c.startswith("ufw allow") and "wlan0" in c and "port 67" not in c and "port 8080" not in c] == []


# --- instalación completa, orden e idempotencia -----------------------------------------------------


def test_iot_first_run_installs_everything_in_a_safe_order(iot: Iot) -> None:
    iot.enable()
    iot.unit_file("nginx.service")
    iot.set_state("enabled", "nginx.service")
    iot.set_state("active", "nginx.service")
    outcome = iot.ok(LOAD_AND_CONFIGURE)
    assert outcome.enabled == 1 and outcome.changes > 0
    no_secret(outcome)
    # Archivos generados.
    nginx_conf = (iot.iot_etc / "nginx.conf").read_text(encoding="utf-8")
    assert "listen 10.42.0.1:8080 default_server;" in nginx_conf
    assert (iot.iot_etc / "firewall.nft").is_file()
    assert not list(iot.iot_etc.glob("*.new")) and not list(iot.iot_etc.glob("*.check.conf"))
    for unit in (NGINX_UNIT, FIREWALL_UNIT):
        assert (iot.systemd / unit).read_text(encoding="utf-8") == (KIT / "systemd" / unit).read_text(encoding="utf-8")
    # Perfil del AP: 0600 y con lo pedido.
    profile = iot.profile.read_text(encoding="utf-8")
    assert stat.S_IMODE(iot.profile.stat().st_mode) == 0o600
    for expected in (
        "id=vigilia-iot", "type=wifi", "mode=ap", "ssid=Vigilia-IoT", "ap-isolation=1", "key-mgmt=wpa-psk",
        "pairwise=ccmp", "group=ccmp", "method=shared", "address1=10.42.0.1/24", "autoconnect=true",
        "autoconnect-priority=100", f"psk={PSK}", "interface-name=wlan0",
    ):
        assert expected in profile
    assert "[ipv6]\nmethod=disabled" in profile
    # Orden: valida nginx y nft, tabla cargada ANTES del AP, AP antes de nginx.
    calls = outcome.calls
    assert calls.index(f"systemctl start {FIREWALL_UNIT}") < calls.index("nm_activate vigilia-iot") < calls.index(f"systemctl start {NGINX_UNIT}")
    assert any(c.startswith("nginx-check ") and c.endswith("nginx.check.conf") for c in calls)
    assert any(c.startswith("nft-check ") for c in calls)
    # El nginx de la distro queda apagado y enmascarado; el del puente, activo y habilitado.
    assert (iot.state / "masked" / "nginx.service").exists() and not iot.active("nginx.service")
    assert iot.active(NGINX_UNIT) and iot.enabled(NGINX_UNIT) and iot.enabled(FIREWALL_UNIT)
    assert (iot.state / "users" / "vigilia-iot").exists()
    assert stat.S_IMODE(iot.run_dir.stat().st_mode) == 0o750


def test_iot_second_run_changes_nothing_and_restarts_nothing(iot: Iot) -> None:
    iot.enable()
    iot.ok(LOAD_AND_CONFIGURE)
    profile_before = iot.profile.read_bytes()
    nginx_before = (iot.iot_etc / "nginx.conf").read_bytes()
    second = iot.ok(LOAD_AND_CONFIGURE)
    assert second.changes == 0 and second.pending == 0
    forbidden = ("nm_activate", "nm_reload", "systemctl start", "systemctl stop", "systemctl restart", "systemctl reload", "systemctl daemon-reload", "systemctl disable", "systemctl mask")
    assert [c for c in second.calls if c.startswith(forbidden)] == []
    assert iot.profile.read_bytes() == profile_before
    assert (iot.iot_etc / "nginx.conf").read_bytes() == nginx_before
    assert "sin reiniciar" in second.out
    no_secret(second)


def test_iot_changing_only_the_upstream_reloads_nginx_and_never_touches_the_ap(iot: Iot) -> None:
    iot.enable()
    iot.ok(LOAD_AND_CONFIGURE)
    profile_before = iot.profile.read_bytes()
    iot.write_conf(upstream="https://api.example.cl")
    outcome = iot.ok(LOAD_AND_CONFIGURE)
    assert f"systemctl reload {NGINX_UNIT}" in outcome.calls
    assert not any(c.startswith(("nm_activate", "nm_reload", f"systemctl restart {NGINX_UNIT}")) for c in outcome.calls)
    assert iot.profile.read_bytes() == profile_before
    assert "proxy_pass https://api.example.cl:443;" in (iot.iot_etc / "nginx.conf").read_text(encoding="utf-8")


def test_iot_nginx_that_does_not_validate_changes_nothing(iot: Iot) -> None:
    iot.enable()
    iot.add_legacy()
    iot.write_manual_profile()
    before = iot.profile.read_bytes()
    outcome = iot.fails(LOAD_AND_CONFIGURE, "nginx -t rechaza", env={"NGINX_T_FAIL": "1"})
    assert "[emerg] falso" in outcome.out
    assert not (iot.iot_etc / "nginx.conf").exists() and not list(iot.iot_etc.glob("*.check.conf"))
    assert not any(c.startswith(("systemctl stop", "systemctl start", "nm_")) for c in outcome.calls)
    assert iot.active(LEGACY_UNIT) and iot.profile.read_bytes() == before


def test_iot_firewall_rules_that_do_not_validate_change_nothing(iot: Iot) -> None:
    iot.enable()
    outcome = iot.fails(LOAD_AND_CONFIGURE, "nft rechaza", env={"NFT_FAIL": "1"})
    assert not (iot.iot_etc / "firewall.nft").exists() and not iot.profile.exists()
    assert not any(c.startswith(("systemctl start", "nm_")) for c in outcome.calls)


# --- AP existente: SSID, clave y dirección no se tocan sin FORCE -------------------------------------
SHORT_PSK = "pskFALSAde20letras01"  # como la del AP armado a mano en el condominio: 20 caracteres
OTHER_SHORT_PSK = "otraFALSAde20letra02"


def test_iot_short_key_is_kept_only_for_the_ap_that_already_has_it(iot: Iot) -> None:
    assert len(SHORT_PSK) == len(OTHER_SHORT_PSK) == 20
    iot.write_psk(SHORT_PSK)
    iot.write_conf()
    # AP nuevo: se siguen exigiendo 24.
    outcome = iot.fails("iot_load_config", "para un AP nuevo se exigen 24 a 63")
    no_secret(outcome, SHORT_PSK)
    assert outcome.calls == [] and not iot.iot_etc.exists()
    # El AP ya existe con ESA clave: se conserva, con aviso.
    iot.write_manual_profile(psk=SHORT_PSK)
    before = iot.profile.read_bytes()
    outcome = iot.ok("iot_load_config")
    assert outcome.enabled == 1 and "menos de 24 caracteres" in outcome.out and "Se conserva" in outcome.out
    no_secret(outcome, SHORT_PSK)
    assert iot.profile.read_bytes() == before


@pytest.mark.parametrize("force", [False, True])
def test_iot_short_key_that_is_not_the_current_one_is_refused_even_with_force(iot: Iot, force: bool) -> None:
    iot.write_psk(SHORT_PSK)
    iot.write_conf()
    for existing in (OTHER_SHORT_PSK, PSK):
        iot.write_manual_profile(psk=existing)
        before = iot.profile.read_bytes()
        env = {"VIGILIA_RELAY_IOT_FORCE": "1"} if force else None
        outcome = iot.fails("iot_load_config", "solo se acepta para conservar la actual", env=env)
        no_secret(outcome, SHORT_PSK, OTHER_SHORT_PSK, PSK)
        assert iot.profile.read_bytes() == before and outcome.calls == [] and not iot.iot_etc.exists()



@pytest.mark.parametrize(
    ("changes", "mentioned"),
    [
        ({"ssid": "Otra-Red"}, "SSID"),
        ({"psk": OTHER_PSK}, "clave WPA2"),
        ({"address": "10.43.0.1/24"}, "dirección del AP"),
    ],
)
def test_iot_existing_ap_that_differs_aborts_before_touching_anything(iot: Iot, changes: dict[str, str], mentioned: str) -> None:
    iot.enable()
    iot.add_legacy()
    iot.write_manual_profile(**changes)
    before = iot.profile.read_bytes()
    outcome = iot.fails(LOAD_AND_CONFIGURE, "SIN RED a los módulos ESP32")
    assert mentioned in outcome.out and "VIGILIA_RELAY_IOT_FORCE=1" in outcome.out
    no_secret(outcome, PSK, OTHER_PSK)
    assert iot.profile.read_bytes() == before
    assert outcome.calls == [] and not iot.iot_etc.exists() and iot.active(LEGACY_UNIT)


def test_iot_force_rewrites_the_ap_keeps_the_uuid_and_backs_up_the_old_profile(iot: Iot) -> None:
    iot.enable()
    old = iot.write_manual_profile(ssid="Otra-Red", psk=OTHER_PSK)
    old_bytes = old.read_bytes()
    outcome = iot.ok(LOAD_AND_CONFIGURE, env={"VIGILIA_RELAY_IOT_FORCE": "1"})
    no_secret(outcome, PSK, OTHER_PSK)
    assert "perderán la red" in outcome.out
    text = iot.profile.read_text(encoding="utf-8")
    assert "ssid=Vigilia-IoT" in text and f"psk={PSK}" in text and "uuid=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" in text
    backup = iot.iot_etc / "vigilia-iot.nmconnection.prev"
    assert backup.read_bytes() == old_bytes and stat.S_IMODE(backup.stat().st_mode) == 0o600
    assert "nm_activate vigilia-iot" in outcome.calls


def test_iot_force_restores_the_old_profile_if_the_new_ap_does_not_come_up(iot: Iot) -> None:
    iot.enable()
    old = iot.write_manual_profile(ssid="Otra-Red", psk=OTHER_PSK)
    old_bytes = old.read_bytes()
    outcome = iot.fails(LOAD_AND_CONFIGURE, "se restauró el perfil anterior", env={"VIGILIA_RELAY_IOT_FORCE": "1", "FAIL_NM_ACTIVATE": "1"})
    assert old.read_bytes() == old_bytes
    assert outcome.calls.count("nm_activate vigilia-iot") == 2  # el nuevo y, tras restaurar, el viejo
    assert not iot.active(NGINX_UNIT)


def test_iot_manual_ap_with_only_soft_differences_is_adjusted_without_restarting_it(iot: Iot) -> None:
    iot.enable()
    iot.write_manual_profile(channel="6", ap_isolation=False)
    (iot.state / "ap_active").touch()
    outcome = iot.ok(LOAD_AND_CONFIGURE)
    text = iot.profile.read_text(encoding="utf-8")
    assert "ap-isolation=1" in text and "pairwise=ccmp" in text and "channel=6" in text  # el canal actual se conserva
    assert "pmf=1" in text.splitlines()  # sin esto los ESP32 no se asocian al AP de la Pi
    assert "uuid=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" in text
    assert outcome.pending == 1 and "NO se reinició el AP" in outcome.out
    assert not any(c.startswith("nm_activate") for c in outcome.calls)
    assert "nm_reload" in outcome.calls
    # La corrida siguiente ya no ve diferencias.
    assert iot.ok(LOAD_AND_CONFIGURE).changes == 0


def test_iot_matching_manual_ap_keeps_the_exact_file(iot: Iot) -> None:
    iot.enable(IOT_CHANNEL="6")
    iot.ok(LOAD_AND_CONFIGURE)  # el perfil queda tal como lo escribe el instalador
    written = iot.profile.read_bytes()
    assert b"channel=6" in written
    second = iot.ok(LOAD_AND_CONFIGURE)
    assert iot.profile.read_bytes() == written and second.changes == 0


NM_REWRITTEN_PROFILE = (
    "[connection]\nid=vigilia-iot\nuuid=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\ntype=wifi\nautoconnect-priority=100\n"
    "interface-name=wlan0\ntimestamp=1795994957\n\n"
    "[wifi]\nap-isolation=1\nband=bg\nchannel=6\nmode=ap\nssid=Vigilia-IoT\n\n"
    "[wifi-security]\ngroup=ccmp;\nkey-mgmt=wpa-psk\npairwise=ccmp;\npmf=1\nproto=rsn;\npsk={psk}\n\n"
    "[ipv4]\naddress1=10.42.0.1/24\nmethod=shared\n\n[ipv6]\naddr-gen-mode=default\nmethod=disabled\n\n[proxy]\n"
)


def test_iot_profile_as_networkmanager_rewrites_it_is_not_a_difference(iot: Iot) -> None:
    """Tras un `nmcli connection modify`, NetworkManager reordena el archivo y escribe proto, pairwise
    y group como listas (`rsn;`). El instalador lo reescribía por eso y, de paso, perdía `pmf=1`."""
    iot.enable()
    iot.profile.parent.mkdir(parents=True, exist_ok=True)
    iot.profile.write_text(NM_REWRITTEN_PROFILE.format(psk=PSK), encoding="utf-8")
    iot.profile.chmod(0o600)
    (iot.state / "ap_active").touch()
    before = iot.profile.read_bytes()
    outcome = iot.ok(LOAD_AND_CONFIGURE)
    assert iot.profile.read_bytes() == before
    assert outcome.pending == 0 and "nm_reload" not in outcome.calls
    assert not any(c.startswith("nm_activate") for c in outcome.calls)


def test_iot_profile_without_pmf_off_gets_it_back(iot: Iot) -> None:
    iot.enable()
    iot.profile.parent.mkdir(parents=True, exist_ok=True)
    iot.profile.write_text(NM_REWRITTEN_PROFILE.format(psk=PSK).replace("pmf=1\n", ""), encoding="utf-8")
    iot.profile.chmod(0o600)
    (iot.state / "ap_active").touch()
    outcome = iot.ok(LOAD_AND_CONFIGURE)
    text = iot.profile.read_text(encoding="utf-8")
    assert "pmf=1" in text.splitlines() and "pmf=1" in outcome.out
    assert outcome.pending == 1 and not any(c.startswith("nm_activate") for c in outcome.calls)


def test_iot_inactive_ap_with_matching_profile_is_activated_once(iot: Iot) -> None:
    iot.enable()
    iot.ok(LOAD_AND_CONFIGURE)
    (iot.state / "ap_active").unlink()
    outcome = iot.ok(LOAD_AND_CONFIGURE)
    assert outcome.calls.count("nm_activate vigilia-iot") == 1 and "nm_reload" not in outcome.calls


def test_iot_ap_that_does_not_activate_on_a_fresh_install_is_a_warning(iot: Iot) -> None:
    iot.enable()
    outcome = iot.ok(LOAD_AND_CONFIGURE, env={"FAIL_NM_ACTIVATE": "1"})
    assert "No pude activar el AP ahora" in outcome.out and iot.profile.exists()


# --- migración desde la instalación manual con socat ----------------------------------------------------


def test_iot_migration_from_socat_minimises_the_window(iot: Iot) -> None:
    iot.enable()
    iot.add_legacy()
    iot.write_manual_profile()
    (iot.state / "ap_active").touch()
    outcome = iot.ok(LOAD_AND_CONFIGURE)
    calls = outcome.calls
    check = next(i for i, c in enumerate(calls) if c.startswith("nginx-check "))
    stop = calls.index(f"systemctl stop {LEGACY_UNIT}")
    start = calls.index(f"systemctl start {NGINX_UNIT}")
    disable = calls.index(f"systemctl disable {LEGACY_UNIT}")
    assert check < stop < start < disable
    # Entre parar el socat y arrancar nginx no hay nada más.
    assert [c for c in calls[stop + 1 : start] if c.startswith("systemctl")] == []
    assert not iot.active(LEGACY_UNIT) and not iot.enabled(LEGACY_UNIT)
    assert iot.active(NGINX_UNIT) and "Puente migrado" in outcome.out
    assert (iot.state / "exists" / LEGACY_UNIT).exists()  # el archivo de la unidad no se borra
    assert not any(c.startswith("nm_activate") for c in calls)  # el AP sano no se reinicia
    # Segunda corrida: sin cambios.
    assert iot.ok(LOAD_AND_CONFIGURE).changes == 0


@pytest.mark.parametrize("env", [{"FAIL_START": NGINX_UNIT}, {"NGINX_NO_LISTEN": "1"}])
def test_iot_migration_rolls_back_to_socat_if_nginx_does_not_come_up(iot: Iot, env: dict[str, str]) -> None:
    iot.enable()
    iot.add_legacy()
    iot.write_manual_profile()
    (iot.state / "ap_active").touch()
    outcome = iot.fails(LOAD_AND_CONFIGURE, "se volvió a arrancar " + LEGACY_UNIT, env=env)
    assert iot.active(LEGACY_UNIT) and iot.enabled(LEGACY_UNIT) and not iot.active(NGINX_UNIT)
    assert f"systemctl disable {LEGACY_UNIT}" not in outcome.calls
    assert outcome.calls.index(f"systemctl stop {LEGACY_UNIT}") < outcome.calls.index(f"systemctl start {LEGACY_UNIT}")


def test_iot_legacy_on_another_port_is_left_alone_with_a_warning(iot: Iot) -> None:
    iot.enable()
    iot.add_legacy(port=9090)
    outcome = iot.ok(LOAD_AND_CONFIGURE)
    assert iot.active(LEGACY_UNIT) and iot.enabled(LEGACY_UNIT)
    assert "OTRO puerto" in outcome.out


def test_iot_stopped_but_enabled_legacy_is_disabled_so_it_cannot_race_nginx_at_boot(iot: Iot) -> None:
    iot.enable()
    iot.add_legacy(active=False, enabled=True)
    iot.ok(LOAD_AND_CONFIGURE)
    assert not iot.enabled(LEGACY_UNIT) and iot.active(NGINX_UNIT)


def test_iot_fresh_install_without_ap_ip_yet_warns_instead_of_failing_the_install(iot: Iot) -> None:
    iot.enable()
    outcome = iot.ok(LOAD_AND_CONFIGURE, env={"NGINX_NO_LISTEN": "1"})
    assert "no escucha todavía" in outcome.out and iot.enabled(NGINX_UNIT)


# --- lo que se renderiza ---------------------------------------------------------------------------------


def rendered_nginx(iot: Iot, upstream: str = UPSTREAM, **extra: str) -> str:
    iot.write_psk()
    iot.write_conf(upstream=upstream, **extra)
    outcome = iot.ok('iot_load_config\necho "@@BEGIN@@"\niot_render_nginx "${IOT_AP_IP}:${IOT_LISTEN_PORT}"\necho "@@END@@"')
    return outcome.out.split("@@BEGIN@@\n", 1)[1].split("@@END@@", 1)[0]


def directive(conf: str, name: str) -> list[str]:
    return re.findall(rf"^\s*{re.escape(name)}\s+(.*?);\s*$", conf, re.MULTILINE)


def seconds(value: str) -> int:
    match = re.fullmatch(r"(\d+)(s|m)?", value)
    assert match, value
    return int(match.group(1)) * (60 if match.group(2) == "m" else 1)


def test_nginx_site_exposes_only_the_two_routes(iot: Iot) -> None:
    conf = rendered_nginx(iot)
    assert directive(conf, "listen") == ["10.42.0.1:8080 default_server"]
    locations = re.findall(r"^\s*location\s+(.*?)\s*\{", conf, re.MULTILINE)
    assert locations == ["^~ /socket.io/", "^~ /api/v1/hubs/firmware/", "/"]
    assert directive(conf, "proxy_pass") == [UPSTREAM, UPSTREAM]
    assert re.search(r"location / \{\s*return 404;\s*\}", conf)
    assert len(re.findall(r"^\s*server\s*\{", conf, re.MULTILINE)) == 1
    assert "0.0.0.0" not in conf and "listen 80" not in conf and not re.search(r"^\s*include\s", conf, re.MULTILINE)
    assert "@" not in re.sub(r"#.*", "", conf)


def test_nginx_overwrites_client_ip_headers_and_forwards_hub_credentials(iot: Iot) -> None:
    conf = rendered_nginx(iot)
    headers = {m[0]: m[1] for m in re.findall(r"^\s*proxy_set_header\s+(\S+)\s+(.*?);\s*$", conf, re.MULTILINE)}
    assert headers["X-Forwarded-For"] == "$remote_addr" and headers["X-Real-IP"] == "$remote_addr"
    assert "proxy_add_x_forwarded_for" not in conf and "$http_x_forwarded_for" not in conf and "$http_x_real_ip" not in conf
    for spoofable in ("Forwarded", "X-Forwarded-Host", "X-Client-IP", "True-Client-IP", "CF-Connecting-IP"):
        assert headers[spoofable] == '""'
    # X-Hub-Id y X-Hub-Secret no se tocan (nginx reenvía las del cliente) ni se leen en ningún log.
    assert "X-Hub-Secret" not in headers and "X-Hub-Id" not in headers
    assert not re.search(r"\$http_x_hub", conf) and directive(conf, "access_log") == ["off"]
    assert headers["Upgrade"] == "$http_upgrade" and headers["Connection"] == "$iot_connection_upgrade"
    assert headers["Host"] == "100.64.0.10:3000"
    assert directive(conf, "proxy_http_version") == ["1.1"]


def test_nginx_timeouts_buffers_and_keepalive_suit_the_firmware(iot: Iot) -> None:
    conf = rendered_nginx(iot)
    assert seconds(directive(conf, "proxy_read_timeout")[0]) >= 120
    assert seconds(directive(conf, "proxy_send_timeout")[0]) >= 120
    assert seconds(directive(conf, "keepalive_timeout")[0]) >= 30
    assert directive(conf, "proxy_buffering") == ["off"] and directive(conf, "proxy_request_buffering") == ["off"]
    size = directive(conf, "client_max_body_size")[0]
    assert size.endswith("k") and int(size[:-1]) <= 128
    assert directive(conf, "server_tokens") == ["off"]
    # El polling de engine.io pasa por el mismo location (sin rutas ni métodos extra).
    assert re.search(r"location \^~ /socket\.io/ \{\s*limit_except GET POST \{\s*deny all;\s*\}\s*proxy_pass", conf)
    assert re.search(r"location \^~ /api/v1/hubs/firmware/ \{\s*limit_except GET \{\s*deny all;\s*\}\s*proxy_pass", conf)


def test_nginx_https_upstream_verifies_the_certificate(iot: Iot) -> None:
    conf = rendered_nginx(iot, upstream="https://api.example.cl")
    assert directive(conf, "proxy_pass") == ["https://api.example.cl:443"] * 2
    assert directive(conf, "proxy_ssl_verify") == ["on"] and directive(conf, "proxy_ssl_server_name") == ["on"]
    assert directive(conf, "proxy_ssl_name") == ["api.example.cl"]
    assert directive(conf, "proxy_ssl_trusted_certificate") == ["/etc/ssl/certs/ca-certificates.crt"]
    assert directive(conf, "proxy_ssl_protocols") == ["TLSv1.2 TLSv1.3"]
    assert "proxy_ssl_verify off" not in conf
    headers = {m[0]: m[1] for m in re.findall(r"^\s*proxy_set_header\s+(\S+)\s+(.*?);\s*$", conf, re.MULTILINE)}
    assert headers["Host"] == "api.example.cl"


def test_nginx_http_upstream_has_no_tls_directives(iot: Iot) -> None:
    conf = rendered_nginx(iot)
    assert "proxy_ssl" not in conf


def test_nginx_custom_address_and_port_are_used(iot: Iot) -> None:
    conf = rendered_nginx(iot, IOT_ADDRESS="10.77.0.1/24", IOT_LISTEN_PORT="8081")
    assert directive(conf, "listen") == ["10.77.0.1:8081 default_server"]


def test_firewall_table_isolates_the_wlan(iot: Iot) -> None:
    iot.write_psk()
    iot.write_conf(IOT_LISTEN_PORT="8081")
    outcome = iot.ok('iot_load_config\necho "@@BEGIN@@"\niot_render_firewall\necho "@@END@@"')
    text = outcome.out.split("@@BEGIN@@\n", 1)[1].split("@@END@@", 1)[0]
    rules = re.sub(r"#.*", "", text)
    assert "table inet vigilia_iot {" in rules and "delete table inet vigilia_iot" in rules
    forward = re.search(r"chain forward \{(.*?)\n    \}", rules, re.S)
    assert forward and "hook forward" in forward[1]
    assert 'iifname "wlan0" counter drop' in forward[1] and 'oifname "wlan0" counter drop' in forward[1]
    chain_input = re.search(r"chain input \{(.*?)\n    \}", rules, re.S)
    assert chain_input and "hook input" in chain_input[1]
    body = [line.strip() for line in chain_input[1].splitlines() if "iifname" in line]
    assert body[0].startswith('iifname "wlan0" udp dport 67 accept')
    assert body[1].startswith('iifname "wlan0" tcp dport 8081 accept')
    assert body[2].startswith('iifname "wlan0" counter drop') and len(body) == 3
    assert "masquerade" not in rules and "@" not in rules


@pytest.mark.skipif(shutil.which("nginx") is None, reason="sin nginx en este entorno (corre en CI y en el contenedor)")
@pytest.mark.parametrize("upstream", [UPSTREAM, "https://192.0.2.10:8443"])
def test_nginx_accepts_the_rendered_config(iot: Iot, tmp_path: Path, upstream: str) -> None:
    conf = rendered_nginx(iot, upstream=upstream)
    runtime = tmp_path / "nginx-run"
    runtime.mkdir()
    local = conf.replace("/run/vigilia-iot-nginx", str(runtime)).replace("listen 10.42.0.1:8080", f"listen unix:{runtime}/t.sock")
    path = tmp_path / "nginx.conf"
    path.write_text(local, encoding="utf-8")
    completed = subprocess.run(
        [shutil.which("nginx") or "nginx", "-e", "stderr", "-t", "-c", str(path)], capture_output=True, text=True, timeout=30, check=False
    )
    assert completed.returncode == 0, completed.stderr
    assert "test is successful" in completed.stderr


def test_main_runs_the_iot_steps_in_the_safe_order() -> None:
    main = (INSTALL.read_text(encoding="utf-8").split("\nmain() {", 1))[1].split("\n}", 1)[0].split()
    assert main.index("check_platform") < main.index("iot_load_config") < main.index("check_ssh_interface")
    assert main.index("install_packages") < main.index("configure_ufw") < main.index("install_tailscale")
    assert main.index("install_units") < main.index("configure_iot_bridge") < main.index("configure_sshd")
    assert main.index("configure_iot_bridge") < main.index("configure_cloud_init")


# --- http:// solo hacia redes que no son Internet ---------------------------------------------------------


@pytest.mark.parametrize(
    "upstream",
    [
        "http://100.64.0.0:3000",
        "http://100.64.0.10",
        "http://100.127.255.255:3000",
        "http://10.0.0.1:3000",
        "http://10.255.255.255:3000",
        "http://172.16.0.1:3000",
        "http://172.31.255.255:3000",
        "http://192.168.0.1:3000",
        "http://192.168.255.255:3000",
        "http://127.0.0.1:3000",
        "http://127.255.255.254:3000",
        "HTTP://100.64.0.10:3000",
        "http://mi-backend.tail1234.ts.net:3000",
        "http://MI-Backend.TS.NET:3000",
        "http://100.64.0.10:65535",
        "https://8.8.8.8",
        "https://api.example.cl",
        "HTTPS://API.EXAMPLE.CL",
        "https://api.example.cl:8443",
        "https://100.64.0.10:3000",
    ],
)
def test_iot_upstream_accepted(iot: Iot, upstream: str) -> None:
    iot.write_psk()
    iot.write_conf(upstream=upstream)
    outcome = iot.ok('iot_load_config\necho "UP $IOT_UPSTREAM"')
    assert outcome.enabled == 1
    # Esquema y host quedan en minúsculas.
    match = re.search(r"UP (https?)://([^:\s]+):(\d+)", outcome.out)
    assert match and match[0] == match[0].lower().replace("up ", "UP ") and match[2] == match[2].lower()


@pytest.mark.parametrize(
    "upstream",
    [
        "http://100.63.255.255:3000",
        "http://100.128.0.0:3000",
        "http://172.15.255.255:3000",
        "http://172.32.0.0:3000",
        "http://192.167.255.255:3000",
        "http://192.169.0.1:3000",
        "http://11.0.0.1:3000",
        "http://9.255.255.255:3000",
        "http://126.255.255.255:3000",
        "http://128.0.0.1:3000",
        "http://8.8.8.8:3000",
        "http://api.example.cl:3000",
        "HTTP://API.EXAMPLE.CL:3000",
        "http://localhost:3000",
        "http://evil-ts.net:3000",
        "http://ts.net:3000",
        "http://100.64.0.10.evil.com:3000",
        "http://mi-backend.ts.net.evil.com:3000",
        "http://mi-backend.ts.net.cl",
    ],
)
def test_iot_upstream_http_to_the_internet_is_refused_with_the_reason(iot: Iot, upstream: str) -> None:
    iot.write_psk()
    iot.write_conf(upstream=upstream)
    outcome = iot.fails("iot_load_config", "no se acepta")
    assert "X-Hub-Secret" in outcome.out and "https://" in outcome.out and "viajaría en claro" in outcome.out
    assert outcome.calls == [] and not iot.iot_etc.exists()


@pytest.mark.parametrize(
    ("upstream", "expected"),
    [
        ("http://[fd7a:115c:a1e0::1]:3000", "sin IPv6 literal"),
        ("https://[2001:db8::1]", "sin IPv6 literal"),
        ("http://100.64.0.10:65536", "puerto fuera de 1-65535"),
        ("https://api.example.cl:0", "puerto fuera de 1-65535"),
        ("http://100.64.0.10:", "IOT_UPSTREAM inválido"),
        ("http://100.64.0.10:abc", "IOT_UPSTREAM inválido"),
        ("http://100.64.0.256:3000", "no es una IPv4"),
        ("http://100.064.0.10:3000", "no es una IPv4"),
        ("ws://100.64.0.10:3000", "IOT_UPSTREAM inválido"),
    ],
)
def test_iot_upstream_other_invalid_forms(iot: Iot, upstream: str, expected: str) -> None:
    iot.write_psk()
    iot.write_conf(upstream=upstream)
    iot.fails("iot_load_config", expected)


def test_iot_upstream_scheme_and_host_are_lowercased_in_the_rendered_site(iot: Iot) -> None:
    conf = rendered_nginx(iot, upstream="HTTPS://API.Example.CL")
    assert directive(conf, "proxy_pass") == ["https://api.example.cl:443"] * 2
    assert directive(conf, "proxy_ssl_name") == ["api.example.cl"]


# --- ap-isolation efectivo, aviso y AP sano --------------------------------------------------------------


def test_iot_isolation_pending_is_flagged_and_the_ap_is_not_restarted(iot: Iot) -> None:
    iot.enable()
    iot.write_manual_profile(ap_isolation=False)
    (iot.state / "ap_active").touch()
    outcome = iot.ok(LOAD_AND_CONFIGURE + '\necho "ISO $IOT_AP_ISOLATION_PENDING"', env={"ISOLATION_STATE": "inactive"})
    assert "ISO 1" in outcome.out
    assert not any(c.startswith("nm_activate") for c in outcome.calls)
    # El archivo ya dice ap-isolation=1, pero la segunda corrida sigue avisando porque mira el AP en ejecución.
    again = iot.ok(LOAD_AND_CONFIGURE + '\necho "ISO $IOT_AP_ISOLATION_PENDING"', env={"ISOLATION_STATE": "inactive"})
    assert "ISO 1" in again.out and again.changes == 0
    assert not any(c.startswith(("nm_activate", "systemctl restart")) for c in again.calls)


def test_iot_isolation_active_gives_no_warning(iot: Iot) -> None:
    iot.enable()
    iot.ok(LOAD_AND_CONFIGURE)
    outcome = iot.ok(LOAD_AND_CONFIGURE + '\necho "ISO $IOT_AP_ISOLATION_PENDING"\niot_print_isolation_warning', env={"ISOLATION_STATE": "active"})
    assert "ISO 0" in outcome.out and "AISLAMIENTO" not in outcome.out


def test_iot_isolation_unknown_state_warns_and_falls_back_to_the_file_difference(iot: Iot) -> None:
    iot.enable()
    iot.write_manual_profile(ap_isolation=False)
    (iot.state / "ap_active").touch()
    outcome = iot.ok(LOAD_AND_CONFIGURE + '\necho "ISO $IOT_AP_ISOLATION_PENDING"', env={"ISOLATION_STATE": "unknown"})
    assert "No pude comprobar el ap-isolation efectivo" in outcome.out and "ISO 1" in outcome.out
    sane = Iot(iot.root / "otro")
    sane.enable()
    sane.ok(LOAD_AND_CONFIGURE)
    quiet = sane.ok(LOAD_AND_CONFIGURE + '\necho "ISO $IOT_AP_ISOLATION_PENDING"', env={"ISOLATION_STATE": "unknown"})
    assert "ISO 0" in quiet.out  # sin diferencia en el archivo: solo el aviso de que no se pudo comprobar


def test_iot_isolation_warning_is_prominent_and_gives_the_exact_commands(iot: Iot) -> None:
    iot.enable()
    outcome = iot.ok("iot_load_config\nIOT_AP_ISOLATION_PENDING=1\niot_print_isolation_warning")
    assert "AISLAMIENTO ENTRE CLIENTES DE LA WLAN IoT: NO ACTIVO TODAVÍA" in outcome.out
    assert "sudo nmcli connection down vigilia-iot; sudo nmcli connection up vigilia-iot" in outcome.out
    assert "CORTA A LOS MÓDULOS ESP32" in outcome.out and "iot_report_isolation" in outcome.out
    assert PSK not in outcome.out
    install = INSTALL.read_text(encoding="utf-8")
    assert "iot_print_isolation_warning\n" in install.split("print_next_steps() {", 1)[1]


@pytest.mark.parametrize(("state", "rc", "text"), [("active", 0, "ACTIVO"), ("inactive", 1, "NO activo"), ("unknown", 2, "no se pudo comprobar")])
def test_iot_report_isolation(iot: Iot, state: str, rc: int, text: str) -> None:
    outcome = iot.run("set +e\niot_report_isolation\necho \"RC $?\"", env={"ISOLATION_STATE": state})
    assert text in outcome.out and f"RC {rc}" in outcome.out


def test_iot_never_activates_an_ap_when_nmcli_cannot_say_if_it_is_active(iot: Iot) -> None:
    iot.enable()
    iot.ok(LOAD_AND_CONFIGURE)
    outcome = iot.ok(LOAD_AND_CONFIGURE, env={"NM_ACTIVE_UNKNOWN": "1"})
    assert "no lo toco" in outcome.out
    assert not any(c.startswith(("nm_activate", "nm_reload")) for c in outcome.calls)


def test_iot_changing_the_wifi_country_with_an_active_ap_needs_force(iot: Iot) -> None:
    iot.enable(IOT_COUNTRY="CL")
    iot.write_manual_profile()
    (iot.state / "ap_active").touch()
    stubs = 'iw() { echo "country US: DFS-FCC"; }\nraspi-config() { echo "raspi-config $*" >> "$CALLS"; }'
    outcome = iot.ok(stubs + "\n" + LOAD_AND_CONFIGURE)
    assert "no se cambia con el AP activo" in outcome.out and not any(c.startswith("raspi-config") for c in outcome.calls)


def test_iot_only_iot_apply_ap_can_activate_an_ap_and_only_in_guarded_branches() -> None:
    # Auditoría estática: nm_activate solo se llama dentro de iot_apply_ap, y ahí en tres sitios: perfil
    # recién creado o reescrito con FORCE (bloque `activate`), restauración tras un FORCE fallido, y AP
    # no activo (estado 1; con 2 = "no sé" no se toca). Un AP sano no pasa por ninguno.
    install = INSTALL.read_text(encoding="utf-8")
    body = install.split("iot_apply_ap() {", 1)[1].split("\n}\n", 1)[0]
    outside = install.replace(body, "").replace("nm_activate() {", "")
    assert "nm_activate " not in re.sub(r"#.*", "", outside).replace('nmcli --wait 30 connection up "$1"', "")
    calls = [m.start() for m in re.finditer(r"nm_activate \"\$IOT_PROFILE\"", body)]
    assert len(calls) == 3  # bloque `activate`, restauración tras un FORCE fallido y rama state==1
    assert "[[ $activate -eq 1 ]]" in body and "[[ $state -eq 1 ]]" in body
    assert body.index("[[ $state -eq 1 ]]") < body.rindex("nm_activate")
    assert 'forced=1' in body and body.index("forced=1") < body.index("[[ $activate -eq 1 ]]")
