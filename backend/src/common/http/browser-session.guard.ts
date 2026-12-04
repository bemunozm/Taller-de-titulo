import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { normalizeAllowedOrigins } from '../websocket/vigilia-io.adapter';

/** Métodos que no cambian estado: no se exige nada. */
const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

interface BrowserRequest {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
}

function header(request: BrowserRequest, name: string): string | undefined {
  const value = request.headers?.[name];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Anti-CSRF para endpoints con sesión de usuario que disparan acciones físicas
 * o de gestión de hubs (`manual-open`, OTA, `config`, rotar secret, crear y
 * actualizar hubs).
 *
 * La cookie de sesión es SameSite=Lax: una "simple request"
 * `application/x-www-form-urlencoded` desde otro subdominio del MISMO sitio
 * viaja con ella. Para los métodos que cambian estado se exige:
 *  - `Content-Type: application/json` (415 si no): un formulario o un `fetch`
 *    sin preflight no puede mandarlo;
 *  - `Origin` igual a un origen permitido (403 si falta o no coincide): la
 *    MISMA fuente de verdad que CORS y el WebSocket (`FRONTEND_URL`). Los
 *    navegadores lo mandan en todo POST/PATCH.
 *
 * Los clientes que no son navegador (curl, Swagger) deben mandar
 * `Content-Type: application/json` y `Origin: <FRONTEND_URL>`.
 */
@Injectable()
export class BrowserSessionGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<BrowserRequest>();
    if (SAFE_METHODS.has((request.method ?? '').toUpperCase())) {
      return true;
    }

    const contentType = (header(request, 'content-type') ?? '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (contentType !== 'application/json') {
      throw new UnsupportedMediaTypeException(
        'Esta operación exige Content-Type: application/json',
      );
    }

    const origin = header(request, 'origin');
    if (origin === undefined || !this.allowedOrigins().has(origin)) {
      throw new ForbiddenException('Origen no permitido');
    }
    return true;
  }

  /** Orígenes del frontend; sin `FRONTEND_URL` válida no hay ninguno (deniega). */
  private allowedOrigins(): ReadonlySet<string> {
    const frontendUrl = this.config.get<string>('FRONTEND_URL');
    if (!frontendUrl) {
      return new Set();
    }
    try {
      return new Set(normalizeAllowedOrigins([frontendUrl]));
    } catch {
      return new Set();
    }
  }
}
