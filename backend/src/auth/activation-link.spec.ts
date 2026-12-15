import { activationRedirectUrl } from './activation-link';

describe('activationRedirectUrl', () => {
  it('apunta a /auth/new-password con intent=activate', () => {
    expect(activationRedirectUrl('http://localhost:5173')).toBe(
      'http://localhost:5173/auth/new-password?intent=activate',
    );
  });

  it('better-auth le agrega el token con searchParams.set: el resultado conserva intent y lleva el token intacto', () => {
    // Misma construcción que `redirectCallback` de better-auth (password.mjs):
    // `new URL(callbackURL, baseURL)` + `searchParams.set('token', token)`.
    const token = 'aB3_-xYz09QwErTyUiOpLkJh';
    const callbackURL = encodeURIComponent(
      activationRedirectUrl('https://app.vigilia.cl'),
    );
    // El enlace del correo lleva el redirectTo codificado en `callbackURL`;
    // el servidor lo decodifica al leer la consulta.
    const decoded = new URL(
      `https://api.vigilia.cl/api/auth/reset-password/${token}?callbackURL=${callbackURL}`,
    ).searchParams.get('callbackURL');
    expect(decoded).not.toBeNull();

    const finalUrl = new URL(decoded as string, 'https://api.vigilia.cl');
    finalUrl.searchParams.set('token', token);

    expect(finalUrl.origin + finalUrl.pathname).toBe(
      'https://app.vigilia.cl/auth/new-password',
    );
    expect(finalUrl.searchParams.get('intent')).toBe('activate');
    expect(finalUrl.searchParams.get('token')).toBe(token);
  });
});
