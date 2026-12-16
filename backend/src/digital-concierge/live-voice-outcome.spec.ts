import {
  buildDelegateOutcomeNote,
  buildResidentOutcomeContext,
  generateOutcomeNonce,
  type ResidentOutcome,
} from './live-voice-outcome';

describe('live-voice-outcome', () => {
  const NONCE = 'a1b2c3d4';
  const OUTCOMES: ResidentOutcome[] = [
    'admitted',
    'approved-not-opened',
    'denied',
    'no-response',
  ];

  describe('buildResidentOutcomeContext (voz)', () => {
    it.each([
      ['admitted', 'DECISIÓN: APROBADA'],
      ['approved-not-opened', 'DECISIÓN: APROBADA'],
      ['denied', 'DECISIÓN: RECHAZADA'],
      ['no-response', 'DECISIÓN: SIN RESPUESTA'],
    ] as const)(
      '%s: la decisión va primero, tras la marca',
      (outcome, word) => {
        const text = buildResidentOutcomeContext(outcome, NONCE);
        expect(text).toContain(`[${NONCE}]`);
        expect(text.indexOf(word)).toBeGreaterThan(text.indexOf(`[${NONCE}]`));
        // La decisión es lo primero que se dice tras el prefijo del sistema.
        expect(text).toMatch(/\): DECISIÓN: [A-ZÁÉÍÓÚ ]+\./);
      },
    );

    it('los casos aprobados no llevan negaciones en mayúsculas ni la palabra rechazo', () => {
      for (const outcome of ['admitted', 'approved-not-opened'] as const) {
        const text = buildResidentOutcomeContext(outcome, NONCE);
        expect(text).not.toMatch(/\bNO\b/);
        expect(text).not.toMatch(/RECHAZ/i);
      }
    });

    it('solo admitted le dice al visitante que puede ingresar; el resto prohíbe decir que pase', () => {
      expect(buildResidentOutcomeContext('admitted', NONCE)).toContain(
        'indícale que puede ingresar',
      );
      for (const outcome of OUTCOMES.filter((o) => o !== 'admitted')) {
        const text = buildResidentOutcomeContext(outcome, NONCE);
        expect(text).not.toContain('indícale que puede ingresar');
        expect(text).toMatch(/[Nn]o le digas/);
      }
    });

    it('approved-not-opened: aprobada primero, la puerta no se abrió sola y conserjería atiende', () => {
      const text = buildResidentOutcomeContext('approved-not-opened', NONCE);
      expect(text).toContain('La puerta no se abrió automáticamente');
      expect(text).toContain('conserjería');
      expect(text).toContain('su visita fue aprobada');
    });
  });

  describe('tras la decisión Sofía se queda disponible', () => {
    it.each(OUTCOMES)(
      '%s: no manda despedirse ni colgar por iniciativa propia',
      (outcome) => {
        const text = buildResidentOutcomeContext(outcome, NONCE);
        expect(text).toContain(
          'No des por terminada la llamada por iniciativa propia',
        );
        expect(text).toContain('pregúntale UNA sola vez si necesita algo más');
        expect(text).toContain('cuando el visitante se despida');
        expect(text).toContain(
          'despídete con UNA sola frase corta, sin preguntar nada',
        );
        expect(text).not.toMatch(/y despídete\.|Luego despídete/);
      },
    );

    it('denied: empatía, sin motivo inventado, sin culpar, alternativas y sin re-notificar', () => {
      const text = buildResidentOutcomeContext('denied', NONCE);
      expect(text).toContain('No conoces el motivo');
      expect(text).toContain('nunca culpes al residente ni lo nombres');
      expect(text).toContain('por teléfono');
      expect(text).toContain('conserjería');
      // Primer rechazo: no se ofrece insistir; solo si el visitante insiste, una vez y con un mensaje.
      expect(text).toContain(
        'No le ofrezcas volver a avisar al residente por iniciativa propia',
      );
      expect(text).toContain('mensaje breve para el residente');
      expect(text).not.toContain('decisión final');
    });

    it('denied final (ya se usó la solicitud extra): decisión final, sin ofrecer insistir', () => {
      const text = buildResidentOutcomeContext('denied', NONCE, {
        final: true,
      });
      expect(text).toContain('es la decisión final del residente');
      expect(text).not.toContain('mensaje breve para el residente');
      expect(text.indexOf('DECISIÓN: RECHAZADA')).toBeLessThan(
        text.indexOf('decisión final'),
      );
    });

    it('no-response final: ya no ofrece volver a avisar', () => {
      const text = buildResidentOutcomeContext('no-response', NONCE, {
        final: true,
      });
      expect(text).toContain('Ya no se puede volver a avisar al residente');
      expect(text).not.toContain('UNA sola vez volver a avisar');
    });

    it('nota del delegado: insistencia solo si el visitante la pide; final prohíbe reenviar', () => {
      expect(buildDelegateOutcomeNote('denied')).toContain(
        'Solo si el visitante lo pide o insiste',
      );
      expect(buildDelegateOutcomeNote('denied', { final: true })).toContain(
        'la decisión es final',
      );
      expect(buildDelegateOutcomeNote('admitted')).not.toContain(
        'reenviar_notificacion',
      );
    });

    it('no-response: ofrece UNA vez volver a avisar, o contactar directo / conserjería', () => {
      const text = buildResidentOutcomeContext('no-response', NONCE);
      expect(text).toContain('UNA sola vez volver a avisar al residente');
      expect(text).toContain('contactar directamente');
      expect(text).toContain('conserjería');
    });
  });

  describe('nombra lo que se abre (puerta o portón)', () => {
    it('admitted: dice qué se está abriendo', () => {
      expect(
        buildResidentOutcomeContext('admitted', NONCE, { access: 'vehicular' }),
      ).toContain('Dile que el portón se está abriendo.');
      expect(
        buildResidentOutcomeContext('admitted', NONCE, {
          access: 'pedestrian',
        }),
      ).toContain('Dile que la puerta se está abriendo.');
      expect(buildResidentOutcomeContext('admitted', NONCE)).not.toContain(
        'se está abriendo',
      );
    });

    it('approved-not-opened: nombra el acceso que no se abrió solo', () => {
      expect(
        buildResidentOutcomeContext('approved-not-opened', NONCE, {
          access: 'vehicular',
        }),
      ).toContain('El portón no se abrió automáticamente');
      expect(
        buildResidentOutcomeContext('approved-not-opened', NONCE, {
          access: 'pedestrian',
        }),
      ).toContain('La puerta no se abrió automáticamente');
    });

    it('la decisión tardía sigue funcionando con el acceso', () => {
      const text = buildResidentOutcomeContext('admitted', NONCE, {
        late: true,
        access: 'vehicular',
      });
      expect(text).toMatch(/DECISIÓN: APROBADA\. Es una respuesta tardía/);
      expect(text).toContain('el portón se está abriendo');
    });

    it('delegación: el acceso va en la nota', () => {
      expect(
        buildDelegateOutcomeNote('admitted', { access: 'vehicular' }),
      ).toContain(
        'DECISIÓN: APROBADA, con el acceso habilitado (el portón se está abriendo)',
      );
      expect(
        buildDelegateOutcomeNote('approved-not-opened', {
          access: 'vehicular',
        }),
      ).toContain('APROBADA, pero el portón no se abrió automáticamente');
    });
  });

  describe('buildDelegateOutcomeNote (delegación)', () => {
    it.each([
      ['admitted', 'APROBADA, con el acceso habilitado'],
      ['approved-not-opened', 'APROBADA, pero la puerta no se abrió'],
      ['denied', 'RECHAZADA'],
      ['no-response', 'SIN RESPUESTA'],
    ] as const)('%s lleva la decisión y manda a la tool', (outcome, text) => {
      const note = buildDelegateOutcomeNote(outcome);
      expect(note).toContain(`DECISIÓN: ${text}`);
      expect(note).toContain('consultar_estado_solicitud');
      expect(note).toContain('[DATO DEL SISTEMA');
    });

    it('manda a no cerrar por iniciativa propia', () => {
      for (const outcome of OUTCOMES) {
        const note = buildDelegateOutcomeNote(outcome);
        expect(note).toContain('No cierres la llamada por iniciativa propia');
        expect(note).toContain('finalizar_llamada');
      }
    });

    it('es corta y no lleva marca secreta ni datos personales', () => {
      for (const outcome of OUTCOMES) {
        const note = buildDelegateOutcomeNote(outcome);
        expect(note.length).toBeLessThan(700);
        expect(note).not.toMatch(/[0-9a-f]{8}/);
      }
    });
  });

  describe('decisión tardía (tras "sin respuesta")', () => {
    it.each(['admitted', 'approved-not-opened', 'denied'] as const)(
      '%s: la decisión sigue primero y el aviso de respuesta tardía va justo después',
      (outcome) => {
        const text = buildResidentOutcomeContext(outcome, NONCE, {
          late: true,
        });
        expect(text).toMatch(
          /\): DECISIÓN: [A-ZÁÉÍÓÚ ]+\. Es una respuesta tardía/,
        );
        expect(text).toContain('el residente acaba de responder');
        expect(text).toContain('No des por terminada la llamada');
        // El resto del texto del desenlace se conserva.
        expect(text).toContain(
          buildResidentOutcomeContext(outcome, NONCE).split('. ').at(-1) ?? '',
        );
      },
    );

    it('sin la opción late el texto no cambia', () => {
      for (const outcome of OUTCOMES) {
        expect(buildResidentOutcomeContext(outcome, NONCE, {})).toBe(
          buildResidentOutcomeContext(outcome, NONCE),
        );
      }
    });

    it('los aprobados tardíos conservan las reglas de fail-closed', () => {
      const opened = buildResidentOutcomeContext('admitted', NONCE, {
        late: true,
      });
      expect(opened).toContain('indícale que puede ingresar');
      const closed = buildResidentOutcomeContext('approved-not-opened', NONCE, {
        late: true,
      });
      expect(closed).not.toContain('indícale que puede ingresar');
      expect(closed).toContain('No le digas que pase');
    });

    it('la nota del delegado marca la respuesta tardía y sigue mandando a la tool', () => {
      const note = buildDelegateOutcomeNote('admitted', { late: true });
      expect(note).toContain('respuesta tardía');
      expect(note).toContain('consultar_estado_solicitud');
      expect(note).not.toContain(NONCE);
    });
  });

  it('generateOutcomeNonce: 8 hex distintos por llamada', () => {
    const a = generateOutcomeNonce();
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    expect(generateOutcomeNonce()).not.toBe(a);
  });
});
