/**
 * 22.12.26 — READ-ONLY location reconciliation (no writes, safe on any database).
 *
 * Reports, per product × location:
 *   1. negative balances (should never exist)
 *   2. PROCESSED_AVAILABLE balance ≠ sum of AVAILABLE processed lots
 *   3. SAMPLE_REJECTED balance ≠ sum of rejected lots
 *   4. STOCK_IN_TRANSIT balance ≠ quantity of IN_TRANSIT / DISPATCHED transfers to that location
 *   5. local sales without a matching LOCAL_SALE ledger row
 *
 *   node dist/scripts/reconcile-locations.js          (exit code 1 when a mismatch is found)
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const EPS = 0.01;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

type Key = string;
const key = (productId: string, locationId: string): Key => `${productId}|${locationId}`;

async function main() {
  const [balances, products, locations] = await Promise.all([
    prisma.inventoryBalance.findMany(),
    prisma.product.findMany({ select: { id: true, code: true } }),
    prisma.inventoryLocation.findMany({ select: { id: true, code: true } }),
  ]);
  const pCode = new Map(products.map((p) => [p.id, p.code]));
  const lCode = new Map(locations.map((l) => [l.id, l.code]));
  const label = (k: Key) => {
    const [p, l] = k.split('|');
    return `${pCode.get(p) ?? p} @ ${lCode.get(l) ?? l}`;
  };
  const balanceOf = (cat: string) => {
    const m = new Map<Key, number>();
    for (const b of balances) if (b.stockCategory === cat) m.set(key(b.productId, b.locationId), b.quantityKg);
    return m;
  };
  const issues: string[] = [];

  for (const b of balances) {
    if (b.quantityKg < -EPS) issues.push(`NEGATIVE ${b.stockCategory} ${label(key(b.productId, b.locationId))}: ${r3(b.quantityKg)}`);
  }

  const compare = (name: string, bal: Map<Key, number>, actual: Map<Key, number>) => {
    for (const k of new Set([...bal.keys(), ...actual.keys()])) {
      const a = bal.get(k) ?? 0;
      const b = actual.get(k) ?? 0;
      if (Math.abs(a - b) > EPS) issues.push(`${name} ${label(k)}: balance ${r3(a)} vs actual ${r3(b)} (diff ${r3(a - b)})`);
    }
  };

  const processed = await prisma.processedOutputLot.groupBy({
    by: ['productId', 'plantId'],
    where: { status: 'AVAILABLE' },
    _sum: { availableKg: true },
  });
  compare(
    'PROCESSED_AVAILABLE≠lots',
    balanceOf('PROCESSED_AVAILABLE'),
    new Map(processed.map((g) => [key(g.productId, g.plantId), g._sum.availableKg ?? 0])),
  );

  const rejected = await prisma.sampleRejectedLot.groupBy({ by: ['productId', 'plantId'], _sum: { availableKg: true } });
  compare(
    'SAMPLE_REJECTED≠lots',
    balanceOf('SAMPLE_REJECTED'),
    new Map(rejected.map((g) => [key(g.productId, g.plantId), g._sum.availableKg ?? 0])),
  );

  const transit = await prisma.plantTransfer.groupBy({
    by: ['productId', 'destLocationId'],
    where: { status: { in: ['IN_TRANSIT', 'DISPATCHED'] } },
    _sum: { quantityKg: true },
  });
  compare(
    'STOCK_IN_TRANSIT≠transfers',
    balanceOf('STOCK_IN_TRANSIT'),
    new Map(transit.map((g) => [key(g.productId, g.destLocationId), g._sum.quantityKg ?? 0])),
  );

  const sales = await prisma.localSale.findMany({ select: { id: true, saleNumber: true, quantityKg: true } });
  if (sales.length) {
    const rows = await prisma.inventoryLedgerEntry.findMany({
      where: { txnType: 'LOCAL_SALE', referenceId: { in: sales.map((s) => s.id) } },
      select: { referenceId: true, quantityOutKg: true },
    });
    const byRef = new Map(rows.map((r) => [r.referenceId, r.quantityOutKg]));
    for (const s of sales) {
      const out = byRef.get(s.id);
      if (out === undefined || Math.abs(out - s.quantityKg) > EPS) {
        issues.push(`LOCAL_SALE ${s.saleNumber}: sale ${s.quantityKg} kg, ledger ${out ?? 'missing'}`);
      }
    }
  }

  console.log(`Checked ${balances.length} balances, ${processed.length} processed groups, ${rejected.length} rejected groups, ${transit.length} transit groups, ${sales.length} local sales.`);
  if (!issues.length) {
    console.log('OK — no mismatches.');
    return;
  }
  console.log(`${issues.length} mismatch(es):`);
  for (const i of issues) console.log(' - ' + i);
  process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 2;
  })
  .finally(() => prisma.$disconnect());
