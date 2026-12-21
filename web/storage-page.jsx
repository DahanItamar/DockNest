import React,{useCallback,useState} from 'react';
import {StorageReport,useStorageReport} from './storage-report.jsx';
import {StorageTargets} from './storage-targets.jsx';
import {ServerCleanup} from './server-cleanup.jsx';
import {StorageCheck,useStorageCheck} from './storage-check/StorageCheck.jsx';

export function StoragePage({api,Field,sites,policies,servers=[],storageCheck=null,onChanged,onOpenSites,onSessionExpired}) {
 const [stamp,setStamp]=useState(0),refreshAll=useCallback(()=>setStamp(value=>value+1),[]);
 const {report,error}=useStorageReport(api,onSessionExpired,stamp),check=useStorageCheck(api,onSessionExpired,storageCheck,stamp);
 const shared={...check,reload:async()=>refreshAll()};
 const changed=useCallback(async()=>{await onChanged?.();refreshAll();},[onChanged,refreshAll]);
 const usage=Object.fromEntries((report?.storages||[]).map(storage=>[storage.id,storage.bytes]));
 return <div className="sr-root"><StorageReport report={report} error={error} onOpenSites={onOpenSites}/><StorageCheck api={api} check={shared} onSessionExpired={onSessionExpired}/><StorageTargets api={api} Field={Field} sites={sites} policies={policies} usage={usage} checks={check.view?.targets} onChanged={changed} onSessionExpired={onSessionExpired}/><ServerCleanup api={api} servers={servers} onSessionExpired={onSessionExpired}/></div>;
}
