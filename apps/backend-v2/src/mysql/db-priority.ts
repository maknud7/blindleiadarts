import { AsyncLocalStorage } from "node:async_hooks";

export type DbPriority = "critical" | "normal" | "background";
const context = new AsyncLocalStorage<DbPriority>();
export function withDbPriority<T>(priority: DbPriority, work: () => T): T {
  return context.run(priority, work);
}
export function currentDbPriority(): DbPriority {
  return context.getStore() ?? "normal";
}

/** Classify existing operations, never a client-provided priority header. */
export function requestDbPriority(method: string, path: string): DbPriority {
  if (method === "POST" && (/\/scolia\/bridge\/(?:events|drain)$/.test(path) || /\/kiosks\/[^/]+\/scolia\/(?:visit|undo|fallback|resume|reset-phase|delete-throw|correct-throw)$/.test(path))) return "critical";
  if ((method === "POST" && /\/scolia\/bridge\/commands\/poll$/.test(path)) || (method === "GET" && /\/kiosks\/[^/]+\/scolia\/status$/.test(path))) return "background";
  if (method === "POST" && (
    /\/(?:kiosks\/[^/]+|scoring)\/(?:start-match|visit|correct-visit|undo|next-match|release-next-match)$/.test(path) ||
    /\/tournaments\/\d+\/(?:start|operations\/reconcile|operations\/matches\/\d+\/replace|playoffs\/reconcile)$/.test(path)
  )) return "critical";
  if (/\/(?:kiosks\/[^/]+\/(?:state|post-match|visit)|scoring\/visit)$/.test(path)) return "normal";
  if (method === "GET" && (
    /\/tournaments\/\d+\/projection-status$/.test(path) ||
    /\/(?:players\/\d+(?:\/.*)?|seasons\/\d+\/standings|matches\/\d+\/detail|me\/dashboard)$/.test(path) ||
    /\/clubs\/\d+\/(?:players|elo|rankings|statistics)(?:\/.*)?$/.test(path)
  )) return "background";
  return "normal";
}

const levels: Record<DbPriority,number> = {background:0,normal:1,critical:2};
const priorities: DbPriority[] = ["critical","normal","background"];
interface Waiter {
  priority: DbPriority;
  enqueuedAt: number;
  resolve: (release: () => void) => void;
  timer: NodeJS.Timeout;
}

/** Non-preemptive admission; FIFO within each effective priority, with aging.
 * Connection count and transaction boundaries remain unchanged. */
export class ConnectionAdmission {
  private active = 0;
  private readonly waiting: Waiter[] = [];
  private readonly stats = Object.fromEntries(priorities.map(p=>[p,{admitted:0,wait_ms_total:0,wait_ms_max:0,timeouts:0}])) as Record<DbPriority,{admitted:number;wait_ms_total:number;wait_ms_max:number;timeouts:number}>;
  constructor(private readonly limit:number, private readonly timeoutMs:number, private readonly agingMs=750, private readonly clock=()=>performance.now()) {}
  async acquire(priority:DbPriority=currentDbPriority()):Promise<()=>void>{
    const now=this.clock();
    if(this.active<this.limit){
      this.active++;
      this.note(priority,0);
      return this.releaseFactory();
    }
    return new Promise((resolve,reject)=>{
      const waiter:Waiter={priority,enqueuedAt:now,resolve,timer:setTimeout(()=>{
        const i=this.waiting.indexOf(waiter);
        if(i<0)return;
        this.waiting.splice(i,1);
        this.stats[priority].timeouts++;
        reject(new Error(`Backend v2 database connection capacity remained busy for ${this.timeoutMs} ms.`));
      },this.timeoutMs)};
      this.waiting.push(waiter);
    });
  }
  snapshot(){
    return {active:this.active,queued:this.waiting.length,aging_ms:this.agingMs,classes:Object.fromEntries(priorities.map(p=>{
      const s=this.stats[p];return [p,{admitted:s.admitted,queued:this.waiting.filter(w=>w.priority===p).length,timeouts:s.timeouts,average_wait_ms:s.admitted?Math.round(s.wait_ms_total/s.admitted):0,max_wait_ms:Math.round(s.wait_ms_max)}];
    }))};
  }
  private note(p:DbPriority,wait:number){
    const s=this.stats[p];s.admitted++;s.wait_ms_total+=wait;s.wait_ms_max=Math.max(s.wait_ms_max,wait);
  }
  private releaseFactory():()=>void{
    let released=false;
    return ()=>{
      if(released)return;
      released=true;
      const now=this.clock();
      let chosen=-1,best=-1;
      for(let i=0;i<this.waiting.length;i++){
        const w=this.waiting[i]!;
        const score=Math.min(2,levels[w.priority]+Math.floor(Math.max(0,now-w.enqueuedAt)/this.agingMs));
        if(score>best){best=score;chosen=i;}
      }
      if(chosen<0){this.active--;return;}
      const next=this.waiting.splice(chosen,1)[0]!;
      clearTimeout(next.timer);
      this.note(next.priority,Math.max(0,now-next.enqueuedAt));
      next.resolve(this.releaseFactory());
    };
  }
}


