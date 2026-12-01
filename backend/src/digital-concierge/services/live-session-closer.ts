import { Inject, Injectable, Logger } from '@nestjs/common';
import { errorMessage } from '../../common/utils/error-message.util';
import { LiveVoiceConfig } from '../live-voice.config';
import {
  SIDEBAND_CONNECTION_FACTORY,
  type SidebandConnectionFactory,
} from './sideband-connection';

/** Formato de `live_u2_...`: se valida antes de usarlo en la URL del sideband. */
export const LIVE_SESSION_ID_PATTERN = /^live_[A-Za-z0-9_-]{1,128}$/;

/** Espera máxima de todo el cierre efímero (conectar + `session.close` + confirmación). */
const CLOSE_UPSTREAM_TIMEOUT_MS = 6_000;

/**
 * Cierra en OpenAI una sesión Live que el backend ya no controla (creación
 * parcial, sideband caído, cliente que abortó): abre un sideband efímero,
 * manda `session.close` y espera `session.closed` o el plazo. El replay de 3 s
 * del sideband se ignora (solo se mira `session.closed`), así que no ejecuta
 * ninguna tool. Best-effort: NUNCA lanza.
 */
@Injectable()
export class LiveSessionCloser {
  private readonly logger = new Logger(LiveSessionCloser.name);

  constructor(
    private readonly config: LiveVoiceConfig,
    @Inject(SIDEBAND_CONNECTION_FACTORY)
    private readonly connectionFactory: SidebandConnectionFactory,
  ) {}

  async close(liveSessionId: string): Promise<void> {
    try {
      const apiKey = this.config.apiKey;
      if (!apiKey || !LIVE_SESSION_ID_PATTERN.test(liveSessionId)) {
        return;
      }
      const base = this.config.apiBaseUrl.replace(/^http/, 'ws');
      const connection = this.connectionFactory(
        `${base}/v1/live/sessions/${encodeURIComponent(liveSessionId)}/attach`,
        apiKey,
      );
      await new Promise<void>((resolve) => {
        let finished = false;
        const timer = setTimeout(() => finish(), CLOSE_UPSTREAM_TIMEOUT_MS);
        timer.unref();
        const finish = (): void => {
          if (finished) {
            return;
          }
          finished = true;
          clearTimeout(timer);
          try {
            connection.close();
          } catch {
            // ya cerrado
          }
          resolve();
        };
        connection.onOpen(() => {
          try {
            connection.send(
              JSON.stringify({
                type: 'session.close',
                event_id: `close-${Date.now()}`,
              }),
            );
          } catch {
            finish();
          }
        });
        connection.onMessage((raw) => {
          try {
            const parsed: unknown = JSON.parse(raw);
            if (
              typeof parsed === 'object' &&
              parsed !== null &&
              (parsed as { type?: unknown }).type === 'session.closed'
            ) {
              finish();
            }
          } catch {
            // no es JSON: se ignora
          }
        });
        connection.onClose(finish);
        connection.onError(finish);
      });
      this.logger.log(`Cierre upstream de la sesión Live ${liveSessionId}`);
    } catch (error: unknown) {
      this.logger.warn(
        `No se pudo cerrar upstream la sesión Live ${liveSessionId}: ${errorMessage(error)}`,
      );
    }
  }
}
