'use strict';
// Personal single-file synchronization. No credentials or records are embedded in the app.
const SyncCore = (() => {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const iterations = 600000;
  const canonical = value => JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
  const b64 = bytes => { let s=''; for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192)); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(s),c=>c.charCodeAt(0));
  const snapshot = d => ({schema:d.schema,inventory:d.inventory,builds:d.builds,build_parts:d.build_parts,notes:d.notes,nextId:d.nextId});
  const hash = async d => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(canonical(snapshot(d))))),n=>n.toString(16).padStart(2,'0')).join('');
  async function key(pass,salt,usage){
    const material=await crypto.subtle.importKey('raw',enc.encode(pass),'PBKDF2',false,['deriveKey']);
    return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations},material,{name:'AES-GCM',length:256},false,[usage]);
  }
  async function seal(value,pass,purpose){
    const salt=crypto.getRandomValues(new Uint8Array(16)), iv=crypto.getRandomValues(new Uint8Array(12));
    const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode('pc-flip-v1:'+purpose)},await key(pass,salt,'encrypt'),enc.encode(JSON.stringify(value)));
    return {format:1,kdf:'PBKDF2-SHA256',iterations,cipher:'AES-256-GCM',purpose,salt:b64(salt),iv:b64(iv),ciphertext:b64(new Uint8Array(ciphertext))};
  }
  async function unseal(blob,pass,purpose){
    if(!blob || blob.format!==1 || blob.kdf!=='PBKDF2-SHA256'||blob.iterations!==iterations||blob.cipher!=='AES-256-GCM'||blob.purpose!==purpose||typeof blob.ciphertext!=='string')throw new Error('Unsupported encrypted file. Nothing was changed.');
    const salt=unb64(blob.salt),iv=unb64(blob.iv);if(salt.length!==16||iv.length!==12)throw new Error('Invalid encrypted file.');
    try {return JSON.parse(dec.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:enc.encode('pc-flip-v1:'+purpose)},await key(pass,salt,'decrypt'),unb64(blob.ciphertext))));}
    catch{throw new Error('Could not decrypt. Check the sync passphrase. Nothing was changed.');}
  }
  const empty = d => d.nextId===1 && ['inventory','builds','build_parts','notes'].every(k=>d[k].length===0);
  function decision({local,remote,base,isEmpty}){
    if(remote===null) return base?'missing':'push';
    if(local===remote)return 'equal';
    if(base){if(local===base)return 'pull';if(remote===base)return 'push';return 'conflict';}
    return isEmpty?'pull':'conflict';
  }
  return {canonical,b64,unb64,snapshot,hash,seal,unseal,empty,decision};
})();

const Sync = (() => {
  const vaultKey='pc-flip-sync-vault-v1', repoKey='pc-flip-sync-repo-v1', trustKey='pc-flip-sync-trust-v1';
  let session=null, busy=false, timer, conflict=null, lastRecovery=null;
  const el=id=>document.getElementById(id);
  const prefsRecord='sync-preferences-v2';let prefs={},prefsReady=false,lastUnlock='',lastAttempt='',lastMessage='';
  const syncKey=k=>k===vaultKey||k===repoKey||k===trustKey||k.startsWith('pc-flip-sync-base-v1:')||k.startsWith('pc-flip-experimental-base-v1:');
  async function prefsTx(mutator){const db=await database();return new Promise((resolve,reject)=>{const tx=db.transaction('data',mutator?'readwrite':'readonly'),store=tx.objectStore('data'),req=store.get(prefsRecord);let out,err;req.onsuccess=()=>{try{out=req.result||{};if(mutator){mutator(out);store.put(out,prefsRecord);}}catch(e){err=e;tx.abort();}};tx.oncomplete=()=>resolve(out);tx.onabort=tx.onerror=()=>reject(err||tx.error||Error('Could not save sync preferences.'));});}
  async function loadPrefs(){const legacy={};try{for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k&&syncKey(k))legacy[k]=localStorage.getItem(k);}}catch{}prefs=await prefsTx(v=>{for(const [k,x] of Object.entries(legacy))if(!Object.hasOwn(v,k))v[k]=x;});prefsReady=true;try{for(const k of Object.keys(legacy))localStorage.removeItem(k);}catch{}}
  function read(key){return prefs[key]??null;}
  async function changePrefs(changes){if(!prefsReady)throw Error('Sync preference storage unavailable. Local data retained.');prefs=await prefsTx(v=>Object.assign(v,changes));}
  async function store(key,val){await changePrefs({[key]:val});return true;}
  async function forget(key){await changePrefs({[key]:null});}
  function diagnostics(){el('syncDiagnostics').textContent=`Credential storage: ${prefsReady?'IndexedDB':'unavailable'} · Device trust: ${trusted()?'enabled':'disabled'} · Last unlock: ${lastUnlock||'not recorded this session'} · Last sync attempt: ${lastAttempt||'not attempted'} · Status: ${lastMessage||'not checked'}`;}
  function trusted(){try{const t=JSON.parse(read(trustKey)||'null');return t&&typeof t.repo==='string'&&typeof t.pass==='string'&&t.pass.length>=16?t:null;}catch{return null;}}
  async function saveTrust(s){
    const vault=await SyncCore.seal({repo:s.repo,token:s.token},s.pass,'credential-vault');
    await changePrefs({[vaultKey]:JSON.stringify(vault),[trustKey]:JSON.stringify({repo:s.repo,pass:s.pass})});
    el('syncRemember').checked=true;
  }
  const metaKey=s=>'pc-flip-sync-base-v1:'+s.repo.toLowerCase()+':'+s.branch;
  function meta(s){try{return JSON.parse(read(metaKey(s))||'null');}catch{return null;}}
  async function stamp(s,hash){await store(metaKey(s),JSON.stringify({hash,time:new Date().toISOString()}));}
  function status(msg){el('syncStatus').textContent=msg;lastMessage=msg;diagnostics();}
  function controls(){
    el('syncConnect').disabled=busy||!!session||!prefsReady;
    el('syncDisconnect').disabled=busy||!session;
    el('syncNow').disabled=busy||(!session&&!trusted());
    el('syncRepo').disabled=busy||!!session;
    el('syncToken').disabled=busy||!!session;
    el('syncPass').disabled=busy||!!session;
    el('syncRemember').disabled=busy||!!session;
    el('syncForget').disabled=busy||!!session||(!read(vaultKey)&&!read(trustKey));
    el('syncTrust').disabled=busy||!prefsReady;diagnostics();
    if(session)el('syncTrust').checked=!!trusted();
    el('syncResolve').hidden=!conflict;
    for(const id of ['syncKeepLocal','syncUseCloud','syncExportLocal','syncExportCloud'])el(id).disabled=busy||!conflict;
    el('syncRecovery').hidden=!lastRecovery;
    el('syncState').textContent=session?(trusted()?'Trusted device — automatic sync enabled':'Unlocked for this session'):read(vaultKey)?'Locked — enter sync passphrase':'Not connected';
    const m=session?.branch?meta(session):null;
    el('syncLast').textContent=m?.time?'Last synchronized: '+new Date(m.time).toLocaleString():'Last synchronized: not recorded for this session';
  }
  async function api(s,path,options={}){
    const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),18000);
    try{return await fetch('https://api.github.com/repos/'+s.repo.split('/').map(encodeURIComponent).join('/')+path,{method:options.method||'GET',headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+s.token,'X-GitHub-Api-Version':'2022-11-28',...(options.body?{'Content-Type':'application/json'}:{})},body:options.body?JSON.stringify(options.body):undefined,cache:'no-store',redirect:'error',signal:controller.signal});}
    catch{throw new Error('GitHub is unreachable. Your data remains local.');}finally{clearTimeout(timeout);}
  }
  async function verify(s){
    const r=await api(s,'');if(!r.ok)throw new Error('Cannot access repository. Check the name, token permissions and expiration ('+r.status+').');
    const j=await r.json();if(j.private!==true||j.visibility!=='private'||String(j.full_name).toLowerCase()!==s.repo.toLowerCase())throw new Error('Sync requires the exact private data repository.');
    if(!j.default_branch)throw new Error('Initialize the private repository with a README first.');
    if(s.branch&&s.branch!==j.default_branch)throw new Error('The repository default branch changed. Reconnect to review the new branch.');
    s.branch=j.default_branch;
  }
  const path='/contents/tracker.enc.json';
  async function remote(s){
    const r=await api(s,path+'?ref='+encodeURIComponent(s.branch));
    if(r.status===404)return null;
    if(!r.ok)throw new Error('Could not read cloud data ('+r.status+'). Check the token.');
    const j=await r.json();if(j.type!=='file'||j.encoding!=='base64'||typeof j.sha!=='string'||typeof j.content!=='string')throw new Error('Unexpected cloud file. Nothing was changed.');
    const envelope=JSON.parse(new TextDecoder().decode(SyncCore.unb64(j.content)));
    const data=validateBackup(await SyncCore.unseal(envelope,s.pass,'tracker-data'));
    return {data:SyncCore.snapshot(data),sha:j.sha,hash:await SyncCore.hash(data)};
  }
  async function push(s,d,previous){
    validateBackup(d);
    const encrypted=JSON.stringify(await SyncCore.seal(d,s.pass,'tracker-data'));
    const bytes=new TextEncoder().encode(encrypted);if(bytes.length>900000)throw new Error('Encrypted snapshot is too large for this sync implementation. Export a local backup.');
    const body={message:'Update encrypted tracker snapshot',content:SyncCore.b64(bytes),branch:s.branch,...(previous?{sha:previous.sha}:{})};
    const r=await api(s,path,{method:'PUT',body});
    if(r.status===409||r.status===422)throw new Error('Cloud changed during synchronization. Check again before continuing.');
    if(!r.ok)throw new Error('Could not write cloud data ('+r.status+'). Check Contents: Read and write.');
  }
  function canPull(){return el('partFormPanel').classList.contains('hidden') && !el('notesPage').classList.contains('active') && !['Saving...','Save failed'].includes(el('noteSaveStatus').textContent);}
  const current=()=>transact(d=>SyncCore.snapshot(d));
  async function pull(data,expected){
    if(!canPull())throw new Error('Cloud changes are ready. Finish editing the part or note, then sync again.');
    const view=el('mainView');view.inert=true;
    try{
      await transact(d=>{if(!canPull()||SyncCore.canonical(SyncCore.snapshot(d))!==SyncCore.canonical(expected))throw new Error('Local data changed during sync. Try again.');Object.assign(d,data);},true);
      state.selectedBuildId=null;state.selectedNoteId=null;state.selectedInventoryIds.clear();state.inventorySelectMode=false;
      clearTimeout(state.saveTimer);el('noteTitle').value='';el('noteBody').value='';el('noteSaveStatus').textContent='Saved';
      await loadAll();
    }finally{view.inert=false;}
  }
  function schedule(delay=3000){clearTimeout(timer);if(session||trusted())timer=setTimeout(()=>run(),delay);}
  async function exclusive(fn){
    if(busy)return;busy=true;controls();
    try{if(navigator.locks?.request)await navigator.locks.request('pc-flip-sync',{ifAvailable:true},async lock=>{if(lock){prefs=await prefsTx();await fn();}else status('Another app window is synchronizing. Try again shortly.');});else await fn();}
    catch(e){status(e?.message||'Synchronization failed. Local data retained.');}
    finally{busy=false;controls();}
  }
  async function performCore(){
    const s=session;if(!s)return;
    if(!navigator.onLine){status('Offline — changes remain on this device.');return;}
    if(document.visibilityState==='hidden')return;
    if(!canPull()){status('Sync paused while editing a part or note.');return;}
    status('Checking private repository…');await verify(s);
    const local=await current();validateBackup(local);const lh=await SyncCore.hash(local);
    const cloud=await remote(s),base=meta(s)?.hash||null;
    const action=SyncCore.decision({local:lh,remote:cloud?.hash??null,base,isEmpty:SyncCore.empty(local)});
    if(action==='missing'){conflict=null;status('Cloud snapshot is missing. Sync stopped to protect your data. Restore it from GitHub history or reconnect to a new private repository.');return;}
    if(action==='conflict'){conflict={local,lh,cloud};status('Both copies differ. No data overwritten. Resolve the conflict below.');return;}
    conflict=null;
    if(action==='push'){if(SyncCore.canonical(await current())!==SyncCore.canonical(local))throw new Error('Local data changed during sync. Try again.');await push(s,local,cloud);await stamp(s,lh);status('Local changes uploaded (encrypted).');}
    else if(action==='pull'){await pull(cloud.data,local);await stamp(s,cloud.hash);status('Cloud changes downloaded.');}
    else{await stamp(s,lh);status('Up to date.');}
  }
  // Independent encrypted snapshot and baseline; core records are never touched here.
  const expPath='/contents/experimental.enc.json';
  let expConflict=null;
  const expMeta=s=>'pc-flip-experimental-base-v1:'+s.repo.toLowerCase()+':'+s.branch;
  const expHash=async d=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(SyncCore.canonical(d)))),n=>n.toString(16).padStart(2,'0')).join('');
  function expStatus(message){el('expSyncStatus').textContent=message;el('expSyncResolve').hidden=!expConflict;}
  async function expStamp(s,h){await store(expMeta(s),h);}
  async function expRemote(s){
    const r=await api(s,expPath+'?ref='+encodeURIComponent(s.branch));if(r.status===404)return null;if(!r.ok)throw Error('Experimental download failed ('+r.status+').');
    const j=await r.json();if(j.type!=='file'||j.encoding!=='base64'||typeof j.sha!=='string'||typeof j.content!=='string')throw Error('Invalid experimental cloud file.');
    const d=Experimental.validate(await SyncCore.unseal(JSON.parse(new TextDecoder().decode(SyncCore.unb64(j.content))),s.pass,'experimental-data'));
    return {data:d,sha:j.sha,hash:await expHash(d)};
  }
  async function expPush(s,d,cloud){
    Experimental.validate(d);const bytes=new TextEncoder().encode(JSON.stringify(await SyncCore.seal(d,s.pass,'experimental-data')));if(bytes.length>900000)throw Error('Experimental snapshot too large. Export a backup.');
    const r=await api(s,expPath,{method:'PUT',body:{message:'Update encrypted experimental snapshot',content:SyncCore.b64(bytes),branch:s.branch,...(cloud?{sha:cloud.sha}:{})}});if(!r.ok)throw Error('Experimental upload failed ('+r.status+'); retry sync.');
  }
  async function performExperimental(){
    const s=session;if(!s||!Experimental.isReady()||!navigator.onLine||document.visibilityState==='hidden')return;
    await verify(s);const local=await Experimental.current(),lh=await expHash(local),cloud=await expRemote(s),base=read(expMeta(s));
    const action=SyncCore.decision({local:lh,remote:cloud?.hash??null,base,isEmpty:Experimental.isEmpty(local)});
    if(action==='missing'){expConflict=null;expStatus('Experimental cloud file missing; restore from GitHub history. Local data retained.');return;}
    if(action==='conflict'){expConflict={local,lh,cloud};expStatus('Experimental conflict — both copies retained. Choose a copy in Settings.');return;}
    expConflict=null;
    if(action==='push'){if(await expHash(await Experimental.current())!==lh)throw Error('Experimental records changed; retry sync.');await expPush(s,local,cloud);await expStamp(s,lh);}
    else if(action==='pull'){await Experimental.replaceFromCloud(cloud.data,local);await expStamp(s,cloud.hash);}
    else await expStamp(s,lh);
    expStatus('Experimental data synchronized · '+new Date().toLocaleTimeString());
  }
  async function perform(){
    lastAttempt=new Date().toLocaleString();diagnostics();try{await performCore();}catch(e){status(e.message||'Core sync failed.');}
    try{await performExperimental();}catch(e){expStatus(e.message||'Experimental sync failed.');}
  }
  async function resolveExperimental(choice){
    if(!session||!expConflict||busy)return;
    if(!confirm('Use the '+choice+' experimental copy? Both current copies will be saved for recovery.'))return;
    await exclusive(async()=>{try{
      const s=session,c=expConflict;await verify(s);const local=await Experimental.current(),cloud=await expRemote(s);
      if(!cloud||cloud.sha!==c.cloud.sha||await expHash(local)!==c.lh)throw Error('Experimental copies changed; sync again before resolving.');
      await Experimental.recovery({saved_at:new Date().toISOString(),local,cloud:cloud.data});el('expSyncRecovery').hidden=false;
      if(choice==='device'){if(await expHash(await Experimental.current())!==c.lh)throw Error('Local experimental data changed.');await expPush(s,local,cloud);await expStamp(s,c.lh);}
      else{await Experimental.replaceFromCloud(cloud.data,local);await expStamp(s,cloud.hash);}
      expConflict=null;expStatus('Experimental conflict resolved. Recovery copies available.');
    }catch(e){expStatus(e.message);}});
  }
  const run=()=>{if(!busy){if(session)return exclusive(perform);if(trusted())return autoUnlock();}};
  async function connect(){
    await exclusive(async()=>{
      const repo=el('syncRepo').value.trim();const pass=el('syncPass').value;let token=el('syncToken').value.trim();
      if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)||repo.split('/').some(x=>x==='.'||x==='..'))throw new Error('Enter owner/repository.');
      if(repo.toLowerCase()==='kleadbutt/pc-flip-tracker-local')throw new Error('Use a separate private data repository, not the application repository.');
      if(pass.length<16)throw new Error('Use a unique sync passphrase of at least 16 characters.');
      if(!token){const saved=read(vaultKey);if(!saved)throw new Error('Enter a fine-grained GitHub token.');const v=await SyncCore.unseal(JSON.parse(saved),pass,'credential-vault');if(v.repo.toLowerCase()!==repo.toLowerCase())throw new Error('Saved credential is for another repository. Enter its token.');token=v.token;}
      if(!token.startsWith('github_pat_'))throw new Error('Use a fine-grained GitHub personal access token.');
      const candidate={repo,token,pass,branch:null};await verify(candidate);
      if(el('syncTrust').checked){await saveTrust(candidate);}else if(el('syncRemember').checked){const vault=await SyncCore.seal({repo,token},pass,'credential-vault');await changePrefs({[trustKey]:null,[vaultKey]:JSON.stringify(vault)});}else{await changePrefs({[trustKey]:null,[vaultKey]:null});}
      await store(repoKey,repo);session=candidate;lastUnlock=new Date().toLocaleString();el('syncToken').value='';el('syncPass').value='';await perform();
    });
  }
  async function autoUnlock(){
    if(!trusted()||session)return;
    await exclusive(async()=>{
      const t=trusted();if(!t||session)return;
      try{
        const saved=read(vaultKey);if(!saved)throw new Error('Saved token missing.');
        const v=await SyncCore.unseal(JSON.parse(saved),t.pass,'credential-vault');
        if(v.repo.toLowerCase()!==t.repo.toLowerCase()||!v.token.startsWith('github_pat_'))throw new Error('Saved credentials do not match.');
        session={repo:t.repo,token:v.token,pass:t.pass,branch:null};
        el('syncRepo').value=t.repo;el('syncTrust').checked=true;lastUnlock=new Date().toLocaleString();
      }catch{status('Automatic unlock failed; saved trust retained. Retry or enter your credentials again.');return;}
      await perform();
    });
  }
  async function changeTrust(){
    if(!el('syncTrust').checked){await exclusive(async()=>{await forget(trustKey);status('Device trust disabled. Next launch requires your passphrase.');});return;}
    el('syncRemember').checked=true;
    if(!session)return;
    await exclusive(async()=>{await saveTrust(session);status('Device trusted. Sync will unlock automatically next time.');});
  }
  async function disconnect(){if(busy)return;await exclusive(async()=>{await forget(trustKey);el('syncTrust').checked=false;session=null;conflict=null;expConflict=null;expStatus('Experimental sync locked.');clearTimeout(timer);el('syncToken').value='';el('syncPass').value='';status('Locked. Local inventory is still available.');});}
  function download(data,name){const a=document.createElement('a');const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}
  async function recoveryStore(value){const db=await database();return new Promise((resolve,reject)=>{const tx=db.transaction('data','readwrite');tx.objectStore('data').put(value,'syncRecovery');tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(new Error('Could not preserve recovery copies. Conflict not resolved.'));});}
  async function recoveryLoad(){const db=await database();return new Promise((resolve,reject)=>{const tx=db.transaction('data','readonly');const req=tx.objectStore('data').get('syncRecovery');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
  async function resolveConflict(choice){
    if(!conflict||!session)return;
    if(!confirm(choice==='local'?'Keep this device’s copy as the shared version? Both current copies will be saved locally for recovery.':'Replace this device’s records with the cloud copy? Both current copies will be saved locally for recovery.'))return;
    await exclusive(async()=>{
      const s=session,c=conflict;await verify(s);const d=await current(),cloud=await remote(s);
      if(!cloud||cloud.sha!==c.cloud.sha||await SyncCore.hash(d)!==c.lh)throw new Error('A copy changed. Check for updates to the data again before resolving.');
      const copies={saved_at:new Date().toISOString(),local:d,cloud:cloud.data};await recoveryStore(copies);lastRecovery=copies;
      if(choice==='local'){if(SyncCore.canonical(await current())!==SyncCore.canonical(d))throw new Error('Local data changed. Try again.');await push(s,d,cloud);await stamp(s,c.lh);}
      else{await pull(cloud.data,d);await stamp(s,cloud.hash);}
      conflict=null;status('Conflict resolved. Both prior copies are available under Recovery.');
    });
  }
  async function init(){
    try{await loadPrefs();}catch(e){status('Could not load saved sync settings. '+e.message);}
    el('syncRepo').value=read(repoKey)||'KLeadbutt/PC-Flip-Tracker-Data';el('syncRemember').checked=true;
    el('syncConnect').onclick=connect;el('syncDisconnect').onclick=disconnect;el('syncNow').onclick=run;
    el('syncTrust').checked=!!trusted();el('syncTrust').onchange=changeTrust;
    el('syncForget').onclick=()=>exclusive(async()=>{await changePrefs({[trustKey]:null,[vaultKey]:null});el('syncTrust').checked=false;status('Saved encrypted credential removed from this device.');});
    el('syncKeepLocal').onclick=()=>resolveConflict('local');el('syncUseCloud').onclick=()=>resolveConflict('cloud');
    el('syncExportLocal').onclick=()=>{if(conflict)download(conflict.local,'pc-flip-conflict-local.json');};
    el('syncExportCloud').onclick=()=>{if(conflict)download(conflict.cloud.data,'pc-flip-conflict-cloud.json');};
    el('syncRecovery').onclick=()=>{if(lastRecovery)download(lastRecovery,'pc-flip-recovery-copies.json');};
    recoveryLoad().then(r=>{lastRecovery=r;controls();}).catch(()=>{});
    el('expSyncKeepLocal').onclick=()=>resolveExperimental('device');el('expSyncUseCloud').onclick=()=>resolveExperimental('cloud');el('expSyncRecovery').onclick=async()=>{try{const r=await Experimental.recovery();if(r)download(r,'pc-flip-experimental-recovery.json');}catch(e){expStatus(e.message);}};Experimental.recovery().then(r=>{el('expSyncRecovery').hidden=!r;}).catch(()=>{});window.addEventListener('experimental-data-changed',()=>schedule());window.addEventListener('tracker-data-changed',()=>schedule());window.addEventListener('online',()=>schedule(0));window.addEventListener('focus',()=>schedule(1000));document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')schedule(1000);});
    setInterval(()=>{if((session||trusted())&&document.visibilityState==='visible')run();},60000);controls();autoUnlock();
  }
  return {init};
})();
