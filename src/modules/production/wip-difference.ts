import {
  isRoastingProcess,
  ProcessType,
  skipsCleaningStage,
  StockCategory,
} from '../../common/constants/production.constants';

export interface RunWeights {
  processType: string;
  totalInputKg: number;
  hullingInputKg?: number | null;
  roastingInputKg?: number | null;
  netOutputKg?: number | null;
}

export interface WipDifference {
  stockCategory: string;
  /** Positive = weight lost in the stage, negative = more weighed out than went in. */
  kg: number;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * What a run would leave behind in WIP once its wastage and output have moved out.
 *
 * Each stage receives a quantity and hands out recorded wastage plus a weighed
 * output. Any difference must be written off at finalisation, otherwise it stays
 * counted as in-process stock for ever. Roasting loss is posted separately.
 */
export function wipDifferences(
  run: RunWeights,
  cleaningWastageKg: number,
  stage2WastageKg: number,
): WipDifference[] {
  const cleaningOnly = run.processType === ProcessType.CLEANING;
  const net = run.netOutputKg || 0;
  const stage2Input = run.hullingInputKg || 0;
  const result: WipDifference[] = [];

  if (!skipsCleaningStage(run.processType)) {
    const out = cleaningOnly ? net : stage2Input;
    result.push({
      stockCategory: StockCategory.WIP_CLEANING,
      kg: round3(run.totalInputKg - cleaningWastageKg - out),
    });
  }
  if (!cleaningOnly) {
    const out = isRoastingProcess(run.processType)
      ? run.roastingInputKg || 0
      : net;
    result.push({
      stockCategory: StockCategory.WIP_HULLING,
      kg: round3(stage2Input - stage2WastageKg - out),
    });
  }
  return result.filter((d) => Math.abs(d.kg) > 0.001);
}
