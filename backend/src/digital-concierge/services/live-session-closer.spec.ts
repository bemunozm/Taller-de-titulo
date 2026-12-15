import { Logger } from '@nestjs/common';
import type { LiveVoiceConfig } from '../live-voice.config';
import { LiveSessionCloser } from './live-session-closer';
import type { SidebandConnection } from './sideband-connection';

const API_KEY = 'sk-closer-secret';

class FakeConnection implements SidebandConnection {
  isOpen = false;
  readonly sent: Array<Record<string, unknown>> = [];
  closed = false;
  private openListener: () => void = () => undefined;
  private messageListener: (raw: string) => void = () => undefined;
  private closeListener: () => void = () => undefined;
  private errorListener: (message: string) => void = () => undefined;

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {
    this.closed = true;
  }
  onOpen(listener: () => void): void {
    this.openListener = listener;
  }
  onMessage(listener: (raw: string) => void): void {
    this.messageListener = listener;
  }
  onClose(listener: () => void): void {
    this.closeListener = listener;
  }
  onError(listener: (message: string) => void): void {
    this.errorListener = listener;
  }
  open(): void {
    this.isOpen = true;
    this.openListener();
  }
  receive(event: Record<string, unknown>): void {
    this.messageListener(JSON.stringify(event));
  }
  fail(): void {
    this.errorListener('boom');
  }
  drop(): void {
    this.closeListener();
  }
}

describe('LiveSessionCloser', () => {
  const config = {
    apiBaseUrl: 'https://api.openai.test',
    apiKey: API_KEY,
  } as unknown as LiveVoiceConfig;
  let connection: FakeConnection;
  let factory: jest.Mock;
  let closer: LiveSessionCloser;

  beforeEach(() => {
    jest.useFakeTimers();
    connection = new FakeConnection();
    factory = jest.fn().mockReturnValue(connection);
    closer = new LiveSessionCloser(config, factory);
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('abre un sideband efímero, manda session.close y termina al recibir session.closed', async () => {
    const done = closer.close('live_u2_abc');
    expect(factory).toHaveBeenCalledWith(
      'wss://api.openai.test/v1/live/sessions/live_u2_abc/attach',
      API_KEY,
    );
    connection.open();
    expect(connection.sent).toHaveLength(1);
    expect(connection.sent[0]).toMatchObject({ type: 'session.close' });

    // el replay de 3 s (tools incluidas) se ignora: no cierra ni ejecuta nada
    connection.receive({ type: 'response.event', event: {} });
    expect(connection.closed).toBe(false);

    connection.receive({ type: 'session.closed', reason: 'close_requested' });
    await expect(done).resolves.toBeUndefined();
    expect(connection.closed).toBe(true);
  });

  it('sin respuesta, se rinde al plazo y cierra el socket', async () => {
    const done = closer.close('live_u2_abc');
    connection.open();
    await jest.advanceTimersByTimeAsync(6_000);
    await expect(done).resolves.toBeUndefined();
    expect(connection.closed).toBe(true);
  });

  it.each(['error', 'drop'] as const)(
    'si el socket falla (%s) termina sin lanzar',
    async (how) => {
      const done = closer.close('live_u2_abc');
      if (how === 'error') {
        connection.fail();
      } else {
        connection.drop();
      }
      await expect(done).resolves.toBeUndefined();
    },
  );

  it('si la fábrica lanza, no propaga el error', async () => {
    factory.mockImplementation(() => {
      throw new Error('sin red');
    });
    await expect(closer.close('live_u2_abc')).resolves.toBeUndefined();
  });

  it('id con formato inválido o sin API key: no abre nada', async () => {
    await closer.close('no-es-live');
    await closer.close('live_u2_ok/../x');
    await new LiveSessionCloser(
      { ...config, apiKey: undefined } as unknown as LiveVoiceConfig,
      factory,
    ).close('live_u2_abc');
    expect(factory).not.toHaveBeenCalled();
  });

  it('no loguea la API key', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    factory.mockImplementation(() => {
      throw new Error('falló la conexión');
    });
    await closer.close('live_u2_abc');
    expect(JSON.stringify(warn.mock.calls)).not.toContain(API_KEY);
  });
});
