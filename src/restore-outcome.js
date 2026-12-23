export const RESTORE_REFUSALS = new Set(['host_access', 'shared_network', 'fixed_ip', 'networks', 'container_count', 'security', 'profile', 'folders', 'other']);
export const restoreOutcome = value => (value === 'accepted' || RESTORE_REFUSALS.has(value) ? value : null);
