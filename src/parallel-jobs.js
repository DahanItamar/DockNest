import { z } from 'zod';

const KEY = 'parallel_jobs';
export const MAX_PARALLEL_JOBS = 4;
export const parallelJobsSchema = z.object({ maxJobs: z.number().int().min(1).max(MAX_PARALLEL_JOBS) }).strict();

export function parallelJobs(database) {
  const row = database.prepare('SELECT value FROM settings WHERE key=?').get(KEY);
  if (!row) return 1;
  try { return parallelJobsSchema.parse(JSON.parse(row.value)).maxJobs; } catch { return 1; }
}
export function saveParallelJobs(database, input) {
  const value = parallelJobsSchema.parse(input);
  database.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(KEY, JSON.stringify(value));
  return value;
}
