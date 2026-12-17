import { BadRequestException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { DigitalConciergeService } from '../../digital-concierge/services/digital-concierge.service';
import type { AuthorizedContext } from '../types/authorized-context.type';
import type { VigiliaTool } from '../types/vigilia-tool.type';

const inputSchema = z.object({});
type PedirHablarConResidenteInput = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  /** The waiting request was marked "the visitor wants to talk". */
  marcado: z.boolean(),
  /** The residents got a new notice (only if the call still had its extra request). */
  avisado: z.boolean(),
  mensaje: z.string(),
});
type PedirHablarConResidenteOutput = z.infer<typeof outputSchema>;

/**
 * Direct call (docs/modulos/kiosco-voz-gpt-live.md, "Llamada directa con el
 * residente"): the VISITOR asks Sofía to talk with the resident. Marks the
 * waiting request of THIS session (`visitorWantsToTalk`) and, only if the
 * call still has its single extra request, notifies the residents again with
 * "La visita pide hablar contigo" (`DigitalConciergeService.requestDirectTalk`,
 * same quota as `reenviar_notificacion`). It NEVER connects anything: the
 * resident decides whether to call from the app. Sofía does not offer it on
 * her own (prompt).
 *
 * Only the voice kiosks (`web-kiosk`, `virtual-kiosk`): the direct call needs a
 * live voice call in a browser. No arguments: it operates on `ctx.sessionId`,
 * verified against the condominium by `findSessionForTenant`. No personal data
 * in the output.
 */
@Injectable()
export class PedirHablarConResidenteTool
  implements
    VigiliaTool<PedirHablarConResidenteInput, PedirHablarConResidenteOutput>
{
  readonly name = 'pedir_hablar_con_residente';
  readonly description =
    'Úsala SOLO si el visitante pide hablar directamente con el residente. Le avisa al residente que la visita quiere hablar con él; no conecta ninguna llamada: el residente decide si llama desde su app. No la ofrezcas por iniciativa propia.';
  readonly inputSchema = inputSchema;
  readonly outputSchema = outputSchema;
  readonly access = 'write' as const;
  readonly requiresApproval = false;
  readonly requiredScopes = ['digital-concierge.access'];
  readonly allowedChannels = ['web-kiosk', 'virtual-kiosk'] as const;

  constructor(private readonly conciergeService: DigitalConciergeService) {}

  async execute(
    ctx: AuthorizedContext,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- firma exigida por VigiliaTool.execute; el inputSchema es z.object({}), no hay input real que leer.
    _input: PedirHablarConResidenteInput,
  ): Promise<PedirHablarConResidenteOutput> {
    if (!ctx.sessionId) {
      throw new BadRequestException(
        `La tool "${this.name}" requiere una sesión de conserjería activa (ctx.sessionId)`,
      );
    }
    const session = await this.conciergeService.findSessionForTenant(
      ctx.sessionId,
      ctx,
    );
    return this.conciergeService.requestDirectTalk(session);
  }
}
