import {
  EMAIL_CHANGE_NOTICE_WINDOW_MS,
  EmailChangeNoticeLimiter,
} from './email-change-notice-limiter';

describe('EmailChangeNoticeLimiter', () => {
  it('deja pasar hasta el tope y corta el siguiente', () => {
    const limiter = new EmailChangeNoticeLimiter(3, 1000);

    expect([1, 2, 3, 4].map(() => limiter.tryAcquire('u', 0))).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it('cuenta por cuenta: otra cuenta no comparte el tope', () => {
    const limiter = new EmailChangeNoticeLimiter(1, 1000);

    expect(limiter.tryAcquire('a', 0)).toBe(true);
    expect(limiter.tryAcquire('a', 1)).toBe(false);
    expect(limiter.tryAcquire('b', 1)).toBe(true);
  });

  it('la ventana se desliza: pasada la hora vuelve a haber cupo', () => {
    const limiter = new EmailChangeNoticeLimiter(
      1,
      EMAIL_CHANGE_NOTICE_WINDOW_MS,
    );

    expect(limiter.tryAcquire('a', 0)).toBe(true);
    expect(limiter.tryAcquire('a', EMAIL_CHANGE_NOTICE_WINDOW_MS - 1)).toBe(
      false,
    );
    expect(limiter.tryAcquire('a', EMAIL_CHANGE_NOTICE_WINDOW_MS)).toBe(true);
  });

  it('un aviso rechazado no extiende el castigo', () => {
    const limiter = new EmailChangeNoticeLimiter(1, 1000);

    limiter.tryAcquire('a', 0);
    limiter.tryAcquire('a', 900);
    expect(limiter.tryAcquire('a', 1000)).toBe(true);
  });

  it('el tope por defecto es 5 por hora', () => {
    const limiter = new EmailChangeNoticeLimiter();
    const results = Array.from({ length: 6 }, () => limiter.tryAcquire('a', 0));

    expect(results).toEqual([true, true, true, true, true, false]);
  });

  it('barre las cuentas vencidas para no crecer sin límite', () => {
    const limiter = new EmailChangeNoticeLimiter(1, 1000);
    for (let i = 0; i < 1100; i++) {
      limiter.tryAcquire(`u${i}`, 0);
    }

    expect(limiter.tryAcquire('nueva', 5000)).toBe(true);
    expect(limiter.tryAcquire('u5', 5000)).toBe(true);
  });
});
