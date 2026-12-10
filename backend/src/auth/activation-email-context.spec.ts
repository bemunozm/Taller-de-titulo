import {
  currentActivationInviter,
  markActivationEmailFailed,
  runWithActivationEmail,
  runWithActivationInviter,
} from './activation-email-context';

describe('activation-email-context', () => {
  const INVITER = { name: 'Rosa', condominiumName: 'San Lorenzo' };

  it('sin contexto no hay titular', () => {
    expect(currentActivationInviter()).toBeNull();
  });

  it('el titular es visible dentro de la cadena async, incluso en una tarea en segundo plano', async () => {
    let seenInBackground: unknown = 'sin-leer';
    await runWithActivationInviter(INVITER, async () => {
      await Promise.resolve();
      // Como `runInBackgroundOrAwait` de better-auth: no se espera.
      void Promise.resolve().then(() => {
        seenInBackground = currentActivationInviter();
      });
      await new Promise((resolve) => setImmediate(resolve));
    });

    expect(seenInBackground).toEqual(INVITER);
  });

  describe('entrega del correo (better-auth descarta los errores del hook)', () => {
    it('sin fallo: delivered true y el resultado del trabajo', async () => {
      await expect(
        runWithActivationEmail(INVITER, () => Promise.resolve('ok')),
      ).resolves.toEqual({ result: 'ok', delivered: true });
    });

    it('un fallo marcado desde una tarea que nadie espera igual cuenta', async () => {
      const run = await runWithActivationEmail(INVITER, async () => {
        void Promise.resolve().then(markActivationEmailFailed);
        await new Promise((resolve) => setImmediate(resolve));
      });

      expect(run.delivered).toBe(false);
    });

    it('un fallo de un envío no contamina al envío concurrente de otra cuenta', async () => {
      const [failed, fine] = await Promise.all([
        runWithActivationEmail(null, async () => {
          await new Promise((resolve) => setImmediate(resolve));
          markActivationEmailFailed();
        }),
        runWithActivationEmail(null, async () => {
          await new Promise((resolve) => setImmediate(resolve));
        }),
      ]);

      expect(failed.delivered).toBe(false);
      expect(fine.delivered).toBe(true);
    });

    it('fuera de un envío de activación no hace nada (olvidé mi contraseña)', () => {
      expect(() => markActivationEmailFailed()).not.toThrow();
    });
  });

  it('no se filtra a otra solicitud ni sobrevive al run', async () => {
    const results = await Promise.all([
      runWithActivationInviter(INVITER, async () => {
        await new Promise((resolve) => setImmediate(resolve));
        return currentActivationInviter();
      }),
      runWithActivationInviter(null, async () => {
        await new Promise((resolve) => setImmediate(resolve));
        return currentActivationInviter();
      }),
    ]);

    expect(results).toEqual([INVITER, null]);
    expect(currentActivationInviter()).toBeNull();
  });
});
