import {age} from '../../age.js';
import {count,plural} from '../../plural.js';

const HOUR=3600000,SCAN='Scan your servers, then check again.',ASK_SCAN='Ask an administrator to scan your servers, then check again.';
const STEPS={
 lookup:name=>`The address of ${name} could not be found. Test it on the Storage page, then check again.`,
 dock:name=>`${name} is a folder on the machine of DockNest. Check by hand which machine that is.`,
 mount:name=>`The folder of ${name} may be a network share. Check by hand which machine holds it.`,
 network:name=>`${name} is not on a server that DockNest knows. Add it as a server with the same address as the storage and scan it, or check by hand which machine holds it.`,
 proxy:name=>`${name} is behind Cloudflare, which hides its machine. Check by hand which machine holds it.`,
 relay:name=>`${name} is reached through another server that may only pass it on. Check by hand which machine holds it.`,
 origin:name=>`The machine of the storage you opened is not known. Check by hand whether it also holds ${name}.`,
 compare:name=>`The addresses are not enough to tell. Check by hand which machine holds ${name}.`,
 copies:name=>`Two entries share one SSH key, so they may be one machine. Check by hand which machine holds ${name}.`,
 admin:name=>`Ask an administrator which machine holds ${name}.`,
};
const DOCK_STEPS={scan:SCAN,hand:'Check by hand which machine runs DockNest.',copies:'Two servers share one SSH key. Check by hand which one runs DockNest.'};
const list=names=>names.length<3?names.join(' and '):names.slice(0,-1).join(', ')+' and '+names[names.length-1];
const storesOf=row=>(row.backup?.places||[]).map(place=>place.name);

export function lasted(iso,now=Date.now()){
 const hours=Math.max(1,Math.floor((now-Date.parse(iso))/HOUR));
 return hours<48?count(hours,'hour'):count(Math.floor(hours/24),'day');
}

const RISKS={
 locked_lost:(risk,row,now,admin)=>`This app needs recovery first, and that needs the server that is down. If the server is gone for good, ${admin?'open Backups and choose Restore to another server in the menu of a backup':'ask an administrator to restore it to another server'}.`,
 stuck_lost:()=>'This app needs recovery first, and that needs the server that is down. Until then, DockNest cannot restore it.',
 locked:()=>'This app needs recovery first. DockNest cannot restore it until you review the recovery.',
 waiting:()=>'A job of this app cannot start because a problem on a server needs your review. Until that is done, DockNest cannot restore it.',
 editing_lost:()=>'A Safe Edit of this app is still open, and that needs the server that is down. Until then, DockNest cannot restore it.',
 editing:()=>'A Safe Edit of this app is still open. DockNest cannot restore it until the edit ends.',
 external_storage:()=>'This backup leaves out storage that must be reattached first.',
 unsupported:()=>'DockNest cannot restore this kind of Podman or rootless backup yet.',
 host_access:()=>'This app needs direct access to its server, for example a privileged container, a device or the host network, so DockNest cannot restore it automatically.',
 shared_network:()=>'This app uses the network of another container, so DockNest cannot restore it automatically.',
 fixed_ip:()=>'This app uses a fixed IP address, so DockNest cannot restore it automatically.',
 networks:()=>'This app uses networks that DockNest cannot recreate, so DockNest cannot restore it automatically.',
 container_count:()=>'This app has more than 30 containers, so DockNest cannot restore it automatically.',
 security:()=>'This app uses security settings that DockNest cannot copy, so DockNest cannot restore it automatically.',
 profile:()=>'This app needs its own security profile on the new server. Until it is there, DockNest cannot restore it.',
 folders:()=>'This app has folders that overlap or have unusual names, so DockNest cannot restore it automatically.',
 other:()=>'DockNest cannot restore this backup automatically.',
 needs_lost:risk=>`Needs ${risk.name}, which would be lost.`,
 needs_refused:risk=>`Needs ${risk.name}, which DockNest cannot restore right now.`,
 needs_doubtful:risk=>`Needs ${risk.name}, which may not work after a restore.`,
 needs_unknown:risk=>`Needs ${risk.name}, and DockNest does not know whether ${risk.name} can be restored.`,
 never_tested:()=>'Restore never tested.',
 test_failed:()=>'The last restore test failed.',
 old:(risk,row,now)=>`This backup is ${lasted(row.backup.capturedAt,now)} old.`,
 key_missing:()=>'An encryption key of this app is not in this backup.',
 unowned:risk=>`Uses ${risk.name}, which no app backs up.`,
 sign_in:risk=>`${risk.name} needs sign-in.`,
 away:risk=>`The last test of ${risk.name} failed.`,
 same_machine:()=>'The other backup is on the same machine.',
 moving:()=>'This app is being moved.',
 kit_unchecked:()=>'The recovery kit is not checked.',
 kit_sign_in:risk=>`The recovery kit is on ${risk.name}, which needs sign-in.`,
 kit_away:risk=>`The recovery kit is on ${risk.name}, and the last test of it failed.`,
 kit_admin:()=>'This depends on the recovery kit. Ask an administrator.',
};
const FIXED={
 all_gone:'Every backup is on this machine.',
 part_gone:'Every backup that DockNest can restore needs a file on this machine.',
 none_usable:'No backup that DockNest can restore.',
 never:'Never backed up.',
 none_left:'The app is not affected, but no backup would be left.',
 unrecorded:'DockNest does not know yet whether it can restore this backup automatically. The next backup records it.',
 kit_admin:'This depends on the recovery kit. Ask an administrator.',
};

const risksOf=(row,now,admin=true)=>row.risks.map(risk=>RISKS[risk.code](risk,row,now,admin));
export const linesOf=(row,options={})=>row.result==='unknown'&&row.reason!=='kept'?[...reasonOf(row,options),...risksOf(row,options.now,options.admin)]:reasonOf(row,options);
function reasonOf(row,{storage=false,admin=true,scanShown=false,now=Date.now()}){
 if(row.reason==='kit')return ['Opening this backup needs a recovery kit, and DockNest knows of none outside this machine.','Save a new kit to storage outside this machine on the Self Backup page, then check again.'];
 if(FIXED[row.reason])return [FIXED[row.reason]];
 const names=storesOf(row),stores=list(names),are=plural(names.length,'is','are');
 if(row.why==='hidden')return [`DockNest cannot tell whether this backup is still on ${stores}.`,`The sign-in app of ${names[0]} changed after this backup. Check by hand that the file is there.`];
 if(row.reason==='place')return [`DockNest cannot tell whether ${stores} ${are} ${storage?'separate':'on this machine'}.`,...(row.why!=='scan'?[STEPS[row.why](names[0])]:scanShown?[]:[admin?SCAN:ASK_SCAN])];
 if(row.reason==='unchecked')return [`DockNest could not check the backup on ${stores}.`,admin?'Run the storage check on the Storage page, then check again.':'Ask an administrator to run the storage check.'];
 const kept=storage?`Another backup is on ${stores}, from ${age(row.backup.capturedAt,now)}.`:`Backed up ${age(row.backup.capturedAt,now)}. Kept on ${stores}.`;
 if(row.result==='recoverable')return [storage?kept:`${kept} Restore tested ${age(row.test.at,now)}${row.recovery?.stale?', not recent':''}.`];
 return [kept,...risksOf(row,now,admin)];
}

export const countLine=(counts,storage)=>[[counts.recoverable,'recoverable'],[counts.atRisk,'at risk'],...(storage?[]:[[counts.lost,'lost']]),[counts.unknown,'unknown']].map(([n,word])=>n+' '+word).join(', ');

export function noticeOf(data){
 if(data.dockNest==='here')return {title:'DockNest itself',lines:['DockNest runs on this server, so you would lose it too. Backups open only with the recovery kit and its passphrase. DockNest cannot see whether you saved them elsewhere.']};
 if(data.dockNest==='unknown')return {title:'DockNest itself',lines:['DockNest could not confirm which machine it runs on. If it is this one, you also need the recovery kit and its passphrase.',DOCK_STEPS[data.dockNestWhy]]};
 if(data.main==='default')return {title:'This is your main destination',lines:['New backups fail until you choose another main destination.']};
 if(data.main==='chosen')return {title:'This is the main destination of some apps',lines:['New backups of those apps fail until you choose another main destination.']};
 return null;
}

export const orderNotes=(links,admin)=>links==='never'||links==='damaged'
 ?[admin?'Links between these apps are not known. Scan this server for a better order.':'Links between these apps are not known. Ask an administrator to scan this server.']
 :['A suggestion from linked apps, databases first. Check it before you rely on it.',...(links==='partial'?['This order may be incomplete.']:[])];

export const removedLine=n=>n>0?` ${count(n,'removed app')} ${plural(n,'is','are')} not listed.`:'';
export const unsureLine=n=>`${count(n,'app')} on other servers may also keep ${plural(n,'its','their')} backups on this machine. Check by hand where ${plural(n,'it keeps','they keep')} them.`;

export function failureOf(error){
 if(error?.status===404)return {title:'This was removed.',again:false};
 if(error?.status===429)return {title:'Too many checks. Try again in a minute.',again:true};
 return {title:'This could not be checked.',again:true};
}
