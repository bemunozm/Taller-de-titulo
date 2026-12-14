import { Logger } from '@nestjs/common';
import { createServer, type Server } from 'http';
import { armShutdownWatchdog } from './shutdown-watchdog';
import {
  isShutdownRequested,
  resetShutdownRequestedForTests,
} from './shutdown-state';

const SIGNALS: NodeJS.Signals[] = ['SIGTERM', 'SIGINT'];

describe('armShutdownWatchdog', () => {
  let saved: Map<NodeJS.Signals, NodeJS.SignalsListener[]>;
  let exit: jest.SpyInstance;
  let server: Server;

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    exit = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    // Los listeners de señales del runner no deben correr con la señal de prueba.
    saved = new Map(
      SIGNALS.map((signal) => [signal, process.listeners(signal)]),
    );
    SIGNALS.forEach((signal) => process.removeAllListeners(signal));
    resetShutdownRequestedForTests();
    server = createServer((_req, res) => res.end('ok'));
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve()),
    );
  });

  afterEach(async () => {
    SIGNALS.forEach((signal) => {
      process.removeAllListeners(signal);
      saved.get(signal)?.forEach((listener) => process.on(signal, listener));
    });
    exit.mockRestore();
    resetShutdownRequestedForTests();
    jest.useRealTimers();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('antes de la señal no marca nada ni toca el servidor', () => {
    armShutdownWatchdog(1_000, server);

    expect(isShutdownRequested()).toBe(false);
    expect(server.listening).toBe(true);
  });

  it.each(SIGNALS)(
    'al recibir %s marca el apagado y deja de aceptar conexiones en el acto',
    (signal) => {
      armShutdownWatchdog(1_000, server);

      process.emit(signal, signal);

      expect(isShutdownRequested()).toBe(true);
      expect(server.listening).toBe(false);
    },
  );

  it('corre antes que los listeners registrados después (los hooks de Nest)', () => {
    armShutdownWatchdog(1_000, server);
    let seenByLaterListener: boolean | null = null;
    process.once('SIGTERM', () => {
      seenByLaterListener = isShutdownRequested();
    });

    process.emit('SIGTERM', 'SIGTERM');

    expect(seenByLaterListener).toBe(true);
  });

  it('sin servidor solo marca el apagado', () => {
    armShutdownWatchdog(1_000);

    process.emit('SIGTERM', 'SIGTERM');

    expect(isShutdownRequested()).toBe(true);
    expect(server.listening).toBe(true);
  });

  it('fuerza la salida con código 1 si el cierre no termina a tiempo, y no antes', () => {
    const logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    armShutdownWatchdog(1_000, server);
    process.emit('SIGTERM', 'SIGTERM');

    jest.advanceTimersByTime(999);
    expect(exit).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('SIGTERM'));
    logged.mockRestore();
  });
});
