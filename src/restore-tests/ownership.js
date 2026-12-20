import { db, transaction } from '../db.js';

export const OWNERSHIP_CATEGORIES = Object.freeze(['owner', 'group', 'mode', 'type', 'symlink', 'hardlink', 'missing']);
const STRIPS = Object.freeze(['setuid', 'setgid', 'capability']);
const MAX_FINDINGS = 20;
const whole = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const text = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '').slice(0, max);
const parse = value => { try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' ? parsed : {}; } catch { return {}; } };

export function saveOwnership(testId, summary) {
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return false;
  const counts = Object.fromEntries(OWNERSHIP_CATEGORIES.map(name => [name, whole(summary.counts?.[name])]));
  const stripped = Object.fromEntries(STRIPS.map(name => [name, whole(summary.stripped?.[name])]));
  const differences = Object.values(counts).reduce((sum, value) => sum + value, 0);
  const findings = (Array.isArray(summary.samples) ? summary.samples : []).filter(item => item && OWNERSHIP_CATEGORIES.includes(item.category)).slice(0, MAX_FINDINGS);
  return transaction(() => {
    const saved = db.prepare('INSERT OR IGNORE INTO restore_test_ownership(test_id,compared,differences,stripped,counts,truncated) VALUES(?,?,?,?,?,?)')
      .run(testId, whole(summary.compared), differences, Object.values(stripped).reduce((sum, value) => sum + value, 0), JSON.stringify({ ...counts, stripped }), summary.partial === true ? 1 : 0).changes === 1;
    if (!saved) return false;
    findings.forEach((item, seq) => db.prepare('INSERT INTO restore_test_findings(test_id,seq,category,path,expected,actual) VALUES(?,?,?,?,?,?)').run(testId, seq, item.category, text(item.path, 200) || '.', text(item.expected, 40), text(item.actual, 40)));
    return true;
  });
}

export function ownershipOf(testId) {
  const row = db.prepare('SELECT * FROM restore_test_ownership WHERE test_id=?').get(testId);
  if (!row) return null;
  const stored = parse(row.counts);
  return {
    compared: row.compared, differences: row.differences, partial: row.truncated === 1,
    counts: Object.fromEntries(OWNERSHIP_CATEGORIES.map(name => [name, whole(stored[name])])),
    stripped: Object.fromEntries(STRIPS.map(name => [name, whole(stored.stripped?.[name])])),
    findings: db.prepare('SELECT category,path,expected,actual FROM restore_test_findings WHERE test_id=? ORDER BY seq').all(testId).map(item => ({ ...item })),
  };
}
