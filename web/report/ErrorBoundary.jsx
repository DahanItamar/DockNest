import React from 'react';
import {ReportProblem,ReportProvider} from './ReportProblem.jsx';
import {buildAppErrorReport,errorName} from './builders.js';
import {StatusPage} from '../status-page.jsx';
import {RefreshCw} from '../icons.jsx';

export const ROUTE_IDS={Overview:'overview',Servers:'servers','Apps & Schedules':'sites',Backups:'backups',Jobs:'jobs',Audit:'audit',Maintenance:'maintenance',Storage:'storage','Self Backup':'self-backup','Update Center':'update-center',Access:'access','System health':'system-health'};
export const routeId=route=>ROUTE_IDS[route]||'other';

export class AppErrorBoundary extends React.Component{
 constructor(props){super(props);this.state={name:null}}
 static getDerivedStateFromError(error){return {name:errorName(error)}}
 componentDidCatch(){ }
 render(){
  if(this.state.name===null)return this.props.children;
  const {api,user}=this.props,route=routeId(this.props.route),area=this.props.area||'page',name=this.state.name;
  const build=(facts,opts)=>buildAppErrorReport({...facts,...opts,route,area,error:name});
  const page=<StatusPage code="500" level={area==='shell'?1:2} role="alert" className="rp-crash" title="This page stopped working" footnote="Unexpected app error · shares only the page name and the error type"
   actions={<button type="button" className="primary" onClick={()=>location.reload()}><RefreshCw size={18} stroke={1.75} aria-hidden="true"/>Reload page</button>} aside={<ReportProblem build={build} label="Report this problem" className="text status-link" summary="Unexpected app error"/>}>
   Your backups and settings are safe. Reload the page, or tell us what happened.
  </StatusPage>;
  return api?<ReportProvider api={api} user={user}>{page}</ReportProvider>:page;
 }
}
