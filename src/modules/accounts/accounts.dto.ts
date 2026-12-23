import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { UserRole } from '../../common/constants/enums';

const ROLES = Object.values(UserRole);

export class CreateAccountDto {
  @IsString() @MinLength(2) @MaxLength(120) name: string;
  @IsEmail() email: string;
  @IsIn(ROLES) role: string;
  @IsString() @MinLength(10) @MaxLength(100) password: string;
  @IsOptional() @IsString() @MaxLength(80) department?: string;
  @IsOptional() @IsString() productionUnitId?: string;
  /** 22.12.26 RF-01/02: ALL or OWN_LOCATION (OWN_LOCATION requires a production unit) */
  @IsOptional() @IsIn(['ALL', 'OWN_LOCATION']) inventoryScope?: string;
  @IsOptional() @IsString() officeId?: string;
  @IsOptional() @IsBoolean() canDeleteProduction?: boolean;
}

export class UpdateAccountDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsIn(ROLES) role?: string;
  @IsOptional() @IsString() @MaxLength(80) department?: string;
  @IsOptional() @IsString() productionUnitId?: string;
  /** 22.12.26 RF-01/02: ALL or OWN_LOCATION (OWN_LOCATION requires a production unit) */
  @IsOptional() @IsIn(['ALL', 'OWN_LOCATION']) inventoryScope?: string;
  @IsOptional() @IsString() officeId?: string;
  @IsOptional() @IsBoolean() canDeleteProduction?: boolean;
}

export class ResetPasswordDto {
  @IsString() @MinLength(10) @MaxLength(100) password: string;
}

export class SetActiveDto {
  @IsBoolean() isActive: boolean;
}
