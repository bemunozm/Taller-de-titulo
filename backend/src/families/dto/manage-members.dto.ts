import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsUUID,
} from 'class-validator';
import { MAX_BULK_MEMBERS } from '../families.constants';
import { ApiProperty } from '@nestjs/swagger';

export class AddMemberDto {
  @ApiProperty({
    description: 'ID del usuario a agregar a la familia',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @IsUUID()
  userId: string;
}

export class RemoveMemberDto {
  @ApiProperty({
    description: 'ID del usuario a remover de la familia',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @IsUUID()
  userId: string;
}

export class AddMembersDto {
  @ApiProperty({
    description: 'IDs de los usuarios a agregar a la familia',
    example: [
      '123e4567-e89b-12d3-a456-426614174000',
      '987fcdeb-51a2-43f7-8b9c-123456789abc',
    ],
    type: [String],
    minItems: 1,
    maxItems: MAX_BULK_MEMBERS,
    uniqueItems: true,
  })
  @IsArray({ message: 'userIds debe ser una lista de ids' })
  @ArrayMinSize(1, { message: 'Indica al menos un usuario' })
  @ArrayMaxSize(MAX_BULK_MEMBERS, {
    message: `Se pueden agregar hasta ${MAX_BULK_MEMBERS} usuarios por vez`,
  })
  @ArrayUnique({ message: 'La lista de usuarios tiene ids repetidos' })
  @IsUUID('4', {
    each: true,
    message: 'Cada id de usuario debe ser un UUID válido',
  })
  userIds: string[];
}
