import { escapeHtml, safeHttpUrl } from '../../common/utils/escape-html.util';
import {
  buildAccountVerificationEmailHtml,
  buildOrganizationInvitationEmailHtml,
  buildPasswordResetEmailHtml,
  buildWelcomeAfterVerificationEmailHtml,
  formatLinkTtl,
  neutralizeLinks,
} from './better-auth-email.templates';

/**
 * Fase 4 · P4.B (cyber N2): los templates de email escapan todo valor
 * interpolado (nombres de usuario, organización, invitador, email) y solo
 * aceptan links http(s).
 */
describe('templates de email de better-auth: escape de HTML', () => {
  const SCRIPT = '<script>alert(1)</script>';
  const ATTRIBUTE_BREAK = '"><img src=x onerror=alert(1)>';
  const URL_OK =
    'https://app.vigilia.cl/api/auth/reset-password/abc?callbackURL=x&y=1';

  function expectNoRawInjection(html: string): void {
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('onerror=alert(1)>');
  }

  it('invitación: nombre de organización e invitador escapados', () => {
    const html = buildOrganizationInvitationEmailHtml(
      'invitado@example.com',
      SCRIPT,
      ATTRIBUTE_BREAK,
      URL_OK,
    );

    expectNoRawInjection(html);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;');
  });

  it('invitación: el email del invitado (saludo) también se escapa', () => {
    const html = buildOrganizationInvitationEmailHtml(
      `a${SCRIPT}@example.com`,
      'Condominio',
      'Ana',
      URL_OK,
    );

    expectNoRawInjection(html);
  });

  it.each([
    [
      'restablecer contraseña',
      (name: string) => buildPasswordResetEmailHtml(name, URL_OK, false),
    ],
    [
      'activar cuenta nueva',
      (name: string) => buildPasswordResetEmailHtml(name, URL_OK, true),
    ],
    [
      'verificar cuenta',
      (name: string) => buildAccountVerificationEmailHtml(name, URL_OK),
    ],
    [
      'bienvenida',
      (name: string) =>
        buildWelcomeAfterVerificationEmailHtml(name, 'https://app.vigilia.cl'),
    ],
  ])('%s: el nombre del usuario se escapa', (_template, build) => {
    const html = build(`Juan ${SCRIPT} ${ATTRIBUTE_BREAK}`);

    expectNoRawInjection(html);
    expect(html).toContain('Hola Juan &lt;script&gt;');
  });

  it('el link del botón se escapa (& -> &amp;) y conserva la URL', () => {
    const html = buildPasswordResetEmailHtml('Ana', URL_OK, false);

    expect(html).toContain(
      'href="https://app.vigilia.cl/api/auth/reset-password/abc?callbackURL=x&amp;y=1"',
    );
  });

  it.each(['javascript:alert(1)', 'data:text/html,<b>x</b>', 'no-es-url'])(
    'un link que no es http(s) (%p) se reemplaza por #',
    (url) => {
      const html = buildAccountVerificationEmailHtml('Ana', url);

      expect(html).toContain('href="#"');
      expect(html).not.toContain('javascript:');
    },
  );

  describe('escapeHtml / safeHttpUrl', () => {
    it.each([
      ['<b>&"\'</b>', '&lt;b&gt;&amp;&quot;&#39;&lt;/b&gt;'],
      ['texto normal ñ', 'texto normal ñ'],
      ['', ''],
    ])('escapeHtml(%p) -> %p', (input, expected) => {
      expect(escapeHtml(input)).toBe(expected);
    });

    it('safeHttpUrl acepta http y https', () => {
      expect(safeHttpUrl('http://localhost:5173/auth/login')).toBe(
        'http://localhost:5173/auth/login',
      );
      expect(safeHttpUrl('https://x.cl/a?b="c"')).toBe(
        'https://x.cl/a?b=%22c%22',
      );
    });
  });
});

describe('correo de activación: plazo real y titular del hogar', () => {
  const URL_OK = 'https://app.vigilia.cl/api/auth/reset-password/abc';

  it('dice el plazo real: días enteros o horas', () => {
    expect(formatLinkTtl(72)).toBe('3 días');
    expect(formatLinkTtl(24)).toBe('1 día');
    expect(formatLinkTtl(168)).toBe('7 días');
    expect(formatLinkTtl(36)).toBe('36 horas');
    expect(formatLinkTtl(1)).toBe('1 hora');

    const html = buildPasswordResetEmailHtml('Ana', URL_OK, true, {
      ttlHours: 72,
    });
    expect(html).toContain('Este enlace vence en 3 días');
    expect(html).not.toContain('expira pronto');
  });

  it('el correo de "olvidé mi contraseña" también dice el plazo', () => {
    const html = buildPasswordResetEmailHtml('Ana', URL_OK, false, {
      ttlHours: 1,
    });

    expect(html).toContain('Este enlace vence en 1 hora');
  });

  it('nombra al titular y al condominio', () => {
    const html = buildPasswordResetEmailHtml('Ana', URL_OK, true, {
      ttlHours: 72,
      inviter: {
        name: 'Rosa Titular',
        condominiumName: 'Condominio San Lorenzo',
      },
    });

    expect(html).toContain(
      'Rosa Titular te agregó a su hogar en Condominio San Lorenzo.',
    );
    expect(html).not.toContain('Un administrador creó una cuenta');
  });

  it('sin nombre de condominio, omite el lugar; sin titular, conserva el texto del administrador', () => {
    const sinLugar = buildPasswordResetEmailHtml('Ana', URL_OK, true, {
      inviter: { name: 'Rosa', condominiumName: null },
    });
    expect(sinLugar).toContain('Rosa te agregó a su hogar.');

    const admin = buildPasswordResetEmailHtml('Ana', URL_OK, true);
    expect(admin).toContain('Un administrador creó una cuenta para ti');
  });

  it('el nombre del titular y del condominio se escapan (sin HTML inyectable)', () => {
    const html = buildPasswordResetEmailHtml('Ana', URL_OK, true, {
      inviter: {
        name: '<script>alert(1)</script>',
        condominiumName: '"><img src=x onerror=alert(1)>',
      },
    });

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; te agregó');
  });

  it('el titular solo se nombra en la activación, no en "olvidé mi contraseña"', () => {
    const html = buildPasswordResetEmailHtml('Ana', URL_OK, false, {
      inviter: { name: 'Rosa', condominiumName: null },
    });

    expect(html).not.toContain('Rosa');
  });
});

describe('nombres en los correos: sin enlaces clicables ni marca vieja', () => {
  const URL_OK = 'https://app.vigilia.cl/api/auth/reset-password/abc';

  it.each([
    ['https://malo.example.com/pago', 'https:/ /malo[.]example[.]com/pago'],
    ['Visita www.sitio.cl ya', 'Visita www[.]sitio[.]cl ya'],
    ['premio-gratis.com', 'premio-gratis[.]com'],
    ['ana@dominio.cl', 'ana[at]dominio[.]cl'],
  ])('neutralizeLinks(%p)', (input, expected) => {
    expect(neutralizeLinks(input)).toBe(expected);
  });

  it.each(['María José Pérez', 'Ana M. Soto', "José Luis O'Higgins"])(
    'un nombre normal (%p) no cambia',
    (name) => {
      expect(neutralizeLinks(name)).toBe(name);
    },
  );

  it('el saludo (nombre del invitado) y el titular salen neutralizados en el correo de activación', () => {
    const html = buildPasswordResetEmailHtml(
      'Pedro www.estafa.cl',
      URL_OK,
      true,
      {
        ttlHours: 168,
        inviter: {
          name: 'Rosa http://x.cl',
          condominiumName: 'Cond ejemplo.cl',
        },
      },
    );

    expect(html).not.toContain('www.estafa.cl');
    expect(html).not.toContain('http://x.cl');
    expect(html).not.toContain('ejemplo.cl');
    expect(html).toContain('www[.]estafa[.]cl');
    // El botón sí conserva su enlace.
    expect(html).toContain(
      'href="https://app.vigilia.cl/api/auth/reset-password/abc"',
    );
  });

  it('ningún correo menciona "Taller de Título": la marca es Vigilia', () => {
    const htmls = [
      buildPasswordResetEmailHtml('Ana', URL_OK, true),
      buildPasswordResetEmailHtml('Ana', URL_OK, false),
      buildAccountVerificationEmailHtml('Ana', URL_OK),
      buildWelcomeAfterVerificationEmailHtml('Ana', 'https://app.vigilia.cl'),
      buildOrganizationInvitationEmailHtml('a@b.cl', 'Cond', 'Rosa', URL_OK),
    ];
    for (const html of htmls) {
      expect(html).not.toContain('Taller de Título');
      expect(html).toContain('Vigilia');
    }
  });
});
