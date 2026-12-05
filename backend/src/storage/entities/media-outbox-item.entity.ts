import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * Cola de respaldo de imágenes (`media_outbox`). Si subir a R2 falla en la
 * ingesta, el registro se guarda igual con su clave ya asignada y la imagen
 * queda acá (clave, content-type, bytes) hasta que el job la suba. Una lectura
 * de una clave que aún está en la cola se sirve desde la cola.
 *
 * Es una cola TEMPORAL: la fila se borra al subir el objeto. El tope de filas
 * y de bytes está en `MediaService` (`MEDIA_OUTBOX_MAX_*`).
 */
@Entity('media_outbox')
@Index('IDX_media_outbox_next_attempt', ['nextAttemptAt'])
export class MediaOutboxItem {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // Clave del objeto en R2 (contrato `objectKeys`). Única: una imagen, una fila.
  @Index('UQ_media_outbox_object_key', { unique: true })
  @Column({ type: 'varchar', length: 512 })
  objectKey: string;

  @Column({ type: 'varchar', length: 64 })
  contentType: string;

  @Column({ type: 'bytea' })
  body: Buffer;

  @Column({ type: 'int' })
  sizeBytes: number;

  @Column({ type: 'int', default: 0 })
  attempts: number;

  // Próximo intento (también hace de "arriendo" mientras un job la sube).
  @Column({ type: 'timestamptz', default: () => 'now()' })
  nextAttemptAt: Date;

  // Nombre/código del último error (nunca el mensaje crudo del proveedor).
  @Column({ type: 'varchar', length: 128, nullable: true })
  lastError: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
