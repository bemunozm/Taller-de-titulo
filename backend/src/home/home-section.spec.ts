import { Logger } from '@nestjs/common';
import { shared, toSection } from './home-section';

describe('toSection', () => {
  const logger = new Logger('test');

  it('una fuente que respondió viaja como { ok: true, data }', () => {
    expect(
      toSection(logger, 'today', { status: 'fulfilled', value: [1, 2] }),
    ).toEqual({ ok: true, data: [1, 2] });
  });

  it('una fuente caída viaja como { ok: false } (sin datos ni cero) y se registra con el nombre de la sección', () => {
    const error = jest.spyOn(logger, 'error').mockImplementation(() => {});

    const section = toSection(logger, 'system', {
      status: 'rejected',
      reason: new Error('MediaMTX caído'),
    });

    expect(section).toEqual({ ok: false });
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('"system"'),
      expect.any(String),
    );
    expect(error.mock.calls[0][0]).toContain('MediaMTX caído');
  });

  it('un rechazo que no es Error también se registra', () => {
    const error = jest.spyOn(logger, 'error').mockImplementation(() => {});

    expect(
      toSection(logger, 'week', { status: 'rejected', reason: 'boom' }),
    ).toEqual({ ok: false });
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('boom'),
      undefined,
    );
  });
});

describe('shared', () => {
  it('no deja una rechazo sin atender si ninguna sección lo espera', async () => {
    const rejected = shared(Promise.reject(new Error('x')));
    await expect(rejected).rejects.toThrow('x');
  });
});
