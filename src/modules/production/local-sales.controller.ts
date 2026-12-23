import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { JwtPayload } from '../../common/decorators/current-user.decorator';
import { LocalSalesService } from './local-sales.service';
import { CreateLocalSaleDto } from './production.dto';

/**
 * 22.12.26 RF-07/08 — Local Sales. Access (Owner / Bhramanwada operator) and the sell-from
 * location are enforced in LocalSalesService for every endpoint.
 */
@ApiTags('Local Sales')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('local-sales')
export class LocalSalesController {
  constructor(private readonly localSales: LocalSalesService) {}

  @Get('available')
  available(@CurrentUser() user: JwtPayload) {
    return this.localSales.getAvailable(user);
  }

  @Get()
  list(
    @CurrentUser() user: JwtPayload,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('productId') productId?: string,
    @Query('locationId') locationId?: string,
    @Query('party') party?: string,
    @Query('search') search?: string,
    @Query('soldById') soldById?: string,
  ) {
    return this.localSales.list(
      { from, to, productId, locationId, party, search, soldById },
      user,
    );
  }

  @Post()
  create(@Body() dto: CreateLocalSaleDto, @CurrentUser() user: JwtPayload) {
    return this.localSales.create(dto, user);
  }
}
