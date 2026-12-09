import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

/** Valor de `?deleted=` que lista SOLO los roles eliminados. */
export const ROLES_DELETED_ONLY = 'only';

/** Query de `GET /roles`. */
export class ListRolesQueryDto {
  @ApiPropertyOptional({
    description:
      'Con "only" lista solo los roles eliminados (solo super administrador). Sin él, solo los activos.',
    enum: [ROLES_DELETED_ONLY],
  })
  @IsOptional()
  @IsIn([ROLES_DELETED_ONLY], {
    message: 'El filtro "deleted" solo admite el valor "only"',
  })
  deleted?: typeof ROLES_DELETED_ONLY;
}
