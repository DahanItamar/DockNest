export function backupStorageOf({sites = [], states = {}, backups = [], policies = [], activeTargetId = null, known = new Set()}) {
  const out = {}, own = {};
  for (const s of sites) if (s.storage?.mainTargetId && known.has(s.storage.mainTargetId)) own[s.id] = s.storage.mainTargetId;
  const newest = sites.filter(s => states[s.id]?.lastBackup).map(s => ({siteId: s.id, targetId: states[s.id].lastBackup.targetId}));
  for (const b of [...newest, ...backups]) {
    const t = own[b.siteId] || b.mainTarget?.id || b.targetId || b.storageTargetId || activeTargetId;
    if (b.siteId && known.has(t) && !out[b.siteId]) out[b.siteId] = t;
  }
  for (const p of policies) {
    const t = own[p.siteId] || activeTargetId;
    if (p.enabled && p.siteId && !out[p.siteId] && known.has(t)) out[p.siteId] = t;
  }
  return out;
}
