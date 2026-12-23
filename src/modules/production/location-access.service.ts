import { ForbiddenException, Injectable } from '@nestjs/common';
import { JwtPayload } from '../../common/decorators/current-user.decorator';
import { UserRole } from '../../common/constants/enums';

export const InventoryScope = {
  ALL: 'ALL',
  OWN_LOCATION: 'OWN_LOCATION',
} as const;

type AccessUser = Pick<
  JwtPayload,
  'sub' | 'role' | 'homeLocationId' | 'homeLocationCode' | 'inventoryScope'
>;

export interface TransferLike {
  sourceLocationId: string;
  destLocationId: string;
  createdById?: string | null;
  dispatchedById?: string | null;
  status?: string;
}

/**
 * 22.12.26 RF-01/02/05: single source of truth for "which inventory location may this
 * user see / change". Replaces the old email / office-name regexes.
 *
 * - View: OWN_LOCATION users see only their home location (any other id is a 403);
 *   ALL users may view every location.
 * - Modify: the Owner (SUPER_ADMIN) may modify everywhere; a user with a home location
 *   may modify stock only there; users without a home location keep modifying everywhere.
 */
@Injectable()
export class LocationAccessService {
  isRestricted(user?: AccessUser | null): boolean {
    return (
      !!user &&
      user.inventoryScope === InventoryScope.OWN_LOCATION &&
      !!user.homeLocationId
    );
  }

  /**
   * Location filter to use for a read. Restricted users are forced to their home location;
   * asking for another one is refused (prevents URL / API bypass).
   * Returns undefined for "all locations".
   */
  resolveViewLocation(
    user: AccessUser | null | undefined,
    requested?: string | null,
  ): string | undefined {
    const req = requested && requested !== 'ALL' ? requested : undefined;
    if (this.isRestricted(user)) {
      if (req && req !== user!.homeLocationId) {
        throw new ForbiddenException(
          'You can only view inventory of your own location.',
        );
      }
      return user!.homeLocationId;
    }
    return req;
  }

  canView(
    user: AccessUser | null | undefined,
    locationId?: string | null,
  ): boolean {
    if (!this.isRestricted(user)) return true;
    return !!locationId && locationId === user!.homeLocationId;
  }

  /** For a record touching one or more locations (e.g. a transfer): visible if any is the user's. */
  canViewAny(
    user: AccessUser | null | undefined,
    locationIds: Array<string | null | undefined>,
  ): boolean {
    if (!this.isRestricted(user)) return true;
    return locationIds.some((l) => !!l && l === user!.homeLocationId);
  }

  assertCanView(
    user: AccessUser | null | undefined,
    locationId?: string | null,
  ) {
    if (!this.canView(user, locationId)) {
      throw new ForbiddenException(
        'You can only access records of your own location.',
      );
    }
  }

  canModify(
    user: AccessUser | null | undefined,
    locationId?: string | null,
  ): boolean {
    if (!user || !locationId) return false;
    if (user.role === UserRole.SUPER_ADMIN) return true;
    if (!user.homeLocationId) return true;
    return user.homeLocationId === locationId;
  }

  assertCanModify(
    user: AccessUser | null | undefined,
    locationId?: string | null,
    what = 'stock',
  ) {
    if (!this.canModify(user, locationId)) {
      throw new ForbiddenException(
        `You can only change ${what} at your own location.`,
      );
    }
  }

  /**
   * RF-05: only the receiving side may accept. The user must be allowed to modify the
   * destination, must not belong to the source location, and must not be the person who
   * created or dispatched the transfer.
   */
  canAccept(user: AccessUser | null | undefined, t: TransferLike): boolean {
    if (!user) return false;
    if (t.status && t.status !== 'IN_TRANSIT' && t.status !== 'DISPATCHED')
      return false;
    if (!this.canModify(user, t.destLocationId)) return false;
    if (user.homeLocationId && user.homeLocationId === t.sourceLocationId)
      return false;
    if (t.createdById && t.createdById === user.sub) return false;
    if (t.dispatchedById && t.dispatchedById === user.sub) return false;
    return true;
  }

  canDispatch(user: AccessUser | null | undefined, t: TransferLike): boolean {
    if (!user) return false;
    if (t.status && t.status !== 'DRAFT' && t.status !== 'APPROVED')
      return false;
    return this.canModify(user, t.sourceLocationId);
  }

  /** RF-07: Local Sales is for the Owner and the Bhramanwada operator only. */
  canSellLocally(user: AccessUser | null | undefined): boolean {
    if (!user) return false;
    if (user.role === UserRole.SUPER_ADMIN) return true;
    return user.homeLocationCode === 'BHRAMANWADA';
  }
}
