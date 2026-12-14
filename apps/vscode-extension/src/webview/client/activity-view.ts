import { activityStatus, type ViewState, type WebviewToExtension } from "../messages.js";
/** Plain DOM only. Metadata is untrusted text; this view never authorizes or retries work. */
export function createActivityView(post: (message: WebviewToExtension) => void): { node: HTMLElement; render(state: ViewState): void } {
  const node = document.createElement("details");node.className="activity";node.open=false;
  const summary=document.createElement("summary");summary.textContent="Activity";
  const status=document.createElement("div");status.className="activity-status";status.setAttribute("role","status");
  const toolbar=document.createElement("div");toolbar.className="bar";toolbar.setAttribute("aria-label","Activity filters");
  const search=document.createElement("input");search.type="search";search.maxLength=200;search.placeholder="Find activity…";search.setAttribute("aria-label","Search activity metadata");
  const logs=document.createElement("button");logs.type="button";logs.textContent="Show Logs";logs.addEventListener("click",()=>post({type:"showLogs"}));
  const list=document.createElement("div");list.className="activity-list";list.setAttribute("aria-label","Recorded activity");
  const notice=document.createElement("div");notice.className="notice";
  const filters=["All","Issues","Approvals","Context"] as const;
  let filter:typeof filters[number]="All", current:ViewState|undefined,lastSignature="";
  const buttons=new Map<typeof filters[number],HTMLButtonElement>(),cards=new Map<string,HTMLDetailsElement>();
  const draw=()=>{
    if(!current)return;
    const items=current.activity,errors=items.filter(r=>r.status==="error").length;
    if (items.some(row => ["error", "warning", "waiting"].includes(row.status) && !cards.has(row.id))) node.open = true;
    const waiting = items.filter(row => row.status === "waiting").length;
    summary.textContent=`Activity · ${items.length} entries${errors?` · ${errors} errors`:""}${waiting?` · ${waiting} awaiting approval`:""}`;
    status.textContent=activityStatus(current);
    for(const [label,button] of buttons)button.setAttribute("aria-pressed",String(filter===label));
    const query=search.value.trim().toLowerCase();
    const visible=items.filter(row=>(filter==="All"||filter==="Issues"&&["error","warning","cancelled"].includes(row.status)||filter==="Approvals"&&row.category==="approval"||filter==="Context"&&row.category==="context")&&(!query||`${row.title} ${row.detail} ${row.runId??""}`.toLowerCase().includes(query)));
    const kept=new Set<string>();const atBottom=list.scrollTop+list.clientHeight>=list.scrollHeight-24;
    let previous: HTMLDetailsElement | null = null;
    for(const row of visible){
      kept.add(row.id);let card=cards.get(row.id);
      if(!card){card=document.createElement("details");cards.set(row.id,card);}
      const signature=JSON.stringify(row);
      if(card.dataset["signature"]!==signature){
        if(row.status==="error"&&card.dataset["status"]!=="error")card.open=true;
        card.dataset["signature"]=signature;card.dataset["status"]=row.status;card.className=`activity-card ${row.status}`;
        const heading=document.createElement("summary");
        const badge=document.createElement("span");badge.className="activity-badge";badge.textContent=row.status;
        const title=document.createElement("span");title.textContent=row.title;
        const time=document.createElement("time");time.dateTime=row.timestamp;const parsed=new Date(row.timestamp);time.textContent=Number.isFinite(parsed.getTime())?parsed.toLocaleTimeString():"Time unavailable";
        heading.append(badge,title,time);
        const detail=document.createElement("div");detail.className="activity-detail";detail.textContent=row.detail;
        const provenance=document.createElement("div");provenance.className="notice";provenance.textContent=row.eventId?`Saved event #${row.seq} · ${row.eventId}${row.runId?` · run ${row.runId}`:""}`:"Application diagnostic · retained for this app session";
        card.replaceChildren(heading,detail,provenance);
      }
      const expectedNext: ChildNode | null = previous ? previous.nextSibling : list.firstChild;
      if(expectedNext!==card)list.insertBefore(card,expectedNext);
      previous=card;
    }
    for(const [key,card]of cards)if(!kept.has(key)){card.remove();cards.delete(key);}
    if(atBottom)list.scrollTop=list.scrollHeight;
    notice.textContent=`${visible.length} shown. This is a bounded metadata view; saved events remain in session history.${current.historyWindowed?" Older activity is outside the current display window.":""}${items.length?"":" No recorded activity yet."}`;
  };
  for(const label of filters){const b=document.createElement("button");b.type="button";b.textContent=label;b.addEventListener("click",()=>{filter=label;draw();});buttons.set(label,b);toolbar.append(b);}
  search.addEventListener("input",draw);toolbar.append(search,logs);node.append(summary,status,toolbar,list,notice);
  return {node,render(state){current=state;const signature=JSON.stringify([state.activity,state.activeRun,state.modelLabel,state.runtime.status,state.historyWindowed]);if(signature!==lastSignature){lastSignature=signature;draw();}}};
}
