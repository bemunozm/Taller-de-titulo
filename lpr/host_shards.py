"""Reparto de las camaras de patentes en varios procesos (`LPR_PLATE_HOST_GROUPS`).

Un solo proceso `patente` serializa a todas sus camaras (GIL / detector compartido): en
produccion cada camara descartaba 70-80 % de los cuadros por "busy". Esta variable permite
levantar procesos `patente` ADICIONALES, cada uno con un grupo de camaras.

Formato: grupos separados por `;`, camaras de un grupo separadas por `,`. Cada camara se
identifica por su `cameraId` (UUID) o por su `mountPath`:

    LPR_PLATE_HOST_GROUPS="uuid-a,uuid-b;uuid-c"   ->  2 procesos extra (shard 1 y shard 2)

Las camaras no listadas van al proceso por defecto (shard 0). Vacia = un solo proceso, como
antes.

Reglas (documentadas y probadas):
- Espacios alrededor de grupos e ids se ignoran; grupos vacios (`;;`) se saltan.
- Un id repetido (en el mismo grupo o en varios) conserva su PRIMERA aparicion; el resto se
  ignora y se reporta en `duplicates`. No se aborta: un typo no debe tumbar el servicio.
- Un grupo que queda vacio tras quitar duplicados desaparece (los shards se numeran 1..N
  sobre los grupos que quedan).
"""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from typing import Dict, Optional, Tuple

PLATE_MODE = 'patente'


@dataclass(frozen=True)
class PlateGroups:
    groups: Tuple[Tuple[str, ...], ...] = ()
    duplicates: Tuple[str, ...] = ()

    @property
    def shard_count(self) -> int:
        return len(self.groups)

    def _index(self) -> Dict[str, int]:
        return {ident: shard for shard, group in enumerate(self.groups, start=1) for ident in group}

    def shard_of(self, camera_id: Optional[str], mount_path: Optional[str] = None) -> int:
        """Shard (1..N) que le toca a la camara, o 0 (proceso por defecto). El `cameraId`
        manda sobre el `mountPath` si cada uno cae en un grupo distinto."""
        index = self._index()
        for ident in (camera_id, mount_path):
            if ident and ident in index:
                return index[ident]
        return 0

    def unmatched(self, known_ids) -> Tuple[str, ...]:
        """Ids listados que no corresponden a ninguna de las camaras `known_ids`."""
        known = {i for i in known_ids if i}
        return tuple(i for group in self.groups for i in group if i not in known)


@lru_cache(maxsize=16)
def parse_plate_host_groups(raw: Optional[str]) -> PlateGroups:
    if not raw or not raw.strip():
        return PlateGroups()
    seen = set()
    duplicates = []
    groups = []
    for chunk in raw.split(';'):
        group = []
        for ident in chunk.split(','):
            ident = ident.strip()
            if not ident:
                continue
            if ident in seen:
                duplicates.append(ident)
                continue
            seen.add(ident)
            group.append(ident)
        if group:
            groups.append(tuple(group))
    return PlateGroups(tuple(groups), tuple(duplicates))


def host_key(mode: str, shard: int = 0) -> str:
    """Clave del proceso en el manager: `patente` (defecto), `patente-1`, `patente-2`..."""
    return mode if shard <= 0 else f'{mode}-{shard}'


def split_host_key(key: str) -> Tuple[str, int]:
    mode, _, shard = key.partition('-')
    return mode, int(shard) if shard else 0


def control_port(base: int, modes: Tuple[str, ...], mode: str, shard: int = 0) -> int:
    """Puertos de control (loopback): base + indice del modo (8100 patente, 8101 guardia);
    los shards extra siguen a continuacion (8102, 8103...)."""
    if shard <= 0:
        return int(base) + modes.index(mode)
    return int(base) + len(modes) + shard - 1
