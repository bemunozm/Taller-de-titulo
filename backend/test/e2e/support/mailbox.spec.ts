import * as nodemailer from 'nodemailer';
import {
  startFakeSmtpServer,
  type CapturedMail,
} from '../harness/fake-smtp-server';
import {
  decodeMail,
  decodeQuotedPrintable,
  emailChangeTokenIn,
  type ReadMail,
} from './mailbox';

/**
 * Pieza unitaria de la bandeja de los e2e: el enlace de confirmación se lee
 * del correo REAL que arma nodemailer (quoted-printable, líneas largas), y el
 * sumidero avisa de cada mensaje (`onMessage`) para dejarlo en el JSONL.
 */
describe('mailbox (harness e2e)', () => {
  it('decodeQuotedPrintable une líneas blandas y decodifica bytes', () => {
    expect(decodeQuotedPrintable('a=3Db=\r\nc =C3=A1')).toBe('a=bc á');
  });

  it('lee el token del enlace de un correo que pasó por nodemailer y el sumidero', async () => {
    const seen: CapturedMail[] = [];
    const server = await startFakeSmtpServer('127.0.0.1', {
      onMessage: (mail) => seen.push(mail),
    });
    const token = 'k3Jx0m1lq0Z0o2m1Qd7vZpXb2q9s0n7y3b8uWc5aLkE';
    const url = `http://localhost:5173/auth/confirm-email-change?token=${token}`;
    const transport = nodemailer.createTransport({
      host: server.host,
      port: server.port,
      secure: false,
    });
    try {
      await transport.sendMail({
        from: 'a@vigilia.test',
        to: 'Nuevo@Vigilia.test',
        subject: 'Confirma tu correo',
        text: `Abre ${url}`,
        html: `<p>${'Texto largo con ñ y tildes. '.repeat(20)}</p><a href="${url}">Confirmar</a>`,
      });
    } finally {
      transport.close();
      await server.close();
    }

    expect(seen).toHaveLength(1);
    const mail: ReadMail = {
      to: seen[0].to,
      raw: seen[0].raw,
      text: decodeMail(seen[0].raw),
    };
    expect(emailChangeTokenIn(mail)).toBe(token);
  });
});
