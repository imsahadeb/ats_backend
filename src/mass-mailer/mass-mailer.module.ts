import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { MassMailerController } from './mass-mailer.controller';
import { MassMailerService } from './mass-mailer.service';
import { EmailQueueProcessor } from './queue/email-queue.processor';

@Module({
  imports: [DatabaseModule],
  controllers: [MassMailerController],
  providers: [MassMailerService, EmailQueueProcessor],
  exports: [MassMailerService],
})
export class MassMailerModule {}
