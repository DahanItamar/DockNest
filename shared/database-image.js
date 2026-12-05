const DATABASE_WORDS = ['postgres', 'mysql', 'mariadb', 'mongo', 'redis', 'cockroach', 'cassandra', 'elasticsearch'];
const TOOL_WORDS = new Set(['exporter', 'commander', 'express', 'backup', 'backups', 'dump', 'dumper', 'restore', 'sidecar', 'insight', 'redisinsight']);
const mentionsDatabase = text => DATABASE_WORDS.some(word => text.includes(word));

export function imageLooksLikeDatabase(image) {
  const whole = String(image || '').toLowerCase();
  if (!mentionsDatabase(whole)) return false;
  const name = whole.split('@')[0].split('/').at(-1).split(':')[0];
  return !(mentionsDatabase(name) && name.split(/[-_.]+/).some(word => TOOL_WORDS.has(word)));
}

export const containerIsDatabase = (engine, image) => engine && engine !== 'auto' ? engine !== 'generic' : imageLooksLikeDatabase(image);
