export const PROTECTION_DOCS = 'https://github.com/DahanItamar/DockNest/blob/main/docs/storage-backends.md#delete-protection';

const DAYS = days => (Number.isInteger(days) && days > 0 ? `${days.toLocaleString('en-US')} ${days === 1 ? 'day' : 'days'}` : '');

const NOTES = {
  compliance: days => `Each backup here cannot be deleted or changed for ${days || 'its lock period'}, even with the keys DockNest uses. DockNest checked this on the newest backup.`,
  governance: days => `Each backup here cannot be deleted or changed for ${days || 'its lock period'} with the keys DockNest uses. An account allowed to bypass governance mode can still delete it. DockNest checked this on the newest backup.`,
  'lock-off': () => 'Anyone who gets the keys for this storage can delete every backup. Turn on Object Lock to keep backups even if the keys are stolen.',
  'bucket-lock-off': () => 'Object Lock is set in DockNest, but the bucket does not have it turned on. Backups here can be deleted. Create a bucket with Object Lock turned on.',
  'lock-ended': () => 'The lock on the newest backup has ended, so it can be deleted. Run a backup, then test this destination.',
  'not-checked': () => 'DockNest has not checked this yet. Test this destination to check it.',
  'bucket-unreadable': () => 'DockNest could not read the Object Lock setting of this bucket. The keys may not be allowed to read bucket settings. Backups still work.',
  'no-backup': () => 'The bucket has Object Lock turned on. DockNest confirms it on the newest backup, so run a backup, then test this destination.',
  'object-unreadable': () => 'DockNest could not read the lock on the newest backup. The keys may not be allowed to read retention. Backups still work.',
  'append-only': () => 'At the last test the storage refused every delete and overwrite. DockNest does not test this again on a schedule: test the destination after you change the server.',
  'append-only-unverified': () => 'The storage refuses deletes but still lets files be changed. Fix the server setup, then test again.',
  'deletes-refused': () => 'The storage refused a delete, but DockNest has not confirmed that it is append-only. Test the destination to check it.',
  'deletes-allowed': () => 'At the last test the storage allowed deletes. Anyone who gets this sign-in can delete every backup. Set up an append-only account to keep backups safe.',
  'cloud-drive': () => 'Anyone who gets access to this account can delete every backup. This kind of storage has no setting that stops it.',
  folder: () => 'This folder is on a disk you manage. Protect it on the disk or the server.',
};

const REASONS = {
  protected: ['compliance', 'governance', 'append-only'],
  'not-protected': ['lock-off', 'bucket-lock-off', 'lock-ended', 'deletes-allowed', 'cloud-drive'],
  unknown: ['not-checked', 'bucket-unreadable', 'no-backup', 'object-unreadable', 'append-only-unverified', 'deletes-refused'],
  'not-applicable': ['folder'],
};

export function protectionView(protection) {
  const known = Object.hasOwn(REASONS, protection?.state ?? '') && REASONS[protection.state].includes(protection.reason);
  const state = known ? protection.state : 'unknown', reason = known ? protection.reason : 'not-checked', days = DAYS(protection?.days);
  const note = NOTES[reason](days);
  if (state === 'protected') return { tone: 'success', label: reason === 'append-only' ? 'Protected (append-only)' : `Protected (Object Lock${days ? ', ' + days : ''})`, note, icon: 'shield-check' };
  if (state === 'not-protected') return { tone: 'needs-review', label: 'Not protected', note, icon: 'shield-off' };
  if (state === 'not-applicable') return { tone: 'queued', label: 'Not applicable', note, icon: 'minus' };
  return { tone: 'queued', label: 'Unknown', note, icon: 'shield-question' };
}
export const explainedByWriteMode = protection => ['append-only', 'append-only-unverified', 'deletes-refused'].includes(protection?.reason);
