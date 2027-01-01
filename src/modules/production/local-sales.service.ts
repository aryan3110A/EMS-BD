import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { JwtPayload } from '../../common/decorators/current-user.decorator';
import { UserRole } from '../../common/constants/enums';
import {
  LedgerTxnType,
  StockCategory,
  toKg,
} from '../../common/constants/production.constants';
import { NotificationService } from '../../common/services/notification.service';
import { InventoryLedgerService } from './inventory-ledger.service';
import { LocationAccessService } from './location-access.service';

/** Products that are only ever stocked as finished (processed) goods. */
const ROASTED_CODES = ['RNSS', 'RHSS'];
const SELLABLE = [
  StockCategory.RAW_MATERIAL,
  StockCategory.PROCESSED_AVAILABLE,
] as string[];
const EPS = 0.001;

export interface CreateLocalSaleInput {
  productId: string;
  locationId: string;
  stockCategory: string;
  processedLotId?: string;
  inwardId?: string;
  quantity: number;
  unit?: string;
  numberOfBags: number;
  partyName: string;
  remarks?: string;
  idempotencyKey?: string;
}

export interface LocalSaleFilters {
  from?: string;
  to?: string;
  productId?: string;
  locationId?: string;
  party?: string;
  search?: string;
  soldById?: string;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * 22.12.26 RF-07/08 — Local Sales.
 * Owner and the Bhramanwada operator only. A sale deducts raw or processed stock, writes a
 * LOCAL_SALE ledger row and the sale record in ONE transaction, and never creates a contract.
 */
@Injectable()
export class LocalSalesService {
  private readonly logger = new Logger(LocalSalesService.name);

  constructor(
    private prisma: PrismaService,
    private ledger: InventoryLedgerService,
    private access: LocationAccessService,
    private notifications: NotificationService,
  ) {}

  private assertCanSell(user: JwtPayload) {
    if (!this.access.canSellLocally(user)) {
      throw new ForbiddenException(
        'Local Sales is available only to the Owner and the Bhramanwada operator.',
      );
    }
  }

  /** Locations this user may sell from (Owner: every active plant; operator: home only). */
  private async sellableLocations(user: JwtPayload) {
    const locations = await this.prisma.inventoryLocation.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
    });
    return locations.filter((l) => this.access.canModify(user, l.id));
  }

  /** Remaining quantity of a raw inward lot that has not been issued or sold against it. */
  private async inwardRemaining(
    client: Prisma.TransactionClient | PrismaService,
    inwardId: string,
    weightKg: number,
  ) {
    const [issued, sold] = await Promise.all([
      client.productionInput.aggregate({
        where: { inwardId },
        _sum: { quantityKg: true },
      }),
      client.localSale.aggregate({
        where: { inwardId },
        _sum: { quantityKg: true },
      }),
    ]);
    return round3(
      weightKg - (issued._sum.quantityKg || 0) - (sold._sum.quantityKg || 0),
    );
  }

  async getAvailable(user: JwtPayload) {
    this.assertCanSell(user);
    const locations = await this.sellableLocations(user);
    const locIds = locations.map((l) => l.id);

    const [rawBalances, lots] = await Promise.all([
      this.prisma.inventoryBalance.findMany({
        where: {
          locationId: { in: locIds },
          stockCategory: StockCategory.RAW_MATERIAL,
          quantityKg: { gt: EPS },
          product: { code: { notIn: ROASTED_CODES } },
        },
        include: { product: true, location: true },
      }),
      this.prisma.processedOutputLot.findMany({
        where: {
          plantId: { in: locIds },
          status: 'AVAILABLE',
          availableKg: { gt: EPS },
        },
        include: { product: true, plant: true },
        orderBy: { completionDate: 'asc' },
      }),
    ]);

    const raw: unknown[] = [];
    for (const b of rawBalances) {
      const inwards = await this.prisma.rawMaterialInward.findMany({
        // CLEARED = old stock written off (scripts/clear-location-stock.ts)
        where: {
          productId: b.productId,
          locationId: b.locationId,
          status: { not: 'CLEARED' },
        },
        orderBy: { inwardDate: 'desc' },
        take: 100,
      });
      const lotsForBalance: unknown[] = [];
      for (const i of inwards) {
        const remaining = await this.inwardRemaining(
          this.prisma,
          i.id,
          i.weightKg,
        );
        if (remaining <= EPS) continue;
        lotsForBalance.push({
          inwardId: i.id,
          lotReference: i.inwardNumber,
          inwardDate: i.inwardDate,
          numberOfBags: i.numberOfBags,
          remainingKg: Math.min(remaining, round3(b.quantityKg)),
        });
      }
      raw.push({
        stockCategory: StockCategory.RAW_MATERIAL,
        productId: b.productId,
        productCode: b.product.code,
        productName: b.product.name,
        locationId: b.locationId,
        locationName: b.location.name,
        availableKg: round3(b.quantityKg),
        lots: lotsForBalance,
      });
    }

    const processed = lots.map((l) => ({
      stockCategory: StockCategory.PROCESSED_AVAILABLE,
      processedLotId: l.id,
      lotReference: l.lotNumber,
      productId: l.productId,
      productCode: l.product.code,
      productName: l.product.name,
      locationId: l.plantId,
      locationName: l.plant.name,
      availableKg: round3(l.availableKg),
      completionDate: l.completionDate,
    }));

    return {
      locations: locations.map((l) => ({
        id: l.id,
        code: l.code,
        name: l.name,
      })),
      raw,
      processed,
    };
  }

  private async nextSaleNumber(tx: Prisma.TransactionClient) {
    const prefix = `LS-${new Date().getFullYear()}-`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${prefix}))`;
    const last = await tx.localSale.findFirst({
      where: { saleNumber: { startsWith: prefix } },
      orderBy: { saleNumber: 'desc' },
    });
    const n = last ? parseInt(last.saleNumber.slice(prefix.length), 10) + 1 : 1;
    return `${prefix}${String(n).padStart(5, '0')}`;
  }

  private findByKey(idempotencyKey: string) {
    return this.prisma.localSale.findUnique({
      where: { idempotencyKey },
      include: this.include,
    });
  }

  private readonly include = {
    product: { select: { id: true, code: true, name: true } },
    location: { select: { id: true, code: true, name: true } },
    soldBy: { select: { id: true, name: true, email: true } },
  } satisfies Prisma.LocalSaleInclude;

  async create(dto: CreateLocalSaleInput, user: JwtPayload) {
    this.assertCanSell(user);

    const partyName = (dto.partyName || '').trim();
    if (!partyName) throw new BadRequestException('Party name is required.');
    if (!SELLABLE.includes(dto.stockCategory)) {
      throw new BadRequestException(
        'Only raw or processed stock can be sold locally.',
      );
    }
    if (!Number.isInteger(dto.numberOfBags) || dto.numberOfBags <= 0) {
      throw new BadRequestException('Number of bags must be greater than 0.');
    }
    const qtyKg = toKg(dto.quantity, dto.unit || 'KG');
    if (!(qtyKg > 0))
      throw new BadRequestException('Quantity must be greater than 0.');

    const idempotencyKey = dto.idempotencyKey?.trim() || null;
    if (idempotencyKey) {
      const existing = await this.findByKey(idempotencyKey);
      if (existing) return { ...existing, duplicate: true };
    }

    const [product, location] = await Promise.all([
      this.prisma.product.findUnique({ where: { id: dto.productId } }),
      this.prisma.inventoryLocation.findUnique({
        where: { id: dto.locationId },
      }),
    ]);
    if (!product) throw new NotFoundException('Product not found.');
    if (!location || !location.isActive)
      throw new BadRequestException('Location not found.');
    this.access.assertCanModify(user, location.id, 'sell stock from');

    const raw = dto.stockCategory === StockCategory.RAW_MATERIAL;
    let lotReference: string;
    let inward: { id: string; weightKg: number } | null = null;
    if (raw) {
      if (ROASTED_CODES.includes(product.code)) {
        throw new BadRequestException(
          'Roasted products are finished goods — choose a processed lot.',
        );
      }
      if (!dto.inwardId)
        throw new BadRequestException('Select the lot (inward) being sold.');
      const row = await this.prisma.rawMaterialInward.findUnique({
        where: { id: dto.inwardId },
      });
      if (
        !row ||
        row.productId !== product.id ||
        row.locationId !== location.id ||
        row.status === 'CLEARED'
      ) {
        throw new BadRequestException(
          'The selected lot does not belong to this product and location.',
        );
      }
      inward = { id: row.id, weightKg: row.weightKg };
      lotReference = row.inwardNumber;
    } else {
      if (!dto.processedLotId)
        throw new BadRequestException('Select the processed lot being sold.');
      const lot = await this.prisma.processedOutputLot.findUnique({
        where: { id: dto.processedLotId },
      });
      if (!lot || lot.productId !== product.id || lot.plantId !== location.id) {
        throw new BadRequestException(
          'The selected lot does not belong to this product and location.',
        );
      }
      if (lot.status !== 'AVAILABLE')
        throw new BadRequestException('The selected lot is not available.');
      lotReference = lot.lotNumber;
    }

    let sale;
    try {
      sale = await this.prisma.$transaction(async (tx) => {
        if (inward) {
          // Serialise sales against the same inward so its remaining quantity cannot be oversold.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'LS-INWARD-' + inward.id}))`;
          const remaining = await this.inwardRemaining(
            tx,
            inward.id,
            inward.weightKg,
          );
          if (qtyKg > remaining + EPS) {
            throw new BadRequestException(
              `Only ${remaining.toLocaleString('en-IN')} kg is left in lot ${lotReference}.`,
            );
          }
        } else {
          const r = await tx.processedOutputLot.updateMany({
            where: {
              id: dto.processedLotId,
              status: 'AVAILABLE',
              availableKg: { gte: qtyKg - EPS },
            },
            data: { availableKg: { decrement: qtyKg } },
          });
          if (r.count !== 1) {
            throw new BadRequestException(
              'Not enough stock left in the selected lot (it may have just been used). Refresh and try again.',
            );
          }
        }

        const saleNumber = await this.nextSaleNumber(tx);
        const created = await tx.localSale.create({
          data: {
            saleNumber,
            productId: product.id,
            locationId: location.id,
            stockCategory: dto.stockCategory,
            processedLotId: raw ? null : dto.processedLotId,
            inwardId: inward?.id ?? null,
            lotReference,
            quantityKg: qtyKg,
            inputQuantity: dto.quantity,
            inputUnit: (dto.unit || 'KG').toUpperCase(),
            numberOfBags: dto.numberOfBags,
            partyName,
            remarks: dto.remarks?.trim() || null,
            soldById: user.sub,
            idempotencyKey,
          },
          include: this.include,
        });

        // Balance decrement is conditional (never negative) — throws and rolls back otherwise.
        await this.ledger.postTxn(tx, {
          txnType: LedgerTxnType.LOCAL_SALE,
          productId: product.id,
          stockCategory: dto.stockCategory,
          sourceLocationId: location.id,
          quantityOutKg: qtyKg,
          referenceType: 'LOCAL_SALE',
          referenceId: created.id,
          remarks: `${saleNumber} · ${partyName} · lot ${lotReference} · ${dto.numberOfBags} bags`,
          createdById: user.sub,
        });
        return created;
      });
    } catch (e) {
      // A concurrent retry with the same key won the race — return that sale instead.
      if (
        idempotencyKey &&
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        const existing = await this.findByKey(idempotencyKey);
        if (existing) return { ...existing, duplicate: true };
      }
      if (e instanceof Error && /Insufficient stock/i.test(e.message)) {
        throw new BadRequestException(
          `Not enough ${product.name} stock at ${location.name} for this sale.`,
        );
      }
      throw e;
    }

    // Owner notification only after the sale is committed; never fails the sale.
    try {
      await this.notifications.notifyChange({
        type: 'LOCAL_SALE',
        message: `Local sale ${sale.saleNumber}: ${sale.quantityKg.toLocaleString('en-IN')} kg ${product.name} from ${location.name} to ${partyName} (${sale.numberOfBags} bags) by ${user.name || user.email}`,
        changedById: user.sub,
        targetRoles: [UserRole.SUPER_ADMIN],
      });
    } catch (err) {
      this.logger.warn(
        `Local sale ${sale.saleNumber} saved, but the Owner notification failed: ${String(err)}`,
      );
    }

    return { ...sale, duplicate: false };
  }

  async list(filters: LocalSaleFilters, user: JwtPayload) {
    this.assertCanSell(user);
    const where: Prisma.LocalSaleWhereInput = {};
    if (filters.productId) where.productId = filters.productId;
    if (filters.locationId && filters.locationId !== 'ALL') {
      where.locationId = this.access.resolveViewLocation(
        user,
        filters.locationId,
      );
    } else {
      const forced = this.access.resolveViewLocation(user, undefined);
      if (forced) where.locationId = forced;
    }
    if (filters.soldById) where.soldById = filters.soldById;
    if (filters.party?.trim()) {
      where.partyName = { contains: filters.party.trim(), mode: 'insensitive' };
    }
    if (filters.search?.trim()) {
      const q = filters.search.trim();
      where.OR = [
        { saleNumber: { contains: q, mode: 'insensitive' } },
        { lotReference: { contains: q, mode: 'insensitive' } },
        { partyName: { contains: q, mode: 'insensitive' } },
      ];
    }
    const soldAt: Prisma.DateTimeFilter = {};
    if (filters.from) {
      const d = new Date(filters.from);
      if (isNaN(d.getTime()))
        throw new BadRequestException('Invalid "from" date.');
      soldAt.gte = d;
    }
    if (filters.to) {
      const d = new Date(filters.to);
      if (isNaN(d.getTime()))
        throw new BadRequestException('Invalid "to" date.');
      // A bare date means the whole day.
      if (/^\d{4}-\d{2}-\d{2}$/.test(filters.to)) d.setHours(23, 59, 59, 999);
      soldAt.lte = d;
    }
    if (soldAt.gte || soldAt.lte) where.soldAt = soldAt;

    const rows = await this.prisma.localSale.findMany({
      where,
      include: this.include,
      orderBy: { soldAt: 'desc' },
      take: 500,
    });
    const totalKg = round3(rows.reduce((s, r) => s + r.quantityKg, 0));
    const totalBags = rows.reduce((s, r) => s + r.numberOfBags, 0);
    return { rows, totalKg, totalBags };
  }
}
