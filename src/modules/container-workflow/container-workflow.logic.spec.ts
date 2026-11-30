import { decideSampling } from '../../common/constants/production.constants';
import { ContainerStatus, UserRole } from '../../common/constants/enums';
import {
  allowedActions,
  ContainerSamplingStatus,
  deriveSamplingStatus,
  deriveState,
  FulfilmentStatus,
  nextAction,
  WorkflowAction,
  type WorkflowInput,
} from './container-workflow.logic';

const EU = decideSampling({ countryName: 'Germany', countryCode: 'DE', countryEuClassification: 'EU' });
const RU = decideSampling({ countryName: 'Russia', countryCode: 'RU', countryEuClassification: 'NON_EU' });
const UAE = decideSampling({ countryName: 'United Arab Emirates', countryCode: 'AE', countryEuClassification: 'NON_EU' });
const FULL = { id: 'l1', productId: 'hss', requiredKg: 27000, fulfilledKg: 27000 };
const DETAILS = { containerNo: 'ABCD1234567', factorySealNo: 'FS-1', shippingLineName: 'Line', shippingLineSealNo: 'SL-1' };
const PROD = UserRole.PRODUCTION_TEAM;

function input(over: Partial<WorkflowInput> = {}): WorkflowInput {
  return {
    storedStatus: 'DRAFT',
    lines: [{ ...FULL, fulfilledKg: 0 }],
    details: {},
    sampling: UAE,
    samples: [],
    dispatchedAt: null,
    ...over,
  };
}
const stateOf = (over: Partial<WorkflowInput>) => deriveState(input({ lines: [FULL], ...over }));

describe('Sampling rule — EU / Russia only (retained, PDF §6.5)', () => {
  it.each([['DE', 'EU', true], ['FR', 'EU', true], ['RU', 'NON_EU', true], ['AE', 'NON_EU', false], ['US', 'NON_EU', false]])(
    '%s (%s) → %s',
    (code, eu, expected) => expect(decideSampling({ countryName: code, countryCode: code, countryEuClassification: eu }).required).toBe(expected),
  );
  it('Russia is never EU', () => expect(RU.euClassification).toBe('NON_EU'));
});

describe('Fulfilment — allocation == packing (PDF §3.3, §4.3, §5.3)', () => {
  it('27 MT container: 20 MT → Partially Fulfilled, 7 MT remaining, NOT in Ready to Ship', () => {
    const s = deriveState(input({ lines: [{ ...FULL, fulfilledKg: 20000 }] }));
    expect(s.fulfilment).toEqual({ status: FulfilmentStatus.PARTIALLY_FULFILLED, requiredKg: 27000, fulfilledKg: 20000, remainingKg: 7000 });
    expect(s.stage).toBe(ContainerStatus.PARTIALLY_FULFILLED);
  });
  it('0 MT → Pending Fulfilment', () => expect(deriveState(input()).stage).toBe('DRAFT'));
  it('multi-product container needs every line fulfilled', () => {
    const s = deriveState(input({ lines: [{ id: 'a', productId: 'p1', requiredKg: 10000, fulfilledKg: 10000 }, { id: 'b', productId: 'p2', requiredKg: 5000, fulfilledKg: 4999 }] }));
    expect(s.fulfilment.status).toBe(FulfilmentStatus.PARTIALLY_FULFILLED);
  });
  it('fulfilment never prompts for details: no packing / "material packed" stage exists', () => {
    expect(Object.values(ContainerStatus)).not.toContain('MATERIAL_PACKED');
  });
});

describe('Non-EU, no sampling (PDF §5.5)', () => {
  it('fully fulfilled → Ready to Ship – Awaiting Container; next action Add Container Details', () => {
    const s = stateOf({});
    expect(s.stage).toBe(ContainerStatus.AWAITING_CONTAINER);
    expect(s.samplingStatus).toBe(ContainerSamplingStatus.NOT_REQUIRED);
    const a = allowedActions(s, PROD);
    expect(nextAction(s.stage, a)).toEqual({ action: WorkflowAction.UPDATE_DETAILS, label: 'Add Container Details' });
  });
  it('partial details are saved without dispatch; stage becomes Container Loading', () => {
    const s = stateOf({ details: { containerNo: 'X' } });
    expect(s.stage).toBe(ContainerStatus.CONTAINER_LOADING);
    expect(s.dispatchStatus).toBe('NOT_READY');
    expect(s.details.missing).toHaveLength(3);
  });
  it('dispatch can be confirmed from Awaiting Container or Loading (no extra stages)', () => {
    expect(allowedActions(stateOf({}), PROD)).toContain(WorkflowAction.CONFIRM_DISPATCH);
    expect(allowedActions(stateOf({ details: DETAILS }), PROD)).toContain(WorkflowAction.CONFIRM_DISPATCH);
  });
  it('dispatched → Reached Port → Shipped only', () => {
    const d = stateOf({ storedStatus: ContainerStatus.DISPATCHED_FROM_FACTORY, details: DETAILS, dispatchedAt: new Date() });
    expect(d.dispatchStatus).toBe('DISPATCHED');
    expect(allowedActions(d, PROD)).toEqual([WorkflowAction.MARK_REACHED_PORT, WorkflowAction.MARK_SHIPPED]);
  });
});

describe('EU / Russia sampling — three stages (PDF §6)', () => {
  const s = (samples: { status: string }[], over: Partial<WorkflowInput> = {}) => stateOf({ sampling: EU, samples, ...over });

  it('fully fulfilled → Ready to Ship – Sampling Pending, next: Mark as Sent for Sampling; no details/dispatch yet', () => {
    for (const st of [s([]), s([{ status: 'READY_FOR_SAMPLING' }])]) {
      expect(st.stage).toBe(ContainerStatus.READY_FOR_SAMPLING);
      const a = allowedActions(st, PROD);
      expect(nextAction(st.stage, a).label).toBe('Mark as Sent for Sampling');
      expect(a).not.toContain(WorkflowAction.CONFIRM_DISPATCH);
      expect(a).not.toContain(WorkflowAction.UPDATE_DETAILS);
    }
  });
  it('sent → Update Sampling Result', () => {
    const st = s([{ status: 'SAMPLE_COLLECTED' }]);
    expect(st.stage).toBe(ContainerStatus.SAMPLE_SENT);
    expect(nextAction(st.stage, allowedActions(st, PROD)).label).toBe('Update Sampling Result');
  });
  it('passed → Awaiting Container (Option A) or Container Loading (Option B), dispatch now possible', () => {
    const a = s([{ status: 'PASSED' }]);
    expect(a.stage).toBe(ContainerStatus.AWAITING_CONTAINER);
    expect(allowedActions(a, PROD)).toEqual(expect.arrayContaining([WorkflowAction.UPDATE_DETAILS, WorkflowAction.CONFIRM_DISPATCH]));
    expect(s([{ status: 'PASSED' }], { loadingDate: new Date() }).stage).toBe(ContainerStatus.CONTAINER_LOADING);
  });
  it('failed → Sampling Failed – Action Pending; only Move to Rejected is offered; dispatch blocked', () => {
    const st = s([{ status: 'RESULT_FAILED' }]);
    expect(st.stage).toBe(ContainerStatus.SAMPLING_FAILED);
    const a = allowedActions(st, PROD);
    expect(a).toContain(WorkflowAction.MOVE_TO_REJECTED);
    expect(a).not.toContain(WorkflowAction.CONFIRM_DISPATCH);
    expect(a).not.toContain(WorkflowAction.UPDATE_DETAILS);
  });
  it('after rejection handling the container is partially/not fulfilled again (history record closed)', () => {
    const st = deriveState(input({ sampling: EU, lines: [{ ...FULL, fulfilledKg: 0 }], samples: [{ status: 'FAILED' }] }));
    expect(st.fulfilment.status).toBe(FulfilmentStatus.NOT_FULFILLED);
    expect(st.stage).not.toBe(ContainerStatus.SAMPLING_FAILED);
  });
  it('replacement allocation starts a new cycle: closed FAILED + new pending → Sampling Pending again', () => {
    expect(s([{ status: 'FAILED' }, { status: 'READY_FOR_SAMPLING' }]).stage).toBe(ContainerStatus.READY_FOR_SAMPLING);
  });
  it('legacy statuses map onto the 3 stages', () => {
    expect(deriveSamplingStatus(true, [{ status: 'TESTING_IN_PROGRESS' }])).toBe(ContainerSamplingStatus.SENT);
    expect(deriveSamplingStatus(true, [{ status: 'RESULT_RECEIVED' }])).toBe(ContainerSamplingStatus.PASSED);
  });
  it('multi-product container waits for its least advanced sample', () => {
    expect(deriveSamplingStatus(true, [{ status: 'PASSED' }, { status: 'SAMPLE_COLLECTED' }])).toBe(ContainerSamplingStatus.SENT);
  });
  it('Russia follows the same workflow', () => {
    expect(stateOf({ sampling: RU }).stage).toBe(ContainerStatus.READY_FOR_SAMPLING);
  });
});

describe('Permissions and invalid transitions (PDF §16)', () => {
  it('sales / accounts users cannot run factory actions', () => {
    const s = stateOf({});
    expect(allowedActions(s, UserRole.CONTRACT_TEAM)).toEqual([]);
    expect(allowedActions(s, UserRole.ACCOUNTS_TEAM)).toEqual([]);
  });
  it('inventory team may save details but not dispatch or run sampling', () => {
    expect(allowedActions(stateOf({}), UserRole.INVENTORY_TEAM)).toEqual([WorkflowAction.UPDATE_DETAILS]);
    expect(allowedActions(stateOf({ sampling: EU }), UserRole.INVENTORY_TEAM)).toEqual([]);
  });
  it('on hold: only admins release', () => {
    const s = stateOf({ storedStatus: ContainerStatus.ON_HOLD });
    expect(allowedActions(s, UserRole.SUPER_ADMIN)).toEqual([WorkflowAction.RELEASE_HOLD]);
    expect(allowedActions(s, PROD)).toEqual([]);
  });
  it('after dispatch only SUPER_ADMIN may correct details', () => {
    const d = stateOf({ storedStatus: ContainerStatus.DISPATCHED_FROM_FACTORY, details: DETAILS, dispatchedAt: new Date() });
    expect(allowedActions(d, UserRole.SUPER_ADMIN)).toContain(WorkflowAction.CORRECT_DETAILS_AFTER_DISPATCH);
    expect(allowedActions(d, UserRole.OFFICE_ADMIN)).not.toContain(WorkflowAction.CORRECT_DETAILS_AFTER_DISPATCH);
  });
});
