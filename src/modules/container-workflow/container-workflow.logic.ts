/**
 * Pure container-workflow rules (change requests 22.11.26 + 29.11.26). No database access,
 * so every rule is unit-testable. ContainerWorkflowService feeds records in and persists the result.
 *
 * Status master (PDF 29.11.26 §8.4):
 *  Pending Fulfilment → Partially Fulfilled →
 *    [sampling required]  Ready to Ship – Sampling Pending → Sent for Sampling →
 *                         Passed (→ Awaiting Container | Container Loading)  /  Sampling Failed – Action Pending
 *    [not required]       Ready to Ship – Awaiting Container
 *  → Container Loading → Dispatched → Reached Port → Shipped
 * Allocation == packing (no packing status). Container details are mandatory only at dispatch.
 */
import { ContainerStatus, UserRole } from '../../common/constants/enums';
import { SamplingStatus, type SamplingDecision } from '../../common/constants/production.constants';

export const FulfilmentStatus = {
  NOT_FULFILLED: 'NOT_FULFILLED',
  PARTIALLY_FULFILLED: 'PARTIALLY_FULFILLED',
  FULFILLED: 'FULFILLED',
} as const;
export type FulfilmentStatus = (typeof FulfilmentStatus)[keyof typeof FulfilmentStatus];

/** Three sampling stages (PDF §6): Pending → Sent → Passed | Failed */
export const ContainerSamplingStatus = {
  NOT_REQUIRED: 'NOT_REQUIRED',
  NOT_STARTED: 'NOT_STARTED',
  PENDING: 'PENDING',
  SENT: 'SENT',
  PASSED: 'PASSED',
  FAILED: 'FAILED',
} as const;
export type ContainerSamplingStatus = (typeof ContainerSamplingStatus)[keyof typeof ContainerSamplingStatus];

export const DispatchState = { NOT_READY: 'NOT_READY', READY: 'READY', DISPATCHED: 'DISPATCHED' } as const;
export type DispatchState = (typeof DispatchState)[keyof typeof DispatchState];

export const WorkflowAction = {
  UPDATE_DETAILS: 'UPDATE_DETAILS',
  CORRECT_DETAILS_AFTER_DISPATCH: 'CORRECT_DETAILS_AFTER_DISPATCH',
  MARK_SAMPLE_SENT: 'MARK_SAMPLE_SENT',
  RECORD_RESULT: 'RECORD_RESULT',
  MOVE_TO_REJECTED: 'MOVE_TO_REJECTED',
  CONFIRM_DISPATCH: 'CONFIRM_DISPATCH',
  MARK_REACHED_PORT: 'MARK_REACHED_PORT',
  MARK_SHIPPED: 'MARK_SHIPPED',
  PUT_ON_HOLD: 'PUT_ON_HOLD',
  RELEASE_HOLD: 'RELEASE_HOLD',
} as const;
export type WorkflowAction = (typeof WorkflowAction)[keyof typeof WorkflowAction];

export const POST_DISPATCH_STAGES: string[] = [
  ContainerStatus.DISPATCHED_FROM_FACTORY,
  ContainerStatus.REACHED_PORT,
  ContainerStatus.SHIPPED,
  ContainerStatus.COMPLETED,
];
export const PRE_FULFILMENT_STAGES: string[] = [
  ContainerStatus.DRAFT,
  ContainerStatus.UNDER_PREPARATION,
  ContainerStatus.PRODUCTION_ASSIGNED,
  ContainerStatus.UNDER_PROCESSING,
  ContainerStatus.PROCESSING_COMPLETED,
  ContainerStatus.PLANNED,
  ContainerStatus.AWAITING_FULFILMENT,
];
/** Stages shown in the Ready to Ship module (fully fulfilled, not yet dispatched) */
export const READY_TO_SHIP_STAGES: string[] = [
  ContainerStatus.READY_FOR_SAMPLING,
  ContainerStatus.SAMPLE_SENT,
  ContainerStatus.SAMPLING_FAILED,
  ContainerStatus.AWAITING_CONTAINER,
  ContainerStatus.CONTAINER_LOADING,
];

/** Legacy sample statuses from earlier releases are mapped onto the 3-stage model. */
const SAMPLE_BUCKET: Record<string, ContainerSamplingStatus | 'CLOSED'> = {
  [SamplingStatus.NOT_READY]: ContainerSamplingStatus.PENDING,
  [SamplingStatus.READY_FOR_SAMPLING]: ContainerSamplingStatus.PENDING,
  [SamplingStatus.SAMPLE_COLLECTED]: ContainerSamplingStatus.SENT,
  [SamplingStatus.TESTING_IN_PROGRESS]: ContainerSamplingStatus.SENT,
  [SamplingStatus.RESULT_RECEIVED]: ContainerSamplingStatus.PASSED,
  [SamplingStatus.PASSED]: ContainerSamplingStatus.PASSED,
  [SamplingStatus.RESULT_FAILED]: ContainerSamplingStatus.FAILED,
  [SamplingStatus.REPROCESSING_REQUIRED]: ContainerSamplingStatus.FAILED,
  [SamplingStatus.RESAMPLING_REQUIRED]: ContainerSamplingStatus.FAILED,
  /** FAILED = rejection already handled (history only) */
  [SamplingStatus.FAILED]: 'CLOSED',
};
const SAMPLE_RANK: Record<string, number> = { PENDING: 1, SENT: 2, PASSED: 3 };

export const MANDATORY_DETAIL_FIELDS = [
  ['containerNo', 'Container Number'],
  ['factorySealNo', 'Factory Seal Number'],
  ['shippingLineName', 'Shipping Line Name'],
  ['shippingLineSealNo', 'Shipping Line Seal Number'],
] as const;

export type FulfilmentLine = {
  id: string | null;
  productId: string;
  productName?: string;
  requiredKg: number;
  fulfilledKg: number;
};

export type WorkflowInput = {
  storedStatus: string | null;
  lines: FulfilmentLine[];
  details: {
    containerNo?: string | null;
    factorySealNo?: string | null;
    shippingLineName?: string | null;
    shippingLineSealNo?: string | null;
  };
  loadingDate?: Date | null;
  sampling: SamplingDecision;
  samples: { status: string }[];
  dispatchedAt: Date | null;
};

export type WorkflowState = {
  fulfilment: { status: FulfilmentStatus; requiredKg: number; fulfilledKg: number; remainingKg: number };
  details: { status: 'PENDING' | 'COMPLETED'; missing: string[]; anyEntered: boolean };
  samplingRequired: boolean;
  samplingStatus: ContainerSamplingStatus;
  samplingClear: boolean;
  dispatchStatus: DispatchState;
  stage: string;
};

const round3 = (n: number) => Math.round(n * 1000) / 1000;
const EPS = 0.001;

export function deriveFulfilment(lines: FulfilmentLine[]): WorkflowState['fulfilment'] {
  const requiredKg = round3(lines.reduce((s, l) => s + (l.requiredKg || 0), 0));
  const fulfilledKg = round3(lines.reduce((s, l) => s + (l.fulfilledKg || 0), 0));
  const remainingKg = round3(lines.reduce((s, l) => s + Math.max(0, (l.requiredKg || 0) - (l.fulfilledKg || 0)), 0));
  const allFulfilled = lines.length > 0 && requiredKg > EPS && lines.every((l) => l.fulfilledKg >= l.requiredKg - EPS);
  const status = allFulfilled
    ? FulfilmentStatus.FULFILLED
    : fulfilledKg > EPS
      ? FulfilmentStatus.PARTIALLY_FULFILLED
      : FulfilmentStatus.NOT_FULFILLED;
  return { status, requiredKg, fulfilledKg, remainingKg };
}

export function deriveSamplingStatus(required: boolean, samples: { status: string }[]): ContainerSamplingStatus {
  if (!required) return ContainerSamplingStatus.NOT_REQUIRED;
  const open = samples
    .map((s) => SAMPLE_BUCKET[s.status] ?? ContainerSamplingStatus.PENDING)
    .filter((b): b is ContainerSamplingStatus => b !== 'CLOSED');
  if (!open.length) return ContainerSamplingStatus.NOT_STARTED;
  if (open.includes(ContainerSamplingStatus.FAILED)) return ContainerSamplingStatus.FAILED;
  // A container is only as far along as its least advanced product sample.
  const minRank = Math.min(...open.map((b) => SAMPLE_RANK[b] ?? 1));
  return ({ 1: ContainerSamplingStatus.PENDING, 2: ContainerSamplingStatus.SENT, 3: ContainerSamplingStatus.PASSED } as Record<number, ContainerSamplingStatus>)[minRank];
}

export function deriveState(input: WorkflowInput): WorkflowState {
  const fulfilment = deriveFulfilment(input.lines);
  const missing = MANDATORY_DETAIL_FIELDS.filter(([key]) => !String(input.details[key] ?? '').trim()).map(([, l]) => l);
  const anyEntered = missing.length < MANDATORY_DETAIL_FIELDS.length;
  const samplingRequired = input.sampling.required;
  const samplingStatus = deriveSamplingStatus(samplingRequired, input.samples);
  const samplingClear = !samplingRequired || samplingStatus === ContainerSamplingStatus.PASSED;
  const stored = input.storedStatus || ContainerStatus.DRAFT;
  const fulfilled = fulfilment.status === FulfilmentStatus.FULFILLED;

  let stage: string;
  if (stored === ContainerStatus.CANCELLED) stage = ContainerStatus.CANCELLED;
  else if (input.dispatchedAt || POST_DISPATCH_STAGES.includes(stored)) {
    stage = POST_DISPATCH_STAGES.includes(stored) ? stored : ContainerStatus.DISPATCHED_FROM_FACTORY;
  } else if (stored === ContainerStatus.ON_HOLD) stage = ContainerStatus.ON_HOLD;
  else if (!fulfilled) {
    stage =
      fulfilment.status === FulfilmentStatus.PARTIALLY_FULFILLED
        ? ContainerStatus.PARTIALLY_FULFILLED
        : PRE_FULFILMENT_STAGES.includes(stored)
          ? stored
          : ContainerStatus.AWAITING_FULFILMENT;
  } else if (samplingRequired && samplingStatus === ContainerSamplingStatus.FAILED) stage = ContainerStatus.SAMPLING_FAILED;
  else if (samplingRequired && (samplingStatus === ContainerSamplingStatus.NOT_STARTED || samplingStatus === ContainerSamplingStatus.PENDING)) {
    stage = ContainerStatus.READY_FOR_SAMPLING;
  } else if (samplingRequired && samplingStatus === ContainerSamplingStatus.SENT) stage = ContainerStatus.SAMPLE_SENT;
  else stage = input.loadingDate || anyEntered ? ContainerStatus.CONTAINER_LOADING : ContainerStatus.AWAITING_CONTAINER;

  const dispatched = POST_DISPATCH_STAGES.includes(stage);
  return {
    fulfilment,
    details: { status: missing.length === 0 ? 'COMPLETED' : 'PENDING', missing, anyEntered },
    samplingRequired,
    samplingStatus,
    samplingClear,
    dispatchStatus: dispatched ? DispatchState.DISPATCHED : DispatchState.NOT_READY,
    stage,
  };
}

const PRODUCTION_OPS: string[] = [UserRole.SUPER_ADMIN, UserRole.OFFICE_ADMIN, UserRole.PRODUCTION_TEAM];
const CONTAINER_OPS: string[] = [...PRODUCTION_OPS, UserRole.INVENTORY_TEAM];
const SHIPPING_OPS: string[] = [...PRODUCTION_OPS, UserRole.CONTRACT_TEAM, UserRole.SUPER_SALES];
const ADMINS: string[] = [UserRole.SUPER_ADMIN, UserRole.OFFICE_ADMIN];

/** Only the next actions valid for the current stage AND the user's role (PDF §5.7). */
export function allowedActions(state: WorkflowState, role: string): WorkflowAction[] {
  const a: WorkflowAction[] = [];
  const { stage } = state;
  const dispatched = state.dispatchStatus === DispatchState.DISPATCHED;
  const fulfilled = state.fulfilment.status === FulfilmentStatus.FULFILLED;

  if (stage === ContainerStatus.CANCELLED) return a;
  if (stage === ContainerStatus.ON_HOLD) {
    if (ADMINS.includes(role)) a.push(WorkflowAction.RELEASE_HOLD);
    return a;
  }
  if (dispatched) {
    if (role === UserRole.SUPER_ADMIN) a.push(WorkflowAction.CORRECT_DETAILS_AFTER_DISPATCH);
    if (SHIPPING_OPS.includes(role)) {
      if (stage === ContainerStatus.DISPATCHED_FROM_FACTORY) a.push(WorkflowAction.MARK_REACHED_PORT);
      if (stage === ContainerStatus.DISPATCHED_FROM_FACTORY || stage === ContainerStatus.REACHED_PORT) a.push(WorkflowAction.MARK_SHIPPED);
    }
    return a;
  }

  if (fulfilled && PRODUCTION_OPS.includes(role)) {
    if (stage === ContainerStatus.READY_FOR_SAMPLING) a.push(WorkflowAction.MARK_SAMPLE_SENT);
    if (stage === ContainerStatus.SAMPLE_SENT) a.push(WorkflowAction.RECORD_RESULT);
    if (stage === ContainerStatus.SAMPLING_FAILED) a.push(WorkflowAction.MOVE_TO_REJECTED);
  }
  // Details only once material is packed AND sampling (if any) has passed (§7.1)
  if (fulfilled && state.samplingClear && CONTAINER_OPS.includes(role)) a.push(WorkflowAction.UPDATE_DETAILS);
  if (fulfilled && state.samplingClear && PRODUCTION_OPS.includes(role)) a.push(WorkflowAction.CONFIRM_DISPATCH);
  if (ADMINS.includes(role)) a.push(WorkflowAction.PUT_ON_HOLD);
  return a;
}

/** Label shown on the single "next action" button in Ready to Ship (PDF §5.7). */
export const NEXT_ACTION_LABEL: Record<string, string> = {
  [ContainerStatus.READY_FOR_SAMPLING]: 'Mark as Sent for Sampling',
  [ContainerStatus.SAMPLE_SENT]: 'Update Sampling Result',
  [ContainerStatus.SAMPLING_FAILED]: 'Move to Rejected Sampling Inventory',
  [ContainerStatus.AWAITING_CONTAINER]: 'Add Container Details',
  [ContainerStatus.CONTAINER_LOADING]: 'Update Container Details / Confirm Dispatch',
};

export function nextAction(stage: string, actions: WorkflowAction[]): { action: WorkflowAction | null; label: string | null } {
  const pick = (a: WorkflowAction) => (actions.includes(a) ? a : null);
  const action =
    stage === ContainerStatus.READY_FOR_SAMPLING
      ? pick(WorkflowAction.MARK_SAMPLE_SENT)
      : stage === ContainerStatus.SAMPLE_SENT
        ? pick(WorkflowAction.RECORD_RESULT)
        : stage === ContainerStatus.SAMPLING_FAILED
          ? pick(WorkflowAction.MOVE_TO_REJECTED)
          : stage === ContainerStatus.AWAITING_CONTAINER || stage === ContainerStatus.CONTAINER_LOADING
            ? pick(WorkflowAction.UPDATE_DETAILS)
            : null;
  return { action, label: action ? NEXT_ACTION_LABEL[stage] : null };
}

export const STAGE_LABELS: Record<string, string> = {
  [ContainerStatus.DRAFT]: 'Pending Fulfilment',
  [ContainerStatus.UNDER_PREPARATION]: 'Pending Fulfilment',
  [ContainerStatus.PRODUCTION_ASSIGNED]: 'Pending Fulfilment',
  [ContainerStatus.UNDER_PROCESSING]: 'Pending Fulfilment',
  [ContainerStatus.PROCESSING_COMPLETED]: 'Pending Fulfilment',
  [ContainerStatus.PLANNED]: 'Pending Fulfilment',
  [ContainerStatus.AWAITING_FULFILMENT]: 'Pending Fulfilment',
  [ContainerStatus.PARTIALLY_FULFILLED]: 'Partially Fulfilled',
  [ContainerStatus.READY_FOR_SAMPLING]: 'Ready to Ship – Sampling Pending',
  [ContainerStatus.SAMPLE_SENT]: 'Sent for Sampling',
  [ContainerStatus.SAMPLING_FAILED]: 'Sampling Failed – Action Pending',
  [ContainerStatus.AWAITING_CONTAINER]: 'Ready to Ship – Awaiting Container',
  [ContainerStatus.CONTAINER_LOADING]: 'Container Loading',
  [ContainerStatus.DISPATCHED_FROM_FACTORY]: 'Dispatched',
  [ContainerStatus.REACHED_PORT]: 'Reached Port',
  [ContainerStatus.SHIPPED]: 'Shipped',
  [ContainerStatus.COMPLETED]: 'Shipped',
  [ContainerStatus.ON_HOLD]: 'On Hold',
  [ContainerStatus.CANCELLED]: 'Cancelled',
  // legacy values (older releases) — resync maps these away; labels kept for history rows
  [ContainerStatus.FULFILLED]: 'Fulfilled',
  [ContainerStatus.CONTAINER_DETAILS_COMPLETED]: 'Container Details Completed',
  [ContainerStatus.SAMPLING_RESULT_RECEIVED]: 'Sampling Result Received',
  [ContainerStatus.AWAITING_SAMPLING_RESULT]: 'Sent for Sampling',
  [ContainerStatus.SAMPLING_PASSED]: 'Sampling Passed',
  [ContainerStatus.READY_FOR_DISPATCH]: 'Ready for Dispatch (legacy)',
};
