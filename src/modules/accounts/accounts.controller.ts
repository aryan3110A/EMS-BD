import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AccountsService } from './accounts.service';
import { CreateAccountDto, ResetPasswordDto, SetActiveDto, UpdateAccountDto } from './accounts.dto';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { JwtPayload } from '../../common/decorators/current-user.decorator';
import { UserRole } from '../../common/constants/enums';

/** Admin → Accounts. SUPER_ADMIN only (enforced here on the server, not just in the UI). */
@ApiTags('Accounts')
@ApiBearerAuth()
@Roles(UserRole.SUPER_ADMIN)
@Controller('accounts')
export class AccountsController {
  constructor(private accounts: AccountsService) {}

  @Get('meta') meta() { return this.accounts.meta(); }
  @Get('audit') audit() { return this.accounts.auditLog(); }
  @Get() list() { return this.accounts.list(); }
  @Post() create(@Body() dto: CreateAccountDto, @CurrentUser() u: JwtPayload) { return this.accounts.create(dto, u); }
  @Patch(':id') update(@Param('id') id: string, @Body() dto: UpdateAccountDto, @CurrentUser() u: JwtPayload) { return this.accounts.update(id, dto, u); }
  @Post(':id/reset-password') reset(@Param('id') id: string, @Body() dto: ResetPasswordDto, @CurrentUser() u: JwtPayload) { return this.accounts.resetPassword(id, dto.password, u); }
  @Patch(':id/active') active(@Param('id') id: string, @Body() dto: SetActiveDto, @CurrentUser() u: JwtPayload) { return this.accounts.setActive(id, dto.isActive, u); }
}
