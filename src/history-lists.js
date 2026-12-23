import { z } from 'zod';
import { db } from './db.js';
import { searchWords, shownDates, tooManySearchWords, TOO_MANY_SEARCH_WORDS } from '../shared/search-words.js';

export const LISTED_BACKUPS = 1000;
const LISTED_JOBS = 500;
const UNFINISHED = "('queued','running','recovery_required','move_queued','move_running','test_queued','test_running','test_waiting','edit_queued','edit_running','edit_waiting','maintenance_queued','maintenance_running')";
const LISTED_TYPES = "type NOT IN ('self-heal','domain-check')";
const newestFirst = (left, right) => left.created_at < right.created_at || (left.created_at === right.created_at && left.id < right.id) ? 1 : -1;

export function listedJobs(attentionJobs) {
  const rows = db.prepare(`SELECT * FROM jobs WHERE ${LISTED_TYPES} ORDER BY created_at DESC,id DESC LIMIT ?`).all(LISTED_JOBS + 1), jobs = rows.slice(0, LISTED_JOBS);
  if (rows.length === jobs.length) return { jobs, limited: false };
  const listed = new Set(jobs.map(job => job.id)), older = new Map();
  for (const job of [...db.prepare(`SELECT * FROM jobs WHERE status IN ${UNFINISHED} AND ${LISTED_TYPES}`).all(), ...attentionJobs]) if (!listed.has(job.id)) older.set(job.id, job);
  return { jobs: [...jobs, ...[...older.values()].sort(newestFirst)], limited: true };
}

const reference = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional();
const backupFilterQuery = z.object({ siteId: reference, chainId: reference, search: z.string().trim().max(120).transform(searchWords).refine(words => !tooManySearchWords(words), TOO_MANY_SEARCH_WORDS).default([]), timeZone: z.string().max(64).default('UTC') });
export function backupFilters(query) {
  const { siteId, chainId, search, timeZone } = backupFilterQuery.parse(query), filters = [], values = [];
  if (siteId) { filters.push('site_id=?'); values.push(siteId); }
  if (chainId) { filters.push('id IN (SELECT backup_id FROM backup_chain_links WHERE chain_id=?)'); values.push(chainId); }
  if (search.length) {
    const sites = db.prepare('SELECT id,name FROM sites').all(), shown = shownDates(timeZone), isDate = word => word.includes('/');
    const dates = search.some(isDate) ? db.prepare('SELECT id,captured_at FROM backups').all().map(backup => ({ id: backup.id, date: shown(backup.captured_at) })) : [];
    for (const word of search) {
      const named = sites.filter(site => site.name.toLowerCase().includes(word)).map(site => site.id);
      const dated = isDate(word) ? dates.filter(backup => backup.date.includes(word)).map(backup => backup.id) : [];
      filters.push('(instr(lower(id),?) OR instr(lower(site_id),?) OR instr(lower(captured_at),?) OR site_id IN (SELECT value FROM json_each(?)) OR id IN (SELECT value FROM json_each(?)))');
      values.push(word, word, word, JSON.stringify(named), JSON.stringify(dated));
    }
  }
  return { filters, values };
}
export const backupAppTotals = () => db.prepare('SELECT site_id AS siteId,COUNT(*) AS count,SUM(size) AS bytes,MAX(captured_at) AS latestCapturedAt FROM backups GROUP BY site_id ORDER BY latestCapturedAt DESC,site_id').all();
