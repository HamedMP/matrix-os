import { isOutlookService, type OutlookService } from "./oauth.js";

type OwnerSwitch = (userId: string, service: OutlookService) => Promise<boolean>;
export interface OutlookRollout {
  isEnabled?: OwnerSwitch;
  isLegacyRetired?: OwnerSwitch;
  legacyRetired?: boolean;
}

interface OutlookAccess {
  enabled: boolean;
  legacyRetired: boolean;
}

export type OutlookPolicy = (userId: string, service: OutlookService) => Promise<OutlookAccess>;
const disabled: OutlookAccess = { enabled: false, legacyRetired: false };

export function createOutlookPolicy({ isEnabled, legacyRetired: canRetire, isLegacyRetired }: OutlookRollout): OutlookPolicy {
  return async (userId, service) => {
    if (await isEnabled?.(userId, service) !== true) return disabled;
    const legacyRetired = canRetire === true && await isLegacyRetired?.(userId, service) === true;
    return { enabled: true, legacyRetired };
  };
}

export async function outlookAccess(policy: OutlookPolicy | undefined, owner: string, service: string) {
  return policy && isOutlookService(service) ? policy(owner, service) : disabled;
}

/** Evaluate each represented service once per inventory, never across owners or requests. */
export async function outlookInventory(policy: OutlookPolicy | undefined, owner: string, services: readonly string[]) {
  const access = (service: OutlookService) => services.includes(service) ? outlookAccess(policy, owner, service) : disabled;
  const [mail, calendar] = await Promise.all([access("microsoft_outlook"), access("microsoft_outlook_calendar")]);
  return (service: string) => service === "microsoft_outlook" ? mail : service === "microsoft_outlook_calendar" ? calendar : disabled;
}
