/**
 * Set the production stock of chosen plants to zero, keeping all history.
 *
 * Nothing is deleted: every balance is taken out with a STOCK_ADJUSTMENT ledger
 * row, lots are emptied, old inwards are marked CLEARED, unfinished runs and
 * transfers are cancelled. Stock reserved for contract containers
 * (PROCESSED_RESERVED) is not touched. Contracts, accounts and masters are not touched.
 *
 *   node dist/scripts/clear-location-stock.js --locations=BHRAMANWADA,NEDRA            (dry run)
 *   CONFIRM_CLEAR=YES node dist/scripts/clear-location-stock.js --locations=... \
 *        --apply --expect=<total kg shown by the dry run> --by=<admin email>
 *   CONFIRM_CLEAR=YES node dist/scripts/clear-location-stock.js --undo=<snapshot.json>
 *
 * --apply prints one "SNAPSHOT {json}" line; save it to be able to --undo.
 */
import { PrismaClient, Prisma } from '@prisma/client';
import { readFileSync } from 'fs';
import { InventoryLedgerService } from '../src/modules/production/inventory-ledger.service';

const prisma = new PrismaClient();
const ledger = new InventoryLedgerService(prisma as never);

const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const KEEP_CATEGORY = 'PROCESSED_RESERVED';
const OPEN_TRANSFERS = ['DRAFT', 'APPROVED', 'DISPATCHED', 'IN_TRANSIT'];
const DONE_RUNS = ['COMPLETED', 'CANCELLED'];

interface Snapshot {
  reference: string;
  balances: {
    productId: string;
    locationId: string;
    stockCategory: string;
    kg: number;
  }[];
  processedLots: { id: string; availableKg: number }[];
  wastageLots: { id: string; availableKg: number; status: string }[];
  rejectedLots: { id: string; availableKg: number }[];
  inwards: { id: string; status: string }[];
  runs: { id: string; status: string }[];
  transfers: { id: string; status: string }[];
}

async function collect(
  db: Prisma.TransactionClient,
  locationIds: string[],
  reference: string,
) {
  const inLocs = { in: locationIds };
  const balances = await db.inventoryBalance.findMany({
    where: {
      locationId: inLocs,
      stockCategory: { not: KEEP_CATEGORY },
      quantityKg: { not: 0 },
    },
    include: { product: true, location: true },
    orderBy: [
      { locationId: 'asc' },
      { stockCategory: 'asc' },
      { productId: 'asc' },
    ],
  });
  const snapshot: Snapshot = {
    reference,
    balances: balances.map((b) => ({
      productId: b.productId,
      locationId: b.locationId,
      stockCategory: b.stockCategory,
      kg: b.quantityKg,
    })),
    processedLots: await db.processedOutputLot.findMany({
      where: { plantId: inLocs, availableKg: { gt: 0 } },
      select: { id: true, availableKg: true },
    }),
    wastageLots: await db.wastageLot.findMany({
      where: { locationId: inLocs, availableKg: { gt: 0 } },
      select: { id: true, availableKg: true, status: true },
    }),
    rejectedLots: await db.sampleRejectedLot.findMany({
      where: { plantId: inLocs, availableKg: { gt: 0 } },
      select: { id: true, availableKg: true },
    }),
    inwards: await db.rawMaterialInward.findMany({
      where: { locationId: inLocs, status: { not: 'CLEARED' } },
      select: { id: true, status: true },
    }),
    runs: await db.productionRun.findMany({
      where: {
        plantId: inLocs,
        deletedAt: null,
        status: { notIn: DONE_RUNS },
      },
      select: { id: true, status: true },
    }),
    transfers: await db.plantTransfer.findMany({
      where: {
        status: { in: OPEN_TRANSFERS },
        OR: [{ sourceLocationId: inLocs }, { destLocationId: inLocs }],
      },
      select: { id: true, status: true },
    }),
  };
  return { balances, snapshot };
}

async function undo(file: string) {
  const text = readFileSync(file, 'utf8').trim();
  const s = JSON.parse(text.replace(/^SNAPSHOT\s+/, '')) as Snapshot;
  await prisma.$transaction(
    async (tx) => {
      const done = await tx.inventoryLedgerEntry.count({
        where: { referenceType: 'STOCK_CLEAR_UNDO', referenceId: s.reference },
      });
      if (done) throw new Error('This clear has already been undone.');
      for (const b of s.balances) {
        await ledger.postTxn(tx, {
          txnType: 'STOCK_ADJUSTMENT',
          productId: b.productId,
          stockCategory: b.stockCategory,
          destLocationId: b.locationId,
          quantityInKg: b.kg,
          referenceType: 'STOCK_CLEAR_UNDO',
          referenceId: s.reference,
          remarks: 'Old stock clear undone',
        });
      }
      for (const l of s.processedLots)
        await tx.processedOutputLot.update({
          where: { id: l.id },
          data: { availableKg: { increment: l.availableKg } },
        });
      for (const l of s.wastageLots)
        await tx.wastageLot.update({
          where: { id: l.id },
          data: { availableKg: l.availableKg, status: l.status },
        });
      for (const l of s.rejectedLots)
        await tx.sampleRejectedLot.update({
          where: { id: l.id },
          data: { availableKg: l.availableKg },
        });
      for (const i of s.inwards)
        await tx.rawMaterialInward.update({
          where: { id: i.id },
          data: { status: i.status },
        });
      for (const r of s.runs)
        await tx.productionRun.update({
          where: { id: r.id },
          data: {
            status: r.status,
            deletedAt: null,
            deletedById: null,
            deleteReason: null,
            cancelledAt: null,
            cancelledById: null,
            cancelReason: null,
          },
        });
      for (const t of s.transfers)
        await tx.plantTransfer.update({
          where: { id: t.id },
          data: { status: t.status },
        });
    },
    { maxWait: 15000, timeout: 180000 },
  );
  console.log(`Undone: ${s.reference}`);
}

async function main() {
  const apply = process.argv.includes('--apply');
  const undoFile = arg('undo');
  if ((apply || undoFile) && process.env.CONFIRM_CLEAR !== 'YES') {
    throw new Error('Refusing: set CONFIRM_CLEAR=YES');
  }
  if (undoFile) return undo(undoFile);

  const codes = (arg('locations') || '').split(',').filter(Boolean);
  if (!codes.length) throw new Error('--locations=CODE,CODE is required');
  const locations = await prisma.inventoryLocation.findMany({
    where: { code: { in: codes } },
  });
  if (locations.length !== codes.length) {
    throw new Error(`Unknown location in: ${codes.join(', ')}`);
  }
  const ids = locations.map((l) => l.id);
  const reference = `CLEAR-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;

  const { balances, snapshot } = await collect(prisma, ids, reference);
  const total = r3(balances.reduce((s, b) => s + b.quantityKg, 0));
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} ${reference}: ${codes.join(', ')}`);
  for (const b of balances) {
    console.log(
      `  ${b.location.code.padEnd(12)} ${b.stockCategory.padEnd(22)} ${b.product.code.padEnd(12)} ${r3(b.quantityKg)}`,
    );
  }
  console.log(
    `Total ${total} kg. Lots: ${snapshot.processedLots.length} processed, ${snapshot.wastageLots.length} wastage, ${snapshot.rejectedLots.length} rejected. ` +
      `Inwards ${snapshot.inwards.length}, unfinished runs ${snapshot.runs.length}, open transfers ${snapshot.transfers.length}.`,
  );
  const latest = await prisma.inventoryLedgerEntry.findFirst({
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  console.log(`Latest stock movement: ${latest?.createdAt.toISOString() ?? 'none'}`);
  if (!apply) {
    console.log('Dry run only. Nothing changed.');
    return;
  }

  const expected = Number(arg('expect'));
  if (!(Math.abs(expected - total) <= 0.01)) {
    throw new Error(
      `Refusing: --expect=${arg('expect')} but stock is now ${total} kg. Run the dry run again.`,
    );
  }
  const by = await prisma.user.findUnique({
    where: { email: arg('by') || '' },
    select: { id: true, role: true },
  });
  if (by?.role !== 'SUPER_ADMIN')
    throw new Error('--by=<a SUPER_ADMIN email> is required');

  await prisma.$transaction(
    async (tx) => {
      const openJobWork = await tx.jobWork.count({
        where: {
          sourceLocationId: { in: ids },
          status: { notIn: ['CLOSED', 'CANCELLED'] },
        },
      });
      if (openJobWork)
        throw new Error(`Refusing: ${openJobWork} job work(s) are still open.`);

      const now = await collect(tx, ids, reference);
      const nowTotal = r3(
        now.balances.reduce((s, b) => s + b.quantityKg, 0),
      );
      if (Math.abs(nowTotal - total) > 0.01)
        throw new Error('Refusing: stock changed while clearing. Run again.');
      console.log(`SNAPSHOT ${JSON.stringify(now.snapshot)}`);

      for (const b of now.balances) {
        await ledger.postTxn(tx, {
          txnType: 'STOCK_ADJUSTMENT',
          productId: b.productId,
          stockCategory: b.stockCategory,
          sourceLocationId: b.locationId,
          quantityOutKg: b.quantityKg,
          referenceType: 'STOCK_CLEAR',
          referenceId: reference,
          remarks: 'Old stock cleared on owner instruction',
          createdById: by.id,
        });
      }
      const s = now.snapshot;
      await tx.processedOutputLot.updateMany({
        where: { id: { in: s.processedLots.map((l) => l.id) } },
        data: { availableKg: 0 },
      });
      await tx.wastageLot.updateMany({
        where: { id: { in: s.wastageLots.map((l) => l.id) } },
        data: { availableKg: 0, status: 'CLOSED' },
      });
      await tx.sampleRejectedLot.updateMany({
        where: { id: { in: s.rejectedLots.map((l) => l.id) } },
        data: { availableKg: 0 },
      });
      await tx.rawMaterialInward.updateMany({
        where: { id: { in: s.inwards.map((i) => i.id) } },
        data: { status: 'CLEARED' },
      });
      const reason = `Old stock cleared (${reference})`;
      await tx.productionRun.updateMany({
        where: { id: { in: s.runs.map((r) => r.id) } },
        data: {
          status: 'CANCELLED',
          deletedAt: new Date(),
          deletedById: by.id,
          deleteReason: reason,
          cancelledAt: new Date(),
          cancelledById: by.id,
          cancelReason: reason,
        },
      });
      await tx.plantTransfer.updateMany({
        where: { id: { in: s.transfers.map((t) => t.id) } },
        data: { status: 'CANCELLED' },
      });
      await tx.productionAuditLog.create({
        data: {
          module: 'INVENTORY',
          recordType: 'StockClear',
          recordNumber: reference,
          action: 'STOCK_CLEARED',
          changedById: by.id,
          newValue: JSON.stringify({ locations: codes, totalKg: total }),
          reason,
        },
      });
    },
    { maxWait: 15000, timeout: 180000 },
  );
  console.log(`Cleared ${total} kg (${reference}).`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
