import { db } from './db.js';
import { HELD as TEST_HELD } from './restore-tests/hold.js';
import { CLEANUP_HELD } from './cleanup-hold.js';
import { LAUNCH_HELD } from './launches/hold.js';
import { LANE_HELD } from './lane-holds.js';
import { MOVE_HELD, MOVE_HOLDS } from './moves/hold.js';
import { EDIT_HELD, EDIT_HOLDS } from './site-edits/hold.js';

const QUEUED="('queued','move_queued','test_queued','edit_queued','domain_queued')";
const TARGET=a=>`COALESCE(json_extract(${a}.details,'$.targetServerId'),(SELECT server_id FROM sites WHERE id=${a}.site_id))`;
const SOURCE=a=>`json_extract(${a}.details,'$.sourceServerId')`;
const SERVERS=a=>`${TARGET(a)},${SOURCE(a)}`;
const SHARES=(r,a)=>`(COALESCE(json_extract(${r}.details,'$.targetServerId'),(SELECT server_id FROM sites WHERE id=${r}.site_id)) IN (${SERVERS(a)}) OR json_extract(${r}.details,'$.sourceServerId') IN (${SERVERS(a)}))`;
const BUSY=a=>`(EXISTS(SELECT 1 FROM jobs r WHERE r.status IN ('running','move_running','edit_running','test_running','domain_running') AND ${SHARES('r',a)}) OR EXISTS(SELECT 1 FROM server_installs i WHERE i.status='running' AND i.server_id IN (${SERVERS(a)})) OR ${LANE_HELD(SERVERS(a))})`;
const HOLDER=a=>`(${MOVE_HOLDS(`json_extract(${a}.details,'$.moveId')`)} OR ${EDIT_HOLDS(`json_extract(${a}.details,'$.editId')`)})`;
const RESTART=a=>`(${a}.type='site-move' AND COALESCE(json_extract(${a}.details,'$.undo'),'')='resume-source')`;
const OWN_RECOVERY=a=>`EXISTS(SELECT 1 FROM jobs r WHERE r.status='recovery_required' AND r.site_id=${a}.site_id AND ${SHARES('r',a)})`;
const UNSAFE=a=>`(${OWN_RECOVERY(a)} OR ${CLEANUP_HELD(`COALESCE(${TARGET(a)},'')`)} OR ${CLEANUP_HELD(`COALESCE(${SOURCE(a)},'')`)})`;
const UNRELATED=a=>`(EXISTS(SELECT 1 FROM jobs r WHERE r.status='recovery_required' AND r.type<>'backup' AND ${SHARES('r',a)}) OR EXISTS(SELECT 1 FROM restore_tests t WHERE ${TEST_HELD} AND t.server_id IN (${SERVERS(a)}) AND NOT (${a}.type='restore-test' AND json_extract(${a}.details,'$.testId')=t.id)) OR ${LAUNCH_HELD(`COALESCE(${TARGET(a)},'')`)} OR ${LAUNCH_HELD(`COALESCE(${SOURCE(a)},'')`)} OR ((${MOVE_HELD(SERVERS(a))} OR ${EDIT_HELD(SERVERS(a))}) AND NOT ${HOLDER(a)}))`;
const HELD=a=>`(${UNSAFE(a)} OR NOT ${RESTART(a)} AND ${UNRELATED(a)})`;
const WAITING_MULTI=`w.status IN ${QUEUED} AND json_extract(w.details,'$.sourceServerId') IS NOT NULL AND NOT ${HELD('w')}`;
export const RESERVED=(serverExprs,createdExpr)=>`EXISTS(SELECT 1 FROM jobs w WHERE ${WAITING_MULTI} AND w.created_at<${createdExpr} AND (${TARGET('w')} IN (${serverExprs}) OR ${SOURCE('w')} IN (${serverExprs})))`;
const RESERVED_JOB=`EXISTS(SELECT 1 FROM jobs w WHERE ${WAITING_MULTI} AND w.id<>j.id AND (w.created_at<j.created_at OR w.created_at=j.created_at AND w.id<j.id) AND ${SHARES('w','j')})`;
const HEAL_CLAIMABLE=`j.status='heal_queued' AND NOT EXISTS(SELECT 1 FROM jobs a WHERE a.site_id=j.site_id AND a.id<>j.id AND a.status IN ('running','recovery_required','move_running','edit_running','edit_waiting','heal_running','maintenance_queued','maintenance_running')) AND NOT EXISTS(SELECT 1 FROM server_installs i WHERE i.status='running' AND i.server_id=(SELECT server_id FROM sites WHERE id=j.site_id)) AND NOT ${CLEANUP_HELD("COALESCE((SELECT server_id FROM sites WHERE id=j.site_id),'')")}`;
const NO_HEAL_RUNNING="(j.type='restore-test' OR NOT EXISTS(SELECT 1 FROM jobs h WHERE h.site_id=j.site_id AND h.status='heal_running'))";
const ACTION=a=>`COALESCE(json_extract(${a}.details,'$.action'),'')`;
const NEEDS_YOU=a=>`EXISTS(SELECT 1 FROM jobs n WHERE n.site_id=${a}.site_id AND n.status='recovery_required')`;
const NO_MAINTENANCE=`(j.type IN ('restore-test','domain-check') OR NOT EXISTS(SELECT 1 FROM jobs m WHERE m.site_id=j.site_id AND (m.status='maintenance_running' OR m.status='maintenance_queued' AND json_extract(j.details,'$.moveId') IS NULL AND json_extract(j.details,'$.editId') IS NULL AND NOT (${ACTION('m')}<>'off' AND ${NEEDS_YOU('m')}))))`;
const READY=`(j.status IN ${QUEUED} AND NOT ${BUSY('j')} AND NOT ${HELD('j')} AND ${NO_HEAL_RUNNING} AND ${NO_MAINTENANCE} AND (${RESTART('j')} OR NOT ${RESERVED_JOB}))`;
export const CLAIMABLE_JOB_SQL=`SELECT j.* FROM jobs j WHERE (${HEAL_CLAIMABLE}) OR ${READY} ORDER BY j.status<>'heal_queued',NOT ${HOLDER('j')},j.type='restore-test',j.created_at LIMIT 1`;
export const CLAIMABLE_HEAL_SQL=`SELECT j.* FROM jobs j WHERE ${HEAL_CLAIMABLE} ORDER BY j.created_at LIMIT 1`;
const SITE_SERVER="(SELECT server_id FROM sites WHERE id=j.site_id)";
export const CLAIMABLE_MAINTENANCE_SQL=`SELECT j.* FROM jobs j WHERE j.status='maintenance_queued' AND NOT EXISTS(SELECT 1 FROM jobs a WHERE a.site_id=j.site_id AND a.id<>j.id AND a.status IN ('running','move_running','edit_running','edit_waiting','heal_running','maintenance_running')) AND (${ACTION('j')}='off' OR NOT ${NEEDS_YOU('j')})
 AND NOT EXISTS(SELECT 1 FROM site_moves mv WHERE mv.site_id=j.site_id AND mv.state NOT IN ('draft','rolled_back','cancelled','failed','switched_back','cleaned','completed','retention_expired')) AND NOT EXISTS(SELECT 1 FROM site_edits ed WHERE ed.site_id=j.site_id AND ed.result IS NULL)
 AND NOT EXISTS(SELECT 1 FROM server_installs i WHERE i.status='running' AND i.server_id=${SITE_SERVER}) AND NOT ${CLEANUP_HELD(`COALESCE(${SITE_SERVER},'')`)} ORDER BY j.created_at LIMIT 1`;
export const claimableJobExists=()=>Boolean(db.prepare(CLAIMABLE_JOB_SQL).get());
export const jobClaimable=jobId=>Boolean(db.prepare(`SELECT 1 FROM jobs j WHERE j.id=? AND ${READY}`).get(jobId));
export const siteJobHeld=siteId=>Boolean(db.prepare(`SELECT 1 FROM jobs j WHERE j.site_id=? AND j.status='queued' AND ${HELD('j')}`).get(siteId));
export const jobNeedsRecovery=jobId=>Boolean(db.prepare(`SELECT 1 FROM jobs j WHERE j.id=? AND ${OWN_RECOVERY('j')}`).get(jobId));
