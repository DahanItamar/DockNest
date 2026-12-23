import React,{useState} from 'react';
import {ThemeButton} from '../brand.jsx';
import {Visitor} from './preview.jsx';
import {DeviceSwitch} from './Segment.jsx';

export function Canvas({device,onDevice,scheme,onScheme,narrow,...preview}){
 const [width,setWidth]=useState(0),dark=scheme==='dark';
 return <section className="mt-canvas" aria-label="Preview">
  <div className="mt-devices" style={width?{width}:undefined}><DeviceSwitch value={device} onChange={onDevice}/>{onScheme&&<ThemeButton dark={dark} label={dark?'Show in light':'Show in dark'} onClick={()=>onScheme(dark?'light':'dark')}/>}</div>
  <Visitor bounded={!narrow} device={device} onWidth={setWidth} {...preview}/>
 </section>;
}
