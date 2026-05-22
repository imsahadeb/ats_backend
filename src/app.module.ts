import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './auth/auth.module';
import { CandidatesModule } from './candidates/candidates.module';
import { SourcingModule } from './sourcing/sourcing.module';
import { JobsModule } from './jobs/jobs.module';
import { MassMailerModule } from './mass-mailer/mass-mailer.module';
import { ContactsModule } from './modules/contacts/contacts.module';

@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    CandidatesModule,
    SourcingModule,
    JobsModule,
    MassMailerModule,
    ContactsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
