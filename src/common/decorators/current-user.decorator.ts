import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export interface JwtPayload {
  sub: string;
  email: string;
  role: string;
  officeId?: string;
  name: string;
  /** 22.12.26 RF-01/02: InventoryLocation the user works at (User.productionUnitId) */
  homeLocationId?: string;
  homeLocationCode?: string;
  homeLocationName?: string;
  /** ALL | OWN_LOCATION */
  inventoryScope?: string;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): JwtPayload => {
    const request = ctx.switchToHttp().getRequest();
    return request.user;
  },
);
