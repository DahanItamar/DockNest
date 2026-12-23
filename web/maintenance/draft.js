import {maintenanceDefaultText} from '../../shared/maintenance-design.js';

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export const designKey=(scope,id)=>scope==='shared'?'shared':id?scope+'/'+id:'';
export function savedDesign(designs,key){
 if(!designs||!key)return null;
 if(key==='shared')return designs.shared;
 const [scope,id]=key.split('/');
 return designs.own.find(item=>item.scope===scope&&item.id===id)?.design??null;
}
export const emptyDraft=Object.freeze({draft:null,errors:Object.freeze({})});
export function viewDraft(state,key,saved){
 const edited=state.draft?.key===key?state.draft.design:null;
 return {design:edited??saved,dirty:Boolean(edited&&!same(edited,saved))};
}
export function languageChange(design,language){
 const [from,to]=language==='he'?[maintenanceDefaultText.en,maintenanceDefaultText.he]:[maintenanceDefaultText.he,maintenanceDefaultText.en];
 return {language,...(language!=='auto'&&design.title===from.title&&design.message===from.message?to:{})};
}
export function draftReducer(state,action){
 if(action.type==='edit'){
  const design=state.draft?.key===action.key?state.draft.design:action.saved;
  if(!design)return state;
  return {...state,draft:{key:action.key,design:{...design,...action.changes}},errors:Object.fromEntries(Object.entries(state.errors).filter(([name])=>!(name in action.changes)))};
 }
 if(action.type==='create')return {...state,draft:{key:action.key,design:{...action.from}},errors:{}};
 if(action.type==='undo')return emptyDraft;
 if(action.type==='failed')return {...state,errors:action.fields??{}};
 if(action.type==='saved')return state.draft?.key===action.key&&!same(state.draft.design,action.design)?{...state,errors:{}}:state.draft&&state.draft.key!==action.key?state:{...state,draft:null,errors:{}};
 return state;
}
