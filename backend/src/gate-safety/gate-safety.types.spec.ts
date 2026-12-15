import {
  approvalGateWarningText,
  GATE_HOLD_REASON_PREFIXES,
  HELD_START_SUFFIX_PATTERN,
  heldOpenOutcomeText,
  heldOpenStartText,
  type HeldOpenOutcome,
} from './gate-safety.types';

describe('textos de trazabilidad del interlock (contrato con la interfaz)', () => {
  const outcomes: HeldOpenOutcome[] = [
    { kind: 'released', heldMs: 4000, commandId: 'c' },
    { kind: 'cancelled-timeout', heldMs: 30000 },
    { kind: 'cancelled-no-signal', heldMs: 30000 },
    { kind: 'failed', heldMs: 1200 },
    { kind: 'aborted', heldMs: 100 },
  ];

  it('todo texto empieza por uno de los 4 prefijos estables', () => {
    const texts = [
      heldOpenStartText(false),
      heldOpenStartText(true),
      ...outcomes.map(heldOpenOutcomeText),
    ];
    for (const text of texts) {
      expect(GATE_HOLD_REASON_PREFIXES.some((p) => text.startsWith(p))).toBe(
        true,
      );
    }
  });

  it('aviso de apertura humana: prefijo estable "Apertura con aviso" solo con occupied / no-signal', () => {
    expect(GATE_HOLD_REASON_PREFIXES).toContain('Apertura con aviso');
    expect(approvalGateWarningText('occupied')).toBe(
      'Apertura con aviso: había una persona en la puerta peatonal',
    );
    expect(approvalGateWarningText('no-signal')).toBe(
      'Apertura con aviso: sin señal de la cámara de seguridad del portón',
    );
    for (const status of ['clear', 'not-configured', undefined] as const) {
      expect(approvalGateWarningText(status)).toBeNull();
    }
    for (const status of ['occupied', 'no-signal'] as const) {
      const text = approvalGateWarningText(status) ?? '';
      expect(GATE_HOLD_REASON_PREFIXES.some((p) => text.startsWith(p))).toBe(
        true,
      );
    }
  });

  it('el patrón de reemplazo quita SOLO el sufijo de inicio de retención al final del reason', () => {
    const strip = (reason: string) =>
      reason.replace(new RegExp(HELD_START_SUFFIX_PATTERN), '');
    for (const joined of [false, true]) {
      expect(strip(`Visita ok - ${heldOpenStartText(joined)}`)).toBe(
        'Visita ok',
      );
    }
    // Un desenlace, o un texto agregado después, no se toca.
    const released =
      'Visita ok - Apertura retenida 4 s: persona en la puerta peatonal';
    expect(strip(released)).toBe(released);
    const later = `Visita ok - ${heldOpenStartText(false)} - Aprobado por conserje`;
    expect(strip(later)).toBe(later);
  });

  it('textos exactos', () => {
    expect(outcomes.map(heldOpenOutcomeText)).toEqual([
      'Apertura retenida 4 s: persona en la puerta peatonal',
      'Apertura cancelada: persona en la puerta peatonal durante 30 s',
      'Apertura cancelada: sin señal de la cámara de seguridad del portón',
      'Apertura fallida tras la espera: no se pudo emitir la orden al portón',
      'Apertura descartada: el servicio se reinició durante la espera',
    ]);
    expect(heldOpenStartText(false)).toBe(
      'Apertura retenida: persona en la puerta peatonal',
    );
    expect(heldOpenStartText(true)).toBe(
      'Apertura retenida: se abrirá junto con la anterior (persona en la puerta peatonal)',
    );
  });
});
