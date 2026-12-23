import React,{useState} from 'react';
import {RefreshCw} from '../icons.jsx';
import {AlertPanel,StatusLabel} from '../system.jsx';
import {failedIds,publishCounts,publishResults,publishSummary} from './model.js';

export function PublishDialog({Modal,feed,state,started,onClose}){
 const {apps,run,confirmed}=state,results=run?publishResults(run,apps,confirmed):null;
 const [asking,setAsking]=useState(()=>!results||!started&&!publishSummary(results).waiting),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const publish=async siteIds=>{
  setBusy(true);setError('');
  try{await feed.publish(siteIds);setAsking(false)}catch(failure){setError(failure.message)}
  setBusy(false);
 };
 const summary=results&&publishSummary(results);
 const title=asking||!results||run.length===apps.length?'Publish to all apps':run.length===1?'Publish to '+run[0].name:`Publish to ${run.length} apps`;
 return <Modal title={title} onClose={onClose}><div className="modal-body mt-dialog">
  {error&&<AlertPanel>{error}</AlertPanel>}
  {asking||!results?<><p className="mt-lead">{publishCounts(apps)}</p><div className="modal-foot"><button type="button" onClick={onClose}>Cancel</button><button type="button" className="primary" autoFocus disabled={busy} onClick={()=>publish(null)}>Publish</button></div></>:<>
   <div role="status" className="mt-progress"><b>{summary.waiting?`Publishing: ${summary.done} of ${summary.total} done`:summary.end}</b><progress max={summary.total} value={summary.done} aria-label="Publishing progress"/></div>
   <ul className="mt-results" tabIndex={0} aria-label="Result for each app">{results.map(result=><li key={result.siteId}><bdi dir="auto">{result.name}</bdi><StatusLabel state={result.state}>{result.text}</StatusLabel></li>)}</ul>
   <div className="modal-foot">{!summary.waiting&&summary.failed>0&&<button type="button" disabled={busy} onClick={()=>publish(failedIds(results))}><RefreshCw size={16} aria-hidden="true"/>Retry failed</button>}<button type="button" className="primary" autoFocus onClick={onClose}>{summary.waiting?'Close':'Done'}</button></div>
   {summary.waiting>0&&<p>Publishing goes on if you close this.</p>}</>}
 </div></Modal>;
}
