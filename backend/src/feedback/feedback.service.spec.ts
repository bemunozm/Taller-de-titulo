import { HttpException, HttpStatus } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { MailService } from '../mail/mail.service';
import type { UsersService } from '../users/users.service';
import {
  FEEDBACK_GLOBAL_MAX_PER_WINDOW,
  FEEDBACK_GLOBAL_WINDOW_MS,
  SlidingWindowCap,
} from './feedback-global-cap';
import {
  FEEDBACK_RATE_LIMIT_MESSAGE,
  FeedbackService,
  type FeedbackSubmitter,
} from './feedback.service';

const SUBMITTER: FeedbackSubmitter = {
  id: 'user-1',
  name: 'María',
  email: 'maria@example.com',
  roles: ['Residente'],
  organizationId: null,
};

describe('FeedbackService: tope global por hora', () => {
  let sendFeedback: jest.Mock;
  let env: Record<string, string | undefined>;

  function build(): FeedbackService {
    sendFeedback = jest.fn().mockResolvedValue(undefined);
    const config = {
      get: (key: string): string | undefined => env[key],
    } as unknown as ConfigService;
    const mail = { sendFeedback } as unknown as MailService;
    const users = {
      findOrganizationName: jest.fn(),
    } as unknown as UsersService;
    return new FeedbackService(config, mail, users);
  }

  const input = { category: 'idea' as const, message: 'Hola' };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-12T10:00:00.000Z'));
    env = { FEEDBACK_EMAIL_TO: 'equipo@vigilia.example' };
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('el comentario 41.º de la ventana responde 429 con el mismo mensaje del límite por persona', async () => {
    const service = build();
    for (let i = 0; i < FEEDBACK_GLOBAL_MAX_PER_WINDOW; i++) {
      // Distintas personas: el tope global no depende de quién escribe.
      await service.send({ ...SUBMITTER, id: `user-${i}` }, input);
    }

    const rejected = service.send({ ...SUBMITTER, id: 'user-x' }, input);

    await expect(rejected).rejects.toBeInstanceOf(HttpException);
    await expect(rejected).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
      message: FEEDBACK_RATE_LIMIT_MESSAGE,
    });
    expect(FEEDBACK_GLOBAL_MAX_PER_WINDOW).toBe(40);
    expect(sendFeedback).toHaveBeenCalledTimes(FEEDBACK_GLOBAL_MAX_PER_WINDOW);
  });

  it('pasada la ventana vuelve a permitir', async () => {
    const service = build();
    for (let i = 0; i < FEEDBACK_GLOBAL_MAX_PER_WINDOW; i++) {
      await service.send(SUBMITTER, input);
    }
    await expect(service.send(SUBMITTER, input)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });

    jest.advanceTimersByTime(FEEDBACK_GLOBAL_WINDOW_MS + 1);

    await expect(service.send(SUBMITTER, input)).resolves.toBeUndefined();
  });

  it('con la función apagada responde 503 y NO gasta el tope', async () => {
    env = { FEEDBACK_EMAIL_TO: 'no es un correo' };
    const service = build();
    for (let i = 0; i < FEEDBACK_GLOBAL_MAX_PER_WINDOW + 5; i++) {
      await expect(service.send(SUBMITTER, input)).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
      });
    }

    env.FEEDBACK_EMAIL_TO = 'equipo@vigilia.example';

    await expect(service.send(SUBMITTER, input)).resolves.toBeUndefined();
  });

  it('un envío que falla igual cuenta (el intento ya usó el canal)', async () => {
    const service = build();
    sendFeedback.mockRejectedValue(new Error('smtp'));
    for (let i = 0; i < FEEDBACK_GLOBAL_MAX_PER_WINDOW; i++) {
      await expect(service.send(SUBMITTER, input)).rejects.toMatchObject({
        status: HttpStatus.BAD_GATEWAY,
      });
    }

    await expect(service.send(SUBMITTER, input)).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
  });
});

describe('SlidingWindowCap', () => {
  it('ventana deslizante: libera los intentos a medida que salen de la ventana', () => {
    let now = 0;
    const cap = new SlidingWindowCap(2, 1000, () => now);

    expect(cap.tryAcquire()).toBe(true);
    now = 600;
    expect(cap.tryAcquire()).toBe(true);
    now = 900;
    expect(cap.tryAcquire()).toBe(false);
    now = 1000; // el primero (t=0) ya salió
    expect(cap.tryAcquire()).toBe(true);
    expect(cap.tryAcquire()).toBe(false);
  });

  it('un intento rechazado no se registra', () => {
    let now = 0;
    const cap = new SlidingWindowCap(1, 1000, () => now);
    cap.tryAcquire();
    now = 500;
    expect(cap.tryAcquire()).toBe(false);

    now = 1000;

    expect(cap.tryAcquire()).toBe(true);
  });
});
