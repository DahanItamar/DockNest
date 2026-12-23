export const MAINTENANCE_STATUSES = Object.freeze(['not_needed', 'unknown', 'on', 'on_job', 'not_set_up', 'old_design', 'ready']);
export function maintenanceStatus({ isStatic = false, ready = null, on = null, holder = null, checkedAt = null, checkError = null, pageSha256 = null, currentSha256 = null } = {}) {
  if (isStatic) return { status: 'not_needed', oldDesign: false, lastKnown: null };
  const oldDesign = Boolean(ready && currentSha256 && pageSha256 !== currentSha256);
  const known = on ? (holder === 'manual' ? 'on' : 'on_job') : !ready ? 'not_set_up' : oldDesign ? 'old_design' : 'ready';
  if (!checkedAt) return { status: 'unknown', oldDesign: false, lastKnown: null };
  return checkError ? { status: 'unknown', oldDesign, lastKnown: known } : { status: known, oldDesign, lastKnown: null };
}
