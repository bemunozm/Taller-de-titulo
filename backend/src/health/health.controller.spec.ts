import { ServiceUnavailableException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import {
  HEALTH_DB_TIMEOUT_MS,
  HEALTH_RESULT_TTL_MS,
  HealthController,
} from './health.controller';
import type { GracefulShutdownService } from './graceful-shutdown.service';

describe('HealthController', () => {
  let query: jest.Mock;
  let shuttingDown: boolean;
  let controller: HealthController;

  beforeEach(() => {
    jest.useFakeTimers();
    shuttingDown = false;
    query = jest.fn().mockResolvedValue([{ '?column?': 1 }]);
    controller = new HealthController(
      { query } as unknown as DataSource,
      { isShuttingDown: () => shuttingDown } as GracefulShutdownService,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('200 con { status: ok } y sin ningún otro dato cuando la BD responde', async () => {
    await expect(controller.check()).resolves.toEqual({ status: 'ok' });
    expect(query).toHaveBeenCalledWith('SELECT 1');
  });

  it('503 { status: unavailable } si la consulta falla (sin filtrar el error)', async () => {
    query.mockRejectedValue(
      new Error('password authentication failed for "vigilia"'),
    );

    const attempt = controller.check();

    await expect(attempt).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(attempt).rejects.toMatchObject({
      response: { status: 'unavailable' },
    });
  });

  it('503 si la BD no responde dentro del tope', async () => {
    query.mockReturnValue(new Promise(() => undefined));

    const attempt = controller.check();
    const assertion = expect(attempt).rejects.toMatchObject({
      response: { status: 'unavailable' },
    });
    await jest.advanceTimersByTimeAsync(HEALTH_DB_TIMEOUT_MS + 1);

    await assertion;
  });

  it('durante el apagado responde 503 { status: unavailable } (igual que BD caída), sin consultar la BD', async () => {
    shuttingDown = true;

    const attempt = controller.check();

    await expect(attempt).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(attempt).rejects.toMatchObject({
      response: { status: 'unavailable' },
    });
    expect(query).not.toHaveBeenCalled();
  });

  it('hacia afuera nunca aparece shutting_down, ni en el cuerpo ni en el mensaje', async () => {
    shuttingDown = true;

    const error = (await controller.check().catch((e: unknown) => e)) as {
      getResponse(): unknown;
    };

    expect(JSON.stringify(error.getResponse())).toBe(
      '{"status":"unavailable"}',
    );
  });

  it('el apagado se detecta aunque haya un resultado reciente en memoria', async () => {
    await controller.check();
    shuttingDown = true;

    await expect(controller.check()).rejects.toMatchObject({
      response: { status: 'unavailable' },
    });
  });

  it('peticiones simultáneas comparten UNA sola consulta a la BD', async () => {
    let finish: () => void = () => undefined;
    query.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );

    const calls = Promise.all([
      controller.check(),
      controller.check(),
      controller.check(),
    ]);
    finish();

    await expect(calls).resolves.toEqual([
      { status: 'ok' },
      { status: 'ok' },
      { status: 'ok' },
    ]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('reutiliza el resultado durante el TTL y vuelve a consultar al vencer', async () => {
    await controller.check();
    await controller.check();
    expect(query).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(HEALTH_RESULT_TTL_MS - 1);
    await controller.check();
    expect(query).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1);
    await controller.check();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('también reutiliza un resultado malo (BD caída) durante el TTL y se recupera después', async () => {
    query.mockRejectedValueOnce(new Error('connection refused'));
    await expect(controller.check()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    await expect(controller.check()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(query).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(HEALTH_RESULT_TTL_MS);
    await expect(controller.check()).resolves.toEqual({ status: 'ok' });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('una consulta que falla no deja la "en vuelo" colgada: la siguiente tanda consulta de nuevo', async () => {
    query.mockReturnValueOnce(new Promise(() => undefined));
    const first = controller.check();
    const assertion = expect(first).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await jest.advanceTimersByTimeAsync(HEALTH_DB_TIMEOUT_MS + 1);
    await assertion;

    jest.advanceTimersByTime(HEALTH_RESULT_TTL_MS);
    await expect(controller.check()).resolves.toEqual({ status: 'ok' });
  });

  it('no deja temporizadores colgados tras una respuesta rápida', async () => {
    await controller.check();

    expect(jest.getTimerCount()).toBe(0);
  });
});
