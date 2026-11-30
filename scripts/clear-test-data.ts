/**
 * Clear testing / demonstration operational data (change request 29.11.26 §14).
 *
 * KEEPS: users, roles/permissions, products, product variants, plants/locations, packaging, ports, countries,
 *        offices, buyers, suppliers, salespersons, job workers, wastage/inward types, app settings, account audit log.
 * CLEARS: contracts + containers, inward, inventory balances & ledger, production runs/lots/wastage, fulfilment,
 *        sampling & rejected stock, transfers, job work, dispatch, notifications, operational audit logs.
 * Then removes testing-only masters ("Test …") that nothing references.
 *
 * SAFETY: dry run by default. --apply requires CONFIRM_CLEAR=YES and refuses to run if ANY operational record was
 * created or changed on/after --cutoff (default 2026-11-29, the date of the change request) — i.e. possible real data.
 * Run through deploy/scripts/clear-test-data.sh, which first takes and restore-verifies a backup.
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const apply = process.argv.includes('--apply');
const cutoffArg = process.argv.find((a) => a.startsWith('--cutoff='))?.split('=')[1] || '2026-11-29T00:00:00Z';
const cutoff = new Date(cutoffArg);

const OPERATIONAL = [
  'Contract', 'ContractContainer', 'ContractContainerProduct', 'ContractSalesAttribution', 'ContainerStatusHistory',
  'ContractAmendment', 'ContractStatusHistory', 'ContractDocument', 'ContainerCommercialAmendment', 'ContractAuditLog',
  'ShipmentLot', 'Notification', 'RawMaterialInward', 'InventoryBalance', 'InventoryLedgerEntry', 'ProductionRun',
  'ProductionInput', 'CleaningWastageEntry', 'HullingWastageEntry', 'ProductionWastageDisposition', 'ProcessedOutputLot',
  'WastageLot', 'ContainerAllocation', 'SampleRecord', 'SampleRejectedLot', 'PlantTransfer', 'JobWork', 'JobWorkOutward',
  'JobWorkInward', 'JobWorkInwardLine', 'JobWorkWastageDisposition', 'ProductionAuditLog',
];

async function main() {
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — cutoff ${cutoff.toISOString()}`);
  const counts: Record<string, number> = {};
  let newer = 0;
  for (const t of OPERATIONAL) {
    const [{ n }] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`select count(*)::bigint n from "${t}"`);
    counts[t] = Number(n);
    const cols = await prisma.$queryRawUnsafe<{ column_name: string }[]>(`select column_name from information_schema.columns where table_name='${t}' and column_name in ('createdAt','updatedAt')`);
    for (const { column_name } of cols) {
      const [{ n: m }] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`select count(*)::bigint n from "${t}" where "${column_name}" >= $1`, cutoff);
      if (Number(m) > 0) { newer += Number(m); console.log(`  NEWER than cutoff: ${t}.${column_name} = ${m}`); }
    }
  }
  for (const [t, n] of Object.entries(counts)) if (n) console.log(`  ${t.padEnd(30)} ${n}`);
  const accountAudit = await prisma.auditLog.count({ where: { module: 'ACCOUNTS' } });
  console.log(`Total operational rows: ${Object.values(counts).reduce((a, b) => a + b, 0)}; account audit rows kept: ${accountAudit}`);

  if (!apply) { console.log('Dry run only. Nothing changed.'); return; }
  if (process.env.CONFIRM_CLEAR !== 'YES') throw new Error('Refusing: set CONFIRM_CLEAR=YES');
  if (newer > 0) throw new Error(`Refusing: ${newer} operational row(s) are newer than the cutoff — they may be real client data. Review before clearing.`);

  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`TRUNCATE TABLE ${OPERATIONAL.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY`);
    await tx.auditLog.deleteMany({ where: { module: { not: 'ACCOUNTS' } } });
    // testing-only masters that nothing references any more
    const testProducts = await tx.product.findMany({ where: { name: { startsWith: 'Test ' } }, select: { id: true } });
    if (testProducts.length) {
      const ids = testProducts.map((p) => p.id);
      await tx.productVariant.deleteMany({ where: { productId: { in: ids } } });
      await tx.product.deleteMany({ where: { id: { in: ids } } });
    }
    await tx.buyer.deleteMany({ where: { name: { startsWith: 'Test ' } } });
    await tx.salesperson.deleteMany({ where: { name: { startsWith: 'Test ' } } });
    await tx.packagingSize.deleteMany({ where: { packagingType: { name: { startsWith: 'Test ' } } } });
    await tx.packagingType.deleteMany({ where: { name: { startsWith: 'Test ' } } });
  }, { timeout: 120000 });
  console.log('Cleared. Users, products, plants, packaging and other masters were kept.');
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); }).finally(() => prisma.$disconnect());
