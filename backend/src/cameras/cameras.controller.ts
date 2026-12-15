import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UseGuards,
  Req,
} from '@nestjs/common';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
import { CamerasService } from './cameras.service';
import {
  CameraStatusService,
  type CamerasStatusResponse,
} from './camera-status.service';
import {
  CurrentActor,
  CurrentTenant,
  type TenantActor,
} from '../common/tenant/tenant-actor';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import type { CameraActor } from './camera-visibility';
import { CreateCameraDto } from './dto/create-camera.dto';
import { UpdateCameraDto } from './dto/update-camera.dto';
import { UpdateGuardianZonesDto } from './dto/update-guardian-zones.dto';
import { UpdateLprSettingsDto } from './dto/lpr-settings.dto';
import { UpdateGuardianPassageLineDto } from './dto/update-guardian-passage-line.dto';
import { UpdateGuardianFaceDto } from './dto/update-guardian-face.dto';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
  ApiNotFoundResponse,
  ApiForbiddenResponse,
  ApiParam,
  ApiBody,
} from '@nestjs/swagger';
import { AuthGuard } from 'src/auth/auth.guard';
import { AuthorizationGuard } from 'src/auth/guards/authorization.guard';
import { RequirePermissions } from 'src/auth/decorators/permissions.decorator';
import { Auditable } from '../audit/decorators/auditable.decorator';
import {
  captureOldValue,
  type AuditCaptureRequest,
} from '../audit/audit-capture';
import {
  cameraAuditSnapshot,
  cameraGuardianToggleAuditSnapshot,
  cameraGuardianZonesAuditSnapshot,
  cameraLprSettingsAuditSnapshot,
  cameraLprToggleAuditSnapshot,
  cameraPassageLineAuditSnapshot,
  cameraGuardianFaceAuditSnapshot,
} from '../audit/audit-snapshots';
import { AuditModule, AuditAction } from '../audit/entities/audit-log.entity';

/** Lo que el controller lee de la request (`AuthGuard` puebla `user`). */
interface CamerasRequest {
  user?: CameraActor | null;
}

// Fase 4 · P5.B (D12): toda ruta por `:id` (o mountPath) se acota al
// condominio del actor dentro de `CamerasService`; una cámara de otro
// condominio responde 404 (super-admin: todas).
@ApiTags('Gestión de Cámaras')
@ApiBearerAuth('JWT-auth')
@UseGuards(AuthGuard, AuthorizationGuard)
@ApiUnauthorizedResponse({ description: 'Token JWT inválido o expirado' })
@ApiForbiddenResponse({
  description: 'No tiene permisos suficientes para esta operación',
})
@Controller('cameras')
export class CamerasController {
  constructor(
    private readonly camerasService: CamerasService,
    private readonly cameraStatus: CameraStatusService,
  ) {}

  @Post()
  @RequirePermissions('cameras.create')
  @Auditable({
    module: AuditModule.CAMERAS,
    action: AuditAction.CREATE,
    entityType: 'Camera',
    description: 'Cámara creada en el sistema',
    captureResponse: true,
  })
  @ApiOperation({
    summary: 'Crear una nueva cámara',
    description:
      'Crea una nueva cámara en el sistema y opcionalmente la registra en MediaMTX. Permite asignar roles con permisos de visualización. Requiere permiso "cameras.create".',
  })
  @ApiResponse({ status: 201, description: 'Cámara creada exitosamente' })
  @ApiBadRequestResponse({
    description: 'Datos inválidos o mountPath ya existe',
  })
  @ApiForbiddenResponse({
    description:
      'Intenta encender el análisis (enableLpr / enableGuardian) sin el permiso "cameras.enable-ia"',
  })
  @ApiBody({ type: CreateCameraDto })
  async create(
    @Body() createCameraDto: CreateCameraDto,
    @CurrentActor() actor: TenantActor,
  ) {
    const camera = await this.camerasService.create(createCameraDto, actor);
    this.cameraStatus.invalidate();
    return camera;
  }

  // Declarada ANTES de `:id`: si no, "status" se leería como un id.
  @Get('status')
  @RequirePermissions('cameras.update')
  @ApiOperation({
    summary: 'Estado de las cámaras del condominio',
    description:
      'Una sola respuesta para pintar la lista: estado por cámara (working | degraded | idle | unregistered | disabled), video (registrada / ready en MediaMTX) y estado de patentes y Guardián, más un resumen del sistema (video, patentes, Guardián). Nunca responde 5xx por un servicio caído: lo que no se pudo consultar sale como down, disabled o null. Sin datos de infraestructura. Requiere permiso "cameras.update".',
  })
  @ApiResponse({ status: 200, description: 'Estado de las cámaras' })
  getStatus(
    @CurrentTenant() tenant: TenantContext,
  ): Promise<CamerasStatusResponse> {
    return this.cameraStatus.getStatus(tenant);
  }

  @Get()
  @RequirePermissions('cameras.read')
  @ApiOperation({
    summary: 'Listar cámaras',
    description:
      'Con "cameras.update" (o super-admin): la lista completa del condominio con su configuración y roles. Sin él (p. ej. Residente): solo las cámaras asignadas a alguno de sus roles, en vista reducida (id, name, location, mountPath, active, registeredInMediamtx). Requiere permiso "cameras.read".',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista de cámaras obtenida exitosamente',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          location: { type: 'string' },
          mountPath: { type: 'string' },
          registeredInMediamtx: { type: 'boolean' },
          enableLpr: { type: 'boolean' },
          active: { type: 'boolean' },
          roles: { type: 'array' },
        },
      },
    },
  })
  findAll(@Req() req: CamerasRequest) {
    return this.camerasService.findAllForActor(req.user ?? {});
  }

  @Get(':id')
  @RequirePermissions('cameras.read')
  @ApiOperation({
    summary: 'Obtener cámara por ID',
    description:
      'Información de una cámara. Sin "cameras.update" solo si está asignada a un rol del usuario (si no, 404) y en vista reducida. Requiere permiso "cameras.read".',
  })
  @ApiParam({ name: 'id', description: 'ID único de la cámara', type: String })
  @ApiResponse({ status: 200, description: 'Cámara encontrada exitosamente' })
  @ApiNotFoundResponse({ description: 'Cámara no encontrada' })
  findOne(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Req() req: CamerasRequest,
  ) {
    return this.camerasService.findOneForActor(id, req.user ?? {});
  }

  @Patch(':id')
  @RequirePermissions('cameras.update')
  @Auditable({
    module: AuditModule.CAMERAS,
    action: AuditAction.UPDATE,
    entityType: 'Camera',
    description: 'Configuración de cámara actualizada',
    captureOldValue: true,
    captureResponse: true,
    snapshot: cameraAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Actualizar cámara',
    description:
      'Actualiza la información de una cámara existente y sus roles asignados. Requiere permiso "cameras.update".',
  })
  @ApiParam({ name: 'id', description: 'ID único de la cámara', type: String })
  @ApiResponse({ status: 200, description: 'Cámara actualizada exitosamente' })
  @ApiNotFoundResponse({ description: 'Cámara no encontrada' })
  @ApiBadRequestResponse({
    description: 'Datos inválidos o lista de roles vacía',
  })
  @ApiForbiddenResponse({
    description:
      'Intenta cambiar el análisis (enableLpr / enableGuardian) sin el permiso "cameras.enable-ia"',
  })
  @ApiBody({ type: UpdateCameraDto })
  async update(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Body() updateCameraDto: UpdateCameraDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureOldValue(
      request,
      () => this.camerasService.findOne(id),
      cameraAuditSnapshot,
    );
    const camera = await this.camerasService.update(id, updateCameraDto, actor);
    this.cameraStatus.invalidate();
    return camera;
  }

  @Delete(':id')
  @RequirePermissions('cameras.delete')
  @Auditable({
    module: AuditModule.CAMERAS,
    action: AuditAction.DELETE,
    entityType: 'Camera',
    description: 'Cámara eliminada del sistema',
    captureOldValue: true,
  })
  @ApiOperation({
    summary: 'Eliminar cámara',
    description:
      'Elimina una cámara del sistema y la desregistra de MediaMTX si estaba registrada. Requiere permiso "cameras.delete".',
  })
  @ApiParam({ name: 'id', description: 'ID único de la cámara', type: String })
  @ApiResponse({ status: 200, description: 'Cámara eliminada exitosamente' })
  @ApiNotFoundResponse({ description: 'Cámara no encontrada' })
  async remove(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureOldValue(
      request,
      () => this.camerasService.findOne(id),
      cameraAuditSnapshot,
    );
    const result = await this.camerasService.remove(id);
    this.cameraStatus.invalidate();
    return result;
  }

  @Post(':id/register')
  @RequirePermissions('cameras.update')
  @Auditable({
    module: AuditModule.CAMERAS,
    action: AuditAction.CAMERA_REGISTER,
    entityType: 'Camera',
    description: 'Cámara registrada en MediaMTX',
    captureResponse: true,
  })
  @ApiOperation({
    summary: 'Registrar cámara en MediaMTX',
    description:
      'Registra o reintenta el registro de la cámara en MediaMTX para streaming. Requiere permiso "cameras.update".',
  })
  @ApiParam({ name: 'id', description: 'ID único de la cámara', type: String })
  @ApiResponse({
    status: 200,
    description: 'Operación completada',
    schema: {
      type: 'object',
      properties: {
        registered: {
          type: 'boolean',
          description: 'Indica si el registro fue exitoso',
        },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Cámara no encontrada' })
  async register(@Param('id') id: string) {
    const result = await this.camerasService.registerInMediamtxWithReason(id);
    this.cameraStatus.invalidate();
    return result;
  }

  // Fase 4 · P5.B: la URL de origen es una CREDENCIAL (RTSP con usuario y
  // contraseña del NVR): exige `cameras.update`, no `cameras.read`, y la
  // cámara debe ser del condominio del actor (otra: 404).
  // Se audita la LECTURA de la credencial (quién la pidió y cuándo), pero NO
  // se captura la respuesta: la URL con usuario y contraseña no debe quedar
  // en `audit_logs`.
  @Get(':id/source')
  @RequirePermissions('cameras.update')
  @Auditable({
    module: AuditModule.CAMERAS,
    action: AuditAction.READ,
    entityType: 'Camera',
    description: 'URL de origen de la cámara consultada',
  })
  @ApiOperation({
    summary: 'Obtener URL de origen de la cámara',
    description:
      'Retorna la URL RTSP desencriptada de una cámara del condominio del usuario. Requiere permiso "cameras.update" (es una credencial).',
  })
  @ApiParam({ name: 'id', description: 'ID único de la cámara', type: String })
  @ApiResponse({
    status: 200,
    description: 'URL de origen obtenida',
    schema: {
      type: 'object',
      properties: {
        sourceUrl: { type: 'string', description: 'URL RTSP desencriptada' },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Cámara no encontrada' })
  async getSource(@Param('id') id: string) {
    const src = await this.camerasService.getDecryptedSourceUrl(id);
    return { sourceUrl: src };
  }

  @Get(':id/has-source')
  @RequirePermissions('cameras.update')
  @ApiOperation({
    summary: 'Verificar si la cámara tiene URL de origen',
    description:
      'Indica si la cámara tiene una URL de origen almacenada sin exponerla. Es dato de administración: requiere "cameras.update".',
  })
  @ApiParam({ name: 'id', description: 'ID único de la cámara', type: String })
  @ApiResponse({
    status: 200,
    description: 'Estado verificado',
    schema: {
      type: 'object',
      properties: {
        hasSource: {
          type: 'boolean',
          description: 'Indica si tiene URL almacenada',
        },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Cámara no encontrada' })
  async hasSource(@Param('id') id: string) {
    const ok = await this.camerasService.hasSource(id);
    return { hasSource: ok };
  }

  @Patch(':id/enable-lpr')
  @RequirePermissions('cameras.enable-ia')
  @Auditable({
    module: AuditModule.CAMERAS,
    action: AuditAction.UPDATE,
    entityType: 'Camera',
    description: 'Estado de LPR actualizado en cámara',
    captureOldValue: true,
    captureResponse: true,
    snapshot: cameraLprToggleAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Habilitar/deshabilitar IA en cámara',
    description:
      'Activa o desactiva el reconocimiento de placas (LPR) mediante IA en la cámara. Requiere permiso "cameras.enable-ia".',
  })
  @ApiParam({ name: 'id', description: 'ID único de la cámara', type: String })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        enableLpr: {
          type: 'boolean',
          description: 'true para habilitar, false para deshabilitar',
        },
      },
      required: ['enableLpr'],
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Estado de IA actualizado exitosamente',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        enableLpr: { type: 'boolean' },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Cámara no encontrada' })
  async enableLpr(
    @Param('id') id: string,
    @Body('enableLpr') enableLpr: boolean,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureOldValue(
      request,
      () => this.camerasService.findOne(id),
      cameraLprToggleAuditSnapshot,
    );
    const result = await this.camerasService.updateLprStatus(id, enableLpr);
    this.cameraStatus.invalidate();
    return result;
  }

  @Patch(':id/enable-guardian')
  @RequirePermissions('cameras.enable-ia')
  @Auditable({
    module: AuditModule.CAMERAS,
    action: AuditAction.UPDATE,
    entityType: 'Camera',
    description: 'Estado de Guardián actualizado en cámara',
    captureOldValue: true,
    captureResponse: true,
    snapshot: cameraGuardianToggleAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Habilitar/deshabilitar Guardián Visual en cámara',
    description:
      'Activa o desactiva la analítica de visión (YOLO Intrusión) en la cámara.',
  })
  @ApiParam({ name: 'id', description: 'ID único de la cámara' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        enableGuardian: { type: 'boolean', description: 'true para habilitar' },
      },
      required: ['enableGuardian'],
    },
  })
  async enableGuardian(
    @Param('id') id: string,
    @Body('enableGuardian') enableGuardian: boolean,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureOldValue(
      request,
      () => this.camerasService.findOne(id),
      cameraGuardianToggleAuditSnapshot,
    );
    const result = await this.camerasService.updateGuardianStatus(
      id,
      enableGuardian,
    );
    this.cameraStatus.invalidate();
    return result;
  }

  @Patch(':id/zones')
  @RequirePermissions('cameras.update')
  @Auditable({
    module: AuditModule.CAMERAS,
    action: AuditAction.UPDATE,
    entityType: 'Camera',
    description: 'Zonas del guardián visual actualizadas',
    captureOldValue: true,
    captureResponse: true,
    snapshot: cameraGuardianZonesAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Actualizar polígonos del Guardián Visual',
    description:
      'Sobrescribe los polígonos de alarma (coordenadas normalizadas 0 a 1).',
  })
  @ApiParam({ name: 'id', description: 'ID único de la cámara' })
  @ApiBody({ type: UpdateGuardianZonesDto })
  @ApiBadRequestResponse({
    description:
      'Zonas inválidas (forma, cantidad de zonas o puntos, coordenadas no numéricas) o id no UUID',
  })
  // Fase 4 · P9: el body se valida con `UpdateGuardianZonesDto` (antes
  // `zones: any[]` sin validar) y el id con ParseUUIDPipe (400 en vez de 500).
  async updateZones(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Body() dto: UpdateGuardianZonesDto,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureOldValue(
      request,
      () => this.camerasService.findOne(id),
      cameraGuardianZonesAuditSnapshot,
    );
    return this.camerasService.updateGuardianZones(id, dto.zones);
  }

  // Bitácora peatonal del Guardián: línea de paso sobre la puerta (contrato
  // `contracts/pedestrian-passage.json`). Misma política que las zonas
  // (`cameras.update`, auditado, acotado al condominio).
  @Patch(':id/guardian-passage-line')
  @RequirePermissions('cameras.update')
  @Auditable({
    module: AuditModule.CAMERAS,
    action: AuditAction.UPDATE,
    entityType: 'Camera',
    description: 'Línea de paso de la bitácora peatonal actualizada',
    captureOldValue: true,
    captureResponse: true,
    snapshot: cameraPassageLineAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Fijar o quitar la línea de paso de la bitácora peatonal',
    description:
      'Reemplaza la línea de paso (coordenadas normalizadas 0..1, largo mínimo 0.05, exitSide = lado que queda AFUERA del condominio); `{ "passageLine": null }` la quita y la cámara deja de llevar bitácora. El worker Guardián la recoge por pull, sin reiniciar. Requiere "cameras.update".',
  })
  @ApiParam({ name: 'id', description: 'ID único de la cámara' })
  @ApiBody({ type: UpdateGuardianPassageLineDto })
  @ApiBadRequestResponse({
    description:
      'passageLine ausente, línea mal formada (coordenadas fuera de 0..1, largo < 0.05, exitSide inválido), propiedad desconocida o id no UUID',
  })
  @ApiNotFoundResponse({
    description: 'Cámara inexistente o de otro condominio',
  })
  async updateGuardianPassageLine(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Body() dto: UpdateGuardianPassageLineDto,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureOldValue(
      request,
      () => this.camerasService.findOne(id),
      cameraPassageLineAuditSnapshot,
    );
    return this.camerasService.updateGuardianPassageLine(id, dto.passageLine);
  }

  // Modulo de rostro del Guardian: nivel por camara (contrato
  // `contracts/pedestrian-passage.json`). Misma politica que la linea de paso.
  @Patch(':id/guardian-face')
  @RequirePermissions('cameras.enable-ia')
  @Auditable({
    module: AuditModule.CAMERAS,
    action: AuditAction.UPDATE,
    entityType: 'Camera',
    description: 'Nivel del módulo de rostro del Guardián actualizado',
    captureOldValue: true,
    captureResponse: true,
    snapshot: cameraGuardianFaceAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Fijar el nivel del módulo de rostro del Guardián',
    description:
      '"off" apaga el rostro; "bestshot" hace que el worker adjunte al paso peatonal la mejor foto del rostro de cada persona seguida (no identifica a nadie ni calcula vectores); "shadow" además compara a quien cruza con los rostros registrados y guarda el resultado, que solo ve la revisión de la administración (no abre ni decide nada). El worker lo recoge por pull, sin reiniciar. Requiere "cameras.enable-ia" (como los demás interruptores de análisis); "shadow" exige además "biometrics.manage" (403 si falta) y que el reconocimiento facial esté encendido en el sistema (FACE_ENROLLMENT_ENABLED; 409 si está apagado). Bajar de "shadow" no borra los resultados ya guardados.',
  })
  @ApiParam({ name: 'id', description: 'ID único de la cámara' })
  @ApiBody({ type: UpdateGuardianFaceDto })
  @ApiBadRequestResponse({
    description:
      'faceMode ausente o fuera de los niveles permitidos, propiedad desconocida o id no UUID',
  })
  @ApiNotFoundResponse({
    description: 'Cámara inexistente o de otro condominio',
  })
  async updateGuardianFace(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Body() dto: UpdateGuardianFaceDto,
    @Req() request: AuditCaptureRequest,
    @CurrentActor() actor: TenantActor,
  ) {
    await captureOldValue(
      request,
      () => this.camerasService.findOne(id),
      cameraGuardianFaceAuditSnapshot,
    );
    return this.camerasService.updateGuardianFace(id, dto.faceMode, actor);
  }

  @Get(':id/lpr-settings')
  @RequirePermissions('cameras.update')
  @ApiOperation({
    summary: 'Configuración de visión LPR de la cámara',
    description:
      'Devuelve action, direction, zone, detectorImgsz, sampleFps, crop y confirmReads (o null = defaults del worker). No incluye la URL de origen. Es configuración de vigilancia: requiere "cameras.update" (administración).',
  })
  @ApiParam({ name: 'id', description: 'ID único de la cámara' })
  @ApiNotFoundResponse({
    description: 'Cámara inexistente o de otro condominio',
  })
  async getLprSettings(@Param('id', ParseUuidLowercasePipe) id: string) {
    return this.camerasService.getLprSettings(id);
  }

  @Patch(':id/lpr-settings')
  @RequirePermissions('cameras.enable-ia')
  @Auditable({
    module: AuditModule.CAMERAS,
    action: AuditAction.UPDATE,
    entityType: 'Camera',
    description: 'Configuración de visión LPR actualizada en cámara',
    captureOldValue: true,
    captureResponse: true,
    snapshot: cameraLprSettingsAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Actualizar la configuración de visión LPR de la cámara',
    description:
      'Reemplaza la configuración (no hace merge); un body vacío {} la resetea a null (defaults del worker). El worker LPR la recoge por pull, sin reiniciar. Requiere "cameras.enable-ia": "action: register" cambia la política de apertura del portón.',
  })
  @ApiParam({ name: 'id', description: 'ID único de la cámara' })
  @ApiBody({ type: UpdateLprSettingsDto })
  @ApiBadRequestResponse({
    description:
      'Campo fuera de rango, enum inválido, propiedad desconocida, zona mal formada o id no UUID',
  })
  @ApiNotFoundResponse({
    description: 'Cámara inexistente o de otro condominio',
  })
  async updateLprSettings(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Body() dto: UpdateLprSettingsDto,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureOldValue(
      request,
      () => this.camerasService.findOne(id),
      cameraLprSettingsAuditSnapshot,
    );
    return this.camerasService.updateLprSettings(id, dto);
  }
}
