import { existsSync, readFileSync } from 'node:fs';
import type { CapturedMail } from '../harness/fake-smtp-server';
import { readRunState } from '../harness/run-state';
import { eventually } from './eventually';

/**
 * Bandeja de entrada de los e2e: lee los correos que capturó el sumidero SMTP
 * (`fake-smtp-server.ts`), que el `globalSetup` deja en un JSONL. Los tests
 * corren en otro contexto de Jest que el sumidero, así que el archivo es el
 * puente. Sin dependencias nuevas.
 */
export interface ReadMail {
  to: string[];
  /** Mensaje crudo (encabezados + cuerpo). */
  raw: string;
  /** Encabezados y cuerpos con quoted-printable/base64 ya decodificados. */
  text: string;
}

/** Decodifica quoted-printable (RFC 2045): `=\r\n` une líneas, `=XX` es un byte. */
export function decodeQuotedPrintable(input: string): string {
  const joined = input.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < joined.length; i++) {
    const hex = joined.slice(i + 1, i + 3);
    if (joined[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else {
      bytes.push(...Buffer.from(joined[i], 'utf8'));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Texto legible del mensaje: decodifica cada parte según su encoding. */
export function decodeMail(raw: string): string {
  const parts = raw.split(/\r?\n\r?\n/);
  const decoded: string[] = [];
  let encoding = '';
  for (const part of parts) {
    const match = /content-transfer-encoding:\s*([\w-]+)/i.exec(part);
    if (match) {
      encoding = match[1].toLowerCase();
      decoded.push(part);
      continue;
    }
    if (encoding === 'quoted-printable') {
      decoded.push(decodeQuotedPrintable(part));
    } else if (encoding === 'base64') {
      decoded.push(
        Buffer.from(
          part.replace(/--.*$/m, '').replace(/\s+/g, ''),
          'base64',
        ).toString('utf8'),
      );
    } else {
      decoded.push(part);
    }
  }
  return decoded.join('\n\n');
}

export function readMails(): ReadMail[] {
  const file = readRunState().mailFile;
  if (!file || !existsSync(file)) {
    return [];
  }
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as CapturedMail)
    .map((mail) => ({
      to: mail.to.map((address) => address.toLowerCase()),
      raw: mail.raw,
      text: decodeMail(mail.raw),
    }));
}

/** Correos dirigidos a `address` que cumplen `match`. */
export function mailsTo(
  address: string,
  match: (mail: ReadMail) => boolean = () => true,
): ReadMail[] {
  const wanted = address.toLowerCase();
  return readMails().filter((mail) => mail.to.includes(wanted) && match(mail));
}

/** Espera a que llegue al menos `count` correos a `address` que cumplan `match`. */
export function waitForMails(
  address: string,
  match: (mail: ReadMail) => boolean,
  what: string,
  count = 1,
): Promise<ReadMail[]> {
  return eventually(
    () => Promise.resolve(mailsTo(address, match)),
    (mails) => mails.length >= count,
    what,
  );
}

const CONFIRM_LINK = /\/auth\/confirm-email-change\?token=([A-Za-z0-9_-]+)/;

/** Token del enlace de confirmación de cambio de correo dentro de un correo. */
export function emailChangeTokenIn(mail: ReadMail): string | null {
  return CONFIRM_LINK.exec(mail.text)?.[1] ?? null;
}

/** ¿El correo lleva un enlace de confirmación de cambio de correo? */
export function hasEmailChangeLink(mail: ReadMail): boolean {
  return emailChangeTokenIn(mail) !== null;
}
