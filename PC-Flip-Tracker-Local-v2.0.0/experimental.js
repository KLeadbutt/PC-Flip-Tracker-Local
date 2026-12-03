'use strict';
// Experimental workspace uses a separate IndexedDB record. It never modifies core records; its encrypted sync is separate.
const Experimental = (() => {
  const key='experimental-v1';
  const empty=()=>({schema:1,capital:0,goal:0,reserved:0,expenses:[],plans:[],saleDates:{},observations:[]});
  let data=empty(), ready=false, working=false, enabled=false;
  const el=id=>document.getElementById(id), esc=v=>escapeHtml(v), amt=v=>money(v), round=v=>Math.round((v+Number.EPSILON)*100)/100;
  const isAmount=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1e9;
  const isDate=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
  const validText=v=>typeof v==='string'&&v.length<=500;
  const id=()=>crypto.randomUUID();
  function validate(d){
    if(!d||d.schema!==1||![d.capital,d.goal,d.reserved].every(isAmount)||!['expenses','plans','observations'].every(k=>Array.isArray(d[k]))||!d.saleDates||typeof d.saleDates!=='object'||Array.isArray(d.saleDates))throw Error('Invalid experimental backup.');
    const ids=new Set();for(const k of ['expenses','plans','observations'])for(const r of d[k]){if(!r||!validText(r.id)||!r.id||ids.has(r.id))throw Error('Invalid record ID.');ids.add(r.id);}
    for(const e of d.expenses)if(!validText(e.name)||!validText(e.category)||!isAmount(e.amount)||!isDate(e.date))throw Error('Invalid expense.');
    for(const o of d.observations)if(!validText(o.name)||!validText(o.source)||!isAmount(o.price)||!isDate(o.date))throw Error('Invalid price observation.');
    for(const p of d.plans)if(!validText(p.name)||!isAmount(p.target)||!Array.isArray(p.parts)||p.parts.some(x=>!x||!Number.isSafeInteger(x.id)||x.id<1||!validText(x.name)||!validText(x.created)||!isAmount(x.price)||!Number.isSafeInteger(x.qty)||x.qty<1||x.qty>100000))throw Error('Invalid build plan.');
    for(const [k,v] of Object.entries(d.saleDates))if(!/^\d+\|/.test(k)||!isDate(v))throw Error('Invalid sale date.');
    return d;
  }
  async function storage(fn,write=false){
    const db=await database();return new Promise((resolve,reject)=>{const tx=db.transaction('data',write?'readwrite':'readonly'),store=tx.objectStore('data'),req=store.get(key);let out,err;req.onsuccess=()=>{try{const d=req.result||empty();out=fn(d);if(write)store.put(validate(out),key);}catch(e){err=e;tx.abort();}};tx.oncomplete=()=>resolve(out);tx.onerror=tx.onabort=()=>reject(err||tx.error||Error('Experimental storage failed.'));});
  }
  function status(s){el('expStatus').textContent=s;}
  async function save(fn){if(working||!ready)return;working=true;try{data=await storage(d=>{fn(d);return d;},true);render();status('Saved on this device.');window.dispatchEvent(new Event('experimental-data-changed'));}catch(e){status(e.message);}finally{working=false;}}
  function number(id){const raw=el(id).value.trim(),n=Number(raw);if(!raw||!isAmount(n))throw Error('Enter a valid nonnegative amount.');return round(n);}
  function text(id){const s=el(id).value.trim();if(!s||!validText(s))throw Error('Enter a description (up to 500 characters).');return s;}
  function date(id){const s=el(id).value;if(!isDate(s)||s>today())throw Error('Enter a valid date no later than today.');return s;}
  const saleKey=b=>`${b.id}|${b.created_at||b.created_date||''}`;
  function saleRows(){return state.builds.filter(b=>Number(b.sale_price)>0).map(b=>({id:b.id,key:saleKey(b),name:b.name,created:b.created_date||'',date:data.saleDates[saleKey(b)]||'',revenue:Number(b.sale_price),cost:buildCost(b.id)}));}
  function metrics(inventory, sales, expenses, capital, reserved){
    const spent=inventory.filter(p=>p.status!=='Pending').reduce((s,p)=>s+lineCost(p),0), stock=inventory.filter(p=>p.status==='In Stock').reduce((s,p)=>s+lineCost(p),0), pending=inventory.filter(p=>p.status==='Pending').reduce((s,p)=>s+lineCost(p),0), revenue=sales.reduce((s,b)=>s+b.revenue,0), soldCost=sales.reduce((s,b)=>s+b.cost,0), expense=expenses.reduce((s,e)=>s+e.amount,0), cash=capital+revenue-spent-expense;return {spent,stock,pending,revenue,soldCost,expense,cash,available:cash-reserved,profit:revenue-soldCost-expense};
  }
  function row(name,sub,value,action=''){return `<div class="exp-row"><div><strong>${esc(name)}</strong><small>${esc(sub)}</small></div><div class="exp-right"><strong>${esc(value)}</strong>${action}</div></div>`;}
  function removeButton(kind,id){return `<button type="button" class="danger" data-exp-delete="${esc(kind)}" data-id="${esc(id)}">Remove</button>`;}
  function list(id,rows,emptyText){el(id).innerHTML=rows.join('')||`<p class="muted">${esc(emptyText)}</p>`;}
  function render(){if(!ready||!enabled)return;
    const sales=saleRows(), m=metrics(state.inventory,sales,data.expenses,data.capital,data.reserved);
    for(const [k,v] of Object.entries({expCash:m.cash,expAvailable:m.available,expStock:m.stock,expPending:m.pending,expNet:m.profit,expExpenseTotal:m.expense,expRevenue:m.revenue,expGross:m.revenue-m.soldCost}))el(k).textContent=amt(v);
    el('expFundProgress').max=data.goal||1;el('expFundProgress').value=Math.min(data.reserved,data.goal||1);el('expFundSummary').textContent=`${amt(data.reserved)} reserved of ${amt(data.goal)} goal · ${amt(Math.max(0,data.goal-data.reserved))} remaining`;
    el('expRoi').textContent=m.soldCost+m.expense>0?`${(100*m.profit/(m.soldCost+m.expense)).toFixed(1)}%`:'—';
    const times=sales.filter(b=>isDate(b.date)&&isDate(b.created)&&b.date>=b.created).map(b=>(Date.parse(b.date)-Date.parse(b.created))/86400000);el('expDays').textContent=times.length?`${(times.reduce((a,b)=>a+b,0)/times.length).toFixed(1)} days`:'—';
    const months={};for(const b of sales){if(!b.date)continue;const k=b.date.slice(0,7);months[k]??={revenue:0,profit:0,count:0};months[k].revenue+=b.revenue;months[k].profit+=b.revenue-b.cost;months[k].count++;}for(const e of data.expenses){const k=e.date.slice(0,7);months[k]??={revenue:0,profit:0,count:0};months[k].profit-=e.amount;}
    list('expMonths',Object.keys(months).sort().reverse().map(k=>row(k,`${months[k].count} sales · Revenue ${amt(months[k].revenue)}`,amt(months[k].profit))), 'Add sale dates or expenses to see monthly totals.');
    el('expUndated').textContent=`${sales.filter(b=>!b.date).length} sale(s) without a recorded sale date; excluded from monthly results.`;
    list('expSales',sales.map(b=>row(b.name,`${b.date||'Sale date not set'} · Cost ${amt(b.cost)} · Sold ${amt(b.revenue)}`,amt(b.revenue-b.cost),`<button type="button" data-exp-sale="${b.id}">Sale date</button>`)), 'No completed sales recorded.');
    list('expExpenses',[...data.expenses].sort((a,b)=>b.date.localeCompare(a.date)).map(e=>row(e.name,`${e.date} · ${e.category}`,amt(e.amount),removeButton('expenses',e.id))), 'No extra expenses recorded.');
    const candidates=state.inventory.filter(p=>['In Stock','Pending'].includes(p.status));
    const choices=el('expPlanChoices');const selected=new Map([...choices.querySelectorAll('input[data-part]')].map(x=>[x.dataset.part,{checked:x.checked,qty:choices.querySelector(`input[data-qty="${x.dataset.part}"]`)?.value}]));
    choices.innerHTML=candidates.map(p=>`<label class="exp-choice"><input type="checkbox" data-part="${p.id}" ${selected.get(String(p.id))?.checked?'checked':''}><span>${esc(p.name)}<small>${esc(p.status)} · ${amt(p.price)} ea · ${qtyOf(p)} available/planned</small></span><input aria-label="Quantity for ${esc(p.name)}" type="number" min="1" max="${qtyOf(p)}" step="1" value="${esc(selected.get(String(p.id))?.qty||'1')}" data-qty="${p.id}"></label>`).join('')||'<p class="muted">No stock or pending parts yet.</p>';
    list('expPlans',data.plans.map(p=>{const cost=p.parts.reduce((s,x)=>s+x.qty*x.price,0);const lines=p.parts.map(x=>{const live=candidates.find(z=>z.id===x.id&&(z.created_at||'')===x.created);return `${x.qty} × ${x.name} (${live?live.status+(qtyOf(live)<x.qty?' / insufficient quantity':'')+(Number(live.price)!==x.price?' / price changed':''):'no longer available'})`;}).join(' · ');return row(p.name,`${lines} · Estimated cost ${amt(cost)} · Target ${amt(p.target)}`,`Est. ${amt(p.target-cost)}`,removeButton('plans',p.id));}), 'No build plans yet.');
    const q=el('expHistorySearch').value.trim().toLowerCase();const purchases=state.inventory.filter(p=>p.status!=='Pending'&&(!q||`${p.name} ${p.source}`.toLowerCase().includes(q))).sort((a,b)=>String(b.acquired_date||'').localeCompare(String(a.acquired_date||'')));
    list('expPurchases',purchases.map(p=>row(p.name,`${p.acquired_date||'Date unknown'} · ${p.source||'Source unknown'} · Qty ${qtyOf(p)} · ${p.status}`,`${amt(p.price)} ea`)), 'No matching purchases.');
    list('expObservations',[...data.observations].filter(o=>!q||`${o.name} ${o.source}`.toLowerCase().includes(q)).sort((a,b)=>b.date.localeCompare(a.date)).map(o=>row(o.name,`${o.date} · ${o.source||'Source unknown'}`,`${amt(o.price)} ea`,removeButton('observations',o.id))), 'No manual price observations.');
  }
  function setEnabled(value){enabled=value;el('experimentalToggle').checked=value;el('experimentalNav').hidden=!value;document.querySelector('.bottom-nav').classList.toggle('experimental-enabled',value);if(!value&&el('experimentalPage').classList.contains('active'))showPage('dashboardPage');if(value)render();try{localStorage.setItem('pc-flip-experimental-enabled',value?'1':'0');}catch{status('Could not save mode preference.');}}
  function fillCapital(){el('expCapital').value=data.capital;el('expGoal').value=data.goal;el('expReserved').value=data.reserved;}
  async function init(){
    try{enabled=localStorage.getItem('pc-flip-experimental-enabled')==='1';}catch{}
    setEnabled(enabled);el('experimentalToggle').addEventListener('change',e=>setEnabled(e.target.checked));
    try{data=await storage(d=>validate(d));ready=true;fillCapital();render();}catch(e){status('Could not load experimental records: '+e.message);return;}
    for(const x of ['expExpenseDate','expObservationDate'])el(x).value=today();
    function form(id,fn){el(id).addEventListener('submit',e=>{e.preventDefault();try{fn();}catch(err){status(err.message);}});}
    form('expCapitalForm',()=>{const capital=number('expCapital'),goal=number('expGoal'),reserved=number('expReserved');save(d=>Object.assign(d,{capital,goal,reserved}));});
    form('expExpenseForm',()=>{const e={id:id(),name:text('expExpenseName'),category:el('expExpenseCategory').value,amount:number('expExpenseAmount'),date:date('expExpenseDate')};save(d=>d.expenses.push(e));el('expExpenseName').value='';el('expExpenseAmount').value='';});
    form('expPlanForm',()=>{const name=text('expPlanName'),target=number('expPlanTarget'),parts=[...el('expPlanChoices').querySelectorAll('input[data-part]:checked')].map(x=>{const p=state.inventory.find(z=>z.id===Number(x.dataset.part)),qty=Number(el('expPlanChoices').querySelector(`input[data-qty="${x.dataset.part}"]`).value);if(!p||!['In Stock','Pending'].includes(p.status)||!Number.isSafeInteger(qty)||qty<1||qty>qtyOf(p))throw Error('Check selected part quantities.');return {id:p.id,name:p.name,created:p.created_at||'',qty,price:Number(p.price)};});if(!parts.length)throw Error('Select at least one part.');save(d=>d.plans.push({id:id(),name,target,parts}));el('expPlanName').value='';el('expPlanTarget').value='';el('expPlanChoices').querySelectorAll('input[data-part]').forEach(x=>x.checked=false);});
    form('expObservationForm',()=>{const o={id:id(),name:text('expObservationName'),source:el('expObservationSource').value.trim(),price:number('expObservationPrice'),date:date('expObservationDate')};if(!validText(o.source))throw Error('Source is too long.');save(d=>d.observations.push(o));el('expObservationName').value='';el('expObservationPrice').value='';});
    el('expHistorySearch').addEventListener('input',render);
    el('experimentalPage').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.expDelete){const k=b.dataset.expDelete;if(!['expenses','plans','observations'].includes(k))return;if(confirm('Remove this experimental record?'))save(d=>{d[k]=d[k].filter(x=>x.id!==b.dataset.id);});}else if(b.dataset.expSale){const sale=saleRows().find(x=>x.id===Number(b.dataset.expSale));if(!sale)return;const v=prompt('Actual sale date (YYYY-MM-DD). Leave blank to clear:',sale.date||today());if(v===null)return;if(v!==''&&(!isDate(v)||v>today()||(isDate(sale.created)&&v<sale.created))){status('Enter a date between build creation and today.');return;}save(d=>{if(v)d.saleDates[sale.key]=v;else delete d.saleDates[sale.key];});}});
    el('expExport').addEventListener('click',()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=`pc-flip-experimental-${today()}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);status('Experimental backup exported.');});
    el('expImport').addEventListener('click',()=>el('expFile').click());el('expFile').addEventListener('change',async e=>{const f=e.target.files[0];e.target.value='';if(!f)return;try{const incoming=validate(JSON.parse(await f.text()));if(confirm('Replace experimental records on this device? Core inventory is unaffected.')){await save(d=>{Object.assign(d,incoming);});fillCapital();}}catch(err){status(err.message);}});
  }
  const current=()=>storage(d=>validate(d));
  function canPull(){return ready&&!working&&['expCapital','expGoal','expReserved'].every((k,i)=>Number(el(k).value)===[data.capital,data.goal,data.reserved][i]);}
  async function replaceFromCloud(incoming,expected){
    if(!canPull())throw Error('Save capital edits before downloading experimental changes.');
    working=true;
    try{data=await storage(d=>{if(SyncCore.canonical(d)!==SyncCore.canonical(expected))throw Error('Experimental data changed; retry sync.');return validate(incoming);},true);fillCapital();render();}finally{working=false;}
  }
  async function recovery(value){const db=await database();return new Promise((resolve,reject)=>{const tx=db.transaction('data',value?'readwrite':'readonly'),store=tx.objectStore('data');let result;if(value)store.put(value,'experimental-recovery-v1');else{const r=store.get('experimental-recovery-v1');r.onsuccess=()=>{result=r.result;};}tx.oncomplete=()=>resolve(result);tx.onabort=tx.onerror=()=>reject(Error('Experimental recovery storage failed.'));});}
  return {init,render,metrics,validate,current,replaceFromCloud,recovery,isReady:()=>ready,isEmpty:d=>SyncCore.canonical(d)===SyncCore.canonical(empty())};
})();
