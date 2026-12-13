import { buildEmailVerificationUrl } from './email-verification-link';

describe('buildEmailVerificationUrl', () => {
  it('arma el enlace de verify-email de better-auth con el token del correo nuevo y el destino del frontend', async () => {
    const url = await buildEmailVerificationUrl(
      { secret: 's3cret', baseURL: 'https://api.vigilia.example/api/auth' },
      'Nuevo@Example.com',
      'https://vigilia.example/auth/confirm-account',
    );

    expect(url).toBe(
      'https://api.vigilia.example/api/auth/verify-email?token=mock-token(s3cret|nuevo@example.com||3600)&callbackURL=https%3A%2F%2Fvigilia.example%2Fauth%2Fconfirm-account',
    );
  });

  it('la vigencia es la de better-auth (1 hora)', async () => {
    const url = await buildEmailVerificationUrl(
      { secret: 's', baseURL: 'https://x/api/auth' },
      'a@b.cl',
      'https://v/x',
    );

    expect(url).toContain('|3600)');
  });
});
