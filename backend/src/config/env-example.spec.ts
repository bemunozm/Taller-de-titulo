import { parse } from 'dotenv';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** `backend/.env.example` debe ser un `.env` válido: sin líneas sueltas fuera de comentario. */
describe('backend/.env.example', () => {
  const raw = readFileSync(join(__dirname, '..', '..', '.env.example'), 'utf8');
  const lines = raw.split(/\r?\n/);

  it('toda línea es vacía, un comentario o KEY=valor (ninguna línea suelta)', () => {
    const stray = lines
      .map((line, index) => ({ line, number: index + 1 }))
      .filter(
        ({ line }) =>
          line.trim() !== '' &&
          !line.trim().startsWith('#') &&
          !/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(line),
      );

    expect(stray).toEqual([]);
  });

  it('dotenv parsea todas las asignaciones, sin claves espurias', () => {
    const assigned = lines.filter((line) =>
      /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(line),
    );
    const parsed = parse(raw);

    expect(Object.keys(parsed)).toHaveLength(assigned.length);
    expect(Object.keys(parsed).every((key) => /^[A-Za-z_]\w*$/.test(key))).toBe(
      true,
    );
  });

  it('documenta las variables nuevas del módulo de apertura', () => {
    expect(raw).toContain('HUB_FIRMWARE_PUBLIC_KEYS');
    expect(raw).toContain('HUB_FIRMWARE_DIR');
    expect(raw).toContain('TRUST_PROXY');
  });

  it('documenta las variables del interlock del portón (gate-safety)', () => {
    expect(raw).toContain('GATE_SAFETY_STALE_MS');
    expect(raw).toContain('GATE_SAFETY_MAX_HOLD_MS');
    expect(raw).toContain('GATE_SAFETY_ON_NO_SIGNAL');
  });
});
