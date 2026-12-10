"""Coherencia del kit: install.sh conoce todas las unidades y las propiedades
que el código asume están en las unidades (sin systemd: solo el texto)."""

from __future__ import annotations

import re
from pathlib import Path

KIT = Path(__file__).resolve().parents[1]


def unit(name: str) -> dict[str, list[str]]:
    values: dict[str, list[str]] = {}
    for line in (KIT / "systemd" / name).read_text(encoding="utf-8").splitlines():
        if line and not line.startswith(("#", "[")) and "=" in line:
            key, _, value = line.partition("=")
            values.setdefault(key, []).append(value)
    return values


def test_install_sh_installs_every_unit() -> None:
    install = (KIT / "install.sh").read_text(encoding="utf-8")
    for path in sorted((KIT / "systemd").iterdir()):
        # La copia del kit, el chequeo de archivos y la instalación de unidades.
        assert install.count(f"systemd/{path.name}") >= 2, path.name
        assert re.search(rf"\b{re.escape(path.name)}\b", install.split("install_units()", 1)[1]), path.name
    assert "vigilia-relay-follow-nvr.timer" in install and 'systemctl enable "$timer"' in install


def test_follow_nvr_unit_contract() -> None:
    service = unit("vigilia-relay-follow-nvr.service")
    assert service["ExecStart"] == ["/usr/local/bin/vigilia-relay follow-nvr"]
    assert service["Type"] == ["oneshot"]
    assert service["SuccessExitStatus"] == ["8"]  # lock ocupado no es un fallo
    assert service["ReadWritePaths"] == ["/etc/vigilia-relay -/etc/systemd/system/vigilia-relay.service.d"]
    assert service["StateDirectory"] == ["vigilia-relay"]
    assert set(service["CapabilityBoundingSet"][0].split()) == {"CAP_NET_RAW", "CAP_SETUID", "CAP_SETGID", "CAP_CHOWN"}
    assert service["IPAddressAllow"] == ["localhost 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16"]
    assert service["IPAddressDeny"] == ["any"]
    assert service["NoNewPrivileges"] == ["yes"] and service["ProtectSystem"] == ["strict"]
    timer = unit("vigilia-relay-follow-nvr.timer")
    assert timer["OnBootSec"] == ["3min"] and timer["OnUnitActiveSec"] == ["5min"]


def test_follow_nvr_unit_explains_every_capability() -> None:
    lines = (KIT / "systemd" / "vigilia-relay-follow-nvr.service").read_text(encoding="utf-8").splitlines()
    comments = "\n".join(line for line in lines if line.startswith("#"))
    caps = unit("vigilia-relay-follow-nvr.service")["CapabilityBoundingSet"][0].split()
    for cap in caps:
        assert re.search(rf"^# - {cap}\b|^# - .*\b{cap}\b.*:", comments, re.MULTILINE), cap


def test_relay_unit_base_allowlist_is_fail_closed() -> None:
    service = unit("vigilia-relay.service")
    assert service["IPAddressAllow"] == ["localhost 100.64.0.0/10 fd7a:115c:a1e0::/48"]
    assert service["Restart"] == ["always"]


def test_readme_documents_follow_nvr() -> None:
    readme = (KIT / "README.md").read_text(encoding="utf-8")
    assert "### IP del NVR por DHCP: seguimiento automático" in readme
    assert "journalctl -u vigilia-relay-follow-nvr" in readme
    for code in ("| 9 |", "| 10 |", "| 11 |"):
        assert code in readme


def test_version_files_agree_on_0_5_0() -> None:
    assert (KIT / "VERSION").read_text(encoding="utf-8").strip() == "0.5.0"
    assert 'KIT_VERSION = "0.5.0"' in (KIT / "vigilia_relay.py").read_text(encoding="utf-8")


def test_iot_nginx_unit_contract() -> None:
    service = unit("vigilia-iot-nginx.service")
    assert service["User"] == ["vigilia-iot"] and service["Group"] == ["vigilia-iot"]
    assert service["ExecStart"] == ["/usr/sbin/nginx -e stderr -c /etc/vigilia-iot-bridge/nginx.conf"]
    assert service["Restart"] == ["always"] and service["StartLimitIntervalSec"] == ["0"]  # sobrevive a un Wi-Fi lento
    assert service["CapabilityBoundingSet"] == [""] and service["NoNewPrivileges"] == ["yes"]
    assert service["ProtectSystem"] == ["strict"] and service["RuntimeDirectory"] == ["vigilia-iot-nginx"]
    assert service["RestrictAddressFamilies"] == ["AF_INET AF_INET6 AF_UNIX"]
    assert "vigilia-iot-firewall.service" in service["After"][-1]
    assert "socat" not in (KIT / "systemd" / "vigilia-iot-nginx.service").read_text(encoding="utf-8").replace("# ", "").split("[Unit]")[1]


def test_iot_firewall_unit_contract() -> None:
    service = unit("vigilia-iot-firewall.service")
    assert service["Type"] == ["oneshot"] and service["RemainAfterExit"] == ["yes"]
    assert service["ExecStart"] == ["/usr/sbin/nft -f /etc/vigilia-iot-bridge/firewall.nft"]
    assert service["ExecReload"] == service["ExecStart"]  # recarga atómica: sin ExecStop que deje la WLAN sin reglas
    assert "ExecStop" not in service and service["CapabilityBoundingSet"] == ["CAP_NET_ADMIN"]
    assert "network-pre.target" in service["Before"][0]


def test_iot_example_documents_exactly_the_keys_the_installer_accepts() -> None:
    install = (KIT / "install.sh").read_text(encoding="utf-8")
    accepted = set(re.search(r"^IOT_KEYS=\((.*?)\)", install, re.MULTILINE).group(1).split())  # type: ignore[union-attr]
    example = (KIT / "iot-bridge.conf.example").read_text(encoding="utf-8")
    documented = set(re.findall(r"^#?\s*(IOT_[A-Z_]+)=", example, re.MULTILINE))
    assert documented == accepted
    # La plantilla sola no activa nada a medias: IOT_UPSTREAM viene comentada y la clave no va en el archivo.
    assert not re.search(r"^IOT_UPSTREAM=", example, re.MULTILINE) and not re.search(r"^IOT_PSK=", example, re.MULTILINE)


def test_iot_templates_only_use_placeholders_the_installer_fills() -> None:
    install = (KIT / "install.sh").read_text(encoding="utf-8")
    for template in ("iot-nginx.conf.tmpl", "iot-firewall.nft.tmpl"):
        text = (KIT / "system" / template).read_text(encoding="utf-8")
        for name in set(re.findall(r"@([A-Z_]+)@", text)):
            assert f'"{name}=' in install, (template, name)


def test_iot_installer_never_installs_socat_and_guards_the_psk() -> None:
    install = (KIT / "install.sh").read_text(encoding="utf-8")
    packages = install.split("install_packages() {", 1)[1].split("\n}\n", 1)[0]
    assert "nginx-light" in packages and "socat" not in packages
    # La clave del AP no se pasa como argumento (ps) ni se escribe con echo/xtrace.
    assert "set -x" not in install and "psk " not in re.sub(r"#.*", "", install.split("iot_render_profile()", 1)[1].split("\n}\n", 1)[0]).replace("psk=%s", "")
    assert "nmcli connection add" not in install and "wifi-sec.psk" not in install and "802-11-wireless-security.psk" not in re.sub(r"#.*", "", install)


def test_readme_documents_the_iot_bridge() -> None:
    readme = (KIT / "README.md").read_text(encoding="utf-8")
    assert "## Puente IoT (opcional)" in readme
    for phrase in (
        "iot-bridge.conf",
        "IOT_UPSTREAM",
        "VIGILIA_RELAY_IOT_FORCE=1",
        "VIGILIA_RELAY_IOT_DISABLE=1",
        "### Migrar la Pi con el puente armado a mano (socat)",
        "### Apuntar el puente al VPS (o a otro backend)",
        "### Verificar desde la Pi",
        "### No cambies el SSID, la clave ni la dirección",
        "nft list table inet vigilia_iot",
    ):
        assert phrase in readme, phrase
