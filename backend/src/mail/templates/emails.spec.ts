import {
  buildPreviewEmails,
  PREVIEW_CONTEXT,
  type PreviewEmail,
} from '../mail-preview';
import {
  buildAccountVerificationEmail,
  buildActivationEmail,
  buildAdministrationEmailChangeEmail,
  buildEmailChangeConfirmationEmail,
  buildPasswordResetEmail,
  buildWelcomeEmail,
  VERIFICATION_LINK_TTL_HOURS,
} from './account-emails';
import { formatLinkTtl, formatMailDateTime } from './format';
import {
  buildAccountDataErasedEmail,
  buildEmailChangedPreviousEmail,
  buildEmailChangeRequestedEmail,
  buildFaceConsentGrantedEmail,
  buildFaceConsentRevokedEmail,
  buildHouseholdRequestNotApprovedEmail,
  buildPasswordChangedEmail,
  type FaceConsentRevokedBy,
} from './notice-emails';
import { buildVisitorQrEmail } from './visitor-qr-email';

const MALICIOUS = '<img src=x onerror=1>';
const ctx = PREVIEW_CONTEXT;
const WHEN = new Date('2026-12-11T18:42:00.000Z');

/** Emojis y símbolos pictográficos (no deben ir en asuntos ni en los correos). */
const EMOJI = /\p{Extended_Pictographic}/u;

describe('plantillas de correo (una sola plantilla para todos)', () => {
  const emails: PreviewEmail[] = buildPreviewEmails();

  it.each(emails.map((entry) => [entry.name, entry] as const))(
    '%s: asunto sin emojis ni sufijo, HTML + texto plano, sin "LOGO" ni "undefined"',
    (_name, { email }) => {
      expect(email.subject.length).toBeGreaterThan(0);
      expect(email.subject).not.toMatch(EMOJI);
      expect(email.subject).not.toMatch(/ - Vigilia$/);
      expect(email.subject).not.toContain('\n');
      expect(email.text.trim().length).toBeGreaterThan(20);
      for (const part of [email.html, email.text, email.subject]) {
        expect(part).not.toContain('LOGO');
        expect(part).not.toContain('undefined');
        expect(part).not.toContain('[object');
        expect(part).not.toContain('—');
        expect(part).not.toMatch(EMOJI);
      }
    },
  );

  it.each(emails.map((entry) => [entry.name, entry] as const))(
    '%s: HTML robusto (lang es, 600 px, tablas, modo oscuro, logo con alt y tamaño fijo, preheader)',
    (_name, { email }) => {
      const { html } = email;
      expect(html).toContain('<html lang="es"');
      expect(html).toContain('name="color-scheme" content="light dark"');
      expect(html).toContain(
        'name="supported-color-schemes" content="light dark"',
      );
      expect(html).toContain('@media (prefers-color-scheme: dark)');
      expect(html).toContain('max-width:600px');
      expect(html).toContain('role="presentation"');
      // Sin layouts modernos ni recursos que los clientes no soportan.
      expect(html).not.toMatch(/display:\s*(flex|grid)/);
      expect(html).not.toMatch(/background-image|url\(/);
      expect(html).not.toMatch(/<link[^>]+stylesheet/i);
      expect(html).not.toContain('<script');
      // Logo por URL absoluta, con alt y dimensiones fijas (claro y oscuro).
      expect(html).toContain(
        `src="${ctx.frontendUrl}/email/logo.png" width="160" height="46" alt="Vigilia"`,
      );
      expect(html).toContain(
        `src="${ctx.frontendUrl}/email/logo-dark.png" width="160" height="46" alt="Vigilia"`,
      );
      // Preheader oculto.
      expect(html).toMatch(/<div style="display:none;[^"]*mso-hide:all;/);
      // Pie: nadie de Vigilia pide la contraseña.
      expect(html).toContain('Nadie de Vigilia te pedirá tu contraseña');
      expect(email.text).toContain('Nadie de Vigilia te pedirá tu contraseña');
    },
  );

  it.each(
    emails
      .filter((entry) => entry.email.html.includes('class="em-btn"'))
      .map((entry) => [entry.name, entry] as const),
  )(
    '%s: botón a prueba de balas y el enlace también como texto',
    (_name, { email }) => {
      expect(email.html).toMatch(
        /<td align="center" bgcolor="#0a78ba"[^>]*><a href="https?:\/\/[^"]+" target="_blank" class="em-btn"/,
      );
      expect(email.html).toContain(
        'Si el botón no funciona, copia y pega este enlace',
      );
      const url = (/<a href="([^"]+)"/.exec(email.html)?.[1] ?? '').replace(
        /&amp;/g,
        '&',
      );
      expect(url).toMatch(/^https?:\/\//);
      // El mismo enlace va como texto plano.
      expect(email.text).toContain(url);
    },
  );

  describe('escape de HTML (un nombre malicioso nunca llega como etiqueta)', () => {
    const cases: Array<[string, () => string]> = [
      [
        'activación (nombre y titular)',
        () =>
          buildActivationEmail(
            {
              name: MALICIOUS,
              url: 'https://api.test/x',
              ttlHours: 168,
              inviter: { name: MALICIOUS, condominiumName: MALICIOUS },
            },
            ctx,
          ).html,
      ],
      [
        'restablecer contraseña',
        () =>
          buildPasswordResetEmail(
            { name: MALICIOUS, url: 'https://api.test/x', ttlHours: 1 },
            ctx,
          ).html,
      ],
      [
        'confirmar cuenta',
        () =>
          buildAccountVerificationEmail(
            { name: MALICIOUS, url: 'https://api.test/x' },
            ctx,
          ).html,
      ],
      ['bienvenida', () => buildWelcomeEmail({ name: MALICIOUS }, ctx).html],
      [
        'contraseña cambiada',
        () =>
          buildPasswordChangedEmail({ name: MALICIOUS, occurredAt: WHEN }, ctx)
            .html,
      ],
      [
        'QR de visita (visitante y condominio)',
        () =>
          buildVisitorQrEmail(
            {
              visitorName: MALICIOUS,
              condominiumName: MALICIOUS,
              visitId: MALICIOUS,
              qrBase64: 'AAAA',
              shortCode: MALICIOUS.slice(0, 8),
            },
            ctx,
          ).html,
      ],
    ];

    it.each(cases)('%s', (_label, render) => {
      const html = render();
      expect(html).not.toContain(MALICIOUS);
      expect(html).not.toContain('<img src=x');
    });

    it('un valor que no pasa por el saneo de nombres (identificador de visita) se escapa', () => {
      const html = buildVisitorQrEmail(
        {
          visitorName: 'Ana',
          condominiumName: null,
          visitId: MALICIOUS,
          qrBase64: 'AAAA',
          shortCode: null,
        },
        ctx,
      ).html;
      expect(html).not.toContain(MALICIOUS);
      expect(html).toContain('&lt;img src=x onerror=1&gt;');
    });

    it('un enlace con esquema peligroso no llega como botón: el correo falla', () => {
      expect(() =>
        buildPasswordResetEmail(
          { name: 'Ana', url: 'javascript:alert(1)', ttlHours: 1 },
          ctx,
        ),
      ).toThrow();
    });

    it('el nombre de otra persona no se convierte en enlace automático', () => {
      const email = buildActivationEmail(
        {
          name: 'Ana',
          url: 'https://api.test/x',
          ttlHours: 168,
          inviter: {
            name: 'Rosa www.ganaste-premio.cl',
            condominiumName: null,
          },
        },
        ctx,
      );
      expect(email.html).not.toContain('www.ganaste-premio.cl');
      expect(email.html).toContain('www[.]ganaste-premio[.]cl');
    });

    it('activación: un titular con nombre inútil o con un número largo sale como "Una persona de tu hogar"', () => {
      for (const name of ['12345678-5', '\u202E\u200B', '<<<>>>']) {
        const email = buildActivationEmail(
          {
            name: 'Ana',
            url: 'https://api.test/x',
            ttlHours: 168,
            inviter: { name, condominiumName: 'San Lorenzo' },
          },
          ctx,
        );
        expect(email.text).toContain(
          'Una persona de tu hogar te agregó a su hogar en San Lorenzo.',
        );
      }
    });

    it('el saludo de TODO correo se sanea igual (bidi, dígitos largos, caracteres raros)', () => {
      const email = buildPasswordResetEmail(
        { name: 'Ana\u202E Pérez <b>', url: 'https://api.test/x', ttlHours: 1 },
        ctx,
      );
      expect(email.text).toContain('Hola Ana Pérez b,');
      expect(email.html).not.toContain('\u202E');
      const noGreeting = buildPasswordResetEmail(
        { name: '56912345678', url: 'https://api.test/x', ttlHours: 1 },
        ctx,
      );
      expect(noGreeting.text).not.toContain('Hola');
    });

    it('un enlace de acción que no es http(s) hace fallar el correo (no sale sin botón)', () => {
      for (const url of ['javascript:alert(1)', 'no es una url', '']) {
        expect(() =>
          buildPasswordResetEmail({ name: 'Ana', url, ttlHours: 1 }, ctx),
        ).toThrow('no es una URL http(s) válida');
      }
    });

    it('un asunto con saltos de línea (inyección de encabezados) queda en una línea', () => {
      const email = buildVisitorQrEmail(
        {
          visitorName: 'Ana',
          condominiumName: 'Los Aromos\r\nBcc: x@y.cl',
          visitId: 'v1',
          qrBase64: 'AAAA',
          shortCode: null,
        },
        ctx,
      );
      expect(email.subject).not.toMatch(/[\r\n]/);
    });
  });

  describe('contenido y enlaces', () => {
    it('activación: enlace de better-auth, vigencia real y titular', () => {
      const email = buildActivationEmail(
        {
          name: 'Ana',
          url: 'https://api.test/api/auth/reset-password/tok?callbackURL=x',
          ttlHours: 168,
          inviter: { name: 'Pedro Soto', condominiumName: 'San Lorenzo' },
        },
        ctx,
      );
      expect(email.subject).toBe('Activa tu cuenta de Vigilia');
      expect(email.html).toContain(
        'href="https://api.test/api/auth/reset-password/tok?callbackURL=x"',
      );
      expect(email.html).toContain(
        'Pedro Soto te agregó a su hogar en San Lorenzo.',
      );
      expect(email.text).toContain('válido por 7 días');
      expect(email.text).toContain(
        'https://api.test/api/auth/reset-password/tok?callbackURL=x',
      );
    });

    it('activación sin titular: "Un administrador creó una cuenta para ti"', () => {
      const email = buildActivationEmail(
        { name: 'Ana', url: 'https://api.test/x', ttlHours: 24 },
        ctx,
      );
      expect(email.html).toContain(
        'Un administrador creó una cuenta para ti en Vigilia.',
      );
      expect(email.text).toContain('válido por 1 día');
    });

    it('restablecer contraseña: 1 hora; confirmar cuenta: la vigencia real de better-auth', () => {
      expect(
        buildPasswordResetEmail(
          { name: 'Ana', url: 'https://api.test/x', ttlHours: 1 },
          ctx,
        ).text,
      ).toContain('válido por 1 hora');
      expect(VERIFICATION_LINK_TTL_HOURS).toBe(1);
      expect(
        buildAccountVerificationEmail(
          { name: 'Ana', url: 'https://api.test/x' },
          ctx,
        ).text,
      ).toContain('válido por 1 hora');
    });

    it('bienvenida: enlaza al inicio de sesión del frontend', () => {
      expect(buildWelcomeEmail({ name: 'Ana' }, ctx).html).toContain(
        `href="${ctx.frontendUrl}/auth/login"`,
      );
    });

    it('contraseña cambiada: fecha y hora de Chile y enlace a /auth/forgot-password', () => {
      const email = buildPasswordChangedEmail(
        { name: 'Ana', occurredAt: WHEN },
        ctx,
      );
      expect(email.html).toContain(
        '11 de diciembre de 2026, 15:42 (hora de Chile)',
      );
      expect(email.html).toContain(
        `href="${ctx.frontendUrl}/auth/forgot-password"`,
      );
      expect(email.text).toContain(
        'Fecha y hora: 11 de diciembre de 2026, 15:42',
      );
      expect(email.text).toContain(
        'Si no fuiste tú, restablece tu contraseña ahora.',
      );
    });

    it('cambio de correo: el aviso al anterior solo lleva la dirección nueva enmascarada', () => {
      const previous = buildEmailChangedPreviousEmail(
        { name: 'Ana', occurredAt: WHEN, maskedNewEmail: 'n•••@c•••.cl' },
        ctx,
      );
      expect(previous.html).toContain('n•••@c•••.cl');
      expect(previous.text).toContain(
        'contacta a la administración de tu condominio',
      );
    });

    it('se pidió cambiar el correo: solo la dirección nueva enmascarada, cómo cancelarlo y el enlace de restablecer contraseña', () => {
      const email = buildEmailChangeRequestedEmail(
        { name: 'Ana', occurredAt: WHEN, maskedNewEmail: 'n•••@c•••.cl' },
        ctx,
      );

      expect(email.subject).toBe('Se pidió cambiar el correo de tu cuenta');
      expect(email.html).toContain('n•••@c•••.cl');
      expect(email.text).toContain('Dirección nueva');
      expect(email.text).toContain(
        'Si fuiste tú, abre el enlace que enviamos a la dirección nueva para terminar el cambio.',
      );
      expect(email.text).not.toContain('no tienes que hacer nada más');
      expect(email.text).toContain(
        'Si no fuiste tú, cambia tu contraseña ahora: eso cancela el cambio pendiente y cierra las sesiones abiertas. También puedes cancelarlo desde Mi perfil.',
      );
      expect(email.html).toContain(`${ctx.frontendUrl}/auth/forgot-password`);
      // No dice quién lo pidió ni promete un cambio que todavía no ocurrió.
      expect(email.text).not.toMatch(/cambió el correo|ya cambi/i);
    });

    it('confirmación del correo nuevo (cambio propio): neutra, sin nombre', () => {
      const email = buildEmailChangeConfirmationEmail(
        { url: 'https://api.test/api/auth/verify-email?token=t&callbackURL=c' },
        ctx,
      );
      expect(email.subject).toBe(
        'Confirma este correo para tu cuenta de Vigilia',
      );
      expect(email.text).toContain(
        'Alguien indicó esta dirección como el correo de una cuenta de Vigilia. Si fuiste tú, confírmala con el botón.',
      );
      expect(email.text).toContain(
        'Confirmar asocia esta dirección a una cuenta de Vigilia. Si no pediste este cambio, no confirmes: no pasará nada.',
      );
      expect(email.text).toContain('Si no fuiste tú, ignora este mensaje.');
      expect(email.text).not.toContain('Hola');
      expect(email.html).toContain('verify-email?token=t');
    });

    it('confirmación por cambio de la administración: texto propio, ni "activa" ni "bienvenida"', () => {
      const email = buildAdministrationEmailChangeEmail(
        { name: 'Ana', url: 'https://api.test/api/auth/verify-email?token=t' },
        ctx,
      );
      expect(email.text).toContain(
        'La administración actualizó el correo de tu cuenta. Confirma esta dirección para seguir recibiendo los avisos.',
      );
      expect(email.text).not.toMatch(/activ|bienvenida|terminar de/i);
    });

    it('solicitud no aprobada: texto fijo, sin nombres, sin motivo y sin decir si hay cuenta', () => {
      const email = buildHouseholdRequestNotApprovedEmail(ctx);
      expect(email.subject).toBe(
        'Tu solicitud para unirte a un hogar no fue aprobada',
      );
      expect(email.text).toContain(
        'Una solicitud para sumarte a un hogar en Vigilia con esta dirección no fue aprobada por la administración del condominio. No necesitas hacer nada.',
      );
      expect(email.text).toContain(
        'Si crees que es un error, habla con quien te invitó.',
      );
      expect(email.text).not.toMatch(
        /motivo|rechaz|ya tienes una cuenta|ya existe|pidió sumarte/i,
      );
    });

    it('"Si no fuiste tú" va en el cuerpo (antes del pie) en los correos de seguridad', () => {
      const emails = [
        buildPasswordChangedEmail({ name: 'Ana', occurredAt: WHEN }, ctx),
        buildFaceConsentGrantedEmail({ name: 'Ana', occurredAt: WHEN }, ctx),
        buildAccountDataErasedEmail({ name: 'Ana', photosPending: false }, ctx),
        buildFaceConsentRevokedEmail(
          { name: 'Ana', occurredAt: WHEN, by: 'self' },
          ctx,
        ),
        buildPasswordResetEmail(
          { name: 'Ana', url: 'https://api.test/x', ttlHours: 1 },
          ctx,
        ),
        buildEmailChangedPreviousEmail(
          { name: 'Ana', occurredAt: WHEN, maskedNewEmail: 'n•••@c•••.cl' },
          ctx,
        ),
      ];
      for (const email of emails) {
        const footerStart = email.text.indexOf('\n--\n');
        expect(footerStart).toBeGreaterThan(0);
        const body = email.text.slice(0, footerStart);
        const footer = email.text.slice(footerStart);
        expect(body).toMatch(/Si no fuiste tú|Si crees que esto es un error/);
        expect(footer).not.toMatch(
          /Si no fuiste tú|Si crees que esto es un error/,
        );
      }
    });

    it('registro de rostro autorizado: dice que se compara con quienes cruzan el acceso y que no abre puertas', () => {
      const email = buildFaceConsentGrantedEmail(
        { name: 'Ana', occurredAt: WHEN },
        ctx,
      );
      expect(email.text).toContain(
        'Se compara con el de las personas que cruzan el acceso peatonal de tu condominio',
      );
      expect(email.text).toContain('solo lo ve la administración');
      expect(email.text).toContain('no abre puertas');
      expect(email.text).not.toContain('para reconocerte en el acceso');
    });

    it.each<[FaceConsentRevokedBy, string]>([
      ['self', 'Eliminaste tu registro de rostro de Vigilia.'],
      [
        'administration',
        'La administración de tu condominio eliminó tu registro de rostro.',
      ],
      ['expired', 'pasó el plazo máximo sin actividad registrada'],
    ])('registro de rostro eliminado (%s)', (by, reason) => {
      const email = buildFaceConsentRevokedEmail(
        { name: 'Ana', occurredAt: WHEN, by },
        ctx,
      );
      expect(email.text).toContain(reason);
      expect(email.text).toContain(
        'Puedes volver a registrarte cuando quieras',
      );
      expect(email.html).toContain(`href="${ctx.frontendUrl}/my-profile"`);
    });

    it('QR de visita: adjunto en línea, código corto y condominio real (nunca uno fijo)', () => {
      const email = buildVisitorQrEmail(
        {
          visitorName: 'Juan',
          condominiumName: 'Los Aromos',
          visitId: 'v1',
          qrBase64: 'AAAA',
          shortCode: 'K7M2X9PQ',
        },
        ctx,
      );
      expect(email.subject).toBe('Tu visita a Los Aromos fue autorizada');
      expect(email.html).toContain('cid:visit-qr');
      expect(email.html).toContain('K7M2-X9PQ');
      expect(email.attachments).toEqual([
        expect.objectContaining({
          cid: 'visit-qr',
          content: 'AAAA',
          encoding: 'base64',
        }),
      ]);
      expect(email.html).not.toContain('San Lorenzo');
    });
  });

  describe('formato', () => {
    it('formatLinkTtl: días enteros u horas', () => {
      expect(formatLinkTtl(168)).toBe('7 días');
      expect(formatLinkTtl(24)).toBe('1 día');
      expect(formatLinkTtl(1)).toBe('1 hora');
      expect(formatLinkTtl(36)).toBe('36 horas');
    });

    it('formatMailDateTime: hora de Chile por defecto, zona dada, y no lanza con una zona inválida', () => {
      expect(formatMailDateTime(WHEN)).toBe(
        '11 de diciembre de 2026, 15:42 (hora de Chile)',
      );
      expect(formatMailDateTime(WHEN, 'America/Punta_Arenas')).toContain(
        '(America/Punta_Arenas)',
      );
      expect(formatMailDateTime(WHEN, 'No/Existe')).toContain(
        '(hora de Chile)',
      );
      expect(formatMailDateTime(new Date('nope'))).toBe('fecha no disponible');
    });
  });

  describe('pie legal (docs legales 06 §E)', () => {
    const POLICY_URL = 'https://vigilia.example/privacy-policy';
    const emails = buildPreviewEmails();

    it.each(emails.map((entry) => [entry.name, entry] as const))(
      '%s: enlaza la política de privacidad en HTML y texto, antes del aviso de seguridad',
      (_name, { email }) => {
        expect(email.html).toContain(`href="${POLICY_URL}"`);
        expect(email.html).toContain('Cómo tratamos tus datos:');
        expect(email.text).toContain(`Cómo tratamos tus datos: ${POLICY_URL}`);
        expect(email.text.indexOf('Cómo tratamos tus datos')).toBeLessThan(
          email.text.indexOf('Nadie de Vigilia te pedirá'),
        );
        expect(email.html.indexOf('Cómo tratamos tus datos')).toBeLessThan(
          email.html.indexOf('Nadie de Vigilia te pedirá'),
        );
      },
    );

    it('la base con ruta y barra final no duplica barras', () => {
      const email = buildPasswordResetEmail(
        { name: 'Ana', url: 'https://api.test/x', ttlHours: 1 },
        { frontendUrl: 'https://vigilia.example/app/' },
      );
      expect(email.text).toContain(
        'Cómo tratamos tus datos: https://vigilia.example/app/privacy-policy',
      );
    });

    it('sin URL pública válida el correo sale igual, sin la línea ni enlace roto', () => {
      for (const frontendUrl of ['', 'javascript:alert(1)', 'no es url']) {
        const email = buildPasswordResetEmail(
          { name: 'Ana', url: 'https://api.test/x', ttlHours: 1 },
          { frontendUrl },
        );
        expect(email.html).not.toContain('Cómo tratamos tus datos');
        expect(email.text).not.toContain('Cómo tratamos tus datos');
        expect(email.text).toContain('Nadie de Vigilia te pedirá');
      }
    });

    it('QR de visita: fuente de los datos, finalidad, plazo de 90 días, cámaras y derechos', () => {
      const email = buildVisitorQrEmail(
        {
          visitorName: 'Ana',
          condominiumName: 'San Lorenzo',
          visitId: 'v1',
          qrBase64: 'AAAA',
          shortCode: null,
        },
        ctx,
      );
      for (const part of [email.html, email.text]) {
        expect(part).toContain(
          'diste tus datos en el acceso de San Lorenzo para registrar tu visita en Vigilia y un residente la autorizó',
        );
        expect(part).toContain('la comunidad de San Lorenzo, como responsable');
        expect(part).toContain('solo para gestionar tu ingreso');
        expect(part).toContain(
          'se anonimizan 90 días después de terminada la visita',
        );
        expect(part).toContain(
          'las cámaras captan tu imagen y la patente de tu vehículo',
        );
        expect(part).toContain(
          'derechos de acceso, rectificación, supresión u oposición',
        );
      }
    });

    it('QR de visita: el plazo sale del parámetro y el aviso escapa lo que escribió otra persona', () => {
      const email = buildVisitorQrEmail(
        {
          visitorName: 'Ana',
          condominiumName: MALICIOUS,
          visitId: 'v1',
          qrBase64: 'AAAA',
          shortCode: null,
          retentionDays: 30,
        },
        ctx,
      );
      expect(email.html).toContain('se anonimizan 30 días');
      expect(email.html).not.toContain(MALICIOUS);
      expect(email.html).not.toContain('<img src=x');
    });

    it('activación: quién creó la cuenta, responsable y política/condiciones', () => {
      const email = buildActivationEmail(
        { name: 'Ana', url: 'https://api.test/x', ttlHours: 168 },
        ctx,
      );
      for (const part of [email.html, email.text]) {
        expect(part).toContain(
          'la administración del condominio creó tu cuenta',
        );
        expect(part).toContain(
          'el titular de tu hogar pidió sumarte y la administración lo aprobó',
        );
        expect(part).toContain('la comunidad del condominio como responsable');
        expect(part).toContain(
          'la política de privacidad y las condiciones de uso',
        );
      }
    });
  });
});
