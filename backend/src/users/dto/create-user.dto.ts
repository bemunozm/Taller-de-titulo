import { IsBoolean, IsEmail, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";
import { ApiProperty } from '@nestjs/swagger';

/** Rango de edad válido (el formulario del front ya lo exige). */
export const USER_AGE_MIN = 16;
export const USER_AGE_MAX = 100;

export class CreateUserDto {

    @ApiProperty({
        description: 'RUT del usuario (identificador único chileno)',
        example: '12345678-9',
        maxLength: 50,
        type: 'string'
    })
    @IsString({ message: 'El RUT debe ser una cadena de texto' })
    @MaxLength(50, { message: 'El RUT no puede exceder los 50 caracteres' })
    @IsNotEmpty({ message: 'El RUT es obligatorio' })
    rut: string;

    @ApiProperty({
        description: 'Nombre completo del usuario',
        example: 'Juan Carlos Pérez González',
        maxLength: 100,
        type: 'string'
    })
    @IsString({ message: 'El nombre debe ser una cadena de texto' })
    @MaxLength(100, { message: 'El nombre no puede exceder los 100 caracteres' })
    @IsNotEmpty({ message: 'El nombre es obligatorio' })
    name: string;

    @ApiProperty({
        description: 'Correo electrónico del usuario (debe ser único)',
        example: 'juan.perez@universidad.cl',
        format: 'email',
        type: 'string'
    })
    @IsEmail({}, { message: 'El correo electrónico no es válido' })
    @IsNotEmpty({ message: 'El correo electrónico es obligatorio' })
    email: string;

    @ApiProperty({
        description: 'Número de teléfono del usuario',
        example: '+56912345678',
        maxLength: 15,
        type: 'string',
        required: false
    })
    @IsString({ message: 'El teléfono debe ser una cadena de texto' })
    @MaxLength(15, { message: 'El teléfono no puede exceder los 15 caracteres' })
    @IsOptional()
    phone?: string;

    @ApiProperty({
        description: 'Contraseña del usuario (será encriptada antes de almacenarse)',
        example: 'MiContraseñaSegura123!',
        minLength: 6,
        type: 'string',
        format: 'password'
    })
    @IsString({ message: 'La contraseña debe ser una cadena de texto' })
    @IsNotEmpty({ message: 'La contraseña es obligatoria' })
    password: string;

    @ApiProperty({
        description: 'Edad del usuario en años',
        example: 22,
        minimum: 16,
        maximum: 100,
        type: 'integer',
        required: false
    })
    @IsInt({ message: 'La edad debe ser un número entero' })
    @Min(USER_AGE_MIN, { message: `La edad mínima es ${USER_AGE_MIN} años` })
    @Max(USER_AGE_MAX, { message: `La edad máxima es ${USER_AGE_MAX} años` })
    @IsOptional()
    age?: number;

    @ApiProperty({
        description: 'Estado de verificación del email del usuario (campo nativo de better-auth)',
        example: false,
        default: false,
        type: 'boolean',
        required: false
    })
    @IsOptional()
    @IsBoolean({ message: 'El estado de verificación debe ser un booleano' })
    emailVerified?: boolean;
}
