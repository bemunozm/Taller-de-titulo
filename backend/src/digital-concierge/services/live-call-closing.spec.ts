import {
  closingThresholdsFrom,
  type ClosingCause,
  LiveCallClosing,
  type LiveCallClosingHooks,
} from './live-call-closing';

describe('LiveCallClosing', () => {
  let hooks: jest.Mocked<LiveCallClosingHooks>;
  let closing: LiveCallClosing;
  let t0: number;
  const tl = (): number => Date.now() - t0;

  function sofia(durationMs: number): void {
    const start = tl();
    closing.onSofiaOutput(start, start + durationMs);
  }
  function visitor(text: string, durationMs = 500): void {
    const start = tl();
    closing.onVisitorTranscript(text, start, start + durationMs);
  }

  beforeEach(() => {
    jest.useFakeTimers();
    hooks = {
      now: jest.fn(() => Date.now()),
      startTimer: jest.fn((callback: () => void, delayMs: number) =>
        setTimeout(callback, delayMs),
      ),
      sendFarewellInstruction: jest.fn(),
      revokeFarewellInstruction: jest.fn(),
      emitClosing: jest.fn(),
      emitClosingCancelled: jest.fn(),
      hangUp: jest.fn(),
    };
    closing = new LiveCallClosing(
      closingThresholdsFrom({
        postOutcomeIdleSeconds: 12,
        postOutcomeMaxSeconds: 90,
        hangupDelayMs: 6000,
      }),
      hooks,
    );
    closing.onSessionStarted();
    t0 = Date.now();
  });

  afterEach(() => {
    closing.dispose();
    jest.useRealTimers();
  });

  it('umbrales: rechazo/sin respuesta y weak nunca superan lo configurado', () => {
    expect(
      closingThresholdsFrom({
        postOutcomeIdleSeconds: 5,
        postOutcomeMaxSeconds: 40,
        hangupDelayMs: 0,
      }),
    ).toEqual({
      approvedIdleMs: 5000,
      negativeIdleMs: 5000,
      weakIdleMs: 5000,
      approvedMaxMs: 40_000,
      negativeMaxMs: 40_000,
      toolBackupMs: 0,
    });
  });

  it('un fragmento rezagado del turno anterior no abre un turno nuevo (no cancela el cierre)', () => {
    closing.onOutcomeDelivered('admitted');
    sofia(1000);
    jest.advanceTimersByTime(1000);
    visitor('chao', 500);
    jest.advanceTimersByTime(900);
    expect(hooks.emitClosing).toHaveBeenCalledTimes(1);
    // Llega tarde un pedazo del mismo "chao" (rango ya cerrado).
    closing.onVisitorTranscript(' gracias', 0, 400);
    expect(hooks.emitClosingCancelled).not.toHaveBeenCalled();
    expect(closing.isWrapping()).toBe(true);
  });

  it('volver a esperar al residente cancela el cierre y no deja timers de cierre', () => {
    closing.onOutcomeDelivered('denied');
    sofia(1000);
    jest.advanceTimersByTime(1000);
    visitor('chao');
    jest.advanceTimersByTime(900);
    expect(closing.isWrapping()).toBe(true);
    closing.onAwaitingAgain();
    expect(hooks.emitClosingCancelled).toHaveBeenCalledTimes(1);
    expect(closing.isWrapping()).toBe(false);
    jest.advanceTimersByTime(600_000);
    expect(hooks.hangUp).not.toHaveBeenCalled();
    // La cancelación por volver a esperar no cuenta como despedida cancelada.
    expect(closing.cancelledCount()).toBe(0);
  });

  it('el nuevo desenlace tras volver a esperar entra de nuevo en fase de cierre con sus umbrales', () => {
    closing.onOutcomeDelivered('denied');
    closing.onAwaitingAgain();
    closing.onOutcomeDelivered('admitted');
    sofia(1000);
    jest.advanceTimersByTime(1000 + 12_000 - 1);
    expect(hooks.emitClosing).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(hooks.emitClosing).toHaveBeenCalledWith('silence', 8000, true);
  });

  it('cancelar un cierre con despedida pedida la revoca explícitamente (las instrucciones se acumulan)', () => {
    closing.onOutcomeDelivered('admitted');
    sofia(1000);
    jest.advanceTimersByTime(1000);
    visitor('chao');
    jest.advanceTimersByTime(900);
    expect(hooks.sendFarewellInstruction).toHaveBeenCalledTimes(1);
    visitor('espera, una pregunta');
    expect(hooks.emitClosingCancelled).toHaveBeenCalledTimes(1);
    expect(hooks.revokeFarewellInstruction).toHaveBeenCalledTimes(1);
  });

  it('pasar a la segunda ronda con una despedida pedida también la revoca, una sola vez', () => {
    closing.onOutcomeDelivered('denied');
    sofia(1000);
    jest.advanceTimersByTime(1000);
    visitor('chao');
    jest.advanceTimersByTime(900);
    closing.onAwaitingAgain();
    expect(hooks.revokeFarewellInstruction).toHaveBeenCalledTimes(1);
    closing.onAwaitingAgain();
    expect(hooks.revokeFarewellInstruction).toHaveBeenCalledTimes(1);
  });

  it('sin despedida pedida (Sofía ya hablaba) no se revoca nada', () => {
    closing.onOutcomeDelivered('admitted');
    sofia(1000);
    jest.advanceTimersByTime(1000);
    visitor('chao', 500);
    jest.advanceTimersByTime(600);
    sofia(3000);
    visitor('oye');
    expect(hooks.emitClosingCancelled).toHaveBeenCalledTimes(1);
    expect(hooks.revokeFarewellInstruction).not.toHaveBeenCalled();
  });

  it('dispose limpia todos los temporizadores y nada dispara después', () => {
    closing.onOutcomeDelivered('admitted');
    sofia(2000);
    visitor('hola');
    closing.dispose();
    expect(jest.getTimerCount()).toBe(0);
    closing.onVisitorTranscript('chao', tl(), tl() + 100);
    closing.onSofiaOutput(tl(), tl() + 100);
    jest.advanceTimersByTime(600_000);
    expect(hooks.hangUp).not.toHaveBeenCalled();
    expect(hooks.emitClosing).not.toHaveBeenCalled();
  });

  it('cuelga una sola vez y deja de tener timers', () => {
    closing.onOutcomeDelivered('admitted');
    sofia(1000);
    jest.advanceTimersByTime(1000);
    visitor('chao');
    jest.advanceTimersByTime(900 + 8000);
    expect(hooks.hangUp).toHaveBeenCalledTimes(1);
    expect(hooks.hangUp).toHaveBeenCalledWith<[ClosingCause]>('farewell');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('el tope no se cancela con habla del visitante y espera a que cierre su turno en la gracia', () => {
    closing.onOutcomeDelivered('admitted');
    // Conversación continua hasta el tope (90 s).
    for (let elapsed = 0; elapsed < 90_000; elapsed += 5000) {
      visitor('una pregunta');
      jest.advanceTimersByTime(5000);
    }
    expect(hooks.emitClosing).toHaveBeenCalledTimes(1);
    expect(hooks.emitClosing).toHaveBeenLastCalledWith('max', 8000, true);
    sofia(1000);
    jest.advanceTimersByTime(1000);
    // Habla del visitante justo cuando arranca la gracia.
    visitor('espera', 2000);
    jest.advanceTimersByTime(1200);
    expect(hooks.hangUp).not.toHaveBeenCalled();
    expect(hooks.emitClosingCancelled).not.toHaveBeenCalled();
    // Cierra su turno (900 ms sin deltas): ahí se re-evalúa la gracia.
    jest.advanceTimersByTime(900 + 1200);
    expect(hooks.hangUp).toHaveBeenCalledWith('post_outcome_max');
  });

  describe('traspaso a llamada directa', () => {
    it('cuelga al terminar Sofía la frase (sin evento closing) y la causa es direct_call', () => {
      closing.onDirectCallHandoff();
      expect(closing.isWrapping()).toBe(true);
      expect(closing.closingCause()).toBe('direct_call');
      sofia(1500);
      jest.advanceTimersByTime(1500 + 1200 + 1);
      expect(hooks.hangUp).toHaveBeenCalledWith('direct_call');
      expect(hooks.emitClosing).not.toHaveBeenCalled();
      expect(hooks.sendFarewellInstruction).not.toHaveBeenCalled();
    });

    it('no es cancelable: el visitante hablando no lo detiene; respaldo duro de 8 s', () => {
      closing.onDirectCallHandoff();
      visitor('aló, ¿hola?');
      jest.advanceTimersByTime(7999);
      expect(hooks.hangUp).not.toHaveBeenCalled();
      expect(hooks.emitClosingCancelled).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(hooks.hangUp).toHaveBeenCalledTimes(1);
    });

    it('desde la fase de cierre de un desenlace: anula sus timers y cuelga una sola vez', () => {
      closing.onOutcomeDelivered('no-response');
      closing.onDirectCallHandoff();
      jest.advanceTimersByTime(120_000);
      expect(hooks.hangUp).toHaveBeenCalledTimes(1);
      expect(hooks.hangUp).toHaveBeenCalledWith('direct_call');
    });

    it('tras dispose no hace nada', () => {
      closing.dispose();
      closing.onDirectCallHandoff();
      jest.advanceTimersByTime(10_000);
      expect(hooks.hangUp).not.toHaveBeenCalled();
    });
  });
});
