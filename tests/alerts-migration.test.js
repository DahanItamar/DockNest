import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, migrations, compatFloor } from '../src/migrations.js';

const quiet = () => {};
const schema = db => db.prepare('SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name').all().map(row => ({ ...row }));

test('the alerts migration only adds its own tables and indexes to a schema 6 database and keeps every row', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'docknest-alerts-migration-')); let db;
  try {
    const file = join(directory, 'state.sqlite'); db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;PRAGMA busy_timeout=5000;');
    migrate(db, { file, list: migrations.slice(0, 6), log: quiet });
    db.prepare("INSERT INTO settings VALUES('probe','kept')").run();
    db.prepare("INSERT INTO servers(id,name,host,port,username,private_key,host_key,created_at) VALUES('s','n','h',22,'root','k','f','2026-01-01')").run();
    const before = schema(db), settings = db.prepare('SELECT key,value FROM settings WHERE key<>? ORDER BY key').all('schema_compat_floor').map(row => ({ ...row }));
    const result = migrate(db, { file, now: () => new Date('2026-10-23T08:00:00.000Z'), log: quiet });
    assert.equal(result.from, 6); assert.equal(result.to, migrations.at(-1).version);
    assert.equal(migrations.find(item => item.name === 'alerts').compatible, true);
    for (const row of before) assert.deepEqual(schema(db).find(item => item.name === row.name), row, 'existing objects keep their definition');
    assert.deepEqual(schema(db).map(row => row.name).filter(name => !before.some(row => row.name === name)), ['alert_channels', 'alert_credentials', 'alert_legacy_import', 'alert_lines', 'alert_lines_node', 'alert_nodes', 'alert_nodes_connection', 'alert_outbox', 'alert_outbox_dedupe', 'alert_outbox_due', 'alert_queue', 'alert_queue_dedupe', 'alert_queue_due', 'alert_rules', 'alert_rules_channel', 'api_token_runs', 'api_token_runs_test', 'api_token_runs_token', 'api_token_sites', 'api_tokens', 'api_tokens_expiry', 'app_keys', 'app_login_notes', 'app_notes', 'backup_chain_links', 'backup_chain_links_chain', 'backup_chain_links_parent', 'backup_copies', 'backup_copies_due', 'backup_copies_target', 'backup_main_removed', 'backups_path', 'backup_verification_history_backup', 'backup_verification_real_checks', 'boot_recovery_servers', 'config_fingerprints', 'connections', 'connections_origin', 'deploy_keys', 'domain_checks', 'domain_checks_server', 'domain_checks_site', 'emergency_keys', 'emergency_keys_active', 'kit_checks', 'kit_checks_active', 'kit_checks_created', 'maintenance_custom', 'maintenance_custom_picture', 'maintenance_designs', 'maintenance_designs_logo', 'maintenance_logos', 'maintenance_state', 'manager_backup_copies', 'map_group_members', 'map_groups', 'map_groups_limit', 'restore_test_settings', 'restore_test_settings_due', 'restore_test_steps', 'restore_test_steps_no_delete', 'restore_tests', 'restore_tests_backup', 'restore_tests_no_delete', 'restore_tests_result_once', 'restore_tests_server_active', 'restore_tests_site_active', 'restore_tests_site_created', 'restore_tests_site_result', 'runbook_state', 'self_heal_events', 'self_heal_events_at', 'self_heal_events_keep_recent', 'self_heal_events_no_update', 'self_heal_events_site', 'self_heal_settings', 'server_app_links', 'server_coverage_ignores', 'server_installs', 'server_installs_status', 'site_certificates', 'site_compose_invocations', 'site_edit_steps', 'site_edit_steps_no_delete', 'site_edit_undo', 'site_edit_undo_site', 'site_edits', 'site_edits_no_delete', 'site_edits_result_once', 'site_edits_site_active', 'site_edits_site_created', 'site_hardening', 'site_incremental', 'site_launch_steps', 'site_launch_steps_jobs', 'site_launch_steps_no_delete', 'site_launches', 'site_launches_no_delete', 'site_launches_reason_once', 'site_launches_server_active', 'site_launches_server_created', 'site_launches_server_slug', 'site_restore_decisions', 'site_storage', 'site_storage_copies', 'site_storage_copies_target', 'site_storage_main', 'client_apps', 'client_apps_site', 'client_reports', 'client_reports_client', 'client_reports_due', 'clients', 'clients_due', 'notifications', 'notifications_age', 'notifications_dedupe', 'notifications_user', 'sqlite_sequence', 'storage_check_items', 'storage_check_items_backup', 'storage_check_items_state', 'storage_check_running', 'storage_check_runs', 'storage_check_runs_started', 'storage_check_settings', 'storage_limit_operations', 'storage_target_limits', 'restore_test_findings', 'restore_test_findings_no_delete', 'restore_test_ownership', 'restore_test_ownership_no_delete', 'storage_lock_evidence', 'storage_check_changes', 'storage_check_changes_backups_insert', 'storage_check_changes_backups_update', 'storage_check_changes_backups_delete', 'storage_check_changes_main_removed_insert', 'storage_check_changes_main_removed_update', 'storage_check_changes_main_removed_delete', 'storage_check_changes_copies_insert', 'storage_check_changes_copies_update', 'storage_check_changes_copies_delete', 'storage_check_changes_items_update', 'storage_check_changes_items_delete', 'storage_check_changes_runs_insert', 'storage_check_changes_runs_update', 'storage_check_changes_runs_delete'].sort());
    assert.deepEqual(db.prepare('SELECT key,value FROM settings WHERE key<>? ORDER BY key').all('schema_compat_floor').map(row => ({ ...row })), settings);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM servers').get().n, 1);
    assert.equal(compatFloor(migrations), 1);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');

  } finally { db?.close(); await rm(directory, { recursive: true, force: true }); }
});
