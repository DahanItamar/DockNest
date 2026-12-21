import React,{useCallback} from 'react';
import {StorageReport,useStorageReport} from './storage-report.jsx';
import {StorageTargets} from './storage-targets.jsx';
import {ServerCleanup} from './server-cleanup.jsx';
import {StorageCheck,useStorageCheck} from './storage-check/StorageCheck.jsx';

export function StoragePage({api,Field,sites,policies,servers=[],storageCheck=null,onChanged,onOpenSites,onSessionExpired}) {
 const {report,error,reload:reloadReport}=useStorageReport(api,onSessionExpired),check=useStorageCheck(api,onSessionExpired,storageCheck);
 const refreshAll=useCallback(()=>Promise.all([reloadReport(),check.reload()]),[reloadReport,check.reload]);
 const shared={...check,reload:refreshAll};
 const changed=useCallback(async()=>{await onChanged?.();await refreshAll();},[onChanged,refreshAll]);
 const usage=Object.fromEntries((report?.storages||[]).map(storage=>[storage.id,storage.bytes]));
 return <div className="sr-root"><StorageReport report={report} error={error} onOpenSites={onOpenSites}/><StorageCheck api={api} check={shared} onSessionExpired={onSessionExpired}/><StorageTargets api={api} Field={Field} sites={sites} policies={policies} usage={usage} checks={check.view?.targets} onChanged={changed} onSessionExpired={onSessionExpired}/><ServerCleanup api={api} servers={servers} onSessionExpired={onSessionExpired}/></div>;
}
