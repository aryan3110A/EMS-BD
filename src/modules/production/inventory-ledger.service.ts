import {
  BadRequestException,
  Injectable,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { StockCategory } from '../../common/constants/production.constants';

@Injectable()
export class InventoryLedgerService {
  constructor(private prisma: PrismaService) {}

  private async nextTxnNumber(tx: Prisma.TransactionClient): Promise<string> {
    const year = new Date().getFullYear();
    const prefix = `LED-${year}-`;
    // Serialise ledger numbering within the transaction (released at commit) so concurrent
    // stock movements never collide on txnNumber.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${prefix}))`;
    const latest = await tx.inventoryLedgerEntry.findFirst({
      where: { txnNumber: { startsWith: prefix } },
      orderBy: { txnNumber: 'desc' },
    });
    let next = 1;
    if (latest) {
      const n = parseInt(latest.txnNumber.split('-').pop() || '0', 10);
      if (!isNaN(n)) next = n + 1;
    }
    return `${prefix}${String(next).padStart(5, '0')}`;
  }

  /**
   * Atomically apply a delta to a balance row (22.12.26 RF-06).
   * The previous read-then-write could lose concurrent updates. This is a single
   * conditional UPDATE: Postgres re-checks the WHERE clause against the latest row
   * after any lock wait, so two concurrent movements can never overdraw stock.
   * Zero rows updated means insufficient stock and the surrounding transaction rolls back.
   */
  private async adjustBalance(
    tx: Prisma.TransactionClient,
    productId: string,
    locationId: string,
    stockCategory: string,
    deltaKg: number,
  ): Promise<number> {
    const delta = Math.round((Number(deltaKg) || 0) * 1000) / 1000;
    await tx.$executeRaw`
      INSERT INTO "InventoryBalance" ("id", "productId", "locationId", "stockCategory", "quantityKg", "updatedAt")
      VALUES (${randomUUID()}, ${productId}, ${locationId}, ${stockCategory}, 0, now())
      ON CONFLICT ("productId", "locationId", "stockCategory") DO NOTHING`;
    const rows = await tx.$queryRaw<{ quantityKg: number }[]>`
      UPDATE "InventoryBalance"
         SET "quantityKg" = GREATEST(0, ROUND(("quantityKg" + ${delta})::numeric, 3)::float8),
             "updatedAt" = now()
       WHERE "productId" = ${productId}
         AND "locationId" = ${locationId}
         AND "stockCategory" = ${stockCategory}
         AND "quantityKg" + ${delta} >= -0.0001
      RETURNING "quantityKg"`;
    if (!rows.length) {
      const current = await tx.inventoryBalance.findUnique({
        where: { productId_locationId_stockCategory: { productId, locationId, stockCategory } },
      });
      throw new BadRequestException(
        `Insufficient stock for ${stockCategory} (available ${current?.quantityKg ?? 0} kg, requested ${Math.abs(delta)} kg).`,
      );
    }
    return Number(rows[0].quantityKg);
  }

  async postTxn(
    tx: Prisma.TransactionClient,
    params: {
      txnType: string;
      productId: string;
      stockCategory: string;
      sourceLocationId?: string | null;
      destLocationId?: string | null;
      quantityInKg?: number;
      quantityOutKg?: number;
      referenceType?: string;
      referenceId?: string;
      remarks?: string;
      createdById?: string;
      /** When moving between categories at same plant */
      fromCategory?: string;
      toCategory?: string;
      locationId?: string;
      fromProductId?: string;
      toProductId?: string;
    },
  ) {
    const qtyIn = params.quantityInKg ?? 0;
    const qtyOut = params.quantityOutKg ?? 0;
    let balanceKg: number | null = null;
    const fromProdId = params.fromProductId || params.productId;
    const toProdId = params.toProductId || params.productId;

    if (params.fromCategory && params.toCategory && params.locationId) {
      await this.adjustBalance(tx, fromProdId, params.locationId, params.fromCategory, -qtyOut);
      balanceKg = await this.adjustBalance(
        tx,
        toProdId,
        params.locationId,
        params.toCategory,
        qtyIn || qtyOut,
      );
    } else {
      if (qtyOut > 0 && params.sourceLocationId) {
        await this.adjustBalance(
          tx,
          fromProdId,
          params.sourceLocationId,
          params.stockCategory,
          -qtyOut,
        );
      }
      if (qtyIn > 0 && params.destLocationId) {
        balanceKg = await this.adjustBalance(
          tx,
          toProdId,
          params.destLocationId,
          params.stockCategory,
          qtyIn,
        );
      }
    }

    const txnNumber = await this.nextTxnNumber(tx);
    return tx.inventoryLedgerEntry.create({
      data: {
        txnNumber,
        txnType: params.txnType,
        productId: toProdId,
        stockCategory: params.toCategory || params.stockCategory,
        sourceLocationId: params.sourceLocationId || params.locationId || null,
        destLocationId: params.destLocationId || params.locationId || null,
        quantityInKg: qtyIn || (params.fromCategory ? qtyOut : 0),
        quantityOutKg: qtyOut,
        balanceKg,
        referenceType: params.referenceType,
        referenceId: params.referenceId,
        remarks: params.remarks,
        createdById: params.createdById,
      },
    });
  }

  async getAvailableKg(
    productId: string,
    locationId: string,
    stockCategory: string = StockCategory.RAW_MATERIAL,
  ): Promise<number> {
    const row = await this.prisma.inventoryBalance.findUnique({
      where: {
        productId_locationId_stockCategory: { productId, locationId, stockCategory },
      },
    });
    return row?.quantityKg ?? 0;
  }
}
