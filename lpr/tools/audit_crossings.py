"""Auditoria manual del conteo de vehiculos y de la lectura de patentes (tesis).

Por que existe: el porcentaje de lectura de patentes (`plateReadRate`, meta diurna >= 80 %)
se calcula sobre los cruces que registra el sistema (`vehicle_crossings` de la camara con
`countsTraffic`). Antes de confiar en esa cifra hay que medir cuanto se equivoca el CONTEO
AUTOMATICO: se mira una grabacion de 1-2 horas de dia, se anota a mano cada vehiculo que
entra o sale (y si su patente se alcanza a leer en la foto) y se compara con los cruces que
el sistema registro en la misma hora. Esta herramienta hace esa comparacion y reporta:

* el error del conteo automatico (faltantes, sobrantes, diferencia porcentual);
* el sentido (entrada/salida) acertado;
* el porcentaje de lectura REAL (segun lo anotado) frente al que reporta el sistema.

No usa red ni la base de datos: compara dos archivos. Los datos (patentes, personas) son
personales (Ley 21.719) y viven fuera del control de versiones, igual que `lpr/eval-data/`.

Entradas

1. Cruces registrados: la exportacion JSON de `GET /dashboard/metrics/plate-read-rate/detailed`
   (`{rows: [{crossedAt, direction, readBy, ...}]}`) o un CSV con cabecera
   `crossedAt,direction,readBy` (extras ignorados; `direction` y `readBy` son opcionales).
2. Conteo manual, una de dos:
   * CSV con cabecera `hora,sentido,patente_leida` (una fila por vehiculo; `sentido` =
     `entra`/`sale`/`entry`/`exit` o vacio; `patente_leida` = `si`/`no`/`1`/`0`/`true`/`false`
     o vacio = no anotado). `hora` es ISO 8601 con zona, o `HH:MM:SS` del reloj de Chile
     junto con `--date YYYY-MM-DD`, o segundos de video junto con `--clip-start ISO`.
   * Solo totales: `--manual-total N [--manual-read M]` (sin emparejar vehiculo a vehiculo).

Uso (desde la raiz del repo):

    python -m lpr.tools.audit_crossings --crossings export.json --manual manual.csv \\
        --from 2026-12-18T10:00:00-03:00 --to 2026-12-18T11:00:00-03:00 --tolerance 8

    python -m lpr.tools.audit_crossings --crossings export.json --manual-total 57 --manual-read 49 \\
        --from 2026-12-18T10:00:00-03:00 --to 2026-12-18T11:00:00-03:00

El emparejamiento es 1 a 1 y voraz por cercania en el tiempo (`--tolerance` segundos,
default 8): cada vehiculo anotado toma el cruce no usado mas cercano. Sin `--manual` no hay
emparejamiento: solo se comparan los totales.
"""
import argparse
import csv
import json
import sys
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple
from zoneinfo import ZoneInfo

TARGET_READ_RATE = 80.0
DEFAULT_TOLERANCE_SECONDS = 8.0
CHILE = 'America/Santiago'
_ENTRY = {'entra', 'entry', 'entrada', 'in'}
_EXIT = {'sale', 'exit', 'salida', 'out'}
_YES = {'si', 'sí', 's', 'y', 'yes', '1', 'true', 'verdadero'}
_NO = {'no', 'n', '0', 'false', 'falso'}


@dataclass
class Event:
    """Un vehiculo (anotado o registrado): hora (epoch s), sentido y si se leyo su patente."""
    at: float
    direction: Optional[str] = None     # 'entry' | 'exit' | None
    plate_read: Optional[bool] = None   # None = no anotado


@dataclass
class Audit:
    manual_total: int
    recorded_total: int
    manual_read: Optional[int]
    recorded_read: Optional[int]
    matched: int = 0
    missed: int = 0                     # anotado a mano y el sistema no registro (falsos negativos)
    extra: int = 0                      # el sistema registro y nadie lo anoto (falsos positivos)
    direction_checked: int = 0
    direction_wrong: int = 0
    read_checked: int = 0
    read_agree: int = 0
    paired: bool = False
    window: Optional[Tuple[float, float]] = None
    notes: List[str] = field(default_factory=list)

    @property
    def count_error(self) -> int:
        return self.recorded_total - self.manual_total

    @property
    def count_error_pct(self) -> Optional[float]:
        return None if self.manual_total == 0 else round(100.0 * self.count_error / self.manual_total, 1)

    @property
    def manual_read_rate(self) -> Optional[float]:
        if self.manual_read is None or self.manual_total == 0:
            return None
        return round(100.0 * self.manual_read / self.manual_total, 1)

    @property
    def recorded_read_rate(self) -> Optional[float]:
        if self.recorded_read is None or self.recorded_total == 0:
            return None
        return round(100.0 * self.recorded_read / self.recorded_total, 1)

    def to_dict(self) -> Dict[str, Any]:
        return {
            'manualTotal': self.manual_total, 'recordedTotal': self.recorded_total,
            'countError': self.count_error, 'countErrorPct': self.count_error_pct,
            'paired': self.paired, 'matched': self.matched, 'missed': self.missed, 'extra': self.extra,
            'directionChecked': self.direction_checked, 'directionWrong': self.direction_wrong,
            'manualRead': self.manual_read, 'recordedRead': self.recorded_read,
            'manualReadRate': self.manual_read_rate, 'recordedReadRate': self.recorded_read_rate,
            'readChecked': self.read_checked, 'readAgree': self.read_agree,
            'targetReadRate': TARGET_READ_RATE,
            'meetsTargetManual': None if self.manual_read_rate is None else self.manual_read_rate >= TARGET_READ_RATE,
            'meetsTargetRecorded': (None if self.recorded_read_rate is None
                                    else self.recorded_read_rate >= TARGET_READ_RATE),
            'notes': list(self.notes),
        }


# ---------------------------------------------------------------------------
# Lectura de archivos
# ---------------------------------------------------------------------------
def parse_instant(text: str, *, day: Optional[date] = None, clip_start: Optional[datetime] = None) -> float:
    """ISO 8601 con zona -> epoch s. `HH:MM:SS` (reloj de Chile, con `day`) o segundos de video (con `clip_start`)."""
    raw = text.strip()
    if not raw:
        raise ValueError('hora vacia')
    try:
        parsed = datetime.fromisoformat(raw.replace('Z', '+00:00'))
        if parsed.tzinfo is None:
            raise ValueError('la hora ISO necesita zona (p. ej. -03:00 o Z)')
        return parsed.timestamp()
    except ValueError as iso_error:
        if ':' in raw:
            if day is None:
                raise ValueError(f'"{raw}": una hora HH:MM:SS necesita --date') from iso_error
            parts = [int(p) for p in raw.split(':')]
            while len(parts) < 3:
                parts.append(0)
            clock = time(parts[0], parts[1], parts[2])
            return datetime.combine(day, clock, tzinfo=ZoneInfo(CHILE)).timestamp()
        try:
            seconds = float(raw)
        except ValueError:
            raise ValueError(f'hora no reconocida: "{raw}"') from iso_error
        if clip_start is None:
            raise ValueError(f'"{raw}": segundos de video necesitan --clip-start') from iso_error
        return (clip_start + timedelta(seconds=seconds)).timestamp()


def norm_direction(value: Any) -> Optional[str]:
    text = str(value or '').strip().lower()
    if text in _ENTRY:
        return 'entry'
    if text in _EXIT:
        return 'exit'
    return None


def norm_bool(value: Any) -> Optional[bool]:
    text = str(value if value is not None else '').strip().lower()
    if text in _YES:
        return True
    if text in _NO:
        return False
    return None


def load_recorded(path: Path) -> List[Event]:
    """Cruces registrados desde la exportacion JSON o un CSV `crossedAt,direction,readBy`."""
    raw = path.read_text(encoding='utf-8-sig')
    rows: List[Dict[str, Any]]
    if path.suffix.lower() == '.json':
        data = json.loads(raw)
        rows = data['rows'] if isinstance(data, dict) else data
    else:
        rows = list(csv.DictReader(raw.splitlines()))
    events: List[Event] = []
    for row in rows:
        read_by = str(row.get('readBy') or '').strip()
        events.append(Event(
            at=parse_instant(str(row['crossedAt'])),
            direction=norm_direction(row.get('direction')),
            plate_read=None if not read_by else read_by != 'none',
        ))
    return sorted(events, key=lambda e: e.at)


def load_manual(path: Path, *, day: Optional[date], clip_start: Optional[datetime]) -> List[Event]:
    """Conteo manual: CSV `hora,sentido,patente_leida`."""
    reader = csv.DictReader(path.read_text(encoding='utf-8-sig').splitlines())
    events: List[Event] = []
    for line, row in enumerate(reader, start=2):
        if not (row.get('hora') or '').strip():
            continue
        try:
            at = parse_instant(row['hora'], day=day, clip_start=clip_start)
        except ValueError as error:
            raise ValueError(f'{path.name} linea {line}: {error}') from error
        events.append(Event(at, norm_direction(row.get('sentido')), norm_bool(row.get('patente_leida'))))
    return sorted(events, key=lambda e: e.at)


# ---------------------------------------------------------------------------
# Comparacion
# ---------------------------------------------------------------------------
def within(events: Sequence[Event], window: Optional[Tuple[float, float]]) -> List[Event]:
    if window is None:
        return list(events)
    lo, hi = window
    return [e for e in events if lo <= e.at <= hi]


def pair_events(manual: Sequence[Event], recorded: Sequence[Event],
                tolerance: float) -> List[Tuple[int, int]]:
    """Emparejamiento 1 a 1 voraz por cercania: cada par (i manual, j registrado) a <= `tolerance` s.

    Se ordenan TODOS los pares candidatos por distancia y se toman los mas cercanos primero
    sin repetir ninguno de los dos lados (no depende del orden de entrada)."""
    candidates = sorted(
        (abs(m.at - r.at), i, j)
        for i, m in enumerate(manual) for j, r in enumerate(recorded)
        if abs(m.at - r.at) <= tolerance
    )
    used_m: set = set()
    used_r: set = set()
    pairs: List[Tuple[int, int]] = []
    for _distance, i, j in candidates:
        if i in used_m or j in used_r:
            continue
        used_m.add(i)
        used_r.add(j)
        pairs.append((i, j))
    return sorted(pairs)


def compare(manual: Sequence[Event], recorded: Sequence[Event], *,
            tolerance: float = DEFAULT_TOLERANCE_SECONDS,
            window: Optional[Tuple[float, float]] = None) -> Audit:
    """Compara el conteo manual con los cruces registrados (ambos dentro de la ventana)."""
    manual = within(manual, window)
    recorded = within(recorded, window)
    known_manual = [e.plate_read for e in manual if e.plate_read is not None]
    known_recorded = [e.plate_read for e in recorded if e.plate_read is not None]
    audit = Audit(
        manual_total=len(manual), recorded_total=len(recorded),
        manual_read=sum(1 for v in known_manual if v) if len(known_manual) == len(manual) and manual else None,
        recorded_read=sum(1 for v in known_recorded if v) if len(known_recorded) == len(recorded) and recorded else None,
        paired=True, window=window,
    )
    pairs = pair_events(manual, recorded, tolerance)
    audit.matched = len(pairs)
    audit.missed = len(manual) - len(pairs)
    audit.extra = len(recorded) - len(pairs)
    for i, j in pairs:
        m, r = manual[i], recorded[j]
        if m.direction and r.direction:
            audit.direction_checked += 1
            audit.direction_wrong += int(m.direction != r.direction)
        if m.plate_read is not None and r.plate_read is not None:
            audit.read_checked += 1
            audit.read_agree += int(m.plate_read == r.plate_read)
    if audit.manual_read is None and manual:
        audit.notes.append('El conteo manual no anota patente_leida en todas las filas: no hay % de lectura real.')
    return audit


def compare_totals(manual_total: int, manual_read: Optional[int], recorded: Sequence[Event], *,
                   window: Optional[Tuple[float, float]] = None) -> Audit:
    """Comparacion solo de totales (sin emparejar vehiculo a vehiculo)."""
    recorded = within(recorded, window)
    known = [e.plate_read for e in recorded if e.plate_read is not None]
    audit = Audit(
        manual_total=manual_total, recorded_total=len(recorded), manual_read=manual_read,
        recorded_read=sum(1 for v in known if v) if recorded and len(known) == len(recorded) else None,
        paired=False, window=window,
    )
    audit.notes.append('Solo totales: sin emparejar vehiculo a vehiculo no se pueden separar faltantes de sobrantes.')
    return audit


def format_report(audit: Audit) -> str:
    lines = ['Auditoria del conteo de vehiculos y de la lectura de patentes', '']
    if audit.window:
        local = ZoneInfo(CHILE)
        fmt = '%Y-%m-%d %H:%M:%S'
        lines.append('Ventana: {} -> {} (Chile)'.format(
            datetime.fromtimestamp(audit.window[0], local).strftime(fmt),
            datetime.fromtimestamp(audit.window[1], local).strftime(fmt)))
    lines.append(f'Vehiculos contados a mano:       {audit.manual_total}')
    lines.append(f'Cruces registrados por sistema:  {audit.recorded_total}')
    pct = audit.count_error_pct
    lines.append(f'Error del conteo automatico:     {audit.count_error:+d}'
                 + ('' if pct is None else f' ({pct:+.1f} % del conteo manual)'))
    if audit.paired:
        lines.append(f'Emparejados: {audit.matched} | faltantes (no registrados): {audit.missed} | '
                     f'sobrantes (registrados sin vehiculo): {audit.extra}')
        if audit.direction_checked:
            lines.append(f'Sentido: {audit.direction_checked - audit.direction_wrong}/{audit.direction_checked} acertados')
        if audit.read_checked:
            lines.append(f'Lectura de patente: coinciden {audit.read_agree}/{audit.read_checked} de los emparejados')
    lines.append('')
    fmt_rate = (lambda v: 'sin dato' if v is None else f'{v:.1f} %')
    lines.append(f'% de lectura REAL (segun lo anotado): {fmt_rate(audit.manual_read_rate)}')
    lines.append(f'% de lectura que reporta el sistema:   {fmt_rate(audit.recorded_read_rate)}')
    lines.append(f'Meta de tesis (diurna): >= {TARGET_READ_RATE:.0f} %')
    for note in audit.notes:
        lines.append(f'Nota: {note}')
    return '\n'.join(lines)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def _window(args: argparse.Namespace) -> Optional[Tuple[float, float]]:
    if bool(args.from_) != bool(args.to):
        raise SystemExit('--from y --to van juntos')
    if not args.from_:
        return None
    lo, hi = parse_instant(args.from_), parse_instant(args.to)
    if hi <= lo:
        raise SystemExit('--to debe ser posterior a --from')
    return lo, hi


def main(argv: Optional[Sequence[str]] = None) -> int:
    ap = argparse.ArgumentParser(description='Compara un conteo manual de vehiculos con los cruces registrados.')
    ap.add_argument('--crossings', required=True, type=Path,
                    help='exportacion JSON de plate-read-rate/detailed o CSV crossedAt,direction,readBy')
    ap.add_argument('--manual', type=Path, help='CSV hora,sentido,patente_leida (un vehiculo por fila)')
    ap.add_argument('--manual-total', type=int, help='total contado a mano (sin emparejar)')
    ap.add_argument('--manual-read', type=int, help='de ellos, cuantos con patente legible (con --manual-total)')
    ap.add_argument('--from', dest='from_', help='inicio de la ventana auditada, ISO 8601 con zona')
    ap.add_argument('--to', help='fin de la ventana auditada, ISO 8601 con zona')
    ap.add_argument('--tolerance', type=float, default=DEFAULT_TOLERANCE_SECONDS,
                    help='segundos de diferencia maxima para emparejar (default %(default)s)')
    ap.add_argument('--date', help='YYYY-MM-DD para las horas HH:MM:SS del conteo manual (Chile)')
    ap.add_argument('--clip-start', help='ISO 8601 con zona del inicio del video, si la hora son segundos de video')
    ap.add_argument('--json', action='store_true', help='imprimir el resultado como JSON')
    args = ap.parse_args(argv)

    if bool(args.manual) == (args.manual_total is not None):
        ap.error('indica --manual O --manual-total (una de las dos)')
    if args.manual_read is not None and args.manual_total is None:
        ap.error('--manual-read va con --manual-total')
    if args.manual_total is not None and args.manual_total < 0:
        ap.error('--manual-total no puede ser negativo')
    if args.manual_read is not None and not 0 <= args.manual_read <= (args.manual_total or 0):
        ap.error('--manual-read debe estar entre 0 y --manual-total')
    if args.tolerance <= 0:
        ap.error('--tolerance debe ser positiva')

    window = _window(args)
    recorded = load_recorded(args.crossings)
    if args.manual:
        day = date.fromisoformat(args.date) if args.date else None
        clip_start = None
        if args.clip_start:
            clip_start = datetime.fromisoformat(args.clip_start.replace('Z', '+00:00'))
            if clip_start.tzinfo is None:
                clip_start = clip_start.replace(tzinfo=timezone.utc)
        audit = compare(load_manual(args.manual, day=day, clip_start=clip_start), recorded,
                        tolerance=args.tolerance, window=window)
    else:
        audit = compare_totals(args.manual_total, args.manual_read, recorded, window=window)

    print(json.dumps(audit.to_dict(), ensure_ascii=False, indent=2) if args.json else format_report(audit))
    return 0


if __name__ == '__main__':
    sys.exit(main())
