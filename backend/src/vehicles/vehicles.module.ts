import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Vehicle } from './entities/vehicle.entity';
import { VehiclesService } from './vehicles.service';
import { VehiclesController } from './vehicles.controller';
import { VehicleActivityService } from './vehicle-activity.service';
import { UsersModule } from '../users/users.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Vehicle]),
    UsersModule,
    NotificationsModule,
  ],
  providers: [VehiclesService, VehicleActivityService],
  controllers: [VehiclesController],
  exports: [VehiclesService],
})
export class VehiclesModule {}
