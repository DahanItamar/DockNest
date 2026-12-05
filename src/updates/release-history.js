export function recordRelease(db, { version, schemaVersion }, now = new Date(), log = message => console.error(message)) {
  try {
    const at = now.toISOString();
    db.prepare('INSERT INTO release_history(version,schema_version,first_started_at,last_started_at) VALUES(?,?,?,?) ON CONFLICT(version) DO UPDATE SET schema_version=excluded.schema_version,last_started_at=excluded.last_started_at').run(version, schemaVersion, at, at);
    return db.prepare('SELECT version,schema_version,first_started_at,last_started_at FROM release_history WHERE version=?').get(version);
  } catch (error) { log(`Could not record the running release: ${error.message}`); return null; }
}
