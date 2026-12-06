import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { VisitsService } from './visits.service';
import { VisitsController } from './visits.controller';
import { Visit } from './entities/visit.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { UsersModule } from '../users/users.module';
import { FamiliesModule } from '../families/families.module';
import { VehiclesModule } from '../vehicles/vehicles.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuditLog } from '../audit/entities/audit-log.entity';
import { VisitRecentChecksService } from './visit-recent-checks.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Visit, Vehicle, AuditLog]),
    UsersModule,
    FamiliesModule,
    VehiclesModule,
    NotificationsModule,
  ],
  controllers: [VisitsController],
  providers: [VisitsService, VisitRecentChecksService],
  exports: [VisitsService],
})
export class VisitsModule {}
