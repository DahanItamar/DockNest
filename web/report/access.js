
export function reportAllowed(roleProp, contextRole, audience = 'admin') {
  const who = roleProp !== undefined ? roleProp : contextRole;
  if (!who) return false;
  return audience === 'all' || who === 'admin';
}

export function createFactsLoader({ api, role, fetchImpl = globalThis.fetch }) {
  let cache = null;
  return () => {
    if (!cache) cache = (async () => {
      let version = null, installMode = null, env = null;
      try { const r = await fetchImpl('/api/version', { credentials: 'same-origin' }); if (r.ok) version = (await r.json())?.version ?? null; } catch {  }
      if (role === 'admin' && api) { try { const s = await api('/updates'); installMode = s?.updater?.installMode ?? null; env = s?.updater?.env ?? null; } catch {  } }
      return { version, installMode, env };
    })();
    return cache;
  };
}
