import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';
import { UnitsController } from './units.controller';
import { UnitsService } from './units.service';
import { UnitOccupancyService } from './unit-occupancy.service';
import { Unit } from './entities/unit.entity';
import { UnitOccupancy } from './entities/unit-occupancy.entity';
import { UsersModule } from '../users/users.module';
import { AuthModule } from '../auth/auth.module';
import { HubModule } from '../hub/hub.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Unit, UnitOccupancy]),
    ConfigModule,
    forwardRef(() => UsersModule),
    forwardRef(() => AuthModule),
    // Fase 1, Bloque A1.1 — provee HubAuthGuard para GET /units/ai-enabled
    // (credenciales por-hub, ver units.controller.ts).
    HubModule,
  ],
  controllers: [UnitsController],
  providers: [UnitsService, UnitOccupancyService],
  exports: [UnitsService, UnitOccupancyService],
})
export class UnitsModule {}
