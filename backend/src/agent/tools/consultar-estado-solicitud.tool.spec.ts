import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConsultarEstadoSolicitudTool } from './consultar-estado-solicitud.tool';
import type {
  DigitalConciergeService,
  RequestStateResult,
} from '../../digital-concierge/services/digital-concierge.service';
import type { ConciergeSession } from '../../digital-concierge/entities/concierge-session.entity';
import type { AuthorizedContext } from '../types/authorized-context.type';

describe('ConsultarEstadoSolicitudTool', () => {
  let tool: ConsultarEstadoSolicitudTool;
  let conciergeService: {
    findSessionForTenant: jest.Mock<Promise<ConciergeSession>, unknown[]>;
    getRequestState: jest.Mock<RequestStateResult, unknown[]>;
  };

  const session = {
    sessionId: 'session-1',
    organizationId: 'condo-A',
  } as ConciergeSession;

  function makeCtx(
    overrides: Partial<AuthorizedContext> = {},
  ): AuthorizedContext {
    return {
      tenantId: 'condo-A',
      isSuperAdmin: false,
      userId: undefined,
      role: 'hub',
      channel: 'web-kiosk',
      scopes: ['digital-concierge.access'],
      requestId: 'req-1',
      sessionId: 'session-1',
      ...overrides,
    };
  }

  beforeEach(() => {
    conciergeService = {
      findSessionForTenant: jest
        .fn<Promise<ConciergeSession>, unknown[]>()
        .mockResolvedValue(session),
      getRequestState: jest.fn<RequestStateResult, unknown[]>(),
    };
    tool = new ConsultarEstadoSolicitudTool(
      conciergeService as unknown as DigitalConciergeService,
    );
  });

  it('es de solo lectura, solo de los kioskos (web y virtual), sin argumentos', () => {
    expect(tool.access).toBe('read');
    expect(tool.requiresApproval).toBe(false);
    expect([...tool.allowedChannels]).toEqual(['web-kiosk', 'virtual-kiosk']);
    expect(tool.inputSchema.safeParse({}).success).toBe(true);
  });

  it('resuelve la sesión del contexto tenant-scoped y devuelve el estado real', async () => {
    const ctx = makeCtx();
    const state: RequestStateResult = {
      estado: 'aprobada',
      accesoAbierto: false,
      acceso: 'porton',
      solicitudEnviada: true,
    };
    conciergeService.getRequestState.mockReturnValue(state);

    const result = await tool.execute(ctx, {});

    expect(conciergeService.findSessionForTenant).toHaveBeenCalledWith(
      'session-1',
      ctx,
    );
    expect(conciergeService.getRequestState).toHaveBeenCalledWith(session);
    expect(result).toEqual(state);
    expect(tool.outputSchema.safeParse(result).success).toBe(true);
  });

  it('exige ctx.sessionId', async () => {
    await expect(
      tool.execute(makeCtx({ sessionId: undefined }), {}),
    ).rejects.toThrow(BadRequestException);
    expect(conciergeService.findSessionForTenant).not.toHaveBeenCalled();
  });

  it('una sesión de otro condominio no se lee (el estado no se consulta)', async () => {
    conciergeService.findSessionForTenant.mockRejectedValue(
      new ForbiddenException('otra sesión'),
    );

    await expect(
      tool.execute(makeCtx({ tenantId: 'condo-B' }), {}),
    ).rejects.toThrow(ForbiddenException);
    expect(conciergeService.getRequestState).not.toHaveBeenCalled();
  });

  it('la salida solo admite los cuatro estados', () => {
    expect(
      tool.outputSchema.safeParse({
        estado: 'aprobada!',
        accesoAbierto: true,
        solicitudEnviada: true,
      }).success,
    ).toBe(false);
  });
});
