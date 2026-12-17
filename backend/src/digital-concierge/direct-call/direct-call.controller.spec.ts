import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { HttpService } from '@nestjs/axios';
import { AxiosError, type AxiosResponse } from 'axios';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { of, throwError } from 'rxjs';
import type { AuthorizedContext } from '../../agent/types/authorized-context.type';
import { buildIntercomCallPushCopy } from '../intercom-call-push';
import type { DigitalConciergeService } from '../services/digital-concierge.service';
import { DirectCallController } from './direct-call.controller';
import { DirectCallSignalingDto } from './direct-call.dto';
import {
  DIRECT_CALL_PEER_NOT_READY,
  DirectCallSignalingService,
  signalingPathFor,
} from './direct-call-signaling.service';
import type { DirectCallService } from './direct-call.service';

const SESSION = 'concierge-session-1';
const CALL_ID = '0d6a3c1e-8a4b-4f2e-9c1d-7b5e3a2f1c0d';
const AUDIO_OFFER =
  'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendonly\r\n';

function ctx(overrides: Partial<AuthorizedContext>): AuthorizedContext {
  return {
    tenantId: 'org-1',
    isSuperAdmin: false,
    role: 'hub',
    channel: 'web-kiosk',
    scopes: ['digital-concierge.access'],
    requestId: 'req-1',
    ...overrides,
  };
}

describe('DirectCallController', () => {
  let fromRequest: jest.Mock;
  let authorizeDirectCall: jest.Mock;
  let authorizeDirectCallParticipant: jest.Mock;
  let endSessionIfActive: jest.Mock;
  let start: jest.Mock;
  let negotiate: jest.Mock;
  let hangUp: jest.Mock;
  let controller: DirectCallController;

  const kioskReq = {
    hub: { hubId: 'kiosk-1', organizationId: 'org-1' },
  } as never;
  const visitorReq = {
    hub: { hubId: 'vk-1', organizationId: 'org-1' },
    visitor: { visitorId: 'visitor-1' },
  } as never;
  const humanReq = { user: { id: 'resident-1' } } as never;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    fromRequest = jest.fn(() => ctx({}));
    authorizeDirectCall = jest.fn().mockResolvedValue({
      conciergeSessionId: SESSION,
      sessionRowId: 'row-1',
      organizationId: 'org-1',
      notifiedResidentIds: ['resident-1'],
      alreadyStarted: false,
      requestExpiresAt: new Date(),
    });
    authorizeDirectCallParticipant = jest.fn().mockResolvedValue({});
    endSessionIfActive = jest.fn().mockResolvedValue(true);
    start = jest.fn().mockResolvedValue({ callId: CALL_ID });
    negotiate = jest.fn().mockResolvedValue({ answer: 'ANSWER' });
    hangUp = jest.fn().mockReturnValue({ ended: true });
    controller = new DirectCallController(
      {
        authorizeDirectCall,
        authorizeDirectCallParticipant,
        endSessionIfActive,
      } as unknown as DigitalConciergeService,
      { start, negotiate, hangUp } as unknown as DirectCallService,
      { fromRequest },
    );
  });

  afterEach(() => jest.restoreAllMocks());

  describe('POST direct-call (tomar)', () => {
    it('el residente: autoriza con las reglas de /respond y arranca con SU usuario; closeSession cierra la sesión', async () => {
      fromRequest.mockReturnValue(
        ctx({ channel: 'human', userId: 'resident-1', role: 'Residente' }),
      );
      await controller.start(SESSION, humanReq);
      expect(authorizeDirectCall).toHaveBeenCalledWith(
        SESSION,
        expect.objectContaining({ kind: 'human', userId: 'resident-1' }),
      );
      const [startInput] = start.mock.calls[0] as [
        { residentUserId: string; closeSession: (s: string) => Promise<void> },
      ];
      expect(startInput.residentUserId).toBe('resident-1');
      await startInput.closeSession('completed');
      expect(endSessionIfActive).toHaveBeenCalledWith(SESSION, 'completed');
    });

    it('un dispositivo (kiosko o visitante) nunca toma la llamada -> 403', async () => {
      await expect(controller.start(SESSION, kioskReq)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(
        controller.start(SESSION, visitorReq),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(start).not.toHaveBeenCalled();
    });

    it('sin sesión de usuario -> 401', async () => {
      fromRequest.mockReturnValue(ctx({ channel: 'human' }));
      await expect(controller.start(SESSION, humanReq)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('la autorización falla -> no arranca nada', async () => {
      fromRequest.mockReturnValue(
        ctx({ channel: 'human', userId: 'neighbor-1' }),
      );
      authorizeDirectCall.mockRejectedValue(new ForbiddenException());
      await expect(controller.start(SESSION, humanReq)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(start).not.toHaveBeenCalled();
    });
  });

  describe('lado de cada participante (nunca del body)', () => {
    const dto = { callId: CALL_ID, offer: AUDIO_OFFER };

    it('kiosko web dueño -> lado visitante', async () => {
      await controller.whip(SESSION, dto, kioskReq);
      expect(authorizeDirectCallParticipant).toHaveBeenCalledWith(
        SESSION,
        expect.objectContaining({ kind: 'device', hubId: 'kiosk-1' }),
      );
      expect(negotiate).toHaveBeenCalledWith(
        SESSION,
        CALL_ID,
        { side: 'visitor' },
        'whip',
        AUDIO_OFFER,
      );
    });

    it('celular del visitante -> lado visitante con SU visitorId', async () => {
      fromRequest.mockReturnValue(ctx({ channel: 'virtual-kiosk' }));
      await controller.whep(SESSION, dto, visitorReq);
      expect(authorizeDirectCallParticipant).toHaveBeenCalledWith(
        SESSION,
        expect.objectContaining({ kind: 'device', visitorId: 'visitor-1' }),
      );
      expect(negotiate).toHaveBeenCalledWith(
        SESSION,
        CALL_ID,
        { side: 'visitor' },
        'whep',
        AUDIO_OFFER,
      );
    });

    it('humano -> lado residente con su userId (el servicio verifica que sea quien la tomó)', async () => {
      fromRequest.mockReturnValue(
        ctx({ channel: 'human', userId: 'resident-1' }),
      );
      await controller.end(SESSION, humanReq);
      expect(hangUp).toHaveBeenCalledWith(SESSION, {
        side: 'resident',
        userId: 'resident-1',
      });
    });

    it('un citófono físico (sin navegador) -> 403', async () => {
      fromRequest.mockReturnValue(ctx({ channel: 'physical-hub' }));
      await expect(controller.end(SESSION, kioskReq)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(hangUp).not.toHaveBeenCalled();
    });

    it('visitante ajeno -> 403 sin negociar', async () => {
      authorizeDirectCallParticipant.mockRejectedValue(
        new ForbiddenException(),
      );
      await expect(
        controller.whip(SESSION, dto, visitorReq),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(negotiate).not.toHaveBeenCalled();
    });
  });
});

describe('DirectCallSignalingDto (oferta solo de audio)', () => {
  const errors = (body: Record<string, unknown>) =>
    validateSync(plainToInstance(DirectCallSignalingDto, body));

  it('acepta una oferta de audio con callId uuid v4', () => {
    expect(errors({ callId: CALL_ID, offer: AUDIO_OFFER })).toHaveLength(0);
  });

  it.each([
    ['con video', `${AUDIO_OFFER}m=video 9 UDP/TLS/RTP/SAVPF 96\r\n`],
    [
      'con data channel',
      `${AUDIO_OFFER}m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n`,
    ],
    ['sin audio', 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n'],
    ['que no es SDP', 'hola m=audio '],
    ['demasiado grande', `${AUDIO_OFFER}${'a=x\r\n'.repeat(8000)}`],
  ])('rechaza una oferta %s', (_label, offer) => {
    expect(errors({ callId: CALL_ID, offer }).length).toBeGreaterThan(0);
  });

  it('rechaza un callId que no es uuid', () => {
    expect(errors({ callId: 'call-1', offer: AUDIO_OFFER }).length).toBe(1);
  });
});

describe('DirectCallSignalingService', () => {
  const previousSecret = process.env.MEDIAMTX_AUTH_SECRET;
  const previousUrl = process.env.MEDIAMTX_URL;
  let post: jest.Mock;
  let del: jest.Mock;

  function build(): DirectCallSignalingService {
    return new DirectCallSignalingService({
      post,
      delete: del,
    } as unknown as HttpService);
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    process.env.MEDIAMTX_AUTH_SECRET = 'secreto-de-prueba';
    process.env.MEDIAMTX_URL = 'http://mediamtx:8889/';
    post = jest.fn(() =>
      of({
        data: 'ANSWER',
        headers: {
          location: `/call/${CALL_ID}/resident/whep/11111111-2222-4333-8444-555555555555`,
        },
      } as unknown as AxiosResponse<string>),
    );
    del = jest.fn(() => of({} as AxiosResponse));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (previousSecret === undefined) delete process.env.MEDIAMTX_AUTH_SECRET;
    else process.env.MEDIAMTX_AUTH_SECRET = previousSecret;
    if (previousUrl === undefined) delete process.env.MEDIAMTX_URL;
    else process.env.MEDIAMTX_URL = previousUrl;
  });

  it('cada lado publica SOLO su ruta y lee SOLO la del otro', () => {
    expect(signalingPathFor(CALL_ID, 'visitor', 'whip')).toEqual({
      path: `call/${CALL_ID}/visitor`,
      action: 'publish',
    });
    expect(signalingPathFor(CALL_ID, 'visitor', 'whep')).toEqual({
      path: `call/${CALL_ID}/resident`,
      action: 'read',
    });
    expect(signalingPathFor(CALL_ID, 'resident', 'whip')).toEqual({
      path: `call/${CALL_ID}/resident`,
      action: 'publish',
    });
    expect(signalingPathFor(CALL_ID, 'resident', 'whep')).toEqual({
      path: `call/${CALL_ID}/visitor`,
      action: 'read',
    });
  });

  it('reenvía la oferta a MediaMTX con una credencial de llamada (nunca la del backend)', async () => {
    const result = await build().negotiate(CALL_ID, 'visitor', 'whep', 'OFFER');
    expect(result).toEqual({
      answer: 'ANSWER',
      resource: `/call/${CALL_ID}/resident/whep/11111111-2222-4333-8444-555555555555`,
    });
    const [url, body, options] = post.mock.calls[0] as [
      string,
      string,
      { headers: Record<string, string> },
    ];
    expect(url).toBe(`http://mediamtx:8889/call/${CALL_ID}/resident/whep`);
    expect(body).toBe('OFFER');
    const basic = Buffer.from(
      options.headers.Authorization.replace('Basic ', ''),
      'base64',
    ).toString('utf8');
    expect(basic.startsWith('vigilia-call-')).toBe(true);
    expect(basic).not.toContain('vigilia-backend');
    expect(basic).not.toContain('secreto-de-prueba');
  });

  it('un Location inesperado no se guarda (no se usa luego en un DELETE)', async () => {
    post.mockReturnValue(
      of({
        data: 'ANSWER',
        headers: { location: 'http://otro-host/x' },
      } as unknown as AxiosResponse<string>),
    );
    await expect(
      build().negotiate(CALL_ID, 'visitor', 'whip', 'OFFER'),
    ).resolves.toEqual({ answer: 'ANSWER', resource: null });
  });

  it('WHEP sin el otro lado publicando -> 409 peer_not_ready (el cliente reintenta)', async () => {
    const error = new AxiosError('404');
    error.response = {
      status: 404,
      data: {
        error: `no stream is available on path 'call/${CALL_ID}/resident'`,
      },
    } as AxiosResponse;
    post.mockReturnValue(throwError(() => error));
    const failure = build().negotiate(CALL_ID, 'visitor', 'whep', 'OFFER');
    await expect(failure).rejects.toBeInstanceOf(ConflictException);
    await failure.catch((e: ConflictException) =>
      expect(e.getResponse()).toMatchObject({
        code: DIRECT_CALL_PEER_NOT_READY,
      }),
    );
  });

  it('otro rechazo de MediaMTX -> 502 genérico', async () => {
    const error = new AxiosError('400');
    error.response = {
      status: 400,
      data: { error: 'authentication failed' },
    } as AxiosResponse;
    post.mockReturnValue(throwError(() => error));
    await expect(
      build().negotiate(CALL_ID, 'visitor', 'whip', 'OFFER'),
    ).rejects.toBeInstanceOf(BadGatewayException);
  });

  it('sin MEDIAMTX_AUTH_SECRET -> 503 sin contactar a MediaMTX', async () => {
    delete process.env.MEDIAMTX_AUTH_SECRET;
    await expect(
      build().negotiate(CALL_ID, 'visitor', 'whip', 'OFFER'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(post).not.toHaveBeenCalled();
  });

  it('cerrar un recurso: DELETE solo a rutas de llamada', async () => {
    await build().closeResource(
      `/call/${CALL_ID}/visitor/whip/11111111-2222-4333-8444-555555555555`,
    );
    expect(del).toHaveBeenCalledWith(
      `http://mediamtx:8889/call/${CALL_ID}/visitor/whip/11111111-2222-4333-8444-555555555555`,
      expect.anything(),
    );
    del.mockClear();
    await build().closeResource('/porton-a/whep/x');
    expect(del).not.toHaveBeenCalled();
  });
});

describe('aviso con la app cerrada: "La visita pide hablar contigo"', () => {
  it('solo nombre y si viene en vehículo; nunca patente ni RUT', () => {
    expect(
      buildIntercomCallPushCopy({
        visitorName: 'Ana',
        vehicular: true,
        virtual: false,
        talk: true,
      }),
    ).toEqual({
      title: 'La visita pide hablar contigo',
      body: 'Ana pide hablar contigo, en vehículo. Toca para hablar, aprobar o rechazar.',
    });
    expect(
      buildIntercomCallPushCopy({
        visitorName: 'Ana',
        vehicular: false,
        virtual: true,
        talk: true,
      }).body,
    ).toContain('No confirma que esté en la entrada.');
  });
});
