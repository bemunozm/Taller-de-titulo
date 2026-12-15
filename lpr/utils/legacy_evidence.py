"""Limpieza de la evidencia que las versiones anteriores del worker dejaron en disco.

Hasta ahora el worker escribía en `LPR_DETECTIONS_DIR` el JPG del cuadro de cada detección,
junto a él un `.json` con el payload completo (la patente EN CLARO y el recorte en base64) y los
crops. Nadie los leía y, desde que toda foto va al bucket privado de R2 por el backend, el
worker ya no escribe nada a disco. Lo que quedó en el volumen son datos personales (Ley 21.719)
sin uso: el manager los borra UNA vez al arrancar (en un hilo de fondo: el volumen puede tener
cientos de miles de archivos). No hay retención por antigüedad porque nada nuevo se escribe.

Puro I/O de filesystem, sin dependencias de visión: trivial de testear.
"""
from __future__ import annotations

import logging
from pathlib import Path
from typing import Dict

# Solo archivos de evidencia: las fotos y el .json de metadatos. Cualquier otra cosa que alguien
# haya dejado en el directorio no se toca, y los directorios (el volumen) tampoco.
LEGACY_EVIDENCE_SUFFIXES = ('.jpg', '.jpeg', '.png', '.json')


def unsafe_purge_root(root: Path) -> str:
    """Motivo por el que `root` NO es un directorio de evidencia seguro de vaciar ('' si lo es).

    La limpieza borra por extension y de forma recursiva, asi que el directorio tiene que
    ser uno dedicado: nunca la raiz del sistema, el home, un nivel directamente bajo la raiz,
    ni un directorio con codigo (el paquete `lpr/` o cualquier paquete Python)."""
    try:
        resolved = root.resolve()
    except OSError:
        return 'no se pudo resolver la ruta'
    if resolved == Path(resolved.anchor) or len(resolved.parts) < 3:
        return 'es la raiz del sistema o un directorio de primer nivel'
    try:
        if resolved == Path.home().resolve():
            return 'es el directorio home'
    except (OSError, RuntimeError):
        pass
    if (resolved / '__init__.py').exists() or (resolved / 'settings.py').exists():
        return 'contiene codigo (parece un paquete Python)'
    return ''


def purge_legacy_evidence(directory: str) -> Dict[str, int]:
    """Borra (recursivo) los archivos de evidencia de `directory`.

    Devuelve `{'deleted': N, 'freed_bytes': N, 'failed': N}`. Nunca lanza: un directorio
    inexistente o vacío es normal (instalación nueva) y un archivo que no se puede borrar
    (permisos, borrado por otro proceso) se loguea y se sigue con el resto. Los enlaces
    simbólicos se borran como enlace, nunca se sigue su destino."""
    result = {'deleted': 0, 'freed_bytes': 0, 'failed': 0}
    if not directory:
        return result
    root = Path(directory)
    try:
        if not root.is_dir():
            return result
        refusal = unsafe_purge_root(root)
        if refusal:
            # Un `LPR_DETECTIONS_DIR` mal configurado (`/`, `.`, el home) borraria los .json
            # y .jpg de todo el contenedor: mejor no limpiar que borrar lo que no es evidencia.
            logging.error('Limpieza de evidencia vieja: se omite %s (%s)', directory, refusal)
            return result
        candidates = [f for f in root.rglob('*') if f.suffix.lower() in LEGACY_EVIDENCE_SUFFIXES]
    except OSError:
        logging.exception('Limpieza de evidencia vieja: no se pudo recorrer %s', directory)
        return result

    for f in candidates:
        try:
            if f.is_symlink():
                size = 0
            elif f.is_file():
                size = f.stat().st_size
            else:
                continue
            f.unlink()
            result['deleted'] += 1
            result['freed_bytes'] += size
        except OSError:
            result['failed'] += 1
            logging.warning('Limpieza de evidencia vieja: no se pudo borrar %s', f.name)
    return result
