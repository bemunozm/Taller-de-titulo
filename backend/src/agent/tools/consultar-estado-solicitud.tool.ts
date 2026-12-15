import { BadRequestException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { DigitalConciergeService } from '../../digital-concierge/services/digital-concierge.service';
import type { AuthorizedContext } from '../types/authorized-context.type';
import type { VigiliaTool } from '../types/vigilia-tool.type';

const inputSchema = z.object({});
type ConsultarEstadoSolicitudInput = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  estado: z.enum(['esperando', 'aprobada', 'rechazada', 'sin_respuesta']),
  accesoAbierto: z.boolean().nullable(),
  /** Solo con estado "aprobada": qué se abre ("porton" o "puerta"); si no, null. */
  acceso: z.enum(['porton', 'puerta']).nullable(),
  solicitudEnviada: z.boolean(),
});
type ConsultarEstadoSolicitudOutput = z.infer<typeof outputSchema>;

/**
 * Lectura de la verdad sobre la solicitud de ESTA sesión del kiosko: si el
 * residente respondió y si el acceso quedó abierto. La voz y el modelo de
 * delegación la usan para contestar "¿me aprobaron?" sin adivinar (el
 * comentario del sistema con la decisión solo le llega a la voz, no al
 * backend de la delegación).
 *
 * Solo canal `web-kiosk` (la voz Live). `access: 'read'`: no muta nada.
 * Opera sobre `ctx.sessionId` (sin argumentos, el modelo no elige sesión) y
 * `findSessionForTenant` verifica que sea del condominio del contexto. La
 * salida no lleva datos personales.
 */
@Injectable()
export class ConsultarEstadoSolicitudTool
  implements
    VigiliaTool<ConsultarEstadoSolicitudInput, ConsultarEstadoSolicitudOutput>
{
  readonly name = 'consultar_estado_solicitud';
  readonly description =
    'Consulta el estado real de la solicitud de visita de esta sesión: estado (esperando | aprobada | rechazada | sin_respuesta), accesoAbierto (true solo si el acceso quedó abierto) y acceso (con estado aprobada: "porton" si viene en vehículo, "puerta" si viene a pie). Úsala siempre que el visitante pregunte si lo aprobaron o cuándo puede entrar, y cuando el sistema avise que llegó la decisión. Nunca digas aprobada o rechazada sin consultarla.';
  readonly inputSchema = inputSchema;
  readonly outputSchema = outputSchema;
  readonly access = 'read' as const;
  readonly requiresApproval = false;
  readonly requiredScopes = ['digital-concierge.access'];
  readonly allowedChannels = ['web-kiosk', 'virtual-kiosk'] as const;

  constructor(private readonly conciergeService: DigitalConciergeService) {}

  async execute(
    ctx: AuthorizedContext,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- firma exigida por VigiliaTool.execute; el inputSchema es z.object({}), no hay input real que leer.
    _input: ConsultarEstadoSolicitudInput,
  ): Promise<ConsultarEstadoSolicitudOutput> {
    if (!ctx.sessionId) {
      throw new BadRequestException(
        `La tool "${this.name}" requiere una sesión de conserjería activa (ctx.sessionId)`,
      );
    }
    const session = await this.conciergeService.findSessionForTenant(
      ctx.sessionId,
      ctx,
    );
    return this.conciergeService.getRequestState(session);
  }
}
