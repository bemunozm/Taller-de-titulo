import {
  WORKER_MISSING,
  deriveCameraState,
  judgeWorker,
  summarizeFunction,
  type CameraStateInput,
  type FunctionReport,
} from './camera-status';

const OFF: FunctionReport = { enabled: false, worker: null };
const on = (worker: string | null): FunctionReport => ({
  enabled: true,
  worker,
});

function input(overrides: Partial<CameraStateInput> = {}): CameraStateInput {
  return {
    active: true,
    registrationTracked: true,
    registeredInMediamtx: true,
    ready: false,
    plates: OFF,
    guardian: OFF,
    ...overrides,
  };
}

describe('judgeWorker', () => {
  it.each(['running', 'starting', 'pending'])('%s es sano', (status) => {
    expect(judgeWorker(status)).toBe('healthy');
  });

  it.each(['restarting', 'failed', 'stopped', 'stopping', WORKER_MISSING])(
    '%s es falla',
    (status) => {
      expect(judgeWorker(status)).toBe('unhealthy');
    },
  );

  it('sin dato (manager caído) o estado desconocido no es falla', () => {
    expect(judgeWorker(null)).toBe('unknown');
    expect(judgeWorker('algo-nuevo')).toBe('unknown');
  });
});

describe('deriveCameraState', () => {
  it('disabled: la cámara no está activa, aunque tenga todo lo demás', () => {
    expect(
      deriveCameraState(
        input({ active: false, ready: true, plates: on('running') }),
      ),
    ).toBe('disabled');
  });

  it('disabled gana a unregistered', () => {
    expect(
      deriveCameraState(input({ active: false, registeredInMediamtx: false })),
    ).toBe('disabled');
  });

  it('unregistered: activa y sin registrar, cuando el registro se rastrea', () => {
    expect(
      deriveCameraState(input({ registeredInMediamtx: false, ready: true })),
    ).toBe('unregistered');
  });

  it('sin rastrear el registro (CAMERAS_REGISTER_IN_MEDIAMTX apagado) "sin registrar" no aplica', () => {
    expect(
      deriveCameraState(
        input({ registrationTracked: false, registeredInMediamtx: false }),
      ),
    ).toBe('idle');
  });

  it.each(['restarting', 'failed', 'stopped', WORKER_MISSING])(
    'degraded: una función encendida con worker %s',
    (status) => {
      expect(deriveCameraState(input({ plates: on(status) }))).toBe('degraded');
      expect(deriveCameraState(input({ guardian: on(status) }))).toBe(
        'degraded',
      );
    },
  );

  it('degraded gana a working: una función cae aunque la otra corra y alguien mire', () => {
    expect(
      deriveCameraState(
        input({
          plates: on('running'),
          guardian: on('failed'),
          ready: true,
        }),
      ),
    ).toBe('degraded');
  });

  it('una función APAGADA con worker caído no degrada la cámara', () => {
    expect(
      deriveCameraState(
        input({ plates: { enabled: false, worker: 'failed' } }),
      ),
    ).toBe('idle');
  });

  it.each(['running', 'starting', 'pending'])(
    'working: todas las funciones encendidas en %s',
    (status) => {
      expect(
        deriveCameraState(
          input({ plates: on(status), guardian: on('running') }),
        ),
      ).toBe('working');
    },
  );

  it('working: alguien mira (ready) aunque no haya análisis', () => {
    expect(deriveCameraState(input({ ready: true }))).toBe('working');
  });

  it('idle: solo video y nadie mirando; ready null (MediaMTX sin respuesta) tampoco es falla', () => {
    expect(deriveCameraState(input({ ready: false }))).toBe('idle');
    expect(deriveCameraState(input({ ready: null }))).toBe('idle');
  });

  it('manager caído (worker null): ni degraded ni working por workers; decide ready', () => {
    expect(deriveCameraState(input({ plates: on(null) }))).toBe('idle');
    expect(deriveCameraState(input({ plates: on(null), ready: true }))).toBe(
      'working',
    );
  });

  it('una función sana y otra sin dato no alcanza para working por workers', () => {
    expect(
      deriveCameraState(input({ plates: on('running'), guardian: on(null) })),
    ).toBe('idle');
  });
});

describe('summarizeFunction', () => {
  it('manager sin configurar -> disabled; caído -> down (sin contar cámaras)', () => {
    expect(summarizeFunction('disabled', [on(null)])).toEqual({
      status: 'disabled',
      stopped: 0,
    });
    expect(summarizeFunction('down', [on(null), on(null)])).toEqual({
      status: 'down',
      stopped: 0,
    });
  });

  it('manager sano sin cámaras con la función encendida -> disabled', () => {
    expect(summarizeFunction('ok', [OFF, OFF])).toEqual({
      status: 'disabled',
      stopped: 0,
    });
    expect(summarizeFunction('ok', [])).toEqual({
      status: 'disabled',
      stopped: 0,
    });
  });

  it('todas sanas -> ok', () => {
    expect(
      summarizeFunction('ok', [on('running'), on('starting'), OFF]),
    ).toEqual({ status: 'ok', stopped: 0 });
  });

  it('algunas caídas -> degraded con la cuenta; todas -> down', () => {
    expect(
      summarizeFunction('ok', [
        on('running'),
        on('failed'),
        on(WORKER_MISSING),
      ]),
    ).toEqual({ status: 'degraded', stopped: 2 });
    expect(summarizeFunction('ok', [on('failed'), on('restarting')])).toEqual({
      status: 'down',
      stopped: 2,
    });
  });
});
