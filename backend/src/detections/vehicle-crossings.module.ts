import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Camera } from '../cameras/entities/camera.entity';
import { CrossingRecountService } from './crossing-recount.service';
import { VehicleCrossing } from './entities/vehicle-crossing.entity';
import { VehicleCrossingsService } from './vehicle-crossings.service';

/**
 * Cruces de vehículo: vinculación y recálculo. Módulo aparte (solo depende de
 * repositorios) para que `CamerasModule` dispare el recálculo sin arrastrar
 * `DetectionsModule`.
 */
@Module({
  imports: [TypeOrmModule.forFeature([VehicleCrossing, Camera])],
  providers: [VehicleCrossingsService, CrossingRecountService],
  exports: [VehicleCrossingsService, CrossingRecountService],
})
export class VehicleCrossingsModule {}
