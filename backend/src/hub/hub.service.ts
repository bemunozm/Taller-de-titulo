import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { IsNull, Repository } from 'typeorm';
import { checkPassword, hashPassword } from '../auth/utils/auth.util';
import { CreateHubDto } from './dto/create-hub.dto';
import { UpdateHubDto } from './dto/update-hub.dto';
import { Hub, HubType } from './entities/hub.entity';
import {
  type HubAccessType,
  isDoorAccessType,
  readHubAccessType,
  withHubAccessType,
} from './hub-access-type';
import {
  HubGateway,
  type HubConfigPayload,
  type HubOtaPayload,
} from './hub.gateway';
import { HubFirmwareService } from './hub-firmware.service';
import type { HubTelemetry } from './hub-telemetry';

/** Mensaje de rechazo al tocar un kiosco virtual por la vía de plataforma. */
const VIRTUAL_KIOSK_MANAGED_MESSAGE =
  'El kiosco virtual no es un dispositivo: lo gestiona el administrador del condominio en /concierge/virtual-access';

/** Vista pública de un `Hub` — nunca incluye `secretHash` ni `publicAccessToken`. */
export type PublicHub = Omit<Hub, 'secretHash' | 'publicAccessToken'> & {
  /** ¿Tiene un socket conectado ahora? */
  connected: boolean;
  /** Última telemetría de heartbeat del hub conectado (solo en memoria). */
  telemetry?: HubTelemetry;
  /** `Hub.config.accessType`; `undefined` = no recibe órdenes de apertura (fail-closed). */
  accessType?: HubAccessType;
};

/** Resultado de `pushOta`: lo que se emitió al hub y si su firma se verificó contra las claves del servidor. */
export interface HubOtaResult {
  payload: HubOtaPayload;
  signatureVerified: boolean;
}

/** Tope de hubs contra los que se compara un `hubSecret` provisto (bcrypt cuesta ~60 ms). */
const MAX_SECRET_REUSE_CHECKS = 200;

/** Reinicios remotos admitidos por hub y ventana. */
const REBOOT_MAX_PER_WINDOW = 3;
const REBOOT_WINDOW_MS = 10 * 60_000;

/** `X.Y.Z` -> [X, Y, Z]; `null` si no es una versión numérica. */
function parseVersion(version: string): [number, number, number] | null {
  const match = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** ¿`current` es igual o mayor que `requested`? (`false` si alguna no es comparable). */
function isSameOrNewer(current: string, requested: string): boolean {
  const a = parseVersion(current);
  const b = parseVersion(requested);
  if (!a || !b) {
    return false;
  }
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) {
      return a[i] > b[i];
    }
  }
  return true;
}

/** Datos de la identidad de un hub que, si cambian, invalidan su socket. */
type HubIdentitySnapshot = Pick<Hub, 'type' | 'organizationId'> & {
  accessType: HubAccessType | undefined;
};

/** Respuesta de provisioning/rotación: el secret en CLARO, mostrado UNA VEZ. */
export interface HubWithPlaintextSecret {
  hub: PublicHub;
  /** Ausente cuando el hub se registró con un `hubSecret` ya conocido (no se devuelve). */
  secret?: string;
}

/** Resultado de `rotateSecret`: el secret nuevo siempre se devuelve. */
export interface RotatedHubSecret extends HubWithPlaintextSecret {
  secret: string;
  /** El hub es un módulo ESP32 sellado y se rotó con confirmación explícita. */
  forcedSealedModule: boolean;
}

/**
 * CRUD de provisioning de hubs físicos (Fase 1, Bloque A1.1 —
 * docs/modulos/agente-cerebro.md §7/§11, hallazgo H1 de la auditoría).
 * Reemplaza el `HUB_SECRET` global compartido: cada hub recibe su PROPIO
 * secret, generado acá y devuelto en claro UNA SOLA VEZ (mismo patrón que
 * `AuthService.createServiceApiKey` con el plugin `apiKey` de better-auth —
 * ver docstring de `HubAuthGuard` para por qué NO se reusó ese plugin
 * directamente: modelarían el hub como un `User` de better-auth, que exige
 * `rut`/`phone`/`email` únicos — campos sin sentido para un dispositivo físico
 * y que ensuciarían la tabla de usuarios humanos).
 *
 * Protegido en el controller con `@RequirePermissions('platform.manage-hubs')`
 * — exclusivo de plataforma (Super Administrador), igual que
 * `platform.manage-organizations` (OnboardingController).
 */
@Injectable()
export class HubsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(HubsService.name);
  /** Reinicios remotos recientes por hub (límite de tasa en memoria). */
  private readonly rebootRequests = new Map<string, number[]>();

  /**
   * `HubGateway` no depende de `HubsService` (solo del repositorio de `Hub`),
   * así que inyectarlo acá no crea un ciclo de providers.
   */
  constructor(
    @InjectRepository(Hub)
    private readonly hubRepository: Repository<Hub>,
    private readonly hubGateway: HubGateway,
    private readonly firmware: HubFirmwareService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.warnAboutHubsWithoutOrganization();
    await this.warnAboutPhysicalHubsWithoutAccessType();
  }

  /**
   * Aviso al arrancar: desde el enrutamiento fail-closed, un hub físico activo
   * sin `accessType` válido NO recibe órdenes de apertura. Hay que asignarlo
   * (`PATCH /hubs/:hubId { accessType }`; `all` para la Raspberry que maneja
   * ambos accesos). Nunca bloquea el arranque. Devuelve el conteo (`null` si falló).
   */
  async warnAboutPhysicalHubsWithoutAccessType(): Promise<number | null> {
    try {
      const hubs = await this.hubRepository.find({
        where: { active: true, type: HubType.PHYSICAL_HUB },
      });
      const missing = hubs.filter(
        (hub) => readHubAccessType(hub.config) === undefined,
      );
      if (missing.length > 0) {
        const listed = missing
          .slice(0, 20)
          .map((hub) => hub.hubId)
          .join(', ');
        this.logger.warn(
          `${missing.length} hub(s) físico(s) activo(s) sin accessType válido: NO reciben órdenes de apertura. ` +
            `Asigna vehicular, pedestrian o all con PATCH /api/v1/hubs/:hubId { accessType }: ${listed}`,
        );
      }
      return missing.length;
    } catch (error) {
      this.logger.error(
        'No se pudo revisar el accessType de los hubs físicos',
        error instanceof Error ? error.stack : String(error),
      );
      return null;
    }
  }

  /**
   * Aviso al arrancar (corrección P5, QA A3; mismo criterio que el de
   * membresías): desde la P5.C un hub ACTIVO sin condominio no ve ninguna
   * unidad ni residente y no puede crear nada, así que el citófono no
   * funciona hasta asociarlo (`PATCH /hubs/:hubId` con `organizationId`).
   * Nunca bloquea el arranque. Devuelve el conteo (`null` si falló).
   */
  async warnAboutHubsWithoutOrganization(): Promise<number | null> {
    try {
      const count = await this.hubRepository.count({
        where: { active: true, organizationId: IsNull() },
      });
      if (count > 0) {
        this.logger.warn(
          `${count} hub(s) activo(s) sin condominio: no ven unidades ni residentes y el citófono no funciona. ` +
            'Asócialos con PATCH /api/v1/hubs/:hubId { organizationId } (ver hub/README.md).',
        );
      }
      return count;
    } catch (error) {
      this.logger.error(
        'No se pudo contar los hubs sin condominio',
        error instanceof Error ? error.stack : String(error),
      );
      return null;
    }
  }

  async provision(dto: CreateHubDto): Promise<HubWithPlaintextSecret> {
    const existing = await this.hubRepository.findOne({
      where: { hubId: dto.hubId },
    });
    if (existing) {
      throw new ConflictException(`Ya existe un hub con hubId "${dto.hubId}"`);
    }

    // `@IsOptional` deja pasar `null`: un hub cuyo secret nadie conoce no es
    // válido. Se rechaza explícitamente (400).
    this.rejectNulls(dto, ['hubSecret', 'type', 'accessType']);
    if (dto.type === HubType.VIRTUAL_KIOSK) {
      throw new BadRequestException(VIRTUAL_KIOSK_MANAGED_MESSAGE);
    }
    // Con `hubSecret` dado (migración de un módulo sellado a una BD nueva) se
    // guarda su hash y NO se devuelve ni se registra.
    const provided = dto.hubSecret !== undefined;
    if (dto.hubSecret !== undefined) {
      await this.assertSecretNotReused(dto.hubSecret);
    }
    const secret = dto.hubSecret ?? this.generateSecret();
    const hub = this.hubRepository.create({
      hubId: dto.hubId,
      location: dto.location,
      description: dto.description ?? null,
      organizationId: dto.organizationId,
      // Retrocompat: sin `type` explícito, se asume `physical-hub` (todo hub
      // provisionado antes de esta tarea era una Raspberry Pi física).
      type: dto.type ?? HubType.PHYSICAL_HUB,
      config: dto.accessType ? withHubAccessType(null, dto.accessType) : null,
      secretHash: await hashPassword(secret),
      active: true,
    });

    const saved = await this.hubRepository.save(hub);
    this.logger.log(
      `✅ Hub provisionado: ${saved.hubId} (org=${saved.organizationId})`,
    );

    return provided
      ? { hub: this.toPublicHub(saved) }
      : { hub: this.toPublicHub(saved), secret };
  }

  async findAll(): Promise<PublicHub[]> {
    const hubs = await this.hubRepository.find({
      order: { createdAt: 'DESC' },
    });
    return hubs.map((hub) => this.toPublicHub(hub));
  }

  async findByHubId(hubId: string): Promise<PublicHub> {
    const hub = await this.findEntityByHubId(hubId);
    return this.toPublicHub(hub);
  }

  /**
   * Fase 4 · P4: si el hub queda inactivo, o cambia su tipo o su condominio,
   * se corta su socket conectado: su identidad en `HubGateway` (la del
   * handshake) quedó desactualizada y podría seguir recibiendo eventos (p. ej.
   * un hub que pasa a `web-kiosk` seguiría recibiendo `hub:door_open`). Al
   * reconectarse se autentica con los datos nuevos.
   */
  async update(hubId: string, dto: UpdateHubDto): Promise<PublicHub> {
    this.rejectNulls(dto, [
      'organizationId',
      'type',
      'active',
      'location',
      'accessType',
    ]);
    const hub = await this.findEntityByHubId(hubId);
    // El kiosco virtual solo se gestiona desde `/concierge/virtual-access`
    // (su token y su corte de sesiones viven ahí); ni se edita ni se convierte.
    if (
      hub.type === HubType.VIRTUAL_KIOSK ||
      dto.type === HubType.VIRTUAL_KIOSK
    ) {
      throw new ConflictException(VIRTUAL_KIOSK_MANAGED_MESSAGE);
    }
    const before: HubIdentitySnapshot = {
      type: hub.type,
      organizationId: hub.organizationId,
      accessType: readHubAccessType(hub.config),
    };
    // `accessType` no es una columna: va dentro de `config` (jsonb).
    const { accessType, ...columns } = dto;
    // El DTO transformado trae las claves no enviadas como propiedad propia
    // `undefined`: copiar solo las definidas (si no, `active` quedaría en
    // `undefined` y se desconectaría el hub como "desactivado").
    for (const [key, value] of Object.entries(columns)) {
      if (value !== undefined) {
        Object.assign(hub, { [key]: value });
      }
    }
    if (accessType) {
      hub.config = withHubAccessType(hub.config, accessType);
    }
    const saved = await this.hubRepository.save(hub);
    this.logger.log(`✅ Hub actualizado: ${saved.hubId}`);

    const reason = this.disconnectReason(before, saved);
    if (reason) {
      this.hubGateway.disconnectHub(saved.hubId, reason);
    }

    return this.toPublicHub(saved);
  }

  /**
   * Ordena un OTA a UN hub conectado (`hub:ota`). El binario y su firma
   * (`<binario>.sig`) deben existir en `HUB_FIRMWARE_DIR`; el hub descarga el
   * binario con sus credenciales (`GET /hubs/firmware/:file`), verifica el
   * sha256 y la firma (que viaja SOLO en este payload).
   *
   * @throws NotFoundException si el hub, el firmware o la conexión no existen.
   * @throws ConflictException si el hub no es un módulo ESP32, o si falta la
   *   firma, tiene formato inválido o no verifica contra las claves públicas.
   */
  async pushOta(hubId: string, version: string): Promise<HubOtaResult> {
    const hub = await this.findEntityByHubId(hubId);
    this.assertEsp32Module(hub, 'OTA');
    const telemetry = this.hubGateway.getHubTelemetry(hub.hubId);
    if (
      telemetry?.firmwareVersion !== undefined &&
      isSameOrNewer(telemetry.firmwareVersion, version)
    ) {
      throw new ConflictException(
        `El hub "${hubId}" ya reporta la versión ${telemetry.firmwareVersion}, igual o mayor que ${version}: el módulo solo acepta una versión estrictamente mayor`,
      );
    }
    if (
      telemetry?.versionFloor !== undefined &&
      isSameOrNewer(telemetry.versionFloor, version)
    ) {
      throw new ConflictException(
        `El hub "${hubId}" tiene un piso de versión ${telemetry.versionFloor} (anti-rollback), igual o mayor que ${version}: solo acepta una versión estrictamente mayor`,
      );
    }
    const prepared = await this.firmware.prepareOta(version);
    switch (prepared.status) {
      case 'not_found':
        throw new NotFoundException(`Firmware ${version} no encontrado`);
      case 'size_invalid':
        throw new ConflictException(
          `El binario gate-module-${version}.bin no cabe en un slot OTA (entre 100 KiB y 1.966.080 bytes): el módulo lo rechazaría`,
        );
      case 'signature_missing':
        throw new ConflictException(
          `Falta la firma gate-module-${version}.bin.sig junto al binario: el módulo rechazaría el OTA`,
        );
      case 'signature_malformed':
        throw new ConflictException(
          `La firma gate-module-${version}.bin.sig no tiene un formato válido (una línea con base64 de una firma ECDSA P-256 DER de hasta 72 bytes)`,
        );
      case 'signature_rejected':
        throw new ConflictException(
          `La firma de gate-module-${version}.bin no verifica contra HUB_FIRMWARE_PUBLIC_KEYS: el módulo rechazaría el OTA`,
        );
      case 'ok':
        break;
    }
    const { info, signature } = prepared;
    const payload: HubOtaPayload = {
      version,
      file: info.file,
      sha256: info.sha256,
      size: info.size,
      signature,
    };
    if (!this.hubGateway.sendOta(hub.hubId, hub.organizationId, payload)) {
      throw new NotFoundException(`El hub "${hubId}" no está conectado`);
    }
    this.logger.log(
      `📦 OTA ${version} ordenado al hub ${hub.hubId} (firma ${prepared.verified ? 'verificada' : 'SIN verificar'})`,
    );
    return { payload, signatureVerified: prepared.verified };
  }

  /**
   * Ajusta la duración del pulso del relé de UN módulo conectado
   * (`hub:config { pulseMs }`).
   *
   * @throws NotFoundException si el hub no existe o no está conectado.
   * @throws ConflictException si el hub no es un módulo ESP32.
   */
  async pushConfig(hubId: string, pulseMs: number): Promise<HubConfigPayload> {
    const hub = await this.findEntityByHubId(hubId);
    this.assertEsp32Module(hub, 'ajuste remoto');
    const payload: HubConfigPayload = { pulseMs };
    if (!this.hubGateway.sendConfig(hub.hubId, hub.organizationId, payload)) {
      throw new NotFoundException(`El hub "${hubId}" no está conectado`);
    }
    this.logger.log(`⚙️ Pulso ajustado a ${pulseMs} ms en el hub ${hub.hubId}`);
    return payload;
  }

  /**
   * Reinicio remoto de UN módulo ESP32 conectado (`hub:reboot`), con límite de
   * tasa propio (3 por 10 min por hub). El firmware decide si lo acepta
   * (uptime >= 10 min, sin OTA ni rollback pendiente) y responde por
   * `hub:stateChanged`/`hub:error`.
   *
   * @throws ConflictException si no es módulo ESP32; NotFoundException si no está
   *   conectado; HttpException 429 por exceso de reinicios.
   */
  async pushReboot(hubId: string): Promise<{ hubId: string }> {
    const hub = await this.findEntityByHubId(hubId);
    this.assertEsp32Module(hub, 'reinicio remoto');
    const now = Date.now();
    const recent = (this.rebootRequests.get(hub.hubId) ?? []).filter(
      (at) => now - at < REBOOT_WINDOW_MS,
    );
    if (recent.length >= REBOOT_MAX_PER_WINDOW) {
      throw new HttpException(
        `Demasiados reinicios remotos de "${hubId}": máximo ${REBOOT_MAX_PER_WINDOW} cada ${REBOOT_WINDOW_MS / 60_000} minutos`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (!this.hubGateway.sendReboot(hub.hubId, hub.organizationId)) {
      throw new NotFoundException(`El hub "${hubId}" no está conectado`);
    }
    recent.push(now);
    this.rebootRequests.set(hub.hubId, recent);
    this.logger.log(`🔁 Reinicio remoto ordenado al hub ${hub.hubId}`);
    return { hubId: hub.hubId };
  }

  /**
   * OTA y ajuste remoto son solo para los módulos ESP32 (portón/puerta), con
   * `accessType` vehicular|pedestrian; la Raspberry legacy (`all`), los hubs
   * sin `accessType` y los kioskos no los admiten.
   */
  private assertEsp32Module(hub: Hub, operation: string): void {
    if (
      hub.type !== HubType.PHYSICAL_HUB ||
      !isDoorAccessType(readHubAccessType(hub.config))
    ) {
      throw new ConflictException(
        `El hub "${hub.hubId}" no es un módulo ESP32 (accessType vehicular|pedestrian): no admite ${operation}`,
      );
    }
  }

  /**
   * Genera un nuevo secret para un hub existente (p.ej. sospecha de
   * compromiso). Invalida el anterior y corta el socket conectado con él
   * (Fase 4 · P4).
   */
  async rotateSecret(
    hubId: string,
    confirmSealedModule = false,
  ): Promise<RotatedHubSecret> {
    const hub = await this.findEntityByHubId(hubId);
    if (hub.type === HubType.VIRTUAL_KIOSK) {
      throw new ConflictException(VIRTUAL_KIOSK_MANAGED_MESSAGE);
    }
    // Un módulo ESP32 (vehicular|pedestrian) solo cambia su secret por consola
    // serial y el del portón queda sellado: rotarlo desde acá lo deja huérfano
    // (ni siquiera puede bajar un OTA). Solo con confirmación explícita.
    const sealed = isDoorAccessType(readHubAccessType(hub.config));
    if (sealed && !confirmSealedModule) {
      throw new ConflictException(
        `El hub "${hubId}" es un módulo ESP32: solo puede cambiar su secret por consola serial y, si se rota aquí, quedará huérfano (no podrá autenticarse ni descargar un OTA) hasta reconfigurarlo físicamente. Reenvía con confirmSealedModule: true si es intencional.`,
      );
    }
    const secret = this.generateSecret();
    hub.secretHash = await hashPassword(secret);
    const saved = await this.hubRepository.save(hub);
    this.logger.log(
      `🔄 Secret rotado para hub: ${saved.hubId}${sealed ? ' (módulo sellado, FORZADO)' : ''}`,
    );
    this.hubGateway.disconnectHub(saved.hubId, 'secret rotado');
    return {
      hub: this.toPublicHub(saved),
      secret,
      forcedSealedModule: sealed,
    };
  }

  /** Motivo para cortar el socket tras un `update`, o `null` si sigue vigente. */
  private disconnectReason(
    before: HubIdentitySnapshot,
    after: Hub,
  ): string | null {
    if (!after.active) {
      return 'hub desactivado';
    }
    if (after.type !== before.type) {
      return `tipo cambiado (${before.type} -> ${after.type})`;
    }
    if (after.organizationId !== before.organizationId) {
      return 'condominio cambiado';
    }
    const accessAfter = readHubAccessType(after.config);
    if (accessAfter !== before.accessType) {
      return `accessType cambiado (${before.accessType ?? 'sin definir'} -> ${accessAfter ?? 'sin definir'})`;
    }
    return null;
  }

  /** 400 si alguno de los campos viene en `null` (`@IsOptional` lo deja pasar). */
  private rejectNulls(dto: object, fields: readonly string[]): void {
    for (const field of fields) {
      if ((dto as Record<string, unknown>)[field] === null) {
        throw new BadRequestException(`${field} no puede ser null`);
      }
    }
  }

  /**
   * Un `hubSecret` provisto no puede ser el de OTRO hub (compartir secret
   * deja suplantar a ambos). Los hashes llevan sal, así que se compara con
   * bcrypt contra cada hub (acotado); nunca se guarda ni se registra el
   * secret en claro.
   */
  private async assertSecretNotReused(secret: string): Promise<void> {
    const others =
      (await this.hubRepository.find({
        select: { hubId: true, secretHash: true },
        take: MAX_SECRET_REUSE_CHECKS,
      })) ?? [];
    for (const other of others) {
      if (other.secretHash && (await checkPassword(secret, other.secretHash))) {
        throw new ConflictException(
          'El hubSecret indicado ya pertenece a otro hub',
        );
      }
    }
  }

  private async findEntityByHubId(hubId: string): Promise<Hub> {
    const hub = await this.hubRepository.findOne({ where: { hubId } });
    if (!hub) {
      throw new NotFoundException(`Hub con hubId "${hubId}" no encontrado`);
    }
    return hub;
  }

  private generateSecret(): string {
    return randomBytes(32).toString('hex');
  }

  private toPublicHub(hub: Hub): PublicHub {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- excluded on purpose: neither the hash nor the printed-poster token leave the service
    const { secretHash, publicAccessToken, ...publicHub } = hub;
    return {
      ...publicHub,
      accessType: readHubAccessType(hub.config),
      connected: this.hubGateway.isHubConnected(hub.hubId),
      telemetry: this.hubGateway.getHubTelemetry(hub.hubId),
    };
  }
}
