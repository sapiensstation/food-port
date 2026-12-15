import { Global, Module } from '@nestjs/common';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';
import { PrismaService } from '../../database/prisma.service';

/**
 * Global so the orders, admin and vendor modules all read the same cached instance —
 * one tax rate, one cache, one invalidation.
 */
@Global()
@Module({
  controllers: [SettingsController],
  providers: [SettingsService, PrismaService],
  exports: [SettingsService],
})
export class SettingsModule {}
