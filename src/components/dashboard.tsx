'use client';
import {useEffect,useState} from 'react';
import {ExternalLink,ArrowLeft} from 'lucide-react';
import type {Snapshot} from '@/lib/types';
import {LiveDashboard} from './live-dashboard';
import {PremiumApp} from './premium/app';
export function Dashboard({initial,section}:{initial:Snapshot;section:string}){
 const [live,setLive]=useState(false);
 useEffect(()=>{setLive(new URLSearchParams(window.location.search).get('workspace')==='live');},[]);
 if(live)return <div className="os-live"><button className="os-return-preview" onClick={()=>{setLive(false);window.history.replaceState(null,'',window.location.pathname);}}><ArrowLeft size={13}/>Return to UI preview</button><LiveDashboard initial={initial} section={section}/></div>;
 return <PremiumApp section={section} liveControl={<button onClick={()=>setLive(true)}><ExternalLink size={14}/>Open connected workspace</button>}/>;
}
