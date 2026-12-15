import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { buildSofiaStartInstruction } from '../../agent/prompts/sofia.prompt';
import type { ToolRegistryService } from '../../agent/tool-registry.service';
import type { AuthorizedContext } from '../../agent/types/authorized-context.type';
import type { VigiliaTool } from '../../agent/types/vigilia-tool.type';
import type { LiveVoiceConfig } from '../live-voice.config';
import type { LiveSessionCloser } from './live-session-closer';
import { LiveVoiceSessionService } from './live-voice-session.service';

const API_KEY = 'sk-test-secret-key';
const SDP_OFFER = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';

const ctx: AuthorizedContext = {
  tenantId: 'org-1',
  isSuperAdmin: false,
  role: 'hub',
  channel: 'web-kiosk',
  scopes: ['digital-concierge.access'],
  requestId: 'req-1',
  sessionId: 'sess-1',
};

function fakeTool(
  name: string,
  inputSchema: z.ZodType,
): VigiliaTool<unknown, unknown> {
  return {
    name,
    description: `desc ${name}`,
    inputSchema,
    outputSchema: z.unknown(),
    access: 'read',
    requiresApproval: false,
    requiredScopes: [],
    allowedChannels: ['web-kiosk'],
    execute: () => Promise.resolve(null),
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('LiveVoiceSessionService', () => {
  const config = {
    values: {
      model: 'gpt-live-1',
      voice: 'marin',
      delegateModel: 'gpt-6-luna',
      maxCallSeconds: 360,
      hangupDelayMs: 6000,
      residentWaitSeconds: 180,
    },
    apiBaseUrl: 'https://api.openai.test',
    apiKey: API_KEY,
  } as unknown as LiveVoiceConfig;
  const getAvailableFor = jest.fn();
  const registry = { getAvailableFor } as unknown as ToolRegistryService;
  let fetchMock: jest.SpyInstance;
  let closerClose: jest.Mock;
  let service: LiveVoiceSessionService;

  beforeEach(() => {
    getAvailableFor.mockReturnValue([
      fakeTool('buscar_residente', z.object({ casa: z.string() })),
      fakeTool('finalizar_llamada', z.object({})),
    ]);
    fetchMock = jest.spyOn(global, 'fetch');
    closerClose = jest.fn().mockResolvedValue(undefined);
    service = new LiveVoiceSessionService(config, registry, {
      close: closerClose,
    } as unknown as LiveSessionCloser);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    getAvailableFor.mockReset();
  });

  it('una llamada del kiosco virtual recibe el MISMO prompt de voz y de delegación que el kiosko web (flujo reducido: nombre, RUT o pasaporte y patente)', () => {
    const web = service.buildSession('A-303', ctx, 'a1b2c3d4');
    const virtual = service.buildSession(
      'A-303',
      { ...ctx, channel: 'virtual-kiosk' },
      'a1b2c3d4',
    );

    expect(virtual).toEqual(web);
    const prompts = JSON.stringify([
      virtual.instructions,
      (virtual.delegation as { responses: { instructions: string } }).responses
        .instructions,
    ]);
    // The reduced flow: name, RUT/passport and plate; the only mentions of a
    // phone number or a reason are the instruction NOT to ask for them.
    expect(prompts).toContain('nombre, RUT o pasaporte');
    expect(prompts).toContain('No pidas teléfono ni motivo de la visita');
    expect(prompts).not.toMatch(/guardar_datos_visitante\(telefono/);
    expect(prompts).not.toMatch(/¿[^?]*tel[eé]fono[^?]*\?/i);
  });

  it('POST /v1/live/sessions con la forma de session + transport webrtc', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(201, {
        session: { id: 'live_u2_abc123' },
        transport: { type: 'webrtc', sdp: 'v=0 answer' },
      }),
    );

    const started = await service.start({
      houseNumber: 'A-303',
      sdpOffer: SDP_OFFER,
      ctx,
    });

    expect(started).toEqual({
      liveSessionId: 'live_u2_abc123',
      sdpAnswer: 'v=0 answer',
      outcomeNonce: expect.stringMatching(/^[0-9a-f]{8}$/) as string,
    });
    expect(closerClose).not.toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.openai.test/v1/live/sessions');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
    });
    const body = JSON.parse(init.body as string) as {
      session: Record<string, unknown>;
      transport: unknown;
    };
    expect(body.transport).toEqual({ type: 'webrtc', sdp: SDP_OFFER });
    expect(body.session).toMatchObject({
      model: 'gpt-live-1',
      audio: { output: { voice: 'marin' } },
      delegation: {
        type: 'responses',
        responses: {
          model: 'gpt-6-luna',
          tool_choice: 'auto',
          parallel_tool_calls: false,
        },
      },
    });
    expect(body.session.instructions).toEqual(expect.stringContaining('A-303'));
    // La marca secreta va en las instrucciones de voz y se devuelve para el sideband.
    expect(body.session.instructions).toContain(
      `ACTUALIZACIÓN DEL SISTEMA [${started.outcomeNonce}]`,
    );
    // Sofía habla primero: orden de arranque como mensaje developer de la sesión.
    expect(body.session.input).toEqual([
      {
        type: 'message',
        role: 'developer',
        content: [{ type: 'input_text', text: buildSofiaStartInstruction() }],
      },
    ]);
    expect(JSON.stringify(body.session.input)).not.toContain(
      started.outcomeNonce,
    );
    const responses = (
      body.session.delegation as {
        responses: { instructions: string; tools: Array<{ name: string }> };
      }
    ).responses;
    expect(responses.instructions).toContain('buscar_residente(casa: "A-303")');
    expect(responses.tools.map((t) => t.name)).toEqual([
      'buscar_residente',
      'finalizar_llamada',
    ]);
    expect(responses.tools[0]).toMatchObject({
      type: 'function',
      strict: true,
    });
    // Las tools salen del registro filtrado por el contexto del kiosko.
    expect(getAvailableFor).toHaveBeenCalledWith(ctx);
  });

  it('invalid_offer de OpenAI -> 400 sin repetir el mensaje upstream', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(400, {
        error: {
          code: 'invalid_offer',
          message: 'Offer did not have an audio media section.',
        },
      }),
    );
    await expect(
      service.start({ houseNumber: '15', sdpOffer: SDP_OFFER, ctx }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    [500, { error: { code: 'server_error', message: `boom ${API_KEY}` } }],
    [401, { error: { code: 'invalid_api_key', message: API_KEY } }],
    [400, { error: { code: 'other_code', message: 'x' } }],
    [429, 'not json'],
  ])('status %s -> 502 con mensaje saneado', async (status, body) => {
    fetchMock.mockResolvedValue(jsonResponse(status, body));
    const error: unknown = await service
      .start({ houseNumber: '15', sdpOffer: SDP_OFFER, ctx })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadGatewayException);
    expect(
      JSON.stringify((error as BadGatewayException).getResponse()),
    ).not.toContain(API_KEY);
  });

  it('error de red -> 502', async () => {
    fetchMock.mockRejectedValue(new Error(`ECONNRESET ${API_KEY}`));
    const error: unknown = await service
      .start({ houseNumber: '15', sdpOffer: SDP_OFFER, ctx })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadGatewayException);
    expect(
      JSON.stringify((error as BadGatewayException).getResponse()),
    ).not.toContain(API_KEY);
  });

  it.each([
    [{ session: { id: 'no-es-live' }, transport: { sdp: 'x' } }],
    [{ session: { id: 'live_u2_ok/../x' }, transport: { sdp: 'x' } }],
    [{}],
  ])('respuesta 201 inválida %j -> 502 sin nada que cerrar', async (body) => {
    fetchMock.mockResolvedValue(jsonResponse(201, body));
    await expect(
      service.start({ houseNumber: '15', sdpOffer: SDP_OFFER, ctx }),
    ).rejects.toBeInstanceOf(BadGatewayException);
    expect(closerClose).not.toHaveBeenCalled();
  });

  it('201 con session.id válido pero sin SDP answer: 502 y la sesión creada se cierra upstream', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(201, { session: { id: 'live_u2_ok' }, transport: {} }),
    );
    await expect(
      service.start({ houseNumber: '15', sdpOffer: SDP_OFFER, ctx }),
    ).rejects.toBeInstanceOf(BadGatewayException);
    expect(closerClose).toHaveBeenCalledTimes(1);
    expect(closerClose).toHaveBeenCalledWith('live_u2_ok');
  });

  it('una marca distinta por llamada', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        jsonResponse(201, {
          session: { id: 'live_u2_abc' },
          transport: { sdp: 'ans' },
        }),
      ),
    );
    const input = { houseNumber: '15', sdpOffer: SDP_OFFER, ctx };
    const a = await service.start(input);
    const b = await service.start(input);
    expect(a.outcomeNonce).not.toBe(b.outcomeNonce);
  });

  it('el plazo de creación upstream es de 8 s (el kiosko espera 25 s)', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    fetchMock.mockResolvedValue(
      jsonResponse(201, {
        session: { id: 'live_u2_abc' },
        transport: { sdp: 'ans' },
      }),
    );
    await service.start({ houseNumber: '15', sdpOffer: SDP_OFFER, ctx });
    expect(timeout).toHaveBeenCalledWith(8000);
  });

  it('sin OPENAI_API_KEY -> 502 y no llama a la red', async () => {
    const noKey = new LiveVoiceSessionService(
      { ...config, apiKey: undefined } as unknown as LiveVoiceConfig,
      registry,
      { close: closerClose } as unknown as LiveSessionCloser,
    );
    await expect(
      noKey.start({ houseNumber: '15', sdpOffer: SDP_OFFER, ctx }),
    ).rejects.toBeInstanceOf(BadGatewayException);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(closerClose).not.toHaveBeenCalled();
  });
});
