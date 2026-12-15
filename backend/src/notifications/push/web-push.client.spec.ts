import { execFileSync } from 'node:child_process';
import { createECDH, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import * as https from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import * as webpush from 'web-push';
import { PushConfigService } from './push-config.service';
import {
  LibWebPushClient,
  PUSH_REQUEST_TIMEOUT_MS,
  classifyPushFailure,
  type PushSubscriptionData,
} from './web-push.client';

/**
 * Prueba con la librería REAL de Web Push (3.6.7, CommonJS): cifra de verdad
 * (aes128gcm), firma con VAPID y manda la petición HTTP a un servidor falso
 * local con TLS propio. El servicio de push real (FCM, Mozilla, Apple) NO se
 * puede probar desde aquí; esto prueba todo lo nuestro hasta la puerta de
 * salida y que el mensaje que sale es el que el service worker descifraría.
 */

// `http_ece` no trae tipos; es la librería que `web-push` usa para cifrar y
// permite verificar el mensaje descifrado con la clave del "navegador".
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ece = require('http_ece') as {
  decrypt: (
    body: Buffer,
    params: {
      version: string;
      privateKey: ReturnType<typeof createECDH>;
      authSecret: Buffer;
    },
  ) => Buffer;
};

interface Received {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function makeCertificate(): { key: string; cert: string } | null {
  const dir = mkdtempSync(join(tmpdir(), 'vigilia-push-'));
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        join(dir, 'key.pem'),
        '-out',
        join(dir, 'cert.pem'),
        '-days',
        '1',
        '-subj',
        '/CN=127.0.0.1',
        '-addext',
        'subjectAltName=IP:127.0.0.1',
      ],
      { stdio: 'ignore' },
    );
    return {
      key: readFileSync(join(dir, 'key.pem'), 'utf8'),
      cert: readFileSync(join(dir, 'cert.pem'), 'utf8'),
    };
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const tls = makeCertificate();
const describeWithTls = tls ? describe : describe.skip;

describe('PUSH_REQUEST_TIMEOUT_MS', () => {
  it('es corto (5 s): un servicio de push degradado no retiene el turno de los demás avisos', () => {
    expect(PUSH_REQUEST_TIMEOUT_MS).toBeLessThanOrEqual(5_000);
  });
});

describe('classifyPushFailure', () => {
  it.each([
    [404, 'gone'],
    [410, 'gone'],
    [400, 'rejected'],
    [401, 'rejected'],
    [403, 'rejected'],
    [413, 'rejected'],
    [429, 'retry'],
    [500, 'retry'],
    [503, 'retry'],
  ])('HTTP %i -> %s', (status, expected) => {
    expect(classifyPushFailure(status, undefined).status).toBe(expected);
  });

  it('lee Retry-After de un 429', () => {
    expect(classifyPushFailure(429, '7')).toEqual({
      status: 'retry',
      statusCode: 429,
      retryAfterSeconds: 7,
    });
    expect(classifyPushFailure(429, 'mañana')).toMatchObject({
      retryAfterSeconds: null,
    });
  });
});

describe('librería web-push (versión fijada)', () => {
  it('se puede cargar con require en el build CommonJS y en Jest, y genera claves VAPID del largo esperado', () => {
    // web-push 4.x es solo ESM y falla aquí ("Must use import to load ES Module").
    const keys = webpush.generateVAPIDKeys();
    expect(keys.publicKey).toHaveLength(87);
    expect(keys.privateKey).toHaveLength(43);
  });
});

describeWithTls(
  'LibWebPushClient contra un servidor de push falso (TLS local)',
  () => {
    const vapid = webpush.generateVAPIDKeys();
    const browser = createECDH('prime256v1');
    browser.generateKeys();
    const authSecret = randomBytes(16);
    let server: https.Server;
    let received: Received[];
    let respondWith: { status: number; headers?: Record<string, string> };
    let subscription: PushSubscriptionData;
    let client: LibWebPushClient;

    beforeAll(async () => {
      received = [];
      respondWith = { status: 201 };
      server = https.createServer(
        { key: tls?.key, cert: tls?.cert },
        (req, res) => {
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) => chunks.push(chunk));
          req.on('end', () => {
            received.push({
              path: req.url ?? '',
              headers: req.headers,
              body: Buffer.concat(chunks),
            });
            res.writeHead(respondWith.status, respondWith.headers);
            res.end();
          });
        },
      );
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      const { port } = server.address() as AddressInfo;
      subscription = {
        endpoint: `https://127.0.0.1:${port}/push/dispositivo-1`,
        p256dh: browser.getPublicKey().toString('base64url'),
        auth: authSecret.toString('base64url'),
      };
      const config = new PushConfigService({
        get: (name: string) =>
          ({
            VAPID_PUBLIC_KEY: vapid.publicKey,
            VAPID_PRIVATE_KEY: vapid.privateKey,
            VAPID_SUBJECT: 'mailto:avisos@vigilia.example.cl',
          })[name],
      } as unknown as ConfigService);
      client = new LibWebPushClient(config);
      client.useAgentForTests(new https.Agent({ rejectUnauthorized: false }));
    });

    afterAll(async () => {
      await new Promise((resolve) => server.close(resolve));
    });

    beforeEach(() => {
      received = [];
      respondWith = { status: 201 };
    });

    it('envía cifrado (aes128gcm), firmado con VAPID, con TTL, urgencia y topic; el navegador lo puede descifrar', async () => {
      const message = JSON.stringify({ v: 1, title: 'Aviso', body: 'Hola' });

      const result = await client.send(subscription, message, {
        ttlSeconds: 120,
        urgency: 'high',
        topic: 'abcDEF123_-',
      });

      expect(result).toEqual({ status: 'sent' });
      expect(received).toHaveLength(1);
      const [request] = received;
      expect(request.path).toBe('/push/dispositivo-1');
      expect(request.headers['content-encoding']).toBe('aes128gcm');
      expect(request.headers.ttl).toBe('120');
      expect(request.headers.urgency).toBe('high');
      expect(request.headers.topic).toBe('abcDEF123_-');
      expect(String(request.headers.authorization)).toMatch(/^vapid t=.+, k=/);
      expect(String(request.headers.authorization)).toContain(vapid.publicKey);
      // El cuerpo viaja cifrado: ni el texto ni nada legible.
      expect(request.body.toString('utf8')).not.toContain('Hola');
      // ...y el navegador (con su clave privada) recupera el mensaje exacto.
      const plain = ece.decrypt(request.body, {
        version: 'aes128gcm',
        privateKey: browser,
        authSecret,
      });
      expect(plain.toString('utf8')).toBe(message);
    });

    it('404 y 410: la suscripción ya no existe', async () => {
      for (const status of [404, 410]) {
        respondWith = { status };
        await expect(
          client.send(subscription, '{}', {
            ttlSeconds: 60,
            urgency: 'normal',
          }),
        ).resolves.toEqual({ status: 'gone' });
      }
    });

    it('5xx y 429 son transitorios; 400/403 son rechazos', async () => {
      respondWith = { status: 503 };
      await expect(
        client.send(subscription, '{}', { ttlSeconds: 60, urgency: 'normal' }),
      ).resolves.toMatchObject({ status: 'retry', statusCode: 503 });

      respondWith = { status: 429, headers: { 'retry-after': '3' } };
      await expect(
        client.send(subscription, '{}', { ttlSeconds: 60, urgency: 'normal' }),
      ).resolves.toMatchObject({
        status: 'retry',
        statusCode: 429,
        retryAfterSeconds: 3,
      });

      respondWith = { status: 403 };
      await expect(
        client.send(subscription, '{}', { ttlSeconds: 60, urgency: 'normal' }),
      ).resolves.toEqual({ status: 'rejected', statusCode: 403 });
    });

    it('red caída: transitorio, sin lanzar', async () => {
      const dead = { ...subscription, endpoint: 'https://127.0.0.1:1/push/x' };
      await expect(
        client.send(dead, '{}', { ttlSeconds: 60, urgency: 'normal' }),
      ).resolves.toMatchObject({ status: 'retry', statusCode: null });
    });

    it('sin claves VAPID no envía nada', async () => {
      const disabled = new LibWebPushClient(
        new PushConfigService({
          get: () => undefined,
        } as unknown as ConfigService),
      );
      await expect(
        disabled.send(subscription, '{}', {
          ttlSeconds: 60,
          urgency: 'normal',
        }),
      ).resolves.toEqual({ status: 'rejected', statusCode: 0 });
      expect(received).toHaveLength(0);
    });
  },
);
