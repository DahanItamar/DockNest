import React from 'react';
import {StorageReport,useStorageReport} from './storage-report.jsx';
import {StorageTargets} from './storage-targets.jsx';
import {ServerCleanup} from './server-cleanup.jsx';
import {StorageCheck,useStorageCheck} from './storage-check/StorageCheck.jsx';

export function StoragePage({api,Field,sites,policies,servers=[],storageCheck=null,onChanged,onOpenSites,onSessionExpired}) {
 const {report,error}=useStorageReport(api,onSessionExpired),check=useStorageCheck(api,onSessionExpired,storageCheck);
 const usage=Object.fromEntries((report?.storages||[]).map(storage=>[storage.id,storage.bytes]));
 return <div className="sr-root"><StorageReport report={report} error={error} onOpenSites={onOpenSites}/><StorageCheck api={api} check={check} onSessionExpired={onSessionExpired}/><StorageTargets api={api} Field={Field} sites={sites} policies={policies} usage={usage} checks={check.view?.targets} onChanged={onChanged} onSessionExpired={onSessionExpired}/><ServerCleanup api={api} servers={servers} onSessionExpired={onSessionExpired}/></div>;
}
