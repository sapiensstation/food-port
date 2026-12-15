import { Module } from '@nestjs/common';
import { AdminService } from './admin.service';
import { AdminController, HealthController } from './admin.controller';
import { PrismaService } from '../../database/prisma.service';

@Module({
  controllers: [AdminController, HealthController],
  providers: [AdminService, PrismaService],
  exports: [AdminService],
})
export class AdminModule {}
