import React from 'react';

export function DataTable({headers,caption,children,columns,numeric=[]}){
 const rows=React.Children.toArray(children).flatMap(row=>row.type===React.Fragment?React.Children.toArray(row.props.children):[row]);
 const fixed=Array.isArray(columns),num=index=>numeric.includes(index)?'num':undefined;
 return <div className={fixed?'table-wrap data-table-wrap':'table-wrap'}><table className={fixed?'data-table mobile-table':'mobile-table'} role="table">
  {caption&&<caption>{caption}</caption>}
  {fixed&&<colgroup>{columns.map((width,index)=><col key={index} style={width?{width}:undefined}/>)}</colgroup>}
  <thead role="rowgroup"><tr role="row">{headers.map((header,index)=><th scope="col" role="columnheader" className={num(index)} key={header}>{header}</th>)}</tr></thead>
  <tbody role="rowgroup">{rows.map(row=>React.cloneElement(row,{role:'row'},React.Children.map(row.props.children,(cell,index)=>React.cloneElement(cell,{'data-label':cell.props['data-label']??headers[index],role:'cell',className:[cell.props.className,num(index)].filter(Boolean).join(' ')||undefined}))))}</tbody>
 </table></div>;
}
