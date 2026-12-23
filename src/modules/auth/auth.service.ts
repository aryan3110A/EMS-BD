import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../prisma/prisma.service';
import { LoginDto } from './auth.dto';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
  ) {}

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email.toLowerCase() },
      include: { office: true },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const valid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } }).catch(() => undefined);
    const payload = { sub: user.id, email: user.email };
    const accessToken = this.jwtService.sign(payload);

    return {
      accessToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        officeId: user.officeId ?? undefined,
        officeName: user.office?.name,
        canDeleteProduction: user.role === 'SUPER_ADMIN' || user.canDeleteProduction,
        ...(await this.locationInfo(user)),
      },
    };
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { office: true },
    });
    if (!user) throw new UnauthorizedException();
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      officeId: user.officeId,
      officeName: user.office?.name,
      canDeleteProduction: user.role === 'SUPER_ADMIN' || user.canDeleteProduction,
      ...(await this.locationInfo(user)),
    };
  }

  /** 22.12.26 RF-01/02: home location + inventory scope, same rules as JwtStrategy.validate */
  private async locationInfo(user: {
    productionUnitId: string | null;
    inventoryScope: string;
  }) {
    const home = user.productionUnitId
      ? await this.prisma.inventoryLocation.findUnique({
          where: { id: user.productionUnitId },
          select: { id: true, code: true, name: true },
        })
      : null;
    return {
      homeLocationId: home?.id ?? null,
      homeLocationCode: home?.code ?? null,
      homeLocationName: home?.name ?? null,
      inventoryScope:
        home && user.inventoryScope === 'OWN_LOCATION' ? 'OWN_LOCATION' : 'ALL',
    };
  }
}
