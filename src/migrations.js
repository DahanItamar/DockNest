import { DatabaseSync } from 'node:sqlite';
import { closeSync, mkdirSync, openSync, readdirSync, rmSync, renameSync, chmodSync, statSync, statfsSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const baselineSchema = `
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,totp_secret TEXT NOT NULL,totp_last_counter INTEGER NOT NULL DEFAULT -1,recovery_codes TEXT NOT NULL,enrolled INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),csrf_token TEXT NOT NULL,expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS challenges (token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY,attempts INTEGER NOT NULL,reset_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS manager_backups (id TEXT PRIMARY KEY,status TEXT NOT NULL,created_at TEXT NOT NULL,finished_at TEXT,checksum TEXT,size INTEGER,release TEXT,error TEXT);
CREATE TABLE IF NOT EXISTS manager_backup_downloads (id TEXT PRIMARY KEY,backup_id TEXT NOT NULL REFERENCES manager_backups(id) ON DELETE CASCADE,expires_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS manager_backup_active ON manager_backups((1)) WHERE status IN ('queued','running');
CREATE TABLE IF NOT EXISTS storage_targets (id TEXT PRIMARY KEY,name TEXT NOT NULL,host TEXT NOT NULL,port INTEGER NOT NULL,username TEXT NOT NULL,host_key TEXT NOT NULL,auth_type TEXT NOT NULL,credential TEXT NOT NULL,root TEXT NOT NULL,capacity_bytes INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'unchecked',created_at TEXT NOT NULL,last_tested_at TEXT);
CREATE TABLE IF NOT EXISTS servers (id TEXT PRIMARY KEY,name TEXT NOT NULL,host TEXT NOT NULL,port INTEGER NOT NULL,username TEXT NOT NULL,private_key TEXT NOT NULL,host_key TEXT NOT NULL,capabilities TEXT,status TEXT NOT NULL DEFAULT 'unchecked',created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sites (id TEXT PRIMARY KEY,server_id TEXT NOT NULL REFERENCES servers(id),name TEXT NOT NULL,config TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS site_archives (site_id TEXT PRIMARY KEY REFERENCES sites(id),archived_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS policies (site_id TEXT PRIMARY KEY REFERENCES sites(id),enabled INTEGER NOT NULL DEFAULT 0,schedule TEXT NOT NULL,timezone TEXT NOT NULL,retention INTEGER NOT NULL DEFAULT 7,next_run TEXT);
CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY,site_id TEXT NOT NULL REFERENCES sites(id),type TEXT NOT NULL,status TEXT NOT NULL,stage TEXT NOT NULL,created_at TEXT NOT NULL,started_at TEXT,finished_at TEXT,error TEXT,details TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS backups (id TEXT PRIMARY KEY,site_id TEXT NOT NULL REFERENCES sites(id),job_id TEXT NOT NULL REFERENCES jobs(id),captured_at TEXT NOT NULL,path TEXT NOT NULL,size INTEGER NOT NULL,checksum TEXT NOT NULL,manifest TEXT NOT NULL,pinned INTEGER NOT NULL DEFAULT 0,verified INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS restores (id TEXT PRIMARY KEY,backup_id TEXT REFERENCES backups(id) ON DELETE SET NULL,server_id TEXT NOT NULL REFERENCES servers(id),mode TEXT NOT NULL,plan TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_events (id TEXT PRIMARY KEY,actor TEXT NOT NULL,action TEXT NOT NULL,target TEXT,detail TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS leases (site_id TEXT PRIMARY KEY REFERENCES sites(id),job_id TEXT NOT NULL,expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS downloads (id TEXT PRIMARY KEY,backup_id TEXT NOT NULL REFERENCES backups(id),expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status,created_at);
CREATE INDEX IF NOT EXISTS backups_site ON backups(site_id,created_at);
CREATE INDEX IF NOT EXISTS audit_date ON audit_events(created_at);
CREATE TABLE IF NOT EXISTS backup_verifications (backup_id TEXT NOT NULL REFERENCES backups(id) ON DELETE CASCADE,kind TEXT NOT NULL,status TEXT NOT NULL,evidence TEXT NOT NULL,job_id TEXT,checked_at TEXT NOT NULL,PRIMARY KEY(backup_id,kind));
CREATE TABLE IF NOT EXISTS backup_verification_history (id INTEGER PRIMARY KEY,backup_id TEXT NOT NULL REFERENCES backups(id) ON DELETE CASCADE,kind TEXT NOT NULL,status TEXT NOT NULL,evidence TEXT NOT NULL,job_id TEXT,checked_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS artifact_operations (backup_id TEXT PRIMARY KEY,job_id TEXT NOT NULL REFERENCES jobs(id),site_id TEXT NOT NULL REFERENCES sites(id),temporary TEXT NOT NULL,published TEXT NOT NULL,state TEXT NOT NULL,metadata TEXT NOT NULL,checksum TEXT,size INTEGER,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS retention_operations (backup_id TEXT PRIMARY KEY REFERENCES backups(id) ON DELETE CASCADE,state TEXT NOT NULL,created_at TEXT NOT NULL);
`;
function baseline(db) {
  db.exec(baselineSchema);
  const restoreSchema=db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='restores'").get().sql;
  if(!/ON DELETE SET NULL/i.test(restoreSchema))db.exec(`
    CREATE TABLE restores_next (id TEXT PRIMARY KEY,backup_id TEXT REFERENCES backups(id) ON DELETE SET NULL,server_id TEXT NOT NULL REFERENCES servers(id),mode TEXT NOT NULL,plan TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL);
    INSERT INTO restores_next SELECT id,backup_id,server_id,mode,plan,status,created_at FROM restores;
    DROP TABLE restores;
    ALTER TABLE restores_next RENAME TO restores;
  `);
  const extend = (table, columns) => {
    const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name));
    for (const [name, definition] of Object.entries(columns)) if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  };
  extend('users', { name: "TEXT NOT NULL DEFAULT ''", role: "TEXT NOT NULL DEFAULT 'operator'", disabled: 'INTEGER NOT NULL DEFAULT 0', revoked_at: 'TEXT' });
  extend('servers', { note: "TEXT NOT NULL DEFAULT ''" });
  extend('manager_backups', {target_id:'TEXT',path:'TEXT'});
  extend('sessions', { last_activity_at: 'INTEGER NOT NULL DEFAULT 0', created_at: 'INTEGER NOT NULL DEFAULT 0', authenticated_at: 'INTEGER NOT NULL DEFAULT 0' });
  db.exec(`
    CREATE TABLE IF NOT EXISTS login_challenges (token_hash TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id),expires_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,credential_epoch INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS invitations (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),token_hash TEXT UNIQUE NOT NULL,expires_at INTEGER NOT NULL,created_at TEXT NOT NULL,created_by TEXT NOT NULL,revoked_at INTEGER,consumed_at INTEGER,attempts INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS enrollment_challenges (token_hash TEXT PRIMARY KEY,invitation_id TEXT NOT NULL REFERENCES invitations(id),expires_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS invitations_user ON invitations(user_id,created_at);
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
  `);
  db.prepare("UPDATE users SET name=email WHERE name=''").run();
  const firstUser = db.prepare('SELECT * FROM users ORDER BY created_at,id LIMIT 1').get();
  if (firstUser && !db.prepare("SELECT 1 FROM users WHERE role='admin'").get()) db.prepare("UPDATE users SET role='admin' WHERE id=?").run(firstUser.id);
  if (firstUser && !db.prepare("SELECT 1 FROM settings WHERE key='shared_password_hash'").get()) db.prepare("INSERT INTO settings VALUES ('shared_password_hash',?)").run(firstUser.password_hash);
  db.prepare("INSERT OR IGNORE INTO settings VALUES ('auth_epoch','0')").run();
  db.prepare('DELETE FROM sessions WHERE created_at=0').run();
  db.prepare('DELETE FROM challenges').run();
}
const updateCenterSchema = `
CREATE TABLE IF NOT EXISTS update_preferences (id INTEGER PRIMARY KEY CHECK (id = 1), check_enabled INTEGER NOT NULL CHECK (check_enabled IN (0,1)), decided_by TEXT NOT NULL REFERENCES users(id), decided_at TEXT NOT NULL, changed_by TEXT REFERENCES users(id), changed_at TEXT);
CREATE TABLE IF NOT EXISTS update_checks (id INTEGER PRIMARY KEY CHECK (id = 1), status TEXT NOT NULL CHECK (status IN ('ok','failed')), checked_at TEXT NOT NULL, last_success_at TEXT, next_check_at INTEGER NOT NULL, failures INTEGER NOT NULL DEFAULT 0, latest_version TEXT CHECK (length(latest_version) <= 32), published_at TEXT, manifest TEXT CHECK (length(manifest) <= 65536), release_notes TEXT CHECK (length(release_notes) <= 65536), releases TEXT CHECK (length(releases) <= 16384), etag TEXT CHECK (length(etag) <= 256), error TEXT CHECK (length(error) <= 2048));
CREATE TABLE IF NOT EXISTS release_history (version TEXT PRIMARY KEY CHECK (length(version) <= 32), schema_version INTEGER NOT NULL CHECK (typeof(schema_version) = 'integer' AND schema_version >= 0), first_started_at TEXT NOT NULL, last_started_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS update_requests (id TEXT PRIMARY KEY, from_version TEXT NOT NULL, to_version TEXT NOT NULL, from_schema INTEGER NOT NULL, to_schema INTEGER, requested_by TEXT NOT NULL REFERENCES users(id), requested_at TEXT NOT NULL, accepted_at TEXT, finished_at TEXT, state TEXT NOT NULL CHECK (state IN ('submitted','running','succeeded','refused','busy','rolled_back','needs_action','resolved','lost')), refusal TEXT CHECK (length(refusal) <= 64), exit_code INTEGER, retry_of TEXT REFERENCES update_requests(id), warning TEXT CHECK (length(warning) <= 1024), error TEXT CHECK (length(error) <= 2048), rollback_hint TEXT CHECK (length(rollback_hint) <= 4096), reason TEXT CHECK (reason IS NULL OR length(reason) <= 64), install_mode TEXT CHECK (install_mode IS NULL OR install_mode IN ('image','source')), updater_version TEXT CHECK (updater_version IS NULL OR length(updater_version) <= 32), env TEXT CHECK (env IS NULL OR length(env) <= 1024));
CREATE TABLE IF NOT EXISTS update_events (request_id TEXT NOT NULL REFERENCES update_requests(id), at TEXT NOT NULL, phase TEXT NOT NULL CHECK (length(phase) <= 32), PRIMARY KEY (request_id, at, phase));
CREATE UNIQUE INDEX IF NOT EXISTS update_requests_active ON update_requests((1)) WHERE state IN ('submitted','running','needs_action');
CREATE TABLE IF NOT EXISTS whats_new_seen (user_id TEXT PRIMARY KEY REFERENCES users(id), version TEXT NOT NULL, seen_at TEXT NOT NULL);
`;
export const siteMovesSchema = `
CREATE TABLE IF NOT EXISTS site_moves (id TEXT PRIMARY KEY,site_id TEXT NOT NULL REFERENCES sites(id),source_server_id TEXT NOT NULL REFERENCES servers(id),target_server_id TEXT NOT NULL REFERENCES servers(id),state TEXT NOT NULL CHECK (length(state) <= 32),waiting_for TEXT CHECK (waiting_for IS NULL OR length(waiting_for) <= 32),options TEXT NOT NULL CHECK (length(options) <= 65536),preflight TEXT NOT NULL CHECK (length(preflight) <= 262144),preflight_hash TEXT NOT NULL CHECK (length(preflight_hash) <= 128),backup_id TEXT,final_backup_id TEXT,cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK (cancel_requested IN (0,1)),actor TEXT NOT NULL,error TEXT CHECK (error IS NULL OR length(error) <= 2048),created_at TEXT NOT NULL,updated_at TEXT NOT NULL,switched_at TEXT,retain_until TEXT,finished_at TEXT,CHECK (source_server_id <> target_server_id));
CREATE UNIQUE INDEX IF NOT EXISTS site_moves_active ON site_moves(site_id) WHERE state NOT IN ('rolled_back','cancelled','failed','switched_back','cleaned');
CREATE INDEX IF NOT EXISTS site_moves_created ON site_moves(created_at,id);
CREATE TABLE IF NOT EXISTS site_move_steps (move_id TEXT NOT NULL REFERENCES site_moves(id) ON DELETE CASCADE,step TEXT NOT NULL CHECK (length(step) <= 32),attempt INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempt) = 'integer' AND attempt >= 0),state TEXT NOT NULL CHECK (state IN ('pending','running','done','failed','skipped','undone','undo_failed')),started_at TEXT,finished_at TEXT,resources TEXT NOT NULL DEFAULT '{}' CHECK (length(resources) <= 65536),result TEXT NOT NULL DEFAULT '{}' CHECK (length(result) <= 65536),PRIMARY KEY (move_id,step));
`;
export const serverInstallsSchema = `
CREATE TABLE IF NOT EXISTS server_installs (id TEXT PRIMARY KEY,server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,package TEXT NOT NULL CHECK (package IN ('nginx','docker','compose','certbot')),status TEXT NOT NULL CHECK (status IN ('queued','running','completed','failed')),stage TEXT NOT NULL CHECK (length(stage) <= 32),steps TEXT NOT NULL CHECK (length(steps) <= 8192),actor TEXT NOT NULL,error TEXT CHECK (error IS NULL OR length(error) <= 1024),created_at TEXT NOT NULL,started_at TEXT,finished_at TEXT);
CREATE INDEX IF NOT EXISTS server_installs_status ON server_installs(status,created_at);
`;
export const alertsSchema = `
CREATE TABLE IF NOT EXISTS alert_credentials (id TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK (kind IN ('telegram','smtp')),name TEXT NOT NULL CHECK (length(name) <= 80),config TEXT NOT NULL CHECK (length(config) <= 8192),created_at TEXT NOT NULL,updated_at TEXT NOT NULL,last_test TEXT CHECK (last_test IS NULL OR last_test IN ('ok','failed')),last_test_at TEXT,last_error TEXT CHECK (last_error IS NULL OR length(last_error) <= 200));
CREATE TABLE IF NOT EXISTS alert_channels (id TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK (kind IN ('telegram','email')),name TEXT NOT NULL CHECK (length(name) <= 80),config TEXT NOT NULL CHECK (length(config) <= 8192),credential_id TEXT REFERENCES alert_credentials(id) ON DELETE SET NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,last_result TEXT CHECK (last_result IS NULL OR last_result IN ('ok','failed')),last_result_at TEXT,last_error TEXT CHECK (last_error IS NULL OR length(last_error) <= 200));
CREATE TABLE IF NOT EXISTS alert_rules (id TEXT PRIMARY KEY,channel_id TEXT NOT NULL REFERENCES alert_channels(id) ON DELETE CASCADE,source_kind TEXT NOT NULL CHECK (source_kind IN ('docknest','server','site')),source_id TEXT,events TEXT NOT NULL CHECK (length(events) <= 2048),enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),created_at TEXT NOT NULL,updated_at TEXT NOT NULL,CHECK ((source_kind = 'docknest') = (source_id IS NULL)));
CREATE INDEX IF NOT EXISTS alert_rules_channel ON alert_rules(channel_id);
CREATE TABLE IF NOT EXISTS alert_queue (id TEXT PRIMARY KEY,channel_id TEXT NOT NULL REFERENCES alert_channels(id) ON DELETE CASCADE,event TEXT NOT NULL,dedupe_key TEXT NOT NULL CHECK (length(dedupe_key) <= 200),message TEXT NOT NULL CHECK (length(message) <= 1000),status TEXT NOT NULL CHECK (status IN ('pending','sent','failed')),attempts INTEGER NOT NULL DEFAULT 0,next_attempt_at INTEGER NOT NULL,created_at TEXT NOT NULL,finished_at TEXT);
CREATE INDEX IF NOT EXISTS alert_queue_due ON alert_queue(status,next_attempt_at);
CREATE INDEX IF NOT EXISTS alert_queue_dedupe ON alert_queue(channel_id,dedupe_key,created_at);
`;
export const restoreTestsSchema = `
CREATE TABLE IF NOT EXISTS restore_test_settings (site_id TEXT PRIMARY KEY REFERENCES sites(id),enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),cadence TEXT NOT NULL DEFAULT 'weekly' CHECK (cadence IN ('daily','weekly','monthly')),server_id TEXT REFERENCES servers(id),allow_live_server INTEGER NOT NULL DEFAULT 0 CHECK (allow_live_server IN (0,1)),allow_internet INTEGER NOT NULL DEFAULT 0 CHECK (allow_internet IN (0,1)),time_limit_minutes INTEGER NOT NULL DEFAULT 30 CHECK (typeof(time_limit_minutes) = 'integer' AND time_limit_minutes BETWEEN 10 AND 120),memory_mb INTEGER NOT NULL DEFAULT 1024 CHECK (typeof(memory_mb) = 'integer' AND memory_mb BETWEEN 256 AND 16384),cpus REAL NOT NULL DEFAULT 1 CHECK (cpus BETWEEN 0.5 AND 16 AND cpus * 4 = CAST(cpus * 4 AS INTEGER)),probe TEXT CHECK (probe IS NULL OR length(probe) <= 512),next_due_at TEXT,skip_reason TEXT CHECK (skip_reason IS NULL OR length(skip_reason) <= 300),updated_at TEXT NOT NULL,updated_by TEXT);
CREATE INDEX IF NOT EXISTS restore_test_settings_due ON restore_test_settings(next_due_at) WHERE enabled = 1;
CREATE TABLE IF NOT EXISTS restore_tests (id TEXT PRIMARY KEY,site_id TEXT NOT NULL REFERENCES sites(id),backup_id TEXT REFERENCES backups(id) ON DELETE SET NULL,backup_captured_at TEXT NOT NULL,server_id TEXT NOT NULL REFERENCES servers(id),job_id TEXT REFERENCES jobs(id),trigger TEXT NOT NULL CHECK (trigger IN ('schedule','manual')),step TEXT CHECK (step IS NULL OR step IN ('check_space','copy_backup','restore_copy','start_containers','check_health','clean_up')),result TEXT CHECK (result IS NULL OR result IN ('passed','failed','couldnt_run','cancelled')),failed_step TEXT CHECK (failed_step IS NULL OR failed_step IN ('check_space','copy_backup','restore_copy','start_containers','check_health','clean_up')),reason TEXT CHECK (reason IS NULL OR length(reason) <= 300),restore_seconds INTEGER,total_seconds INTEGER,checks TEXT NOT NULL DEFAULT '[]' CHECK (length(checks) <= 8192),limits TEXT NOT NULL CHECK (length(limits) <= 1024),progress TEXT NOT NULL DEFAULT '{}' CHECK (length(progress) <= 16384),cleanup TEXT CHECK (cleanup IS NULL OR cleanup IN ('pending','done','failed','acknowledged')),cleanup_attempts INTEGER NOT NULL DEFAULT 0,cleanup_next_at TEXT,cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK (cancel_requested IN (0,1)),deadline_at TEXT,created_by TEXT NOT NULL,created_at TEXT NOT NULL,started_at TEXT,finished_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS restore_tests_site_active ON restore_tests(site_id) WHERE result IS NULL OR cleanup IN ('pending','failed');
CREATE UNIQUE INDEX IF NOT EXISTS restore_tests_server_active ON restore_tests(server_id) WHERE started_at IS NOT NULL AND (result IS NULL OR cleanup IN ('pending','failed'));
CREATE INDEX IF NOT EXISTS restore_tests_site_created ON restore_tests(site_id,created_at,id);
CREATE INDEX IF NOT EXISTS restore_tests_backup ON restore_tests(backup_id,created_at);
CREATE TABLE IF NOT EXISTS restore_test_steps (test_id TEXT NOT NULL REFERENCES restore_tests(id),step TEXT NOT NULL CHECK (step IN ('check_space','copy_backup','restore_copy','start_containers','check_health','clean_up')),state TEXT NOT NULL CHECK (state IN ('pending','running','done','failed','skipped')),started_at TEXT,finished_at TEXT,detail TEXT CHECK (detail IS NULL OR length(detail) <= 500),PRIMARY KEY (test_id,step));
CREATE TRIGGER IF NOT EXISTS restore_tests_no_delete BEFORE DELETE ON restore_tests BEGIN SELECT RAISE(ABORT,'restore test history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS restore_test_steps_no_delete BEFORE DELETE ON restore_test_steps BEGIN SELECT RAISE(ABORT,'restore test steps are append-only'); END;
CREATE TRIGGER IF NOT EXISTS restore_tests_result_once BEFORE UPDATE OF result,failed_step,reason,checks,restore_seconds,total_seconds ON restore_tests WHEN OLD.result IS NOT NULL AND (NEW.result IS NOT OLD.result OR NEW.failed_step IS NOT OLD.failed_step OR NEW.reason IS NOT OLD.reason OR NEW.checks IS NOT OLD.checks OR NEW.restore_seconds IS NOT OLD.restore_seconds OR NEW.total_seconds IS NOT OLD.total_seconds) BEGIN SELECT RAISE(ABORT,'a restore test result is written once'); END;
`;
export const alertConnectionsSchema = `
CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY,provider TEXT NOT NULL CHECK (length(provider) <= 32),name TEXT NOT NULL CHECK (length(name) <= 80),secret TEXT NOT NULL CHECK (length(secret) <= 8192),settings TEXT NOT NULL CHECK (length(settings) <= 4096),origin TEXT,private_ok INTEGER NOT NULL DEFAULT 0 CHECK (private_ok IN (0,1)),created_by TEXT,updated_by TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,last_test TEXT CHECK (last_test IS NULL OR last_test IN ('ok','failed')),last_test_at TEXT,last_send TEXT CHECK (last_send IS NULL OR last_send IN ('ok','failed')),last_send_at TEXT,last_error TEXT CHECK (last_error IS NULL OR length(last_error) <= 200));
CREATE INDEX IF NOT EXISTS connections_origin ON connections(origin);
CREATE TABLE IF NOT EXISTS alert_nodes (id TEXT PRIMARY KEY,provider TEXT NOT NULL CHECK (length(provider) <= 32),name TEXT NOT NULL CHECK (length(name) <= 80),connection_id TEXT REFERENCES connections(id) ON DELETE RESTRICT,prefill TEXT CHECK (prefill IS NULL OR length(prefill) <= 2048),created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS alert_nodes_connection ON alert_nodes(connection_id);
CREATE TABLE IF NOT EXISTS alert_lines (id TEXT PRIMARY KEY,node_id TEXT NOT NULL REFERENCES alert_nodes(id) ON DELETE CASCADE,source_kind TEXT NOT NULL CHECK (source_kind IN ('docknest','server','site')),source_id TEXT,events TEXT NOT NULL CHECK (length(events) <= 2048),enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),created_at TEXT NOT NULL,updated_at TEXT NOT NULL,CHECK ((source_kind = 'docknest') = (source_id IS NULL)));
CREATE INDEX IF NOT EXISTS alert_lines_node ON alert_lines(node_id);
CREATE TABLE IF NOT EXISTS alert_outbox (id TEXT PRIMARY KEY,connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,node_id TEXT REFERENCES alert_nodes(id) ON DELETE SET NULL,event TEXT NOT NULL,dedupe_key TEXT NOT NULL CHECK (length(dedupe_key) <= 200),message TEXT NOT NULL CHECK (length(message) <= 1000),payload TEXT CHECK (payload IS NULL OR length(payload) <= 4096),status TEXT NOT NULL CHECK (status IN ('pending','sent','failed')),attempts INTEGER NOT NULL DEFAULT 0,next_attempt_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,created_at TEXT NOT NULL,finished_at TEXT);
CREATE INDEX IF NOT EXISTS alert_outbox_due ON alert_outbox(status,next_attempt_at);
CREATE INDEX IF NOT EXISTS alert_outbox_dedupe ON alert_outbox(connection_id,dedupe_key,created_at);
CREATE TABLE IF NOT EXISTS alert_legacy_import (id INTEGER PRIMARY KEY CHECK (id = 1),imported_at TEXT NOT NULL);
`;
const LEGACY_PROVIDER = Object.freeze({ telegram: 'telegram', smtp: 'email' }), OUTBOX_MAX_AGE_MS = 24 * 3600_000;
export const cutName = (text, max = 80) => [...String(text)].slice(0, max).join('');
function legacyDestination(kind, config) {
  let value; try { value = JSON.parse(config); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  if (kind === 'telegram') return typeof value.chatId === 'string' && value.chatId ? { chatId: value.chatId } : null;
  return Array.isArray(value.to) && value.to.length ? { to: value.to, subjectPrefix: typeof value.subjectPrefix === 'string' ? value.subjectPrefix : '' } : null;
}
export function importLegacyAlerts(db, { at = new Date().toISOString(), newId = randomUUID } = {}) {
  if (db.prepare('SELECT 1 FROM alert_legacy_import WHERE id=1').get()) return;
  const insertConnection = db.prepare('INSERT INTO connections(id,provider,name,secret,settings,origin,private_ok,created_at,updated_at,last_test,last_test_at,last_send,last_send_at,last_error) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const channels = db.prepare('SELECT * FROM alert_channels ORDER BY created_at,id').all(), nodeConnection = new Map();
  for (const credential of db.prepare('SELECT * FROM alert_credentials ORDER BY created_at,id').all()) {
    const provider = LEGACY_PROVIDER[credential.kind]; if (!provider) continue;
    const groups = new Map();
    for (const node of channels.filter(row => row.credential_id === credential.id && row.kind === provider)) {
      const destination = legacyDestination(credential.kind, node.config), settings = destination && JSON.stringify(destination);
      if (!settings || settings.length > 4096) continue;
      if (!groups.has(settings)) groups.set(settings, []);
      groups.get(settings).push(node);
    }
    if (!groups.size) groups.set('{}', []);
    let first = true;
    for (const [settings, nodes] of groups) {
      const connectionId = first ? credential.id : newId(), name = first ? credential.name : cutName(`${credential.name} (${nodes[0].name})`);
      const last = nodes.filter(node => node.last_result).sort((a, b) => String(b.last_result_at).localeCompare(String(a.last_result_at)))[0];
      insertConnection.run(connectionId, provider, name, credential.config, settings, `legacy:${credential.id}`, provider === 'email' ? 1 : 0, credential.created_at, credential.updated_at, credential.last_test, credential.last_test_at, last?.last_result ?? null, last?.last_result_at ?? null, last ? last.last_error : credential.last_error);
      for (const node of nodes) nodeConnection.set(node.id, connectionId);
      first = false;
    }
  }
  const insertNode = db.prepare('INSERT INTO alert_nodes(id,provider,name,connection_id,prefill,created_at,updated_at) VALUES(?,?,?,?,?,?,?)');
  for (const node of channels) { const connectionId = nodeConnection.get(node.id) ?? null; insertNode.run(node.id, node.kind, node.name, connectionId, connectionId || node.config.length > 2048 ? null : node.config, node.created_at, node.updated_at); }
  db.exec('INSERT INTO alert_lines(id,node_id,source_kind,source_id,events,enabled,created_at,updated_at) SELECT id,channel_id,source_kind,source_id,events,enabled,created_at,updated_at FROM alert_rules');
  const insertItem = db.prepare('INSERT INTO alert_outbox(id,connection_id,node_id,event,dedupe_key,message,payload,status,attempts,next_attempt_at,expires_at,created_at,finished_at) VALUES(?,?,?,?,?,?,NULL,?,?,?,?,?,?)');
  for (const item of db.prepare('SELECT * FROM alert_queue ORDER BY created_at,id').all()) {
    const connectionId = nodeConnection.get(item.channel_id), created = Date.parse(item.created_at); if (!connectionId) continue;
    insertItem.run(item.id, connectionId, item.channel_id, item.event, item.dedupe_key, item.message, item.status, item.attempts, item.next_attempt_at, Number.isFinite(created) ? created + OUTBOX_MAX_AGE_MS : 0, item.created_at, item.finished_at);
  }
  db.prepare('INSERT INTO alert_legacy_import(id,imported_at) VALUES(1,?)').run(at);
}
export const backupCopiesSchema = `
CREATE TABLE IF NOT EXISTS site_storage (site_id TEXT PRIMARY KEY,main_target_id TEXT CHECK (main_target_id IS NULL OR length(main_target_id) <= 64),updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS site_storage_main ON site_storage(main_target_id);
CREATE TABLE IF NOT EXISTS site_storage_copies (site_id TEXT NOT NULL,target_id TEXT NOT NULL CHECK (length(target_id) <= 64),retention INTEGER CHECK (retention IS NULL OR (typeof(retention) = 'integer' AND retention BETWEEN 1 AND 365)),created_at TEXT NOT NULL,PRIMARY KEY(site_id,target_id));
CREATE INDEX IF NOT EXISTS site_storage_copies_target ON site_storage_copies(target_id);
CREATE TABLE IF NOT EXISTS backup_copies (backup_id TEXT NOT NULL,target_id TEXT NOT NULL CHECK (length(target_id) <= 64),path TEXT NOT NULL,status TEXT NOT NULL CHECK (status IN ('pending','copying','verified','failed','gave_up','deleted')),attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0),next_attempt_at INTEGER,last_error TEXT CHECK (last_error IS NULL OR length(last_error) <= 300),verified_at TEXT,first_failed_at INTEGER,alerted INTEGER NOT NULL DEFAULT 0 CHECK (alerted IN (0,1)),delete_state TEXT CHECK (delete_state IS NULL OR delete_state IN ('pending','deferred')),delete_after INTEGER,retain_until TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(backup_id,target_id));
CREATE INDEX IF NOT EXISTS backup_copies_due ON backup_copies(status,next_attempt_at);
CREATE INDEX IF NOT EXISTS backup_copies_target ON backup_copies(target_id,status);
CREATE TABLE IF NOT EXISTS backup_main_removed (backup_id TEXT PRIMARY KEY,original_path TEXT NOT NULL,removed_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS manager_backup_copies (backup_id TEXT NOT NULL,target_id TEXT NOT NULL,path TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(backup_id,target_id));
`;
export const incrementalSchema = `
CREATE TABLE IF NOT EXISTS site_incremental (site_id TEXT PRIMARY KEY REFERENCES sites(id),enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),interval INTEGER NOT NULL DEFAULT 6 CHECK (interval BETWEEN 1 AND 30),force_full INTEGER NOT NULL DEFAULT 0 CHECK (force_full BETWEEN 0 AND 9),updated_at TEXT);
CREATE TABLE IF NOT EXISTS backup_chain_links (backup_id TEXT PRIMARY KEY REFERENCES backups(id) ON DELETE CASCADE,backup_kind TEXT NOT NULL CHECK (backup_kind IN ('full','incremental')),chain_id TEXT NOT NULL CHECK (length(chain_id) BETWEEN 1 AND 64),parent_id TEXT,chain_position INTEGER NOT NULL CHECK (typeof(chain_position) = 'integer' AND chain_position BETWEEN 0 AND 30),CHECK ((backup_kind = 'full' AND parent_id IS NULL AND chain_position = 0) OR (backup_kind = 'incremental' AND parent_id IS NOT NULL AND chain_position >= 1)));
CREATE INDEX IF NOT EXISTS backup_chain_links_parent ON backup_chain_links(parent_id);
CREATE INDEX IF NOT EXISTS backup_chain_links_chain ON backup_chain_links(chain_id,chain_position);
`;
const siteCertificatesSchema = `
CREATE TABLE IF NOT EXISTS site_certificates (site_id TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,source TEXT NOT NULL CHECK (source IN ('tls','certbot')),name TEXT NOT NULL CHECK (length(name) <= 255),serial TEXT CHECK (serial IS NULL OR length(serial) <= 64),not_after TEXT,expired INTEGER NOT NULL DEFAULT 0 CHECK (expired IN (0,1)),renewal TEXT CHECK (renewal IS NULL OR renewal IN ('ok','failed')),renewal_failed_at TEXT,checked_at TEXT NOT NULL,alerted_not_after TEXT,alerted_stage TEXT CHECK (alerted_stage IS NULL OR alerted_stage IN ('expiring','expired')),renewal_alerted INTEGER NOT NULL DEFAULT 0 CHECK (renewal_alerted IN (0,1)));
`;
export const hardeningSchema = `
CREATE TABLE IF NOT EXISTS site_hardening (site_id TEXT PRIMARY KEY REFERENCES sites(id),checked_at TEXT NOT NULL,facts TEXT NOT NULL CHECK (length(facts) <= 262144));
`;
export const safeEditsSchema = `
CREATE TABLE IF NOT EXISTS site_edits (id TEXT PRIMARY KEY,site_id TEXT NOT NULL REFERENCES sites(id),server_id TEXT NOT NULL REFERENCES servers(id),job_id TEXT REFERENCES jobs(id),backup_id TEXT REFERENCES backups(id) ON DELETE SET NULL,state TEXT NOT NULL CHECK (state IN ('queued','running','checking','rolling_back','done','needs_attention','cancelled')),result TEXT CHECK (result IS NULL OR result IN ('applied','rolled_back','failed','cancelled')),failed_step TEXT CHECK (failed_step IS NULL OR failed_step IN ('backup','prepare','apply','check_health','finish','roll_back')),reason TEXT CHECK (reason IS NULL OR length(reason) <= 300),changes TEXT NOT NULL DEFAULT '{}' CHECK (length(changes) <= 4096),progress TEXT NOT NULL DEFAULT '{}' CHECK (length(progress) <= 4096),health_seconds INTEGER CHECK (health_seconds IS NULL OR (typeof(health_seconds) = 'integer' AND health_seconds >= 0)),time_limit_seconds INTEGER NOT NULL DEFAULT 120 CHECK (typeof(time_limit_seconds) = 'integer' AND time_limit_seconds BETWEEN 60 AND 600),data_rollback INTEGER NOT NULL DEFAULT 0 CHECK (data_rollback IN (0,1)),cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK (cancel_requested IN (0,1)),created_by TEXT NOT NULL,created_at TEXT NOT NULL,started_at TEXT,finished_at TEXT,CHECK ((result IS NULL) = (state NOT IN ('done','cancelled'))));
CREATE UNIQUE INDEX IF NOT EXISTS site_edits_site_active ON site_edits(site_id) WHERE result IS NULL;
CREATE INDEX IF NOT EXISTS site_edits_site_created ON site_edits(site_id,created_at,id);
CREATE TABLE IF NOT EXISTS site_edit_steps (edit_id TEXT NOT NULL REFERENCES site_edits(id),step TEXT NOT NULL CHECK (step IN ('backup','prepare','apply','check_health','finish','roll_back')),state TEXT NOT NULL CHECK (state IN ('pending','running','done','failed','skipped')),started_at TEXT,finished_at TEXT,detail TEXT CHECK (detail IS NULL OR length(detail) <= 500),PRIMARY KEY (edit_id,step));
CREATE TRIGGER IF NOT EXISTS site_edits_no_delete BEFORE DELETE ON site_edits BEGIN SELECT RAISE(ABORT,'safe edit history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS site_edit_steps_no_delete BEFORE DELETE ON site_edit_steps BEGIN SELECT RAISE(ABORT,'safe edit steps are append-only'); END;
CREATE TRIGGER IF NOT EXISTS site_edits_result_once BEFORE UPDATE OF result,failed_step,reason,changes ON site_edits WHEN OLD.result IS NOT NULL AND (NEW.result IS NOT OLD.result OR NEW.failed_step IS NOT OLD.failed_step OR NEW.reason IS NOT OLD.reason OR NEW.changes IS NOT OLD.changes) BEGIN SELECT RAISE(ABORT,'a safe edit result is written once'); END;
CREATE TABLE IF NOT EXISTS site_compose_invocations (site_id TEXT PRIMARY KEY REFERENCES sites(id),kind TEXT NOT NULL CHECK (kind IN ('compose','container')),invocation TEXT NOT NULL CHECK (length(invocation) <= 8192),source TEXT NOT NULL CHECK (source IN ('launch','labels','site')),recorded_at TEXT NOT NULL);
`;
export const safeEditUndoSchema = `
CREATE TABLE IF NOT EXISTS site_edit_undo (edit_id TEXT PRIMARY KEY REFERENCES site_edits(id),site_id TEXT NOT NULL REFERENCES sites(id),payload TEXT CHECK (payload IS NULL OR length(payload) <= 4194304),created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS site_edit_undo_site ON site_edit_undo(site_id);
`;
export const coverageIgnoresSchema = `
CREATE TABLE IF NOT EXISTS server_coverage_ignores (server_id TEXT NOT NULL REFERENCES servers(id),kind TEXT NOT NULL CHECK (kind IN ('container','volume')),name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 255),note TEXT CHECK (note IS NULL OR length(note) <= 200),created_by TEXT,created_at TEXT NOT NULL,PRIMARY KEY (server_id,kind,name));
`;
export const serverAppLinksSchema = `
CREATE TABLE IF NOT EXISTS server_app_links (server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,facts TEXT NOT NULL CHECK (length(facts) <= 2097152),format INTEGER NOT NULL,checked_at TEXT NOT NULL,partial INTEGER NOT NULL CHECK (partial IN (0,1)));
`;
export const restoreDecisionsSchema = `
CREATE TABLE IF NOT EXISTS site_restore_decisions (site_id TEXT NOT NULL REFERENCES sites(id),finding_key TEXT NOT NULL CHECK (length(finding_key) = 64 AND finding_key NOT GLOB '*[^0-9a-f]*'),decision TEXT NOT NULL CHECK (decision IN ('ignore','note')),note TEXT CHECK (note IS NULL OR length(note) <= 500),decided_by TEXT,decided_at TEXT NOT NULL,PRIMARY KEY (site_id,finding_key));
`;
export const domainChecksSchema = `
CREATE TABLE IF NOT EXISTS domain_checks (domain TEXT PRIMARY KEY CHECK (length(domain) BETWEEN 1 AND 253 AND domain = lower(domain)),server_id TEXT REFERENCES servers(id),site_id TEXT REFERENCES sites(id),hops TEXT NOT NULL CHECK (length(hops) <= 8192 AND json_valid(hops)),checked_at TEXT NOT NULL,trigger TEXT NOT NULL CHECK (trigger IN ('manual','discover','readiness','backup','move')));
CREATE INDEX IF NOT EXISTS domain_checks_server ON domain_checks(server_id);
CREATE INDEX IF NOT EXISTS domain_checks_site ON domain_checks(site_id);
`;
export const kitChecksSchema = `
CREATE TABLE IF NOT EXISTS kit_checks (id TEXT PRIMARY KEY,backup_id TEXT,requested_by TEXT NOT NULL CHECK (length(requested_by) <= 64),created_at TEXT NOT NULL,checked_at TEXT,result TEXT NOT NULL CHECK (result IN ('queued','running','passed','failed')),reason TEXT CHECK (reason IS NULL OR length(reason) <= 32));
CREATE UNIQUE INDEX IF NOT EXISTS kit_checks_active ON kit_checks((1)) WHERE result IN ('queued','running');
CREATE INDEX IF NOT EXISTS kit_checks_created ON kit_checks(created_at);
CREATE TABLE IF NOT EXISTS emergency_keys (id TEXT PRIMARY KEY,public_key TEXT NOT NULL CHECK (length(public_key) = 43),digest TEXT NOT NULL UNIQUE CHECK (length(digest) = 64),identifier INTEGER NOT NULL CHECK (identifier BETWEEN 0 AND 32767),k INTEGER NOT NULL CHECK (k BETWEEN 2 AND 16),n INTEGER NOT NULL CHECK (n BETWEEN k AND 16),labels TEXT NOT NULL CHECK (length(labels) <= 2048),created_by TEXT NOT NULL,created_at TEXT NOT NULL,retired_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS emergency_keys_active ON emergency_keys((1)) WHERE retired_at IS NULL;
`;
export const keysSafeSchema = `
CREATE TABLE IF NOT EXISTS app_keys (site_id TEXT NOT NULL REFERENCES sites(id),rule_id TEXT NOT NULL,location TEXT NOT NULL CHECK (length(location) <= 4200),fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 32 AND fingerprint NOT GLOB '*[^0-9a-f]*'),in_backup TEXT,verified_test_id TEXT,first_seen_at TEXT NOT NULL,changed_at TEXT,PRIMARY KEY (site_id,rule_id,location));
CREATE TABLE IF NOT EXISTS config_fingerprints (site_id TEXT NOT NULL REFERENCES sites(id),item TEXT NOT NULL CHECK (length(item) <= 4300),fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 32 AND fingerprint NOT GLOB '*[^0-9a-f]*'),known_good TEXT NOT NULL,known_good_source TEXT NOT NULL CHECK (known_good_source IN ('baseline','safe-edit','restore','admin')),known_good_at TEXT NOT NULL,first_seen_changed_at TEXT,alerted_fingerprint TEXT,PRIMARY KEY (site_id,item));
`;
export const runbookStateSchema = `
CREATE TABLE IF NOT EXISTS runbook_state (id INTEGER PRIMARY KEY CHECK (id = 1),digest TEXT CHECK (digest IS NULL OR length(digest) = 64),parts TEXT CHECK (parts IS NULL OR length(parts) <= 1048576),made_at TEXT,made_by TEXT CHECK (made_by IS NULL OR length(made_by) <= 64),notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 4000));
CREATE TABLE IF NOT EXISTS app_login_notes (site_id TEXT PRIMARY KEY REFERENCES sites(id),sealed TEXT NOT NULL CHECK (length(sealed) <= 16384),updated_at TEXT NOT NULL,updated_by TEXT NOT NULL CHECK (length(updated_by) <= 64));
`;
export const maintenanceDesignsSchema = `
CREATE TABLE IF NOT EXISTS maintenance_logos (sha256 TEXT PRIMARY KEY CHECK (length(sha256) = 64),type TEXT NOT NULL CHECK (type IN ('image/png','image/jpeg','image/webp')),width INTEGER NOT NULL,height INTEGER NOT NULL,bytes BLOB NOT NULL CHECK (length(bytes) <= 102400),created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS maintenance_designs (id TEXT PRIMARY KEY,client_id TEXT UNIQUE REFERENCES clients(id) ON DELETE CASCADE,site_id TEXT UNIQUE REFERENCES sites(id) ON DELETE CASCADE,design TEXT NOT NULL,logo_sha256 TEXT REFERENCES maintenance_logos(sha256),updated_at TEXT NOT NULL,CHECK ((client_id IS NULL) <> (site_id IS NULL)));
CREATE INDEX IF NOT EXISTS maintenance_designs_logo ON maintenance_designs(logo_sha256);
`;
export const maintenanceCustomSchema = `
CREATE TABLE IF NOT EXISTS maintenance_custom (id TEXT PRIMARY KEY,name TEXT NOT NULL COLLATE NOCASE UNIQUE,kind TEXT NOT NULL CHECK (kind IN ('blocks','html')),base TEXT NOT NULL,look TEXT NOT NULL CHECK (length(CAST(look AS BLOB)) <= 245760),picture_sha256 TEXT REFERENCES maintenance_logos(sha256),revision INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS maintenance_custom_picture ON maintenance_custom(picture_sha256);
`;
export const clientReportsSchema = `
CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY,name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),agency TEXT CHECK (agency IS NULL OR length(agency) <= 80),contact TEXT CHECK (contact IS NULL OR length(contact) <= 120),accent TEXT CHECK (accent IS NULL OR length(accent) <= 32),include TEXT NOT NULL DEFAULT '{}' CHECK (length(include) <= 512),schedule_enabled INTEGER NOT NULL DEFAULT 0 CHECK (schedule_enabled IN (0,1)),timezone TEXT NOT NULL DEFAULT 'UTC',connection_id TEXT REFERENCES connections(id) ON DELETE SET NULL,recipients TEXT NOT NULL DEFAULT '[]' CHECK (length(recipients) <= 1024),next_due_at TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS client_apps (client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,PRIMARY KEY (client_id,site_id));
CREATE TABLE IF NOT EXISTS client_reports (id TEXT PRIMARY KEY,client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,period_start TEXT NOT NULL,period_end TEXT NOT NULL,trigger TEXT NOT NULL CHECK (trigger IN ('manual','schedule')),status TEXT NOT NULL CHECK (status IN ('made','sending','sent','failed')),attempts INTEGER NOT NULL DEFAULT 0,next_attempt_at TEXT,size INTEGER,sha256 TEXT,error TEXT CHECK (error IS NULL OR length(error) <= 200),created_at TEXT NOT NULL,sent_at TEXT);
CREATE INDEX IF NOT EXISTS client_apps_site ON client_apps(site_id);
CREATE INDEX IF NOT EXISTS client_reports_client ON client_reports(client_id,created_at);
CREATE INDEX IF NOT EXISTS client_reports_due ON client_reports(status,next_attempt_at);
CREATE INDEX IF NOT EXISTS clients_due ON clients(next_due_at) WHERE schedule_enabled = 1;
`;
export const mapGroupsSchema = `
CREATE TABLE IF NOT EXISTS map_groups (id TEXT PRIMARY KEY,name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),name_key TEXT NOT NULL UNIQUE CHECK (length(name_key) BETWEEN 1 AND 240),created_by TEXT NOT NULL CHECK (length(created_by) <= 64),created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS map_group_members (group_id TEXT NOT NULL REFERENCES map_groups(id) ON DELETE CASCADE,site_id TEXT NOT NULL UNIQUE REFERENCES sites(id) ON DELETE CASCADE,PRIMARY KEY (group_id,site_id));
CREATE TRIGGER IF NOT EXISTS map_groups_limit BEFORE INSERT ON map_groups WHEN (SELECT COUNT(*) FROM map_groups) >= 50 BEGIN SELECT RAISE(ABORT,'At most 50 groups'); END;
`;
export const appNotesSchema = `
CREATE TABLE IF NOT EXISTS app_notes (site_id TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),review_by TEXT CHECK (review_by IS NULL OR review_by GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),updated_at TEXT NOT NULL,updated_by TEXT NOT NULL CHECK (length(updated_by) <= 64));
`;
const SETTLED_RUN = row => `EXISTS(SELECT 1 FROM storage_check_runs WHERE id IN (${row}) AND state<>'running')`;
const changeTriggers = [
  ['backups_insert', 'AFTER INSERT ON backups', ''],
  ['backups_update', 'AFTER UPDATE OF id ON backups', 'OLD.id IS NOT NEW.id'],
  ['backups_delete', 'AFTER DELETE ON backups', ''],
  ['main_removed_insert', 'AFTER INSERT ON backup_main_removed', ''],
  ['main_removed_update', 'AFTER UPDATE OF backup_id ON backup_main_removed', 'OLD.backup_id IS NOT NEW.backup_id'],
  ['main_removed_delete', 'AFTER DELETE ON backup_main_removed', ''],
  ['copies_insert', 'AFTER INSERT ON backup_copies', ''],
  ['copies_update', 'AFTER UPDATE OF backup_id,target_id,status ON backup_copies', 'OLD.backup_id IS NOT NEW.backup_id OR OLD.target_id IS NOT NEW.target_id OR OLD.status IS NOT NEW.status'],
  ['copies_delete', 'AFTER DELETE ON backup_copies', ''],
  ['items_update', 'AFTER UPDATE OF run_id,backup_id,target_id,role,state,checked_at ON storage_check_items', SETTLED_RUN('OLD.run_id,NEW.run_id')],
  ['items_delete', 'AFTER DELETE ON storage_check_items', SETTLED_RUN('OLD.run_id')],
  ['runs_insert', 'AFTER INSERT ON storage_check_runs', "NEW.state<>'running'"],
  ['runs_update', 'AFTER UPDATE OF id,state,started_at,finished_at ON storage_check_runs', ''],
  ['runs_delete', 'AFTER DELETE ON storage_check_runs', ''],
];
export const storageCheckChangeTriggers = changeTriggers.map(([name]) => `storage_check_changes_${name}`);
export const storageCheckChangesSchema = `
CREATE TABLE IF NOT EXISTS storage_check_changes (id INTEGER PRIMARY KEY CHECK (id = 1),n INTEGER NOT NULL DEFAULT 0 CHECK (typeof(n) = 'integer'));
INSERT OR IGNORE INTO storage_check_changes(id,n) VALUES(1,0);
${changeTriggers.map(([name, event, when]) => `CREATE TRIGGER IF NOT EXISTS storage_check_changes_${name} ${event}${when ? ` WHEN ${when}` : ''} BEGIN UPDATE storage_check_changes SET n=n+1 WHERE id=1; END;`).join('\n')}
`;
export const PACKAGE_CHECK_METHOD = 'startup published package existence and size check unavailable or failed';
export const REAL_INTEGRITY_CHECK = `kind='integrity' AND instr(evidence,'"method":"${PACKAGE_CHECK_METHOD}"')=0`;
const verificationHistoryIndexes = `
CREATE INDEX IF NOT EXISTS backup_verification_history_backup ON backup_verification_history(backup_id,kind,id);
CREATE INDEX IF NOT EXISTS backup_verification_real_checks ON backup_verification_history(backup_id,id) WHERE ${REAL_INTEGRITY_CHECK};
`;
export const COPY_DAMAGED_ERROR = 'The storage check found this copy damaged: it no longer matches the backup. Retry replaces it.';
function copyFileOwnership(db) {
  const existing = new Set(db.prepare('PRAGMA table_info(backup_copies)').all().map(column => column.name));
  if (!existing.has('file_owned')) {
    db.exec('ALTER TABLE backup_copies ADD COLUMN file_owned INTEGER NOT NULL DEFAULT 0 CHECK (file_owned IN (0,1))');
    db.prepare("UPDATE backup_copies SET file_owned=1 WHERE status='verified' OR (status IN ('gave_up','failed','pending') AND verified_at IS NOT NULL AND last_error=?)").run(COPY_DAMAGED_ERROR);
  }
  if (!existing.has('delete_problem')) db.exec("ALTER TABLE backup_copies ADD COLUMN delete_problem TEXT CHECK (delete_problem IS NULL OR delete_problem IN ('remove_failed','destination_unavailable'))");
  if (!existing.has('delete_retry_at')) db.exec("ALTER TABLE backup_copies ADD COLUMN delete_retry_at INTEGER CHECK (delete_retry_at IS NULL OR typeof(delete_retry_at) = 'integer')");
  db.exec('CREATE INDEX IF NOT EXISTS restore_tests_site_result ON restore_tests(site_id,result,finished_at,id)');
  db.exec('CREATE INDEX IF NOT EXISTS backups_path ON backups(path)');
}
function copyDamagedFile(db) {
  const existing = new Set(db.prepare('PRAGMA table_info(backup_copies)').all().map(column => column.name));
  if (!existing.has('damaged_file')) {
    db.exec('ALTER TABLE backup_copies ADD COLUMN damaged_file INTEGER NOT NULL DEFAULT 0 CHECK (damaged_file IN (0,1))');
    db.prepare("UPDATE backup_copies SET damaged_file=1 WHERE file_owned=1 AND status NOT IN ('verified','deleted') AND last_error=?").run(COPY_DAMAGED_ERROR);
  }
  if (!existing.has('delete_waiting_for')) db.exec('ALTER TABLE backup_copies ADD COLUMN delete_waiting_for TEXT CHECK (delete_waiting_for IS NULL OR length(delete_waiting_for) <= 64)');
}
function serverAtInstall(changes, current) {
  let server = current;
  for (const { action, detail } of changes.toReversed()) {
    let change; try { change = JSON.parse(detail) ?? {}; } catch { return null; }
    if (action === 'site.update') { if (change.duringRecovery === true) continue; return null; }
    if (change.to !== server) return null;
    server = change.from;
  }
  return server;
}
function bootRecoveryServers(db) {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='boot_recovery_servers'").get()) return;
  db.exec('CREATE TABLE boot_recovery_servers (site_id TEXT PRIMARY KEY REFERENCES sites(id),server_id TEXT NOT NULL REFERENCES servers(id),installed_at TEXT NOT NULL)');
  const installs = db.prepare("SELECT MAX(a.rowid) AS position,a.detail,a.created_at,s.id AS site_id,s.server_id,i.bundle_sha256,i.installed_at FROM audit_events a JOIN sites s ON s.id=a.target LEFT JOIN boot_recovery_installs i ON i.site_id=s.id WHERE a.action='boot_recovery.installed' GROUP BY s.id").all();
  const later = db.prepare("SELECT action,detail FROM audit_events WHERE target=? AND rowid>? AND action IN ('site.update','move.complete','move.switch_back') ORDER BY rowid");
  const save = db.prepare('INSERT INTO boot_recovery_servers(site_id,server_id,installed_at) SELECT ?,id,? FROM servers WHERE id=?');
  for (const install of installs) {
    let recorded; try { recorded = JSON.parse(install.detail)?.bundleSha256 ?? null; } catch { continue; }
    if (recorded !== install.bundle_sha256) continue;
    const server = serverAtInstall(later.all(install.site_id, install.position), install.server_id);
    if (server) save.run(install.site_id, install.installed_at ?? install.created_at, server);
  }
}
function restoreTestSource(db) {
  const existing = new Set(db.prepare('PRAGMA table_info(restore_test_settings)').all().map(column => column.name));
  if (!existing.has('source_target_id')) db.exec('ALTER TABLE restore_test_settings ADD COLUMN source_target_id TEXT CHECK (source_target_id IS NULL OR length(source_target_id) <= 64)');
}
export const selfHealSchema = `
CREATE TABLE IF NOT EXISTS self_heal_settings (site_id TEXT PRIMARY KEY REFERENCES sites(id),enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),max_restarts INTEGER NOT NULL DEFAULT 3 CHECK (typeof(max_restarts) = 'integer' AND max_restarts BETWEEN 1 AND 10),window_minutes INTEGER NOT NULL DEFAULT 60 CHECK (typeof(window_minutes) = 'integer' AND window_minutes BETWEEN 10 AND 1440),watched TEXT NOT NULL DEFAULT '[]' CHECK (length(watched) <= 4096),last_event_at TEXT,updated_at TEXT NOT NULL,updated_by TEXT);
CREATE TABLE IF NOT EXISTS self_heal_events (id TEXT PRIMARY KEY,site_id TEXT NOT NULL REFERENCES sites(id),server_id TEXT NOT NULL CHECK (length(server_id) <= 64),container TEXT NOT NULL CHECK (length(container) <= 128),container_id TEXT CHECK (container_id IS NULL OR length(container_id) <= 64),kind TEXT NOT NULL CHECK (kind IN ('unhealthy','restarted','restart_failed','recovered','skipped','limit_reached')),reason TEXT CHECK (reason IS NULL OR length(reason) <= 300),job_id TEXT REFERENCES jobs(id),at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS self_heal_events_site ON self_heal_events(site_id,at,id);
CREATE INDEX IF NOT EXISTS self_heal_events_at ON self_heal_events(at,id);
CREATE TRIGGER IF NOT EXISTS self_heal_events_no_update BEFORE UPDATE ON self_heal_events BEGIN SELECT RAISE(ABORT,'self-heal history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS self_heal_events_keep_recent BEFORE DELETE ON self_heal_events WHEN OLD.at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days') BEGIN SELECT RAISE(ABORT,'self-heal history is kept for 90 days'); END;
`;
export const LAUNCH_STEPS = Object.freeze(['check', 'fetch', 'build', 'start', 'check_health', 'web', 'certificate', 'save', 'maintenance', 'first_backup', 'teardown']);
export const LAUNCH_STATES = Object.freeze(['queued', 'running', 'waiting_dns', 'done', 'failed', 'cancelled', 'removed', 'needs_attention']);
const launchStepList = LAUNCH_STEPS.map(step => `'${step}'`).join(',');
export const siteLaunchesSchema = `
CREATE TABLE IF NOT EXISTS deploy_keys (id TEXT PRIMARY KEY,name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),git_host TEXT NOT NULL CHECK (length(git_host) BETWEEN 1 AND 262),host_key_line TEXT NOT NULL CHECK (length(host_key_line) <= 8192),host_key_sha256 TEXT NOT NULL CHECK (length(host_key_sha256) <= 80),public_key TEXT NOT NULL CHECK (length(public_key) <= 1024),fingerprint TEXT NOT NULL CHECK (length(fingerprint) <= 80),sealed_private_key TEXT NOT NULL CHECK (length(sealed_private_key) <= 8192),pinned_from_server_id TEXT REFERENCES servers(id) ON DELETE SET NULL,pinned_at TEXT NOT NULL,created_by TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS site_launches (id TEXT PRIMARY KEY,server_id TEXT NOT NULL REFERENCES servers(id),site_id TEXT REFERENCES sites(id),slug TEXT NOT NULL CHECK (length(slug) BETWEEN 1 AND 40),source TEXT NOT NULL CHECK (source IN ('compose','git')),repo_url TEXT CHECK (repo_url IS NULL OR length(repo_url) <= 512),ref TEXT CHECK (ref IS NULL OR length(ref) <= 200),commit_sha TEXT CHECK (commit_sha IS NULL OR length(commit_sha) <= 64),compose_path TEXT CHECK (compose_path IS NULL OR length(compose_path) <= 300),deploy_key_id TEXT REFERENCES deploy_keys(id) ON DELETE SET NULL,domain TEXT NOT NULL CHECK (length(domain) BETWEEN 1 AND 253),web_service TEXT CHECK (web_service IS NULL OR length(web_service) <= 63),web_port INTEGER CHECK (web_port IS NULL OR (typeof(web_port) = 'integer' AND web_port BETWEEN 1 AND 65535)),loopback_port INTEGER CHECK (loopback_port IS NULL OR (typeof(loopback_port) = 'integer' AND loopback_port BETWEEN 1024 AND 65535)),state TEXT NOT NULL CHECK (state IN ('queued','running','waiting_dns','done','failed','cancelled','removed','needs_attention')),failed_step TEXT CHECK (failed_step IS NULL OR failed_step IN (${launchStepList})),reason TEXT CHECK (reason IS NULL OR length(reason) <= 300),options TEXT NOT NULL DEFAULT '{}' CHECK (length(options) <= 8192),cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK (cancel_requested IN (0,1)),created_by TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,started_at TEXT,finished_at TEXT,remove_until TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS site_launches_server_active ON site_launches(server_id) WHERE state IN ('queued','running');
CREATE UNIQUE INDEX IF NOT EXISTS site_launches_server_slug ON site_launches(server_id,slug) WHERE state NOT IN ('failed','cancelled','removed');
CREATE INDEX IF NOT EXISTS site_launches_server_created ON site_launches(server_id,created_at);
CREATE TABLE IF NOT EXISTS site_launch_steps (launch_id TEXT NOT NULL REFERENCES site_launches(id),step TEXT NOT NULL CHECK (step IN (${launchStepList})),state TEXT NOT NULL CHECK (state IN ('pending','launch_queued','launch_running','waiting','done','failed','skipped')),attempt INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempt) = 'integer' AND attempt >= 0),started_at TEXT,finished_at TEXT,next_at TEXT,detail TEXT CHECK (detail IS NULL OR length(detail) <= 500),result TEXT NOT NULL DEFAULT '{}' CHECK (length(result) <= 16384),payload TEXT CHECK (payload IS NULL OR length(payload) <= 262144),PRIMARY KEY (launch_id,step));
CREATE INDEX IF NOT EXISTS site_launch_steps_jobs ON site_launch_steps(state) WHERE state IN ('launch_queued','launch_running');
CREATE TRIGGER IF NOT EXISTS site_launches_no_delete BEFORE DELETE ON site_launches BEGIN SELECT RAISE(ABORT,'launch history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS site_launch_steps_no_delete BEFORE DELETE ON site_launch_steps BEGIN SELECT RAISE(ABORT,'launch steps are append-only'); END;
CREATE TRIGGER IF NOT EXISTS site_launches_reason_once BEFORE UPDATE OF reason,failed_step ON site_launches WHEN (OLD.reason IS NOT NULL AND NEW.reason IS NOT OLD.reason) OR (OLD.failed_step IS NOT NULL AND NEW.failed_step IS NOT OLD.failed_step) BEGIN SELECT RAISE(ABORT,'a launch failure is written once'); END;
`;
export function serverInstallsReferrers(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('server_installs','server_installs_v17')").all()
    .filter(({ name }) => db.prepare('SELECT "table" FROM pragma_foreign_key_list(?)').all(name).some(row => row.table === 'server_installs')).map(row => row.name);
}
function siteLaunches(db) {
  db.exec(siteLaunchesSchema);
  if ((db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='server_installs'").get()?.sql ?? '').includes("'git'")) return;
  const referrers = serverInstallsReferrers(db);
  if (referrers.length) throw new Error(`server_installs is referenced by ${referrers.join(', ')}; refusing to rebuild it.`);
  const dependents = db.prepare("SELECT type,name FROM sqlite_master WHERE type IN ('view','trigger') AND sql LIKE '%server_installs%'").all();
  if (dependents.length) throw new Error(`server_installs is used by ${dependents.map(row => `${row.type} ${row.name}`).join(', ')}; DockNest did not change the database. See docs/upgrading.md.`);
  if (db.prepare('PRAGMA foreign_key_check(server_installs)').all().length) throw new Error('server_installs has rows whose server no longer exists; DockNest did not change the database. See docs/upgrading.md.');
  const rows = db.prepare('SELECT COUNT(*) AS n FROM server_installs').get().n;
  db.exec(`CREATE TABLE server_installs_v17 (id TEXT PRIMARY KEY,server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,package TEXT NOT NULL CHECK (package IN ('nginx','docker','compose','certbot','git')),status TEXT NOT NULL CHECK (status IN ('queued','running','completed','failed')),stage TEXT NOT NULL CHECK (length(stage) <= 32),steps TEXT NOT NULL CHECK (length(steps) <= 8192),actor TEXT NOT NULL,error TEXT CHECK (error IS NULL OR length(error) <= 1024),created_at TEXT NOT NULL,started_at TEXT,finished_at TEXT);
INSERT INTO server_installs_v17(id,server_id,package,status,stage,steps,actor,error,created_at,started_at,finished_at) SELECT id,server_id,package,status,stage,steps,actor,error,created_at,started_at,finished_at FROM server_installs;
DROP TABLE server_installs;
ALTER TABLE server_installs_v17 RENAME TO server_installs;
CREATE INDEX IF NOT EXISTS server_installs_status ON server_installs(status,created_at);`);
  if (db.prepare('SELECT COUNT(*) AS n FROM server_installs').get().n !== rows) throw new Error('server_installs rebuild lost rows; nothing was changed.');
  if (db.prepare('PRAGMA foreign_key_check(server_installs)').all().length) throw new Error('server_installs rebuild found rows without their server; nothing was changed.');
}
export const notificationsSchema = `
CREATE TABLE IF NOT EXISTS notifications (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,event_key TEXT NOT NULL CHECK (length(event_key) <= 64),dedupe_key TEXT NOT NULL CHECK (length(dedupe_key) <= 200),severity TEXT NOT NULL CHECK (severity IN ('error','warning','info','success')),category TEXT NOT NULL CHECK (length(category) <= 32),title TEXT NOT NULL CHECK (length(title) <= 120),body TEXT NOT NULL CHECK (length(body) <= 400),link TEXT CHECK (link IS NULL OR length(link) <= 120),count INTEGER NOT NULL DEFAULT 1 CHECK (count >= 1),first_at TEXT NOT NULL,last_at TEXT NOT NULL,read_at TEXT,archived_at TEXT);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id,archived_at,last_at);
CREATE INDEX IF NOT EXISTS notifications_dedupe ON notifications(user_id,dedupe_key,last_at);
CREATE INDEX IF NOT EXISTS notifications_age ON notifications(last_at);
`;
export const storageCheckLimitSchema = `
CREATE TABLE IF NOT EXISTS storage_check_settings (id INTEGER PRIMARY KEY CHECK (id = 1),enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),cadence TEXT NOT NULL DEFAULT 'weekly' CHECK (cadence IN ('weekly','monthly')),next_due_at TEXT,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS storage_check_runs (id TEXT PRIMARY KEY,trigger TEXT NOT NULL CHECK (trigger IN ('schedule','manual')),state TEXT NOT NULL CHECK (state IN ('running','completed','stopped')),total INTEGER NOT NULL DEFAULT 0 CHECK (total >= 0),bytes INTEGER NOT NULL DEFAULT 0 CHECK (bytes >= 0),passed INTEGER NOT NULL DEFAULT 0,damaged INTEGER NOT NULL DEFAULT 0,missing INTEGER NOT NULL DEFAULT 0,unreachable INTEGER NOT NULL DEFAULT 0,skipped INTEGER NOT NULL DEFAULT 0,requested_by TEXT,started_at TEXT NOT NULL,finished_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS storage_check_running ON storage_check_runs((1)) WHERE state='running';
CREATE INDEX IF NOT EXISTS storage_check_runs_started ON storage_check_runs(started_at,id);
CREATE TABLE IF NOT EXISTS storage_check_items (run_id TEXT NOT NULL REFERENCES storage_check_runs(id) ON DELETE CASCADE,backup_id TEXT NOT NULL,target_id TEXT NOT NULL CHECK (length(target_id) <= 64),role TEXT NOT NULL CHECK (role IN ('main','copy')),path TEXT NOT NULL,size INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','checking','passed','damaged','missing','absent','unreachable','skipped')),yields INTEGER NOT NULL DEFAULT 0 CHECK (yields >= 0),checked_at TEXT,PRIMARY KEY(run_id,backup_id,target_id));
CREATE INDEX IF NOT EXISTS storage_check_items_state ON storage_check_items(state,run_id);
CREATE INDEX IF NOT EXISTS storage_check_items_backup ON storage_check_items(backup_id,state);
CREATE TABLE IF NOT EXISTS storage_target_limits (target_id TEXT PRIMARY KEY REFERENCES storage_targets(id) ON DELETE CASCADE,limit_bytes INTEGER NOT NULL CHECK (typeof(limit_bytes) = 'integer' AND limit_bytes >= 1073741824),state TEXT NOT NULL DEFAULT 'ok' CHECK (state IN ('ok','unmet')),reason TEXT CHECK (reason IS NULL OR reason IN ('protected','unreachable','refused','mismatch')),protected_bytes INTEGER CHECK (protected_bytes IS NULL OR (typeof(protected_bytes) = 'integer' AND protected_bytes >= 0)),checked_at TEXT,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS storage_limit_operations (backup_id TEXT PRIMARY KEY,target_id TEXT NOT NULL CHECK (length(target_id) <= 64),kept_on TEXT NOT NULL CHECK (length(kept_on) <= 64),created_at TEXT NOT NULL);
`;
export const apiTokensSchema = `
CREATE TABLE IF NOT EXISTS api_tokens (id TEXT PRIMARY KEY CHECK (length(id) = 16),name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),salt TEXT NOT NULL CHECK (length(salt) = 32),secret_hash TEXT NOT NULL CHECK (length(secret_hash) = 64),can_backup INTEGER NOT NULL DEFAULT 0 CHECK (can_backup IN (0,1)),can_test INTEGER NOT NULL DEFAULT 0 CHECK (can_test IN (0,1)),created_by TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,expires_at TEXT NOT NULL,revoked_at TEXT,revoked_by TEXT REFERENCES users(id),last_used_at TEXT,reminded_at TEXT,CHECK (can_backup + can_test >= 1));
CREATE INDEX IF NOT EXISTS api_tokens_expiry ON api_tokens(expires_at) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS api_token_sites (token_id TEXT NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,site_id TEXT NOT NULL REFERENCES sites(id),PRIMARY KEY (token_id,site_id));
CREATE TABLE IF NOT EXISTS api_token_runs (id INTEGER PRIMARY KEY,token_id TEXT NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,kind TEXT NOT NULL CHECK (kind IN ('backup','restore-test')),job_id TEXT CHECK (job_id IS NULL OR length(job_id) <= 64),test_id TEXT CHECK (test_id IS NULL OR length(test_id) <= 64),site_id TEXT NOT NULL REFERENCES sites(id),created_at TEXT NOT NULL,CHECK (job_id IS NOT NULL OR test_id IS NOT NULL));
CREATE INDEX IF NOT EXISTS api_token_runs_token ON api_token_runs(token_id,job_id);
CREATE INDEX IF NOT EXISTS api_token_runs_test ON api_token_runs(token_id,test_id);
`;
export function revokeAllApiTokens(database, at = new Date().toISOString()) {
  if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='api_tokens'").get()) return 0;
  return Number(database.prepare('UPDATE api_tokens SET revoked_at=?,revoked_by=NULL WHERE revoked_at IS NULL').run(at).changes);
}
export const restoreTestOwnershipSchema = `
CREATE TABLE IF NOT EXISTS restore_test_ownership (test_id TEXT PRIMARY KEY REFERENCES restore_tests(id),compared INTEGER NOT NULL CHECK (typeof(compared) = 'integer' AND compared >= 0),differences INTEGER NOT NULL CHECK (typeof(differences) = 'integer' AND differences >= 0),stripped INTEGER NOT NULL CHECK (typeof(stripped) = 'integer' AND stripped >= 0),counts TEXT NOT NULL CHECK (length(counts) <= 1024),truncated INTEGER NOT NULL DEFAULT 0 CHECK (truncated IN (0,1)));
CREATE TABLE IF NOT EXISTS restore_test_findings (test_id TEXT NOT NULL REFERENCES restore_tests(id),seq INTEGER NOT NULL CHECK (seq BETWEEN 0 AND 19),category TEXT NOT NULL CHECK (category IN ('owner','group','mode','type','symlink','hardlink','missing')),path TEXT NOT NULL CHECK (length(path) <= 200),expected TEXT NOT NULL CHECK (length(expected) <= 40),actual TEXT NOT NULL CHECK (length(actual) <= 40),PRIMARY KEY (test_id,seq));
CREATE TRIGGER IF NOT EXISTS restore_test_ownership_no_delete BEFORE DELETE ON restore_test_ownership BEGIN SELECT RAISE(ABORT,'restore test history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS restore_test_findings_no_delete BEFORE DELETE ON restore_test_findings BEGIN SELECT RAISE(ABORT,'restore test history is append-only'); END;
`;
export const storageLockEvidenceSchema = `
CREATE TABLE IF NOT EXISTS storage_lock_evidence (target_id TEXT PRIMARY KEY REFERENCES storage_targets(id) ON DELETE CASCADE,bucket_lock TEXT CHECK (bucket_lock IS NULL OR bucket_lock IN ('enabled','disabled','unreadable')),object_mode TEXT CHECK (object_mode IS NULL OR object_mode IN ('GOVERNANCE','COMPLIANCE')),object_retain_until TEXT CHECK (object_retain_until IS NULL OR length(object_retain_until) <= 40),object_checked_at TEXT,bucket_checked_at TEXT,last_state TEXT CHECK (last_state IS NULL OR last_state IN ('protected','not-protected','unknown','not-applicable')));
`;
const maintenanceStateSchema = `
CREATE TABLE IF NOT EXISTS maintenance_state (
  site_id TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  ready INTEGER,is_on INTEGER,on_since TEXT,holder TEXT CHECK (holder IN ('manual','job')),
  page_sha256 TEXT,checked_at TEXT,tried_at TEXT,check_error TEXT,
  owner_hold INTEGER NOT NULL DEFAULT 0,adopt_from TEXT,
  limit_minutes INTEGER,limit_from TEXT,ends_at TEXT,
  end_tries INTEGER NOT NULL DEFAULT 0,busy_tries INTEGER NOT NULL DEFAULT 0,next_try_at TEXT,end_error TEXT,alerted_at TEXT,
  request TEXT CHECK (request IN ('check','publish')),requested_at TEXT,requested_by TEXT,
  until_answered INTEGER NOT NULL DEFAULT 0,check_tries INTEGER NOT NULL DEFAULT 0,next_check_at TEXT,
  publish_error TEXT,published_at TEXT,setup_error TEXT
);
`;
function maintenanceState(db) {
  db.exec(maintenanceStateSchema);
  const asked = new Map();
  for (const row of db.prepare("SELECT target,detail FROM audit_events WHERE action='maintenance.set' ORDER BY created_at,rowid").iterate()) {
    let enabled = false;
    try { enabled = JSON.parse(row.detail).enabled === true; } catch { }
    asked.set(row.target, enabled);
  }
  const hold = db.prepare("INSERT OR IGNORE INTO maintenance_state(site_id,owner_hold,adopt_from,request,requested_at,requested_by,until_answered) SELECT id,1,?1,'check',?1,'upgrade',1 FROM sites WHERE id=?2 AND id NOT IN (SELECT site_id FROM site_archives) AND CASE WHEN json_valid(config) THEN json_extract(config,'$.kind') END IS NOT 'static'");
  for (const [siteId, enabled] of asked) if (enabled && siteId) hold.run(new Date().toISOString(), siteId);
}
export const migrations = [
  { version: 1, name: 'baseline', repeatable: true, up: baseline },
  { version: 2, name: 'boot-recovery-installs', compatible: true, up: db => db.exec('CREATE TABLE IF NOT EXISTS boot_recovery_installs (site_id TEXT PRIMARY KEY REFERENCES sites(id),bundle_sha256 TEXT NOT NULL,helper_version INTEGER NOT NULL,installed_at TEXT NOT NULL)') },
  { version: 3, name: 'worker-lease-and-history-indexes', compatible: true, up: db => db.exec(`
    CREATE TABLE IF NOT EXISTS worker_lease (name TEXT PRIMARY KEY,holder TEXT NOT NULL,acquired_at TEXT NOT NULL,renewed_at TEXT NOT NULL,expires_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS backups_captured ON backups(captured_at,id);
    CREATE INDEX IF NOT EXISTS jobs_created ON jobs(created_at,id);
    CREATE INDEX IF NOT EXISTS restores_created ON restores(created_at,id);
    CREATE INDEX IF NOT EXISTS audit_created ON audit_events(created_at,id);
  `) },
  { version: 4, name: 'storage-targets-and-retention-deferrals', compatible: true, up: db => db.exec(`
    CREATE TABLE IF NOT EXISTS storage_target_settings (target_id TEXT PRIMARY KEY REFERENCES storage_targets(id) ON DELETE CASCADE,kind TEXT NOT NULL,settings TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS retention_deferrals (backup_id TEXT PRIMARY KEY REFERENCES backups(id) ON DELETE CASCADE,retry_after INTEGER NOT NULL,retain_until TEXT,first_seen INTEGER NOT NULL);
  `) },
  { version: 5, name: 'update-center', compatible: true, up: db => db.exec(updateCenterSchema) },
  { version: 6, name: 'site-moves', compatible: true, up: db => db.exec(siteMovesSchema) },
  { version: 7, name: 'server-installs', compatible: true, up: db => db.exec(serverInstallsSchema) },
  { version: 8, name: 'alerts', compatible: true, up: db => db.exec(alertsSchema) },
  { version: 9, name: 'restore-tests', compatible: true, up: db => db.exec(restoreTestsSchema) },
  { version: 10, name: 'alert-connections', compatible: true, up: db => { db.exec(alertConnectionsSchema); importLegacyAlerts(db); } },
  { version: 11, name: 'backup-copies', compatible: true, up: db => db.exec(backupCopiesSchema) },
  { version: 12, name: 'incremental-backups', compatible: true, up: db => db.exec(incrementalSchema) },
  { version: 13, name: 'site-certificates', compatible: true, up: db => db.exec(siteCertificatesSchema) },
  { version: 14, name: 'site-hardening', compatible: true, up: db => db.exec(hardeningSchema) },
  { version: 15, name: 'safe-edits', compatible: true, up: db => { db.exec(siteCertificatesSchema); db.exec(hardeningSchema); db.exec(safeEditsSchema); } },
  { version: 16, name: 'self-heal', compatible: true, up: db => { db.exec(siteCertificatesSchema); db.exec(hardeningSchema); db.exec(selfHealSchema); } },
  { version: 17, name: 'site-launches', compatible: true, up: siteLaunches },
  { version: 18, name: 'safe-edit-undo', compatible: true, up: db => db.exec(safeEditUndoSchema) },
  { version: 19, name: 'server-coverage-ignores', compatible: true, up: db => db.exec(coverageIgnoresSchema) },
  { version: 20, name: 'server-app-links', compatible: true, up: db => db.exec(serverAppLinksSchema) },
  { version: 21, name: 'site-restore-decisions', compatible: true, up: db => db.exec(restoreDecisionsSchema) },
  { version: 22, name: 'kit-checks-emergency-keys', compatible: true, up: db => db.exec(kitChecksSchema) },
  { version: 23, name: 'domain-checks', compatible: true, up: db => db.exec(domainChecksSchema) },
  { version: 24, name: 'keys-safe', compatible: true, up: db => db.exec(keysSafeSchema) },
  { version: 25, name: 'runbook-state', compatible: true, up: db => db.exec(runbookStateSchema) },
  { version: 26, name: 'restore-test-source', compatible: true, up: restoreTestSource },
  { version: 27, name: 'client-reports', compatible: true, up: db => db.exec(clientReportsSchema) },
  { version: 28, name: 'notifications', compatible: true, up: db => db.exec(notificationsSchema) },
  { version: 29, name: 'storage-check-limit', compatible: true, up: db => db.exec(storageCheckLimitSchema) },
  { version: 30, name: 'api-tokens', compatible: true, up: db => db.exec(apiTokensSchema) },
  { version: 31, name: 'restore-test-ownership', compatible: true, up: db => db.exec(restoreTestOwnershipSchema) },
  { version: 32, name: 'storage-lock-evidence', compatible: true, up: db => db.exec(storageLockEvidenceSchema) },
  { version: 33, name: 'map-groups', compatible: true, up: db => db.exec(mapGroupsSchema) },
  { version: 34, name: 'app-notes', compatible: true, up: db => db.exec(appNotesSchema) },
  { version: 35, name: 'storage-check-changes', compatible: true, up: db => db.exec(storageCheckChangesSchema) },
  { version: 36, name: 'copy-file-ownership', compatible: true, up: copyFileOwnership },
  { version: 37, name: 'copy-damaged-file', compatible: true, up: copyDamagedFile },
  { version: 38, name: 'boot-recovery-servers', compatible: true, up: bootRecoveryServers },
  { version: 39, name: 'verification-history-indexes', compatible: true, up: db => db.exec(verificationHistoryIndexes) },
  { version: 40, name: 'maintenance-state', compatible: true, up: maintenanceState },
  { version: 41, name: 'maintenance-designs', compatible: true, up: db => db.exec(maintenanceDesignsSchema) },
  { version: 42, name: 'maintenance-custom', compatible: true, up: db => db.exec(maintenanceCustomSchema) },
];
export const schemaVersion = migrations.at(-1).version;
export const snapshotsKept = 5;
const snapshotName = /^state-v(\d+)-to-v(\d+)-(\d{8}T\d{9}Z)\.sqlite$/;
export const listSnapshots = directory => { try { return readdirSync(directory).map(name => ({ name, match: snapshotName.exec(name) })).filter(item => item.match).map(({ name, match }) => ({ name, path: path.join(directory, name), from: Number(match[1]), to: Number(match[2]), at: match[3] })).sort((a, b) => a.at.localeCompare(b.at) || a.name.localeCompare(b.name)); } catch (error) { if (error.code === 'ENOENT') return []; throw error; } };
export class SchemaTooNewError extends Error {}
export class SnapshotSpaceError extends Error {}
export const compatFloor = (list, upTo = list.at(-1).version) => Math.max(0, ...list.filter(migration => migration.version <= upTo && !migration.compatible).map(migration => migration.version));
const floorKey = 'schema_compat_floor';
const storedFloor = db => { try { const row = db.prepare('SELECT value FROM settings WHERE key=?').get(floorKey); return row ? Number(row.value) : null; } catch { return null; } };
function rotate(directory) {
  const all = listSnapshots(directory), keep = new Set(all.slice(-snapshotsKept).map(item => item.name));
  for (const item of all) keep.add(all.filter(other => other.from === item.from && other.to === item.to).at(-1).name);
  for (const old of all) if (!keep.has(old.name)) rmSync(old.path, { force: true });
}
function snapshot(file, directory, from, to, now, space) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(directory)) if (/^state-v\d+-to-v\d+-.*\.sqlite\.partial$/.test(name)) rmSync(path.join(directory, name), { force: true });
  const sizes = [file, file + '-wal'].map(name => { try { return statSync(name).size; } catch { return 0; } }), needed = Math.ceil((sizes[0] + sizes[1]) * 1.2) + 64 * 1024 * 1024;
  const stats = space(directory), free = Number(stats.bavail) * Number(stats.bsize);
  if (free < needed) throw new SnapshotSpaceError(`Not enough free disk space for the pre-upgrade snapshot: ${Math.ceil(needed / 1048576)} MiB needed in ${directory}, ${Math.floor(free / 1048576)} MiB free. The database was not changed. Free up space on the state volume and start again.`);
  const modified = Math.max(...sizes.map((_size, index) => { try { return statSync(index ? file + '-wal' : file).mtimeMs; } catch { return 0; } }));
  const existing = listSnapshots(directory).filter(item => item.from === from && item.to === to).at(-1);
  if (existing && statSync(existing.path).mtimeMs >= modified) return existing.path;
  const target = path.join(directory, `state-v${from}-to-v${to}-${now.toISOString().replace(/[-:.]/g, '')}.sqlite`), partial = target + '.partial';
  closeSync(openSync(partial, 'wx', 0o600));
  try {
    const reader = new DatabaseSync(file);
    try { reader.exec('PRAGMA busy_timeout=300000'); reader.prepare('VACUUM INTO ?').run(partial); } finally { reader.close(); }
    const copy = new DatabaseSync(partial);
    try { revokeAllApiTokens(copy, now.toISOString()); } finally { copy.close(); }
    chmodSync(partial, 0o600); renameSync(partial, target);
  } catch (error) { rmSync(partial, { force: true }); throw error; }
  rotate(directory);
  return target;
}
export function migrate(db, { file, snapshotDir = path.join(path.dirname(file), 'upgrade-snapshots'), list = migrations, now = () => new Date(), space = statfsSync, log = message => console.error(message) } = {}) {
  const latest = list.at(-1).version;
  const [timeout] = Object.values(db.prepare('PRAGMA busy_timeout').get());
  db.exec('PRAGMA busy_timeout=300000');
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = db.prepare('PRAGMA user_version').get().user_version;
    if (current > latest) {
      const floor = storedFloor(db);
      if (floor !== null && floor <= latest) { db.exec('COMMIT'); log(`DockNest metadata schema v${current} is newer than this release (v${latest}) but only adds compatible objects; continuing without changes.`); return { from: current, to: current, snapshot: null }; }
      const restore = listSnapshots(snapshotDir).filter(item => item.to === current && item.from <= latest).at(-1);
      throw new SchemaTooNewError(`DockNest metadata schema v${current} is newer than this release understands (v${latest}). The database was migrated by a newer DockNest version, so this older version must not open it. Either start the newer release again, or roll back fully: stop api and worker, replace ${file} with the pre-upgrade snapshot ${restore ? restore.path : `in ${snapshotDir} (state-v<old>-to-v${current}-*.sqlite)`}, remove state.sqlite-wal and state.sqlite-shm, then start the previous release. See docs/upgrading.md#rolling-back.`);
    }
    let taken = null;
    const existing = current === 0 && !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' LIMIT 1").get() ? false : current < latest;
    if (existing) taken = snapshot(file, snapshotDir, current, latest, now(), space);
    for (const migration of list) if (migration.version > current || migration.repeatable) migration.up(db);
    if (current !== latest) {
      db.exec(`PRAGMA user_version=${latest}`);
      db.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(floorKey, String(compatFloor(list)));
    }
    db.exec('COMMIT');
    if (current < latest) log(existing ? `DockNest metadata schema migrated from v${current} to v${latest}; pre-upgrade snapshot ${path.basename(taken)}.` : `DockNest metadata initialised at schema v${latest}.`);
    return { from: current, to: latest, snapshot: taken };
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  finally { db.exec(`PRAGMA busy_timeout=${Number(timeout) || 5000}`); }
}
