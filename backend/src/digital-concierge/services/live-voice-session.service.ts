import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
} from '@nestjs/common';
import {
  buildSofiaDelegateInstructions,
  buildSofiaStartInstruction,
  buildSofiaVoiceInstructions,
} from '../../agent/prompts/sofia.prompt';
import { buildResponsesToolDefinitions } from '../../agent/tool-definitions.util';
import { ToolRegistryService } from '../../agent/tool-registry.service';
import type { AuthorizedContext } from '../../agent/types/authorized-context.type';
import { LiveVoiceConfig } from '../live-voice.config';
import { generateOutcomeNonce } from '../live-voice-outcome';
import {
  LIVE_SESSION_ID_PATTERN,
  LiveSessionCloser,
} from './live-session-closer';

/** Ruta de creación de sesiones Live (WebRTC) bajo la base de la API. */
export const LIVE_SESSIONS_PATH = '/v1/live/sessions';

/**
 * Espera máxima de la creación de la sesión en OpenAI. El kiosko aborta a los
 * 25 s: este plazo es menor para que un 502 llegue antes que el abort.
 */
const CREATE_TIMEOUT_MS = 8_000;

const INVALID_OFFER_MESSAGE = 'La oferta de audio del navegador no es válida';
const UPSTREAM_MESSAGE = 'No se pudo iniciar la sesión de voz';

export interface StartLiveSessionInput {
  houseNumber: string;
  sdpOffer: string;
  /** Contexto autorizado del kiosko (canal `web-kiosk`): define las tools de la delegación. */
  ctx: AuthorizedContext;
}

export interface StartedLiveSession {
  liveSessionId: string;
  sdpAnswer: string;
  /** Marca secreta de la llamada (ver `buildSofiaVoiceInstructions`); va al sideband, nunca al kiosko. */
  outcomeNonce: string;
}

/**
 * Crea la sesión Live (gpt-live-1) con delegación Responses: el backend
 * media el SDP (la API key nunca sale del servidor) y devuelve el answer.
 * Protocolo verificado en docs/modulos/kiosco-voz-gpt-live.md §2-§3.
 */
@Injectable()
export class LiveVoiceSessionService {
  private readonly logger = new Logger(LiveVoiceSessionService.name);

  constructor(
    private readonly config: LiveVoiceConfig,
    private readonly toolRegistry: ToolRegistryService,
    private readonly closer: LiveSessionCloser,
  ) {}

  /** Objeto `session` de la sesión Live (modelo de voz + delegación Responses). */
  buildSession(
    houseNumber: string,
    ctx: AuthorizedContext,
    outcomeNonce: string,
  ): Record<string, unknown> {
    const { model, voice, delegateModel } = this.config.values;
    const tools = buildResponsesToolDefinitions(
      this.toolRegistry.getAvailableFor(ctx),
    );
    return {
      model,
      instructions: buildSofiaVoiceInstructions(houseNumber, outcomeNonce),
      // Live API "Greet before the caller speaks": a developer message at
      // creation makes the voice greet without waiting for visitor audio.
      input: [
        {
          type: 'message',
          role: 'developer',
          content: [{ type: 'input_text', text: buildSofiaStartInstruction() }],
        },
      ],
      audio: { output: { voice } },
      delegation: {
        type: 'responses',
        responses: {
          model: delegateModel,
          instructions: buildSofiaDelegateInstructions(houseNumber),
          tools,
          tool_choice: 'auto',
          parallel_tool_calls: false,
        },
      },
    };
  }

  async start(input: StartLiveSessionInput): Promise<StartedLiveSession> {
    const apiKey = this.config.apiKey;
    if (!apiKey) {
      this.logger.error('OPENAI_API_KEY no está configurada');
      throw new BadGatewayException(UPSTREAM_MESSAGE);
    }

    const outcomeNonce = generateOutcomeNonce();
    const body = JSON.stringify({
      session: this.buildSession(input.houseNumber, input.ctx, outcomeNonce),
      transport: { type: 'webrtc', sdp: input.sdpOffer },
    });

    let response: Response;
    try {
      response = await fetch(`${this.config.apiBaseUrl}${LIVE_SESSIONS_PATH}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body,
        signal: AbortSignal.timeout(CREATE_TIMEOUT_MS),
      });
    } catch (error: unknown) {
      this.logger.error(
        `Fallo de red al crear la sesión Live (${error instanceof Error ? error.name : 'desconocido'})`,
      );
      throw new BadGatewayException(UPSTREAM_MESSAGE);
    }

    if (!response.ok) {
      const code = await this.readErrorCode(response);
      this.logger.error(
        `OpenAI rechazó la creación de la sesión Live (status=${response.status}, code=${code ?? 'n/a'})`,
      );
      if (response.status === 400 && code === 'invalid_offer') {
        throw new BadRequestException(INVALID_OFFER_MESSAGE);
      }
      throw new BadGatewayException(UPSTREAM_MESSAGE);
    }

    const created = await this.readCreated(response);
    if (!created.answer) {
      this.logger.error('Respuesta inesperada al crear la sesión Live');
      // OpenAI ya la creó (y factura): se cierra best-effort, sin esperar.
      if (created.liveSessionId) {
        void this.closer.close(created.liveSessionId);
      }
      throw new BadGatewayException(UPSTREAM_MESSAGE);
    }
    return {
      liveSessionId: created.liveSessionId ?? '',
      sdpAnswer: created.answer,
      outcomeNonce,
    };
  }

  /** `error.code` del cuerpo de error (nunca el mensaje: puede traer partes del SDP). */
  private async readErrorCode(response: Response): Promise<string | null> {
    try {
      const data: unknown = await response.json();
      const error = asRecord(asRecord(data)?.error);
      const code = error?.code;
      return typeof code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(code)
        ? code
        : null;
    } catch {
      return null;
    }
  }

  /**
   * `liveSessionId` viene aunque falte el SDP answer (creación parcial: hay
   * que cerrarla); `answer` solo si la respuesta está completa.
   */
  private async readCreated(
    response: Response,
  ): Promise<{ liveSessionId: string | null; answer: string | null }> {
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      return { liveSessionId: null, answer: null };
    }
    const root = asRecord(data);
    const id = asRecord(root?.session)?.id;
    const sdp = asRecord(root?.transport)?.sdp;
    const liveSessionId =
      typeof id === 'string' && LIVE_SESSION_ID_PATTERN.test(id) ? id : null;
    const answer = typeof sdp === 'string' && sdp.length > 0 ? sdp : null;
    return { liveSessionId, answer: liveSessionId ? answer : null };
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}
