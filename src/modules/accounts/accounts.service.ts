import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../prisma/prisma.service';
import type { JwtPayload } from '../../common/decorators/current-user.decorator';
import { UserRole } from '../../common/constants/enums';
import { CreateAccountDto, UpdateAccountDto } from './accounts.dto';

const PUBLIC_SELECT = {
  id: true, name: true, email: true, role: true, department: true, productionUnitId: true, inventoryScope: true, officeId: true,
  isActive: true, canDeleteProduction: true, createdAt: true, lastLoginAt: true,
} as const;

/** Admin-managed user accounts (PDF 29.11.26 §13). Passwords are bcrypt-hashed and never returned. */
@Injectable()
export class AccountsService {
  constructor(private prisma: PrismaService) {}

  private async audit(actor: JwtPayload, action: string, target: { id: string; email: string }, previous?: unknown, next?: unknown) {
    await this.prisma.auditLog.create({
      data: {
        userId: actor.sub, module: 'ACCOUNTS', action, recordId: target.id,
        previousValue: previous === undefined ? null : JSON.stringify(previous),
        newValue: next === undefined ? target.email : JSON.stringify(next),
      },
    });
  }

  async auditLog() {
    const rows = await this.prisma.auditLog.findMany({
      where: { module: 'ACCOUNTS' },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { user: { select: { name: true } } },
    });
    const ids = [...new Set(rows.map((r) => r.recordId).filter(Boolean))] as string[];
    const users = await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } });
    const byId = new Map(users.map((u) => [u.id, u]));
    // never expose password material, even if a value ever contained it
    const clean = (v: string | null) => (v && /hash|password/i.test(v) ? '[redacted]' : v);
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      action: r.action,
      actor: r.user?.name || '—',
      target: (r.recordId && byId.get(r.recordId)?.name) || r.recordId || '—',
      previousValue: clean(r.previousValue),
      newValue: clean(r.newValue),
    }));
  }

  private checkPassword(pw: string) {
    if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw new BadRequestException('Password must be at least 10 characters and contain letters and numbers');
  }

  async meta() {
    const [units, offices] = await Promise.all([
      this.prisma.inventoryLocation.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      this.prisma.office.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);
    return { roles: Object.values(UserRole), units, offices };
  }

  async list() {
    const [users, units, offices] = await Promise.all([
      this.prisma.user.findMany({ select: PUBLIC_SELECT, orderBy: [{ isActive: 'desc' }, { name: 'asc' }] }),
      this.prisma.inventoryLocation.findMany({ select: { id: true, name: true } }),
      this.prisma.office.findMany({ select: { id: true, name: true } }),
    ]);
    const u = new Map(units.map((x) => [x.id, x.name]));
    const o = new Map(offices.map((x) => [x.id, x.name]));
    return users.map((x) => ({ ...x, productionUnit: x.productionUnitId ? u.get(x.productionUnitId) ?? null : null, office: x.officeId ? o.get(x.officeId) ?? null : null }));
  }

  private async validateRefs(dto: { productionUnitId?: string; officeId?: string }) {
    if (dto.productionUnitId && !(await this.prisma.inventoryLocation.findUnique({ where: { id: dto.productionUnitId } }))) throw new BadRequestException('Unknown production unit');
    if (dto.officeId && !(await this.prisma.office.findUnique({ where: { id: dto.officeId } }))) throw new BadRequestException('Unknown office');
  }

  /** A plant-restricted account must have a production unit, otherwise it could see nothing. */
  private checkScope(
    scope: string | undefined | null,
    productionUnitId: string | undefined | null,
  ) {
    if (scope === 'OWN_LOCATION' && !productionUnitId) {
      throw new BadRequestException(
        'Select a production unit before restricting the account to its own location',
      );
    }
  }

  async create(dto: CreateAccountDto, actor: JwtPayload) {
    this.checkPassword(dto.password);
    await this.validateRefs(dto);
    this.checkScope(dto.inventoryScope, dto.productionUnitId);
    const email = dto.email.trim().toLowerCase();
    if (await this.prisma.user.findUnique({ where: { email } })) throw new ConflictException('An account with this email already exists');
    const office = dto.officeId ?? (await this.prisma.office.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' } }))?.id;
    const user = await this.prisma.user.create({
      data: {
        name: dto.name.trim(), email, role: dto.role, passwordHash: await bcrypt.hash(dto.password, 10),
        department: dto.department?.trim() || null, productionUnitId: dto.productionUnitId || null, officeId: office ?? null,
        inventoryScope: dto.inventoryScope || 'ALL',
        canDeleteProduction: dto.role === UserRole.SUPER_ADMIN ? true : !!dto.canDeleteProduction,
      },
      select: PUBLIC_SELECT,
    });
    await this.audit(actor, 'ACCOUNT_CREATED', user, undefined, { name: user.name, email: user.email, role: user.role });
    return user;
  }

  private async lastAdminGuard(id: string, becomingNonAdmin: boolean) {
    if (!becomingNonAdmin) return;
    const others = await this.prisma.user.count({ where: { role: UserRole.SUPER_ADMIN, isActive: true, id: { not: id } } });
    if (others === 0) throw new BadRequestException('There must always be at least one active Super Admin');
  }

  async update(id: string, dto: UpdateAccountDto, actor: JwtPayload) {
    const user = await this.prisma.user.findUnique({ where: { id }, select: PUBLIC_SELECT });
    if (!user) throw new NotFoundException('Account not found');
    await this.validateRefs(dto);
    const data: Record<string, unknown> = {};
    if (dto.email !== undefined) {
      const email = dto.email.trim().toLowerCase();
      if (email !== user.email) {
        if (await this.prisma.user.findUnique({ where: { email } })) throw new ConflictException('Another account already uses this email');
        data.email = email;
      }
    }
    if (dto.role !== undefined && dto.role !== user.role) {
      if (id === actor.sub) throw new BadRequestException('You cannot change your own role');
      await this.lastAdminGuard(id, user.role === UserRole.SUPER_ADMIN && dto.role !== UserRole.SUPER_ADMIN);
      data.role = dto.role;
    }
    for (const k of ['name', 'department', 'productionUnitId', 'officeId'] as const) {
      if (dto[k] !== undefined) data[k] = typeof dto[k] === 'string' ? (dto[k] as string).trim() || null : dto[k];
    }
    if (dto.canDeleteProduction !== undefined) data.canDeleteProduction = dto.canDeleteProduction;
    if (dto.inventoryScope !== undefined)
      data.inventoryScope = dto.inventoryScope;
    this.checkScope(
      (data.inventoryScope as string | undefined) ?? user.inventoryScope,
      'productionUnitId' in data
        ? (data.productionUnitId as string | null)
        : user.productionUnitId,
    );
    if (!Object.keys(data).length) return user;
    const updated = await this.prisma.user.update({ where: { id }, data, select: PUBLIC_SELECT });
    const before: Record<string, unknown> = {}, after: Record<string, unknown> = {};
    for (const k of Object.keys(data)) { before[k] = (user as Record<string, unknown>)[k]; after[k] = (updated as Record<string, unknown>)[k]; }
    await this.audit(actor, 'ACCOUNT_UPDATED', updated, before, after);
    return updated;
  }

  async resetPassword(id: string, password: string, actor: JwtPayload) {
    this.checkPassword(password);
    const user = await this.prisma.user.findUnique({ where: { id }, select: { id: true, email: true } });
    if (!user) throw new NotFoundException('Account not found');
    await this.prisma.user.update({ where: { id }, data: { passwordHash: await bcrypt.hash(password, 10) } });
    await this.audit(actor, 'PASSWORD_RESET', user, undefined, { passwordChanged: true });
    return { ok: true };
  }

  async setActive(id: string, isActive: boolean, actor: JwtPayload) {
    const user = await this.prisma.user.findUnique({ where: { id }, select: PUBLIC_SELECT });
    if (!user) throw new NotFoundException('Account not found');
    if (!isActive) {
      if (id === actor.sub) throw new BadRequestException('You cannot deactivate your own account');
      await this.lastAdminGuard(id, user.role === UserRole.SUPER_ADMIN);
    }
    const updated = await this.prisma.user.update({ where: { id }, data: { isActive }, select: PUBLIC_SELECT });
    await this.audit(actor, isActive ? 'ACCOUNT_ACTIVATED' : 'ACCOUNT_DEACTIVATED', updated, { isActive: user.isActive }, { isActive });
    return updated;
  }
}
