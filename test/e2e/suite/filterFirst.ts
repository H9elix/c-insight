import assert from "node:assert/strict";
import * as vscode from "vscode";
import { renderResultTreeWebview } from "../../../src/views/resultTreeWebview";
import { embeddedDocument, renderCombinedWebview } from "../../../src/combined/combinedWebview";

interface Inspection { selected?: string; focus?: string; query: string; rows: number }
const PROBE = String.raw`
window.addEventListener('message',async event=>{
  const m=event.data;if(m?.type!=='filterFirstProbe')return;
  const input=document.getElementById('filter');
  if(m.compositionStart)input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
  if(typeof m.query==='string'){input.focus();input.value=m.query;input.dispatchEvent(new Event('input',{bubbles:true}));}
  if(m.compositionEnd)input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
  if(m.key)input.dispatchEvent(new KeyboardEvent('keydown',{key:m.key,isComposing:!!m.isComposing,bubbles:true,cancelable:true}));
  await new Promise(requestAnimationFrame);
  filterFirstApi.postMessage({type:'filterFirstResult',request:m.request,result:{
    selected:document.querySelector('.row.selected')?.dataset.id,focus:document.activeElement?.id,
    query:input.value,rows:document.querySelectorAll('.row').length}});
});
filterFirstApi.postMessage({type:'filterFirstReady'});
`;

/** Shipped renderer in actual independent webviews and combined srcdoc frames. */
export async function verifyFilterFirst(): Promise<void> {
  const nonce = "filter-first-test", panels: vscode.WebviewPanel[] = [];
  const ready = new Set<string>(), pending = new Map<number,(value:Inspection)=>void>();
  const activations: Array<{surface:string;id:string;intent:string}> = [];
  let serial = 0;
  const receive = (surface:string,message:any) => {
    if(message.type==="filterFirstReady")ready.add(surface);
    if(message.type==="filterFirstResult"){pending.get(message.request)?.(message.result);pending.delete(message.request);}
    if(message.type==="activate")activations.push({surface,id:message.id,intent:message.intent});
  };
  const wait = async (condition:()=>boolean,reason:string) => {
    const until=Date.now()+15000;
    while(Date.now()<until){if(condition())return;await new Promise(resolve=>setTimeout(resolve,30));}
    assert.fail(`${reason}; ready=${JSON.stringify([...ready])}`);
  };
  const create = (title:string) => {
    const panel=vscode.window.createWebviewPanel("cInsight.filterFirstRegression",title,vscode.ViewColumn.Two,
      {enableScripts:true,retainContextWhenHidden:true});panels.push(panel);return panel;
  };
  const state = (role:string) => {
    const first={id:"first",label:"read_z",depth:role==="symbols"?1:0,parent:role==="symbols"?"parent":undefined,navigable:true};
    const second={...first,id:"second",label:"read_a"};
    const parent={id:"parent",label:"Container",depth:0,navigable:true,expandable:true};
    return {type:"state",rows:role==="symbols"?[parent]:[first,second],filterRows:role==="symbols"?[parent,first,second]:undefined};
  };
  const html = (role:string,cspSource:string) => {
    const rendered=renderResultTreeWebview({nonce,cspSource,iconsUri:"",label:role,collapseTitle:"Collapse",filterTitle:"Filter",
      expandTitle:"Expand",collapseNodeTitle:"Collapse",persistentFilter:true,selectFirstMatchOnFilter:true,trackInteraction:true});
    const bootstrap=`<script nonce="${nonce}">const filterFirstApi=acquireVsCodeApi();window.acquireVsCodeApi=()=>filterFirstApi;</script>`;
    return rendered.replace("<head>",`<head>${bootstrap}`).replace("</body>",`<script nonce="${nonce}">${PROBE}</script></body>`);
  };
  const probe = (panel:vscode.WebviewPanel,role:string|undefined,message:object):Promise<Inspection> => {
    const request=++serial;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(request);reject(new Error(`Filter probe timed out: ${role??panel.title}`));},5000);
      pending.set(request,value=>{clearTimeout(timer);resolve(value);});
      const inner={type:"filterFirstProbe",request,...message};
      void panel.webview.postMessage(role?{type:"panePost",role,generation:1,message:inner}:inner);
    });
  };
  const verify = async (panel:vscode.WebviewPanel,role:string|undefined,surface:string) => {
    panel.reveal(vscode.ViewColumn.Two,true);
    const before=activations.length;
    const first=await probe(panel,role,{query:"read_"});
    assert.equal(first.selected,"first","Keep current order, rather than introducing relevance/name sorting");
    assert.equal(first.focus,"filter");assert.equal(activations.length,before,"Typing must not activate a preview");
    const immediate=await probe(panel,role,{query:"read_a",key:"Enter"});
    assert.equal(immediate.selected,"second");
    await wait(()=>activations.length===before+1,"Immediate Enter did not reach the host");
    assert.deepEqual(activations.at(-1),{surface,id:"second",intent:"open"});
    await probe(panel,role,{query:"missing",key:"Enter"});assert.equal(activations.length,before+1);
    await probe(panel,role,{compositionStart:true,query:"read_",key:"Enter"});assert.equal(activations.length,before+1);
    await probe(panel,role,{compositionEnd:true});
    await probe(panel,role,{key:"Enter",isComposing:true});assert.equal(activations.length,before+1);
    await probe(panel,role,{key:"Enter"});
    await wait(()=>activations.length===before+2,"Post-composition Enter did not open");
    assert.equal(activations.at(-1)?.id,"first");
    console.log(`FILTER_FIRST: ${surface}: focus, first direct match, immediate Enter, no results, IME and no automatic activation passed.`);
  };
  try {
    for(const role of ["symbols","projectFiles"]){
      const native=create(`Filter ${role}`),surface=`native:${role}`;
      native.webview.onDidReceiveMessage(message=>{
        if(message.type==="ready")void native.webview.postMessage(state(role));
        receive(surface,message);
      });
      native.webview.html=html(role,native.webview.cspSource);
      await wait(()=>ready.has(surface),`Native filter page did not initialize: ${role}`);
      await verify(native,undefined,surface);
    }
    const combined=create("Combined filter keyboard");
    combined.webview.onDidReceiveMessage(message=>{
      if(message.type==="ready"){
        void combined.webview.postMessage({type:"layout",title:"Filters",hover:false,
          layout:{views:["symbols","projectFiles"],direction:"horizontal",ratios:[1,1]},
          panes:["symbols","projectFiles"].map(role=>({role,title:role,generation:1,actions:[],html:embeddedDocument(html(role,combined.webview.cspSource),nonce,1)}))});
      }
      if(message.type==="paneMessage"){
        if(message.message.type==="ready")void combined.webview.postMessage({type:"panePost",role:message.role,generation:1,message:state(message.role)});
        receive(`combined:${message.role}`,message.message);
      }
    });
    combined.webview.html=renderCombinedWebview(nonce,combined.webview.cspSource,"",{empty:"Empty"},true);
    for(const role of ["symbols","projectFiles"]){
      await wait(()=>ready.has(`combined:${role}`),`Combined filter page did not initialize: ${role}`);
      await verify(combined,role,`combined:${role}`);
    }
  } finally { panels.forEach(panel=>panel.dispose()); }
}

export async function run():Promise<void>{
  await vscode.extensions.getExtension("H9elix.c-insight")!.activate();
  await verifyFilterFirst();
}
