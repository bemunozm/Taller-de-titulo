import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FamiliesController } from './families.controller';
import { FamiliesService } from './families.service';
import { Family } from './entities/family.entity';
import { User } from '../users/entities/user.entity';
import { NotificationsModule } from '../notifications/notifications.module';
import { UnitsModule } from '../units/units.module';
import { UsersModule } from '../users/users.module';
import { HouseholdService } from './household.service';
import { HouseholdInvitationsService } from './household-invitations.service';
import { HouseholdInvitationExpirationService } from './household-invitation-expiration.service';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Family, User]),
    NotificationsModule,
    UnitsModule,
    UsersModule,
    AuditModule,
  ],
  controllers: [FamiliesController],
  providers: [
    FamiliesService,
    HouseholdService,
    HouseholdInvitationsService,
    HouseholdInvitationExpirationService,
  ],
  exports: [FamiliesService],
})
export class FamiliesModule {}
