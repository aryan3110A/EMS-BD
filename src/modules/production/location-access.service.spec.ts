import { ForbiddenException } from '@nestjs/common';
import { LocationAccessService } from './location-access.service';

const BHR = 'loc-bhramanwada';
const NED = 'loc-nedra';
const GOD = 'loc-godown';

const owner = { sub: 'u-owner', role: 'SUPER_ADMIN' };
const nedra = {
  sub: 'u-nedra',
  role: 'PRODUCTION_TEAM',
  homeLocationId: NED,
  homeLocationCode: 'NEDRA',
  inventoryScope: 'OWN_LOCATION',
};
const bhr = {
  sub: 'u-bhr',
  role: 'PRODUCTION_TEAM',
  homeLocationId: BHR,
  homeLocationCode: 'BHRAMANWADA',
  inventoryScope: 'ALL',
};
const unassigned = {
  sub: 'u-prod1',
  role: 'PRODUCTION_TEAM',
  inventoryScope: 'ALL',
};

describe('LocationAccessService (22.12.26 RF-01/02/05/07)', () => {
  const svc = new LocationAccessService();

  describe('view scope', () => {
    it('forces a restricted (Nedra) user to their own location', () => {
      expect(svc.resolveViewLocation(nedra)).toBe(NED);
      expect(svc.resolveViewLocation(nedra, NED)).toBe(NED);
      expect(svc.resolveViewLocation(nedra, 'ALL')).toBe(NED);
    });

    it('refuses a restricted user asking for another location (API bypass)', () => {
      expect(() => svc.resolveViewLocation(nedra, BHR)).toThrow(
        ForbiddenException,
      );
      expect(() => svc.resolveViewLocation(nedra, GOD)).toThrow(
        ForbiddenException,
      );
      expect(() => svc.assertCanView(nedra, BHR)).toThrow(ForbiddenException);
    });

    it('lets ALL-scope users view any location or the consolidated view', () => {
      expect(svc.resolveViewLocation(owner)).toBeUndefined();
      expect(svc.resolveViewLocation(owner, NED)).toBe(NED);
      expect(svc.resolveViewLocation(bhr)).toBeUndefined();
      expect(svc.resolveViewLocation(bhr, NED)).toBe(NED);
      expect(svc.resolveViewLocation(unassigned, GOD)).toBe(GOD);
    });

    it('treats OWN_LOCATION without a home location as unrestricted (never locks everyone out)', () => {
      expect(
        svc.isRestricted({
          sub: 'x',
          role: 'PRODUCTION_TEAM',
          inventoryScope: 'OWN_LOCATION',
        }),
      ).toBe(false);
    });

    it('a transfer is visible to a restricted user only if it involves their plant', () => {
      expect(svc.canViewAny(nedra, [BHR, NED])).toBe(true);
      expect(svc.canViewAny(nedra, [BHR, GOD])).toBe(false);
    });
  });

  describe('modify scope', () => {
    it('Owner may modify everywhere', () => {
      for (const l of [BHR, NED, GOD])
        expect(svc.canModify(owner, l)).toBe(true);
    });
    it('a user with a home location may modify only there', () => {
      expect(svc.canModify(nedra, NED)).toBe(true);
      expect(svc.canModify(nedra, BHR)).toBe(false);
      expect(svc.canModify(bhr, BHR)).toBe(true);
      expect(svc.canModify(bhr, NED)).toBe(false);
      expect(() => svc.assertCanModify(bhr, NED)).toThrow(ForbiddenException);
    });
    it('users without a home location keep modifying everywhere', () => {
      expect(svc.canModify(unassigned, GOD)).toBe(true);
      expect(svc.canModify(unassigned, NED)).toBe(true);
    });
    it('no location means no modification', () => {
      expect(svc.canModify(owner, undefined)).toBe(false);
    });
  });

  describe('transfer acceptance (RF-05)', () => {
    const bhrToNed = {
      sourceLocationId: BHR,
      destLocationId: NED,
      createdById: bhr.sub,
      status: 'IN_TRANSIT',
    };
    it('only the receiving plant can accept', () => {
      expect(svc.canAccept(nedra, bhrToNed)).toBe(true);
      expect(svc.canAccept(bhr, bhrToNed)).toBe(false);
    });
    it('the creator or dispatcher can never accept their own transfer', () => {
      expect(
        svc.canAccept(owner, { ...bhrToNed, createdById: owner.sub }),
      ).toBe(false);
      expect(
        svc.canAccept(owner, { ...bhrToNed, dispatchedById: owner.sub }),
      ).toBe(false);
      expect(
        svc.canAccept(nedra, { ...bhrToNed, createdById: nedra.sub }),
      ).toBe(false);
    });
    it('a user whose home is the source cannot accept even with modify rights elsewhere', () => {
      const t = {
        sourceLocationId: BHR,
        destLocationId: GOD,
        createdById: 'someone',
        status: 'IN_TRANSIT',
      };
      expect(svc.canAccept(bhr, t)).toBe(false);
      expect(svc.canAccept(owner, t)).toBe(true);
      expect(svc.canAccept(unassigned, t)).toBe(true);
    });
    it('only in-transit transfers can be accepted', () => {
      expect(svc.canAccept(nedra, { ...bhrToNed, status: 'RECEIVED' })).toBe(
        false,
      );
      expect(svc.canAccept(nedra, { ...bhrToNed, status: 'DRAFT' })).toBe(
        false,
      );
    });
    it('only the sending side can dispatch', () => {
      const draft = { ...bhrToNed, status: 'DRAFT' };
      expect(svc.canDispatch(bhr, draft)).toBe(true);
      expect(svc.canDispatch(nedra, draft)).toBe(false);
      expect(svc.canDispatch(bhr, { ...draft, status: 'IN_TRANSIT' })).toBe(
        false,
      );
    });
  });

  describe('local sales (RF-07)', () => {
    it('is limited to the Owner and the Bhramanwada operator', () => {
      expect(svc.canSellLocally(owner)).toBe(true);
      expect(svc.canSellLocally(bhr)).toBe(true);
      expect(svc.canSellLocally(nedra)).toBe(false);
      expect(svc.canSellLocally(unassigned)).toBe(false);
      expect(svc.canSellLocally({ sub: 'oa', role: 'OFFICE_ADMIN' })).toBe(
        false,
      );
    });
  });
});
