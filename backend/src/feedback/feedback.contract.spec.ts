import { readFileSync } from 'fs';
import { join } from 'path';
import { RATE_LIMIT_POLICIES } from '../common/rate-limit/rate-limit.policies';
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
} from '../mail/templates/feedback-email';
import {
  FEEDBACK_APP_VERSION_MAX_LENGTH,
  FEEDBACK_MESSAGE_MAX_LENGTH,
  FEEDBACK_MESSAGE_MIN_LENGTH,
  FEEDBACK_PATH_MAX_LENGTH,
  FEEDBACK_USER_AGENT_MAX_LENGTH,
  FEEDBACK_VIEWPORT_MAX_LENGTH,
} from './dto/create-feedback.dto';
import { FEEDBACK_RATE_LIMIT_MESSAGE } from './feedback.controller';
import {
  FEEDBACK_SEND_FAILED_MESSAGE,
  FEEDBACK_UNAVAILABLE_MESSAGE,
} from './feedback.service';

interface FeedbackContract {
  constants: {
    envVar: string;
    categories: string[];
    categoryLabels: Record<string, string>;
    limits: Record<string, number | string>;
  };
  messages: Record<string, string>;
}

/** El backend cumple `contracts/feedback.json` (el frontend lo prueba por su lado). */
describe('contracts/feedback.json', () => {
  const contract = JSON.parse(
    readFileSync(
      join(__dirname, '..', '..', '..', 'contracts', 'feedback.json'),
      'utf8',
    ),
  ) as FeedbackContract;

  it('variable, tipos y etiquetas', () => {
    expect(contract.constants.envVar).toBe('FEEDBACK_EMAIL_TO');
    expect(contract.constants.categories).toEqual([...FEEDBACK_CATEGORIES]);
    expect(contract.constants.categoryLabels).toEqual(FEEDBACK_CATEGORY_LABELS);
  });

  it('límites del mensaje y del contexto', () => {
    expect(contract.constants.limits).toMatchObject({
      messageMin: FEEDBACK_MESSAGE_MIN_LENGTH,
      messageMax: FEEDBACK_MESSAGE_MAX_LENGTH,
      contextPathMax: FEEDBACK_PATH_MAX_LENGTH,
      contextViewportMax: FEEDBACK_VIEWPORT_MAX_LENGTH,
      contextUserAgentMax: FEEDBACK_USER_AGENT_MAX_LENGTH,
      contextAppVersionMax: FEEDBACK_APP_VERSION_MAX_LENGTH,
    });
  });

  it('mensajes de error', () => {
    expect(contract.messages).toEqual({
      unavailable: FEEDBACK_UNAVAILABLE_MESSAGE,
      sendFailed: FEEDBACK_SEND_FAILED_MESSAGE,
      tooManyRequests: FEEDBACK_RATE_LIMIT_MESSAGE,
    });
  });

  it('límite de tasa: 5 por hora por usuario', () => {
    expect(RATE_LIMIT_POLICIES['feedback-send']).toEqual({
      limit: 5,
      ttl: 60 * 60_000,
    });
  });
});
