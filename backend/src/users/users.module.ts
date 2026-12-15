import { Module, forwardRef } from '@nestjs/common';
import { UsersService } from './users.service';
import { UsersQueryService } from './users-query.service';
import { UsersController } from './users.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from './entities/user.entity';
import { Role } from '../roles/entities/role.entity';
import { Family } from '../families/entities/family.entity';
import { TokensModule } from '../tokens/tokens.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationMembershipModule } from '../organization-membership/organization-membership.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { MailModule } from '../mail/mail.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, Role, Family]),
    forwardRef(() => TokensModule),
    forwardRef(() => AuthModule),
    OrganizationMembershipModule,
    NotificationsModule,
    MailModule, // avisos de cuenta (deshabilitada/habilitada, cambio de correo)
  ],
  controllers: [UsersController],
  providers: [UsersService, UsersQueryService],
  exports: [UsersService, UsersQueryService, TypeOrmModule.forFeature([User])],
})
export class UsersModule {}
