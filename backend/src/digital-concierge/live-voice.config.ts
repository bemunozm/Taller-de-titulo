import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  parseOpenAiApiBaseUrl,
  parseOpenAiLiveConfig,
  type OpenAiLiveConfig,
} from '../config/env.validation';

const LIVE_ENV_KEYS = [
  'OPENAI_LIVE_MODEL',
  'OPENAI_LIVE_VOICE',
  'OPENAI_LIVE_DELEGATE_MODEL',
  'OPENAI_LIVE_MAX_CALL_SECONDS',
  'OPENAI_LIVE_HANGUP_DELAY_MS',
  'OPENAI_LIVE_RESIDENT_WAIT_SECONDS',
  'OPENAI_LIVE_CONNECT_DEADLINE_SECONDS',
  'OPENAI_LIVE_POST_OUTCOME_IDLE_SECONDS',
  'OPENAI_LIVE_POST_OUTCOME_MAX_SECONDS',
  'OPENAI_LIVE_DELEGATION_STALL_SECONDS',
] as const;

/**
 * Configuración de la voz Live del kiosko (variables `OPENAI_LIVE_*` y
 * `OPENAI_API_BASE_URL`), resuelta una vez al arrancar. Un valor inválido
 * detiene el arranque (fail-closed). La API key se lee al usarla y nunca se
 * expone fuera de este servicio.
 */
@Injectable()
export class LiveVoiceConfig {
  readonly values: OpenAiLiveConfig;
  readonly apiBaseUrl: string;

  constructor(private readonly configService: ConfigService) {
    const env: Record<string, string | undefined> = {};
    for (const key of LIVE_ENV_KEYS) {
      env[key] = configService.get<string>(key);
    }
    this.values = parseOpenAiLiveConfig(env);
    this.apiBaseUrl = parseOpenAiApiBaseUrl(
      configService.get<string>('OPENAI_API_BASE_URL'),
    );
  }

  /** `OPENAI_API_KEY`, o `undefined` si falta (el caller responde 502/503, sin loguearla). */
  get apiKey(): string | undefined {
    const key = this.configService.get<string>('OPENAI_API_KEY');
    return key && key.length > 0 ? key : undefined;
  }
}
