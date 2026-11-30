/**
 * Change request 29.11.26 §11 data correction. On 22 Nov, Cleaning/Sortex-only Natural Sesame
 * lots were moved back to Raw / Awaiting stock (the rule at that time). The rule is now:
 * cleaned / sortexed Natural Sesame ARE processed products. This moves those lots to
 *   Natural Sesame Seeds – Cleaned  (CLEANING runs)   or   Natural Sesame Seeds – Sortexed (SORTEX runs)
 * as processed stock, keeping the original lot/run references (new lot `<lot>-R`), ledger and audit rows.
 *   Dry run (default):  node dist/scripts/remap-natural-sesame.js      Apply: add --apply
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const apply = process.argv.includes('--apply');
const r3 = (n: number) => Math.round(n * 1000) / 1000;

async function nextTxn(tx: any) {
  const prefix = `LED-${new Date().getFullYear()}-`;
  const latest = await tx.inventoryLedgerEntry.findFirst({ where: { txnNumber: { startsWith: prefix } }, orderBy: { txnNumber: 'desc' } });
  const n = latest ? (parseInt(latest.txnNumber.split('-').pop() || '0', 10) || 0) + 1 : 1;
  return `${prefix}${String(n).padStart(5, '0')}`;
}
async function adjust(tx: any, productId: string, locationId: string, stockCategory: string, delta: number) {
  const key = { productId_locationId_stockCategory: { productId, locationId, stockCategory } };
  const row = await tx.inventoryBalance.findUnique({ where: key });
  const next = r3((row?.quantityKg ?? 0) + delta);
  if (next < -0.0001) throw new Error(`${stockCategory} would go negative`);
  await tx.inventoryBalance.upsert({ where: key, create: { productId, locationId, stockCategory, quantityKg: Math.max(0, next) }, update: { quantityKg: Math.max(0, next) } });
  return Math.max(0, next);
}

async function main() {
  const targets = new Map((await prisma.product.findMany({ where: { code: { in: ['NSS-CLEANED', 'NSS-SORTEXED'] } } })).map((p) => [p.code, p]));
  if (targets.size < 2) throw new Error('NSS-CLEANED / NSS-SORTEXED products missing — run migrations first');
  const lots = await prisma.processedOutputLot.findMany({ where: { status: 'RECLASSIFIED_AWAITING' }, orderBy: { completionDate: 'asc' } });
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — lots to remap: ${lots.length}`);
  let moved = 0, kg = 0;
  for (const lot of lots) {
    const qty = lot.quantityKg;
    const target = targets.get(lot.processType === 'SORTEX' ? 'NSS-SORTEXED' : 'NSS-CLEANED')!;
    const label = `${lot.lotNumber} (${lot.processType}) ${qty} KG → ${target.name}`;
    if (!apply) { console.log(`  WOULD MOVE ${label}`); moved++; kg += qty; continue; }
    try {
      await prisma.$transaction(async (tx) => {
        await adjust(tx, lot.productId, lot.plantId, 'RAW_MATERIAL', -qty);
        const bal = await adjust(tx, target.id, lot.plantId, 'PROCESSED_AVAILABLE', qty);
        await tx.inventoryLedgerEntry.create({
          data: { txnNumber: await nextTxn(tx), txnType: 'RECLASSIFICATION', productId: target.id, stockCategory: 'PROCESSED_AVAILABLE',
            sourceLocationId: lot.plantId, destLocationId: lot.plantId, quantityInKg: qty, quantityOutKg: qty, balanceKg: bal,
            referenceType: 'PROCESSED_LOT', referenceId: lot.id, remarks: `29.11.26 §11: ${lot.lotNumber} Natural Sesame ${lot.processType} output is a processed product (${target.name})` },
        });
        await tx.processedOutputLot.create({
          data: { lotNumber: `${lot.lotNumber}-R`, productionRunId: lot.productionRunId, productId: target.id, plantId: lot.plantId, processType: lot.processType,
            quantityKg: qty, availableKg: qty, completionDate: lot.completionDate, status: 'AVAILABLE', productionSource: lot.productionSource,
            jobWorkId: lot.jobWorkId, parentWastageLotId: lot.parentWastageLotId, sampleRejectedLotId: lot.sampleRejectedLotId, reprocessingCycle: lot.reprocessingCycle },
        });
        await tx.processedOutputLot.update({ where: { id: lot.id }, data: { status: 'RECLASSIFIED_DONE' } });
        if (lot.productionRunId) await tx.productionRun.update({ where: { id: lot.productionRunId }, data: { outputStockCategory: 'PROCESSED_AVAILABLE' } });
        await tx.productionAuditLog.create({
          data: { module: 'INVENTORY', recordType: 'ProcessedOutputLot', recordNumber: lot.lotNumber, action: 'REMAPPED_TO_PROCESSED_NSS', oldValue: `RAW_MATERIAL ${qty} KG`,
            newValue: `${target.code} PROCESSED_AVAILABLE ${qty} KG`, reason: 'Change request 29.11.26 §11' },
        });
      });
      console.log(`  MOVED  ${label}`); moved++; kg += qty;
    } catch (e) { console.log(`  ERROR  ${label}: ${(e as Error).message}`); }
  }
  console.log(`${apply ? 'Moved' : 'Would move'}: ${moved} lot(s), ${r3(kg)} KG`);
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
