import type { MailContext } from '../mail.types';
import {
  buildFeedbackEmail,
  feedbackSubject,
  type FeedbackEmailParams,
} from './feedback-email';
import { freeTextForMail } from './format';

const CTX: MailContext = { frontendUrl: 'https://vigilia.example' };

const BASE: FeedbackEmailParams = {
  category: 'idea',
  message: 'Sería bueno poder ver las cámaras en pantalla completa.',
  receivedAt: new Date('2026-12-11T18:42:00.000Z'),
  sender: {
    id: '3f6b1a52-8d0e-4c1f-9a3b-2e7c5d4f1b08',
    name: 'María José Pérez',
    email: 'maria.perez@example.com',
    roles: ['Residente', 'Administrador'],
    condominiumId: '9a2d7c14-5e3b-4f68-b1a0-6c8e2f4d7a31',
    condominiumName: 'Condominio San Lorenzo',
  },
};

describe('buildFeedbackEmail', () => {
  it('asunto fijo por tipo, sin texto de la persona', () => {
    expect(feedbackSubject('problem')).toBe(
      'Comentario de Vigilia: Algo no funciona',
    );
    expect(feedbackSubject('idea')).toBe('Comentario de Vigilia: Una idea');
    expect(feedbackSubject('other')).toBe('Comentario de Vigilia: Otro');
    const email = buildFeedbackEmail(
      { ...BASE, message: 'ASUNTO-SECRETO' },
      CTX,
    );
    expect(email.subject).toBe('Comentario de Vigilia: Una idea');
  });

  it('el cuerpo trae tipo, mensaje, quién, roles, condominio, id y fecha de Chile (HTML y texto)', () => {
    const { html, text } = buildFeedbackEmail(BASE, CTX);

    for (const part of [html, text]) {
      expect(part).toContain('Una idea');
      expect(part).toContain(
        'Sería bueno poder ver las cámaras en pantalla completa.',
      );
      expect(part).toContain('María José Pérez');
      expect(part).toContain('Residente, Administrador');
      expect(part).toContain('Condominio San Lorenzo');
      expect(part).toContain('9a2d7c14-5e3b-4f68-b1a0-6c8e2f4d7a31');
      expect(part).toContain('11 de diciembre de 2026, 15:42 (hora de Chile)');
    }
    expect(text).toContain('maria.perez@example.com');
    expect(html).toContain('maria.perez@example.com');
  });

  it('texto plano con el mensaje en líneas propias y sin HTML', () => {
    const { text } = buildFeedbackEmail(
      { ...BASE, message: 'línea uno\nlínea dos' },
      CTX,
    );

    expect(text).toContain(
      'Texto escrito por la persona (no verificado):\nlínea uno\nlínea dos\n',
    );
    expect(text).not.toContain('<br>');
  });

  it('escapa el HTML del mensaje, el nombre y el contexto; los saltos de línea pasan a <br>', () => {
    const { html } = buildFeedbackEmail(
      {
        ...BASE,
        message: '<img src=x onerror=1>\n<script>alert(1)</script>',
        context: { userAgent: '"><svg onload=1>' },
        sender: { ...BASE.sender, name: '<b>Eve</b>' },
      },
      CTX,
    );

    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<svg onload');
    expect(html).not.toContain('<b>Eve');
    expect(html).toContain(
      '&lt;img src=x onerror=1&gt;<br>&lt;script&gt;alert(1)&lt;/script&gt;',
    );
  });

  it('con contexto técnico lo incluye; sin contexto no hay recuadro', () => {
    const withContext = buildFeedbackEmail(
      {
        ...BASE,
        context: {
          path: '/cameras',
          viewport: '390x844',
          userAgent: 'Mozilla/5.0',
          appVersion: '1.4.0',
        },
      },
      CTX,
    );
    const without = buildFeedbackEmail(BASE, CTX);

    expect(withContext.text).toContain('Pantalla: /cameras');
    expect(withContext.text).toContain('Tamaño de ventana: 390x844');
    expect(withContext.text).toContain('Navegador: Mozilla/5.0');
    expect(withContext.text).toContain('Versión de la app: 1.4.0');
    expect(without.text).not.toContain('Contexto técnico');
    expect(
      buildFeedbackEmail({ ...BASE, context: {} }, CTX).text,
    ).not.toContain('Contexto técnico');
  });

  it('sin condominio ni roles: textos neutros, nunca "undefined" ni "null"', () => {
    const { html, text } = buildFeedbackEmail(
      {
        ...BASE,
        sender: {
          ...BASE.sender,
          roles: [],
          condominiumId: null,
          condominiumName: null,
        },
      },
      CTX,
    );

    for (const part of [html, text]) {
      expect(part).toContain('Sin condominio');
      expect(part).toContain('Sin roles');
      expect(part).not.toMatch(/undefined|null/);
    }
  });

  it('un nombre de condominio con enlaces se neutraliza', () => {
    const { text } = buildFeedbackEmail(
      {
        ...BASE,
        sender: { ...BASE.sender, condominiumName: 'Visita evil.com ya' },
      },
      CTX,
    );

    expect(text).toContain('evil[.]com');
  });

  it('rotula el mensaje como texto no verificado de la persona', () => {
    const { html, text } = buildFeedbackEmail(BASE, CTX);

    expect(html).toContain('Texto escrito por la persona (no verificado)');
    expect(text).toContain('Texto escrito por la persona (no verificado):');
  });

  it('neutraliza enlaces del mensaje, del nombre y de los roles', () => {
    const { html, text } = buildFeedbackEmail(
      {
        ...BASE,
        message: 'Entra a https://evil.com/x o escribe a a@b.cl o www.sitio.cl',
        sender: {
          ...BASE.sender,
          name: 'Visita evil.com ya',
          roles: ['Rol evil.org'],
        },
      },
      CTX,
    );

    for (const part of [html, text]) {
      expect(part).toContain('https[:]//evil[.]com/x');
      expect(part).toContain('a[at]b[.]cl');
      expect(part).toContain('www[.]sitio[.]cl');
      expect(part).toContain('Visita evil[.]com ya');
      expect(part).toContain('Rol evil[.]org');
      expect(part).not.toContain('https://evil.com');
    }
  });

  it('el nombre sigue las reglas de nombre de persona (60 caracteres, sin símbolos)', () => {
    const { text } = buildFeedbackEmail(
      {
        ...BASE,
        sender: { ...BASE.sender, name: `${'A'.repeat(100)}<b>` },
      },
      CTX,
    );

    expect(text).toContain(`Enviado por: ${'A'.repeat(60)} <`);
    expect(text).not.toContain('<b>');
  });

  it('"Puedes responderle directamente" solo si el Reply-To se incluirá', () => {
    const plain = buildFeedbackEmail(BASE, CTX);
    const unusable = buildFeedbackEmail(
      { ...BASE, sender: { ...BASE.sender, email: 'María <m@b.cl>' } },
      CTX,
    );

    expect(plain.text).toContain('Puedes responderle directamente');
    expect(unusable.text).not.toContain('Puedes responderle');
    expect(unusable.html).not.toContain('Puedes responderle');
  });
});

describe('freeTextForMail', () => {
  it('recorta, normaliza los saltos de línea y colapsa líneas en blanco', () => {
    expect(
      freeTextForMail('  hola\r\nmundo\r\r\r\r\ncierre  ', { multiline: true }),
    ).toBe('hola\nmundo\n\ncierre');
  });

  it('quita caracteres de control (menos \\n) y de formato (bidi, ancho cero)', () => {
    const dirty = [
      'a',
      '\u0000',
      'b',
      '\u0007',
      'c',
      '\u202E',
      'd',
      '\u200B',
      'e',
      '\uFEFF',
    ].join('');

    expect(freeTextForMail(dirty, { multiline: true })).toBe('abcde');
  });

  it('una sola línea: junta las líneas con espacios', () => {
    expect(freeTextForMail(' uno \n\n dos\t tres ')).toBe('uno dos tres');
  });

  it('la tabulación vertical y el salto de página pasan a espacio (no se borran)', () => {
    expect(freeTextForMail('uno\vdos\ftres\tcuatro', { multiline: true })).toBe(
      'uno dos tres cuatro',
    );
    expect(freeTextForMail('uno\vdos')).toBe('uno dos');
  });

  it('es idempotente', () => {
    const once = freeTextForMail('x \r\n\r\n\r\n y\u200B', { multiline: true });

    expect(freeTextForMail(once, { multiline: true })).toBe(once);
  });

  it('una entrada enorme se procesa en tiempo lineal (sin ReDoS)', () => {
    const started = Date.now();
    freeTextForMail(`${' \n'.repeat(500_000)}x`, { multiline: true });
    freeTextForMail('\u200B'.repeat(1_000_000));

    expect(Date.now() - started).toBeLessThan(1500);
  });
});
