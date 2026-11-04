// E6-03 experimental ownership layer. Factories own partial allocations until return.
export class ResourceError extends Error {constructor(code,message){super(message);this.code=code;}}
const abortError=()=>new DOMException('Resource interest was released','AbortError');
export class ResourceLeaseCache {
 #entries=new Map(); #factory; #estimate; #maxEntries; #maxBytes; #maxPending;
 #bytes=0; #reserved=0; #inFlight=0; #clock=0; #closed=false; #cleanupFailures=0;
 constructor(factory,{maxEntries=32,maxBytes=67108864,maxPending=6,estimateBytes=()=>0}={}) {
  if(!Number.isInteger(maxEntries)||maxEntries<1||!Number.isSafeInteger(maxBytes)||maxBytes<1||!Number.isInteger(maxPending)||maxPending<1||maxPending>64)throw new ResourceError('ResourceBudget','Invalid resource cache budgets');
  this.#factory=factory;this.#estimate=estimateBytes;this.#maxEntries=maxEntries;this.#maxBytes=maxBytes;this.#maxPending=maxPending;
 }
 #unreserve(entry){this.#reserved-=entry.reserved;entry.reserved=0;}
 #remove(entry){if(this.#entries.get(entry.key)===entry)this.#entries.delete(entry.key);}
 #dispose(entry){
  if(!entry.resource){this.#remove(entry);return;}
  entry.retiring=true;
  if(entry.resource.inUse?.())return; // Backend instances can outlive an accidentally released lease.
  try{entry.resource.dispose();}catch(error){this.#cleanupFailures++;throw error;}
  this.#bytes-=entry.resource.costBytes;entry.resource=undefined;entry.state='disposed';this.#remove(entry);
 }
 #discard(resource){try{resource.dispose();}catch(error){this.#cleanupFailures++;this.#closed=true;throw error;}}
 #admit(bytes,entries=0,exclude) {
  if(bytes>this.#maxBytes)throw new ResourceError('ResourceBudget','Single resource estimate/weight exceeds budget');
  while(this.#bytes+this.#reserved+bytes>this.#maxBytes||this.#entries.size+entries>this.#maxEntries){
   const victim=[...this.#entries.values()].filter(item=>item!==exclude&&item.state==='ready'&&item.refs===0&&!item.retiring&&!item.resource.inUse?.()).sort((a,b)=>a.touched-b.touched)[0];
   if(!victim)throw new ResourceError('ResourceBudget','Budget is pinned by live owners or pending work');this.#dispose(victim);
  }
 }
 acquire(key) {
  if(this.#closed)throw new ResourceError('CacheClosed','Cache is closed');
  if(typeof key!=='string'||!key.length||key.length>1024)throw new ResourceError('InvalidKey','Use a bounded explicit resource key');
  let entry=this.#entries.get(key);
  if(!entry){
   if(this.#inFlight>=this.#maxPending)throw new ResourceError('ConcurrencyBudget','Too many physical in-flight loads');
   const estimate=this.#estimate(key);if(!Number.isSafeInteger(estimate)||estimate<0)throw new ResourceError('ResourceBudget','Invalid conservative estimate');this.#admit(estimate,1);
   entry={key,refs:0,state:'pending',controller:new AbortController(),reserved:estimate,touched:++this.#clock,retiring:false};
   this.#entries.set(key,entry);this.#reserved+=estimate;this.#inFlight++;
   entry.promise=Promise.resolve().then(()=>{entry.controller.signal.throwIfAborted();return this.#factory(key,entry.controller.signal);}).then(resource=>{
    this.#unreserve(entry);
    if(!resource||typeof resource.dispose!=='function'||!Number.isSafeInteger(resource.costBytes)||resource.costBytes<0||(resource.inUse!==undefined&&typeof resource.inUse!=='function')){if(typeof resource?.dispose==='function')this.#discard(resource);throw new ResourceError('ResourceContract','Factory must return value, integer costBytes and an idempotent disposer');}
    if(entry.retiring||this.#closed||entry.refs===0){this.#discard(resource);throw abortError();}
    try{this.#admit(resource.costBytes,0,entry);}catch(error){this.#discard(resource);throw error;}
    entry.resource=resource;entry.state='ready';this.#bytes+=resource.costBytes;return resource.value;
   }).catch(error=>{this.#remove(entry);entry.state='failed';throw error;}).finally(()=>{this.#unreserve(entry);this.#inFlight--;});
   // A released prefetch may have no remaining waiter; still keep rejection observable via lease.ready.
   entry.promise.catch(()=>{});
  }
  entry.refs++;entry.touched=++this.#clock;let released=false;
  const ready=entry.promise.then(value=>{if(released)throw abortError();return value;});ready.catch(()=>{});
  return {ready,release:()=>{
   if(released)return;released=true;entry.refs--;entry.touched=++this.#clock;
   if(entry.refs!==0)return;
   if(entry.state==='pending'){entry.retiring=true;entry.controller.abort();this.#remove(entry);}
   else if(entry.state==='ready'&&(this.#closed||entry.retiring))this.#dispose(entry);
  }};
 }
 close() {
  this.#closed=true;const errors=[];
  for(const entry of [...this.#entries.values()]){
   entry.retiring=true;
   if(entry.state==='pending'){entry.controller.abort();this.#remove(entry);}
   else if(entry.refs===0)try{this.#dispose(entry);}catch(error){errors.push(error);}
  }
  if(errors.length)throw new AggregateError(errors,'Resource cleanup failed; retained weights remain charged');
 }
 collect(){for(const entry of [...this.#entries.values()])if(entry.state==='ready'&&entry.refs===0&&(this.#closed||entry.retiring))this.#dispose(entry);}
 stats(){return{entries:this.#entries.size,pinned:[...this.#entries.values()].filter(entry=>entry.refs>0||entry.resource?.inUse?.()).length,retainedBytes:this.#bytes,reservedBytes:this.#reserved,pending:this.#inFlight,closed:this.#closed,cleanupFailures:this.#cleanupFailures};}
}
