export const MIB = 1024 ** 2;
export const MAX_ACCOUNTS = 1000; // account_admission_config.max_accounts constraint
export const MAX_INTEGER = 2147483647; // PostgreSQL integer
export const DEFAULT_IMAGES_PER_ACCOUNT = 50;
export const STORAGE_STEP_MIB = 256;
export const DEFAULT_STORAGE_MIB = 1024;

export function galleryLimits(quota) {
  if (!quota) throw new Error('Gallery configuration unavailable');
  // Old deployments can read and enforce the existing allowance before migration 026.
  return {
    images_per_account: quota.images_per_account ?? DEFAULT_IMAGES_PER_ACCOUNT,
    storage_mib: quota.storage_mib ?? DEFAULT_STORAGE_MIB,
  };
}

export function validLimits(limits) {
  const within = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;
  return within(limits?.max_accounts, MAX_ACCOUNTS) &&
    within(limits?.images_per_account, MAX_INTEGER) && within(limits?.storage_mib, MAX_INTEGER) &&
    limits.storage_mib % STORAGE_STEP_MIB === 0;
}

export function sameLimits(a, b) {
  return a.max_accounts === b.max_accounts && a.images_per_account === b.images_per_account && a.storage_mib === b.storage_mib;
}
