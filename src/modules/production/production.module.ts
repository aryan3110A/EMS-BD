import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ProductionController } from './production.controller';
import { ProductionService } from './production.service';
import { JobWorkService } from './job-work.service';
import { ProductionAuditService } from './production-audit.service';
import { LocationAccessService } from './location-access.service';
import { LocalSalesService } from './local-sales.service';
import { LocalSalesController } from './local-sales.controller';

@Module({
  imports: [PrismaModule],
  controllers: [ProductionController, LocalSalesController],
  providers: [
    ProductionService,
    JobWorkService,
    ProductionAuditService,
    LocationAccessService,
    LocalSalesService,
  ],
  exports: [ProductionService, JobWorkService, LocationAccessService],
})
export class ProductionModule {}
