import {looksLikeKey} from '../../shared/plain-text.js';
export const MAX_NOTE=4000;
export const HINT='Not for passwords; use the sealed login note. Notes are printed in the Recovery Guide and its copies on your backup storage.';
export const PRESETS=[['In 3 months',3],['In 6 months',6],['In a year',12]];
const pad=n=>String(n).padStart(2,'0');
export function addMonths(day,months){
 const [y,m,d]=day.split('-').map(Number),target=new Date(Date.UTC(y,m-1+months,1)),last=new Date(Date.UTC(target.getUTCFullYear(),target.getUTCMonth()+1,0)).getUTCDate();
 return target.getUTCFullYear()+'-'+pad(target.getUTCMonth()+1)+'-'+pad(Math.min(d,last));
}
export const dayLabel=day=>{const d=new Date(day+'T12:00:00');return Number.isNaN(d.getTime())?day:d.toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'})};
export const length=text=>[...String(text)].length;
export function problemWith({text,reviewBy,today,latest,kept}){
 if(length(text)>MAX_NOTE)return `Keep the note under ${MAX_NOTE.toLocaleString('en-US')} characters.`;
 if(looksLikeKey(text))return 'This looks like a private key. Keys do not belong in notes.';
 if(reviewBy&&!text.trim())return 'Write the note before choosing a review date.';
 if(reviewBy&&today&&reviewBy<today&&reviewBy!==kept)return 'Choose a review date from today on.';
 if(reviewBy&&latest&&reviewBy>latest)return 'Choose a review date within 5 years.';
 return '';
}
const checked=answer=>{if(!answer||typeof answer.note!=='object'||answer.note===null)throw new Error('The note could not be loaded.');return answer};
export function createNotesClient(api){
 const id=x=>encodeURIComponent(x);
 return {load:siteId=>api('/sites/'+id(siteId)+'/note').then(checked),save:(siteId,body)=>api('/sites/'+id(siteId)+'/note',body,'PUT').then(checked)};
}
