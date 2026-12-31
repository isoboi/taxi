import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module.js';
import { ComplaintsService } from './complaints.service.js';
import { ReviewsController } from './reviews.controller.js';
import { ReviewsService } from './reviews.service.js';

@Module({
  imports: [SettingsModule],
  controllers: [ReviewsController],
  providers: [ReviewsService, ComplaintsService],
  exports: [ComplaintsService],
})
export class ReviewsModule {}
