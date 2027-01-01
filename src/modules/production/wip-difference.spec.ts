import { wipDifferences } from './wip-difference';

describe('wipDifferences', () => {
  it('returns the loss of both stages for a hulling run (live PR figures)', () => {
    expect(
      wipDifferences(
        {
          processType: 'HULLING_SORTEX',
          totalInputKg: 75868,
          hullingInputKg: 69735,
          netOutputKg: 52400,
        },
        6133,
        7019,
      ),
    ).toEqual([{ stockCategory: 'WIP_HULLING', kg: 10316 }]);
  });

  it('includes a Stage 1 difference', () => {
    expect(
      wipDifferences(
        {
          processType: 'SORTEX',
          totalInputKg: 1000,
          hullingInputKg: 950,
          netOutputKg: 900,
        },
        20,
        40,
      ),
    ).toEqual([
      { stockCategory: 'WIP_CLEANING', kg: 30 },
      { stockCategory: 'WIP_HULLING', kg: 10 },
    ]);
  });

  it('measures a cleaning-only run against its output', () => {
    expect(
      wipDifferences(
        { processType: 'CLEANING', totalInputKg: 1000, netOutputKg: 950 },
        30,
        0,
      ),
    ).toEqual([{ stockCategory: 'WIP_CLEANING', kg: 20 }]);
  });

  it('leaves the roasting loss to its own entry', () => {
    expect(
      wipDifferences(
        {
          processType: 'SORTEX_ROASTING',
          totalInputKg: 1000,
          hullingInputKg: 1000,
          roastingInputKg: 950,
          netOutputKg: 900,
        },
        0,
        30,
      ),
    ).toEqual([{ stockCategory: 'WIP_HULLING', kg: 20 }]);
  });

  it('finds nothing for a roasting-only run', () => {
    expect(
      wipDifferences(
        {
          processType: 'ROASTING',
          totalInputKg: 500,
          hullingInputKg: 500,
          roastingInputKg: 500,
          netOutputKg: 460,
        },
        0,
        0,
      ),
    ).toEqual([]);
  });

  it('reports a gain as a negative difference', () => {
    expect(
      wipDifferences(
        {
          processType: 'SORTEX',
          totalInputKg: 1000,
          hullingInputKg: 1000,
          netOutputKg: 990,
        },
        0,
        30,
      ),
    ).toEqual([{ stockCategory: 'WIP_HULLING', kg: -20 }]);
  });
});
