import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  isHullingProcess,
  WastageStage,
} from '../../common/constants/production.constants';

type ProductRef = { id: string; code: string; name: string };

const isNaturalSesame = (p: ProductRef) =>
  /^NSS2?(-(CLEANED|SORTEXED))?$/.test(p.code) ||
  /^natural\s+sesame/i.test(p.name);

/**
 * Which product stored wastage belongs to.
 *
 * Natural Sesame (NSS) is already hulled by the time Stage 2 of a hulling process
 * is weighed, so that stage's rejections are Hulled Sesame (HSS). Stage 1
 * (cleaning) wastage, and every other process, stays the input product.
 */
export async function stageWastageProductId(
  db: Prisma.TransactionClient,
  processType: string,
  input: ProductRef,
  stage: string,
): Promise<string> {
  if (
    stage !== WastageStage.HULLING ||
    !isHullingProcess(processType) ||
    !isNaturalSesame(input)
  ) {
    return input.id;
  }
  const hss = await db.product.findFirst({
    where: {
      OR: [
        { code: 'HSS' },
        { name: { equals: 'Hulled Sesame Seeds', mode: 'insensitive' } },
      ],
      isActive: true,
    },
  });
  if (!hss) {
    throw new BadRequestException(
      'Active product "Hulled Sesame Seeds" (code HSS) is required to store hulling wastage',
    );
  }
  return hss.id;
}
