'use strict';
const TABLES = ['inventory','builds','build_parts','notes'];
const emptyData = () => ({schema:1, inventory:[], builds:[], build_parts:[], notes:[], nextId:1});
let dbPromise;
function database(){
  return dbPromise ||= new Promise((resolve,reject)=>{
    const request=indexedDB.open('pc-flip-tracker-local',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('data');
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}
async function transact(fn,write=false){
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('data',write?'readwrite':'readonly');
    const store=tx.objectStore('data');
    const request=store.get('tracker'); let output, failure;
    request.onsuccess=()=>{try{const data=request.result||emptyData(); output=fn(data); if(write)store.put(data,'tracker');}catch(e){failure=e;tx.abort();}};
    tx.oncomplete=()=>{resolve(output);if(write)window.dispatchEvent(new Event("tracker-data-changed"));};
    tx.onabort=tx.onerror=()=>reject(failure||tx.error||new Error('Storage transaction failed'));
  });
}
function insertRow(data,table,payload){
  const row={...payload,id:data.nextId++,created_at:new Date().toISOString()}; data[table].push(row); return row;
}
class LocalQuery {
  constructor(table){if(!TABLES.includes(table))throw new Error('Unknown table');this.table=table;this.op='select';this.filters=[];}
  select(){return this;}
  insert(payload){this.op='insert';this.payload=payload;return this;}
  update(payload){this.op='update';this.payload=payload;return this;}
  delete(){this.op='delete';return this;}
  eq(k,v){this.filters.push(r=>r[k]===v);return this;}
  in(k,vs){this.filters.push(r=>vs.includes(r[k]));return this;}
  order(k,{ascending=true}={}){this.sort=[k,ascending];return this;}
  single(){this.one=true;return this;}
  then(resolve,reject){return this.run().then(resolve,reject);}
  async run(){try{const data=await transact(d=>{
    let rows=d[this.table].filter(r=>this.filters.every(f=>f(r)));
    if(this.op==='insert')rows=[insertRow(d,this.table,this.payload)];
    if(this.op==='update')rows.forEach(r=>Object.assign(r,this.payload));
    if(this.op==='delete')d[this.table]=d[this.table].filter(r=>!rows.includes(r));
    if(this.sort){const [k,asc]=this.sort;rows.sort((a,b)=>(a[k]>b[k]?1:a[k]<b[k]?-1:0)*(asc?1:-1));}
    if(this.one&&rows.length!==1)throw new Error('Expected exactly one record');
    return this.one?rows[0]:rows;
  },this.op!=='select');return {data,error:null};}catch(error){return {data:null,error};}}
}
const local = {from:table=>new LocalQuery(table)};
function validateBackup(d){
  if(!d||d.schema!==1||!TABLES.every(t=>Array.isArray(d[t])))throw new Error('Invalid or unsupported backup');
  let max=0; const allIds=new Set();
  for(const t of TABLES){for(const r of d[t]){if(!r||!Number.isSafeInteger(r.id)||r.id<1||allIds.has(r.id))throw new Error('Invalid record ID');allIds.add(r.id);max=Math.max(max,r.id);}}
  const str=(v)=>typeof v==='string'; const price=(v)=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
  for(const p of d.inventory)if(!str(p.name)||!str(p.category)||!str(p.source)||!price(p.price)||!Number.isSafeInteger(p.quantity)||p.quantity<1||!['In Stock','Used','Pending'].includes(p.status))throw new Error('Invalid inventory record');
  for(const b of d.builds)if(!str(b.name)||!price(b.sale_price))throw new Error('Invalid build');
  for(const n of d.notes)if(!str(n.title)||!str(n.body))throw new Error('Invalid note');
  const linked=new Set();
  for(const bp of d.build_parts){if(!d.builds.some(b=>b.id===bp.build_id)||!d.inventory.some(p=>p.id===bp.inventory_id&&p.status==='Used')||linked.has(bp.inventory_id))throw new Error('Invalid build link');linked.add(bp.inventory_id);}
  if(d.inventory.some(p=>p.status==='Used'&&!linked.has(p.id)))throw new Error('Unassigned used part');
  if(!Number.isSafeInteger(d.nextId)||d.nextId<=max)throw new Error('Invalid ID sequence');
  return d;
}
