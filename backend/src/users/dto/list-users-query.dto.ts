import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { PagedQueryDto } from '../../common/validation/paged-query.dto';

export const USER_LIST_STATUSES = [
  'all',
  'active',
  'pending',
  'disabled',
  'anonymized',
] as const;
export type UserListStatus = (typeof USER_LIST_STATUSES)[number];

/** `GET /users?search=&status=&role=&page=&limit=`. */
export class ListUsersQueryDto extends PagedQueryDto {
  @ApiPropertyOptional({
    enum: USER_LIST_STATUSES,
    default: 'all',
    description:
      'active = correo verificado; pending = creada por un administrador y sin activar; disabled = baja lógica (se anonimiza al vencer la retención); anonymized = ya anonimizada. all = todas (= suma de las cuatro).',
  })
  @IsOptional()
  @IsIn(USER_LIST_STATUSES, {
    message: `El estado debe ser uno de: ${USER_LIST_STATUSES.join(', ')}`,
  })
  status?: UserListStatus;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Solo cuentas que tienen este rol (id del rol).',
  })
  @IsOptional()
  @IsUUID('all', { message: 'El rol debe ser un ID válido' })
  role?: string;
}
