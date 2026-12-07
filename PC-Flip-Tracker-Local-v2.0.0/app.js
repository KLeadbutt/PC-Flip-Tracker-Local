
const APP_VERSION = "2.2.5-local";

let state = {
  inventory: [],
  builds: [],
  buildParts: [],
  notes: [],
  selectedBuildId: null,
  selectedNoteId: null,
  saveTimer: null,
  inventorySelectMode: false,
  selectedInventoryIds: new Set(),
};

const $ = (id) => document.getElementById(id);
const money = (value) => {
  const n = Number(value || 0);
  return n.toLocaleString(undefined, { style: "currency", currency: "USD" });
};
const today = () => { const d = new Date(); return [d.getFullYear(), String(d.getMonth()+1).padStart(2,"0"), String(d.getDate()).padStart(2,"0")].join("-"); };
const nowISO = () => new Date().toISOString();
const qtyOf = (part) => Math.max(1, parseInt(part?.quantity ?? 1, 10) || 1);
const lineCost = (part) => Number(part?.price || 0) * qtyOf(part);
const parseQty = (value) => { const n=Number(value); if(!Number.isSafeInteger(n)||n<1) throw new Error("Enter a positive whole-number quantity."); return n; };

async function init(){
  bindUI();
  try { await database(); await loadAll(); } catch(e){ alert('Local storage unavailable: '+e.message); return; }
  $("mainView").classList.remove("hidden");
  $("mobileVersion").textContent = `Mobile app version: v${APP_VERSION}`;
  showPage("dashboardPage");
  showLastBackup();
  await Experimental.init().catch(e=>{console.error("Experimental init failed",e);});
  Sync.init();
  registerServiceWorker();
  navigator.storage?.persist?.().catch(()=>{});
}

let swRegistration;
let applyingUpdate = false;
function updateStatus(message){
  $("updateStatus").textContent = message;
  $("applyUpdateBtn").hidden = !swRegistration?.waiting;
}
function showLastBackup(){
  try {
    const stamp = localStorage.getItem("pc-flip-last-backup-export");
    $("lastBackup").textContent = stamp ? "Last export initiated: " + new Date(stamp).toLocaleString() : "Last export: not recorded yet";
  } catch { $("lastBackup").textContent = "Last export: unavailable"; }
}
function recordBackup(){
  try { localStorage.setItem("pc-flip-last-backup-export", nowISO()); } catch {}
  showLastBackup();
}
async function applyUpdate(){
  if(!swRegistration?.waiting) return;
  try {
    await saveCurrentNoteNow();
    applyingUpdate = true;
    updateStatus("Applying update…");
    swRegistration.waiting.postMessage({type:"SKIP_WAITING"});
  } catch { applyingUpdate = false; updateStatus("Could not apply update. Try again after saving your work."); }
}
function registerServiceWorker(){
  if (!("serviceWorker" in navigator)) { updateStatus("Updates unavailable in this browser."); return; }
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (applyingUpdate) { applyingUpdate = false; window.location.reload(); }
  });
  navigator.serviceWorker.register("./service-worker.js", {updateViaCache:"none"}).then(reg => {
    swRegistration = reg;
    if(reg.waiting) updateStatus("Update ready. Apply it here, or close all app windows and reopen.");
    const watch = worker => {
      if (!worker) return;
      worker.addEventListener("statechange", () => {
        if(worker.state === "installed" && navigator.serviceWorker.controller) updateStatus("Update ready. Apply it here, or close all app windows and reopen.");
        if(worker.state === "redundant") updateStatus("Update could not be installed. Try again online.");
      });
    };
    watch(reg.installing);
    reg.addEventListener("updatefound", () => watch(reg.installing));
  }).catch(() => updateStatus("Update service unavailable. Try again online."));
}
async function checkForUpdates(){
  if(!swRegistration) { updateStatus("Update service not ready. Reopen the app online."); return; }
  if(!navigator.onLine) { updateStatus("You are offline. Try again when connected."); return; }
  $("checkUpdateBtn").disabled = true;
  try {
    updateStatus("Checking for updates…");
    await swRegistration.update();
    if(swRegistration.waiting) updateStatus("Update ready. Apply it here, or close all app windows and reopen.");
    else if(swRegistration.installing) updateStatus("Downloading update…");
    else updateStatus("No new update detected.");
  } catch { updateStatus("Could not check for updates. Try again online."); }
  finally { $("checkUpdateBtn").disabled = false; }
}

function bindUI(){
  document.querySelectorAll(".bottom-nav button").forEach(btn => {
    btn.addEventListener("click", () => showPage(btn.dataset.page));
  });

  $("partForm").addEventListener("submit", e => { e.preventDefault(); addPart(); });
  $("openPartForm").addEventListener("click", () => $("partFormPanel").classList.contains("hidden") ? openPartForm() : closePartForm());
  $("cancelPartForm").addEventListener("click", closePartForm);
  $("partCategory").addEventListener("change", () => renderPartSpecs({}));
  $("partSource").addEventListener("change", updateSourceField);
  $("partPending").addEventListener("change", updatePartFormButton);
  $("inventorySearch").addEventListener("input", renderInventory);
  $("toggleInventoryFilters").addEventListener("click", () => {
    const open = $("inventoryFilters").classList.toggle("hidden") === false;
    $("toggleInventoryFilters").setAttribute("aria-expanded", String(open));
    $("filterChevron").classList.toggle("open",open);
  });
  ["inventoryCategoryFilter","inventoryBrandFilter","inventoryStatusFilter","inventorySourceFilter","inventorySort"].forEach(id=>$(id).addEventListener("change",()=>{
    if(id==="inventoryCategoryFilter") inventorySpecSelection={};
    renderInventory();
  }));
  $("inventorySpecFilters").addEventListener("change",e=>{
    if(e.target.dataset.filterSpec){ inventorySpecSelection[e.target.dataset.filterSpec]=e.target.value; renderInventory(); }
  });
  $("clearInventoryFilters").addEventListener("click",()=>{
    ["inventoryCategoryFilter","inventoryBrandFilter","inventorySourceFilter"].forEach(id=>$(id).value="");
    $("inventoryStatusFilter").value="All"; $("inventorySort").value="newest"; inventorySpecSelection={}; renderInventory();
  });
  $("inventorySelectBtn").addEventListener("click", toggleInventorySelectMode);
  $("inventoryEditSelectedBtn").addEventListener("click", editSelectedInventory);
  $("inventoryBuildSelectedBtn").addEventListener("click", createBuildFromSelectedInventory);
  $("inventoryDeleteSelectedBtn").addEventListener("click", deleteSelectedInventory);

  $("newBuildForm").addEventListener("submit", e => {e.preventDefault(); createBuild();});
  $("newBuildName").addEventListener("input", () => { $("newBuildError").textContent=""; });
  $("buildSearchForm").addEventListener("submit", e=>{e.preventDefault();applyBuildSearch();});
  $("buildCpuFilter").addEventListener("change", refreshBuildSockets);
  $("clearBuildSearch").addEventListener("click", ()=>{resetBuildSearch();renderBuilds();});

  $("newNoteBtn").addEventListener("click", createNote);
  $("deleteNoteBtn").addEventListener("click", deleteNote);
  $("notesSearch").addEventListener("input", renderNotes);
  $("noteTitle").addEventListener("input", scheduleNoteSave);
  $("noteBody").addEventListener("input", scheduleNoteSave);

  $("checkUpdateBtn").addEventListener("click", checkForUpdates);
  $("applyUpdateBtn").addEventListener("click", applyUpdate);
  $("refreshBtn").addEventListener("click", loadAll);
  $("exportBtn").addEventListener("click", exportBackup);
  $("importBtn").addEventListener("click", () => $("backupFile").click());
  $("backupFile").addEventListener("change", importBackup);
}

async function loadAll(){
  const d = await transact(d=>d);
  state.inventory = d.inventory.sort((a,b)=>b.id-a.id);
  state.builds = d.builds.sort((a,b)=>b.id-a.id);
  state.buildParts = d.build_parts;
  state.notes = d.notes;
  renderAll();
}

function renderAll(){
  updateProfitAndDashboard();
  renderInventory();
  renderBuilds();
  renderNotes();
  Experimental.render();
}

function showPage(pageId){
  const titles = {
    experimentalPage:["Experimental","Try new features without changing your main workflow."],
    dashboardPage:["Dashboard","Your private, offline PC flipping tracker."],
    inventoryPage:["Inventory","Add parts while you are on the go."],
    buildsPage:["Builds","Track build cost, sale price, and profit."],
    notesPage:["Notes","Notepads saved on this device."],
    settingsPage:["Settings","Local storage and backups."]
  };
  document.querySelectorAll(".page").forEach(p => p.classList.remove("active"));
  $(pageId).classList.add("active");
  document.querySelectorAll(".bottom-nav button").forEach(b => b.classList.toggle("active", b.dataset.page === pageId));
  $("pageTitle").textContent = titles[pageId][0];
  $("pageSubtitle").textContent = titles[pageId][1];
  if(pageId==="experimentalPage") Experimental.render();
}

function updateProfitAndDashboard(){
  const spent = state.inventory.filter(p=>p.status!=="Pending").reduce((sum,p)=>sum+lineCost(p),0);
  const sales = state.builds.reduce((sum,b)=>sum+Number(b.sale_price||0),0);
  const inStockValue = state.inventory.filter(p=>p.status==="In Stock").reduce((sum,p)=>sum+lineCost(p),0);
  const profit = state.builds.filter(b=>Number(b.sale_price)>0).reduce((sum,b)=>sum+Number(b.sale_price)-buildCost(b.id),0);
  $("profitValue").textContent = money(profit);
  $("profitValue").style.color = profit >= 0 ? "var(--green)" : "var(--danger)";
  $("inventoryValue").textContent = money(inStockValue);
  $("totalSpent").textContent = money(spent);
  $("totalSales").textContent = money(sales);
  $("stockCount").textContent = state.inventory.filter(p=>p.status==="In Stock").reduce((sum,p)=>sum+qtyOf(p),0);

  const recent = [...state.inventory].slice(0,5).map(p => `<div class="mini-row"><span>${escapeHtml(p.name)} <em>Qty ${qtyOf(p)}${p.status === "Pending" ? " • Pending" : ""}</em></span><strong>${money(lineCost(p))}</strong></div>`).join("");
  $("recentActivity").innerHTML = recent || `<p class="muted">No parts yet.</p>`;
}

const PART_SPECS = {
  CPU: [["socket","Socket","AM4 / AM5 / LGA1700"]],
  GPU: [["vram","VRAM","8 GB / 16 GB"],["variant","Variant","FTW3 / TUF OC"]],
  Motherboard: [["socket","Socket","AM5"],["chipset","Chipset","B650 / B850"],["formFactor","Form factor","ATX / mATX"]],
  RAM: [["memoryType","Memory type","DDR4 / DDR5"],["capacity","Kit capacity","32 GB (2x16 GB)"],["speed","Speed","6000 MT/s"],["latency","CAS latency","CL30"]],
  Storage: [["capacity","Capacity","1 TB"],["interface","Interface / type","NVMe / SATA / HDD"]],
  PSU: [["wattage","Wattage","750 W"],["efficiency","Efficiency","80+ Gold"],["modularity","Modularity","Fully modular"]],
  Case: [["formFactor","Form factor","ATX / mATX"]],
  Cooler: [["coolerType","Type","Air / AIO"],["size","Size","360 mm"]],
  Fans: [["size","Size","120 mm"],["fanType","Type","PWM / RGB"]],
  Cables: [["connector","Connector / type","PCIe / SATA"]],
  "Full PC": [["cpu","CPU","Ryzen 5 5600X"],["gpu","GPU","RTX 3070"],["memory","RAM","32 GB"],["storage","Storage","1 TB"]]
};
let editingPartId = null;
function renderPartSpecs(values={}){
  const fields=PART_SPECS[$("partCategory").value] || [];
  $("partSpecs").innerHTML=fields.map(([key,label,placeholder])=>`<label>${label} (optional)<input data-spec="${key}" placeholder="${escapeHtml(placeholder)}" value="${escapeHtml(values[key]||"")}" /></label>`).join("");
}
function updatePartFormButton(){ $("addPartBtn").textContent=editingPartId!==null ? "Save Changes" : $("partPending").checked ? "Add Pending Purchase" : "Add Part"; }
const sourceDefaults=["Marketplace","eBay","Amazon","Newegg","Micro Center"];
function rememberedSources(){try{const rows=JSON.parse(localStorage.getItem("pc-flip-source-history")||"[]");return Array.isArray(rows)?rows.filter(x=>typeof x==="string"&&x.length<=500):[];}catch{return [];}}
function rememberSource(value){if(!value)return;try{localStorage.setItem("pc-flip-source-history",JSON.stringify([...new Set([value,...rememberedSources()])].slice(0,100)));}catch{}}
function updateSourceField(){const custom=$("partSource").value==="__custom__";$("partSourceCustomLabel").hidden=!custom;$("partSourceCustom").required=custom;}
function fillSources(part){const values=[...new Set([...sourceDefaults,...rememberedSources(),...state.inventory.map(p=>p.source).filter(Boolean),...(part?.source?[part.source]:[])])];const sel=$("partSource");sel.replaceChildren(...values.filter(v=>v!=="__custom__").map(v=>new Option(v,v)),new Option("Not specified",""),new Option("Other…","__custom__"));sel.value=part?part.source||"":"Marketplace";$("partSourceCustom").value="";updateSourceField();}
function openPartForm(part=null){
  editingPartId=part?.id ?? null;
  const category=part?.category || "Other";
  const select=$("partCategory");
  if(!Array.from(select.options).some(o=>o.value===category)) select.add(new Option(category,category));
  select.value=category;
  $("partBrand").value=part?.brand || "";
  $("partModel").value=part?.model ?? part?.name ?? "";
  $("partDetails").value=part?.details || "";
  $("partPrice").value=part?.price ?? "";
  $("partQty").value=part?.quantity ?? 1;
  $("partQty").disabled=part?.status==="Used";
  fillSources(part);
  $("partPending").checked=part?.status==="Pending";
  $("partPending").disabled=!!part;
  renderPartSpecs(part?.specs || {});
  $("partFormTitle").textContent=part ? "Edit Part" : "Add Part";
  $("partFormError").textContent="";
  updatePartFormButton();
  $("partFormPanel").classList.remove("hidden");
  $("openPartForm").setAttribute("aria-expanded","true");
  $("openPartForm").classList.add("is-open");
  $("partFormPanel").scrollIntoView({block:"nearest"});
}
function closePartForm(){
  editingPartId=null;
  $("partFormPanel").classList.add("hidden");
  $("openPartForm").setAttribute("aria-expanded","false");
  $("openPartForm").classList.remove("is-open");
}
function composePartName(brand,model,specs,details){
  const identity=brand && !model.toLowerCase().startsWith(brand.toLowerCase()+" ") && model.toLowerCase()!==brand.toLowerCase() ? brand+" "+model : model;
  return [identity,...Object.values(specs),details].filter(Boolean).join(" • ");
}
async function addPart(){
  const error=$("partFormError");error.textContent="";
  const btn=$("addPartBtn"); if(btn.disabled)return;
  try {
    const brand=$("partBrand").value.trim(), model=$("partModel").value.trim(), details=$("partDetails").value.trim();
    if(!model)throw new Error("Enter a model or part description.");
    const specs=Object.fromEntries(Array.from($("partSpecs").querySelectorAll("[data-spec]")).map(el=>[el.dataset.spec,el.value.trim()]).filter(([,v])=>v));
    const price=Number(String($("partPrice").value).replace(/[$,]/g,""));
    if(!Number.isFinite(price)||price<0)throw new Error("Enter a valid price.");
    const quantity=parseQty($("partQty").value||"1");
    const payload={category:$("partCategory").value,name:composePartName(brand,model,specs,details),brand,model,specs,details,price,quantity,source:($("partSource").value==="__custom__"?$("partSourceCustom").value:$("partSource").value).trim()};
    const id=editingPartId,pending=$("partPending").checked;
    btn.disabled=true;
    await transact(d=>{
      if(id===null)insertRow(d,"inventory",{...payload,acquired_date:pending?"":today(),status:pending?"Pending":"In Stock"});
      else {const p=d.inventory.find(p=>p.id===id);if(!p)throw new Error("Part no longer exists.");if(p.status==="Used")payload.quantity=p.quantity;Object.assign(p,payload);}
    },true);
    rememberSource(payload.source);closePartForm();await loadAll();
  }catch(e){error.textContent=e.message;}finally{btn.disabled=false;}
}

let inventorySpecSelection = {};
const filterKey = value => String(value ?? "").trim().toLowerCase();
const filterText = (a,b) => String(a??"").localeCompare(String(b??""),undefined,{numeric:true,sensitivity:"base"});
function filterOptions(rows, getter){
  const values=new Map();
  for(const row of rows){const label=String(getter(row)??"").trim();const key=filterKey(label);if(!values.has(key))values.set(key,label||"Not specified");}
  return [...values].sort((a,b)=>a[0]===""?1:b[0]===""?-1:filterText(a[1],b[1])).map(([key,label])=>[key===""?"missing":"value:"+key,label]);
}
function filterMatch(value,selected){return !selected || (selected==="missing"? !filterKey(value):selected==="value:"+filterKey(value));}
function fillFilter(select,rows,getter,allLabel,selected=select.value){
  const options=filterOptions(rows,getter);
  // Retain a selected value even if its last matching record was removed.
  if(selected&&!options.some(([key])=>key===selected))options.push([selected,selected==="missing"?"Not specified":selected.slice(6)]);
  select.replaceChildren(new Option(allLabel,""),...options.map(([key,label])=>new Option(label,key)));
  select.value=selected;
}
function inventoryFilterRows(parts,q,status,category,brand,source,specs,sort){
  const rows=parts.filter(p=> (!q||JSON.stringify(p).toLowerCase().includes(q)) && (status==="All"||p.status===status) && filterMatch(p.category,category) && filterMatch(p.brand,brand) && filterMatch(p.source,source) && Object.entries(specs).every(([key,value])=>filterMatch(p.specs?.[key],value)));
  const textSort=(a,b,key)=>{const av=key(a),bv=key(b);return (!filterKey(av)&&filterKey(bv)?1:filterKey(av)&&!filterKey(bv)?-1:filterText(av,bv))||b.id-a.id;};
  const comparators={newest:(a,b)=>b.id-a.id,oldest:(a,b)=>a.id-b.id,category:(a,b)=>textSort(a,b,p=>p.category),brand:(a,b)=>textSort(a,b,p=>p.brand),socket:(a,b)=>textSort(a,b,p=>p.specs?.socket),name:(a,b)=>textSort(a,b,p=>p.name),priceAsc:(a,b)=>a.price-b.price,priceDesc:(a,b)=>b.price-a.price,valueDesc:(a,b)=>lineCost(b)-lineCost(a),quantity:(a,b)=>qtyOf(b)-qtyOf(a)};
  return rows.sort(comparators[sort]||comparators.newest);
}
function renderInventory(){
  ensureInventorySelectionState();
  pruneInventorySelection();
  const parts=state.inventory;
  fillFilter($("inventoryCategoryFilter"),parts,p=>p.category,"All types");
  const category=$("inventoryCategoryFilter").value;
  const categoryRows=parts.filter(p=>filterMatch(p.category,category));
  fillFilter($("inventoryBrandFilter"),categoryRows,p=>p.brand,"All brands");
  fillFilter($("inventorySourceFilter"),categoryRows,p=>p.source,"All sources");
  const keys=new Map();
  if(category){for(const p of categoryRows)for(const [key,label] of PART_SPECS[p.category]||[])keys.set(key,label);}
  else {keys.set("socket","Socket type");for(const fields of Object.values(PART_SPECS))for(const [key,label] of fields)if(!keys.has(key)&&parts.some(p=>filterKey(p.specs?.[key])))keys.set(key,label);}
  const panel=$("inventorySpecFilters");panel.replaceChildren();
  for(const [key,label] of keys){
    const wrap=document.createElement("label");wrap.textContent=label;
    const select=document.createElement("select");select.dataset.filterSpec=key;
    fillFilter(select,categoryRows,p=>p.specs?.[key],"Any",inventorySpecSelection[key]||"");wrap.append(select);panel.append(wrap);
  }
  const specs=Object.fromEntries(Object.entries(inventorySpecSelection).filter(([key,value])=>keys.has(key)&&value));
  const status=$("inventoryStatusFilter").value,brand=$("inventoryBrandFilter").value,source=$("inventorySourceFilter").value,sort=$("inventorySort").value;
  const rows=inventoryFilterRows(parts,$("inventorySearch").value.trim().toLowerCase(),status,category,brand,source,specs,sort);
  const count=Number(!!category)+Number(!!brand)+Number(!!source)+Number(status!=="All")+Object.keys(specs).length+Number(sort!=="newest");
  $("filterCount").textContent=count?"("+count+")":"";
  $("toggleInventoryFilters").classList.toggle("filters-active",count>0);
  $("inventoryResults").textContent=`${rows.length} of ${parts.length} records`;

  const visibleIds=new Set(rows.map(p=>Number(p.id)));
  for(const id of state.selectedInventoryIds)if(!visibleIds.has(id))state.selectedInventoryIds.delete(id);
  const selectMode = state.inventorySelectMode;
  $("inventoryList").innerHTML = rows.map(p => {
    const isSelected = state.selectedInventoryIds.has(Number(p.id));
    const itemClick = selectMode ? ` onclick="toggleInventorySelection(${p.id})"` : "";
    return `
      <div class="item ${selectMode ? "selectable" : ""} ${isSelected ? "selected" : ""}"${itemClick}>
        <div class="item-top">
          ${selectMode ? `<div class="select-dot ${isSelected ? "checked" : ""}">${isSelected ? "✓" : ""}</div>` : ""}
          <div class="item-main">
            <div class="item-title">${escapeHtml(p.name)}</div>
            <div class="item-sub">${escapeHtml(p.category)} • ${p.status === "Pending" ? `<strong style="color:#fbbf24">Pending</strong>` : escapeHtml(p.status)} • Qty ${qtyOf(p)}${p.source ? " • " + escapeHtml(p.source) : ""}</div>
          </div>
          <div class="item-price"><small>${money(p.price)} ea</small><br>${money(lineCost(p))}</div>
        </div>
        ${selectMode ? "" : `
          <div class="item-actions">
            ${p.status === "Pending" ? `<button class="primary" onclick="event.stopPropagation(); resolvePending(${p.id},true)">Bought</button><button class="danger" onclick="event.stopPropagation(); resolvePending(${p.id},false)">Not Bought</button>` : ""}
            <button onclick="event.stopPropagation(); editPart(${p.id})">Edit</button>
            <button onclick="event.stopPropagation(); setPartQty(${p.id})">Set Qty</button>
            <button class="danger" onclick="event.stopPropagation(); deletePart(${p.id})">Delete</button>
          </div>`}
      </div>`;
  }).join("") || `<div class="card"><p class="muted">No inventory found.</p></div>`;

  updateInventorySelectionUI();
}

async function resolvePending(id,bought){
  const part=state.inventory.find(p=>p.id===id && p.status==="Pending");
  if(!part) return;
  let price=part.price;
  if(bought){
    const answer=prompt("Actual purchase price per unit:",price);
    if(answer===null)return;
    if(!answer.trim())return alert("Enter the actual purchase price.");
    price=Number(answer.replace(/[$,]/g,""));
    if(!Number.isFinite(price)||price<0)return alert("Enter a valid price.");
  }else if(!confirm("Remove this pending purchase?"))return;
  try{await transact(d=>{
    const p=d.inventory.find(p=>p.id===id && p.status==="Pending");
    if(!p)throw new Error("Purchase status changed; refresh and try again.");
    if(bought){p.status="In Stock";p.price=price;p.acquired_date=today();}
    else d.inventory=d.inventory.filter(p=>p.id!==id);
  },true);}catch(e){return alert(e.message);}
  await loadAll();
}

async function setPartQty(id){
  const part = state.inventory.find(p => Number(p.id) === Number(id));
  if(!part) return;
  if(part.status === "Used") return alert("Remove this part from its build before changing quantity.");
  const value = prompt(`Quantity for ${part.name}:`, qtyOf(part));
  if(value === null) return;
  const quantity = parseQty(value);
  const { error } = await local.from("inventory").update({ quantity }).eq("id", id);
  if(error) return alert(error.message);
  await loadAll();
}

async function deletePart(id){
  if(!confirm("Delete this part?")) return;
  try {await transact(d=>{d.build_parts=d.build_parts.filter(bp=>bp.inventory_id!==id);d.inventory=d.inventory.filter(p=>p.id!==id);},true);}catch(e){return alert(e.message);}
  await loadAll();
}

function ensureInventorySelectionState(){
  if(!(state.selectedInventoryIds instanceof Set)) state.selectedInventoryIds = new Set();
}

function selectedInventoryIds(){
  ensureInventorySelectionState();
  return Array.from(state.selectedInventoryIds).map(Number).filter(id => Number.isFinite(id));
}

function pruneInventorySelection(){
  ensureInventorySelectionState();
  const existing = new Set(state.inventory.map(p => Number(p.id)));
  selectedInventoryIds().forEach(id => {
    if(!existing.has(id)) state.selectedInventoryIds.delete(id);
  });
}

function toggleInventorySelectMode(){
  ensureInventorySelectionState();
  state.inventorySelectMode = !state.inventorySelectMode;
  if(!state.inventorySelectMode) state.selectedInventoryIds.clear();
  renderInventory();
}

function toggleInventorySelection(id){
  ensureInventorySelectionState();
  const numId = Number(id);
  if(state.selectedInventoryIds.has(numId)) state.selectedInventoryIds.delete(numId);
  else state.selectedInventoryIds.add(numId);
  renderInventory();
}

function updateInventorySelectionUI(){
  const count = selectedInventoryIds().length;
  const selectBtn = $("inventorySelectBtn");
  const bar = $("inventorySelectionBar");
  const countEl = $("inventorySelectionCount");
  const editBtn = $("inventoryEditSelectedBtn");
  const buildBtn = $("inventoryBuildSelectedBtn");
  const deleteBtn = $("inventoryDeleteSelectedBtn");

  if(selectBtn){
    selectBtn.textContent = state.inventorySelectMode ? "Cancel" : "Select";
    selectBtn.classList.toggle("active-select", state.inventorySelectMode);
  }

  if(countEl) countEl.textContent = `${count} selected`;
  if(bar) bar.classList.toggle("hidden", !state.inventorySelectMode || count === 0);
  if(editBtn) editBtn.disabled = count !== 1;
  if(buildBtn) buildBtn.disabled = !state.inventory.some(p=>state.selectedInventoryIds.has(Number(p.id)) && p.status === "In Stock");
  if(deleteBtn) deleteBtn.disabled = count === 0;
}

async function editSelectedInventory(){
  const ids = selectedInventoryIds();
  if(ids.length !== 1) return alert("Select one part to edit.");
  await editPart(ids[0]);
}

async function editPart(id){
  const part=state.inventory.find(p=>Number(p.id)===Number(id));
  if(!part)return alert("Part not found.");
  openPartForm(part);
}

async function deleteSelectedInventory(){
  const ids = selectedInventoryIds();
  if(!ids.length) return;

  const usedCount = state.inventory.filter(p => ids.includes(Number(p.id)) && p.status === "Used").length;
  const warning = usedCount ? `

${usedCount} selected part(s) are used in builds and will be removed from those builds too.` : "";
  if(!confirm(`Delete ${ids.length} selected part(s)?${warning}`)) return;

  try {await transact(d=>{d.build_parts=d.build_parts.filter(bp=>!ids.includes(bp.inventory_id));d.inventory=d.inventory.filter(p=>!ids.includes(p.id));},true);}catch(e){return alert(e.message);}
  state.selectedInventoryIds.clear();
  state.inventorySelectMode = false;
  await loadAll();
}

async function createBuildFromSelectedInventory(){
  const ids = selectedInventoryIds();
  if(!ids.length) return;

  const selectedParts = ids
    .map(id => state.inventory.find(p => Number(p.id) === Number(id)))
    .filter(Boolean);
  const inStockIds = selectedParts
    .filter(p => p.status === "In Stock" && qtyOf(p) > 0)
    .map(p => Number(p.id));

  if(!inStockIds.length) return alert("Select at least one in-stock part.");

  if(inStockIds.length !== ids.length){
    if(!confirm("Some selected parts are pending or already used. Create a build using only the in-stock selected parts?")) return;
  }

  const name = prompt("Build name:");
  if(!name || !name.trim()) return;

  const { data, error } = await local.from("builds").insert({
    name: name.trim(),
    created_date: today(),
    sale_price: 0
  }).select("id").single();

  if(error) return alert(error.message);

  for(const id of inStockIds){
    const ok = await addInventoryPartToBuild(data.id, id, true, false);
    if(ok) await loadAll();
  }

  state.selectedInventoryIds.clear();
  state.inventorySelectMode = false;
  await loadAll();
  resetBuildSearch();
  showPage("buildsPage");
  selectBuild(data.id, true);
}

async function createBuild(){
  const field=$("newBuildName"), button=$("newBuildBtn"), message=$("newBuildError");
  if(button.disabled) return;
  const name=field.value.trim();
  if(!name){message.textContent="Enter a build title.";field.focus();return;}
  button.disabled=true;button.textContent="Creating…";message.textContent="";
  try {
    const {data,error}=await local.from("builds").insert({name,created_date:today(),sale_price:0}).select().single();
    if(error) throw new Error(error.message);
    if(field.value.trim()===name) field.value="";
    resetBuildSearch();
    await loadAll();selectBuild(data.id,true);
  } catch(e){message.textContent=e.message||"Unable to create build.";}
  finally{button.disabled=false;button.textContent="Create New Build";}
}

function buildGroupKey(part){
  return [
    part?.category || "",
    part?.name || "",
    Number(part?.price || 0),
    part?.source || ""
  ].join("||").toLowerCase();
}

function sameStackablePart(a, b){
  return buildGroupKey(a) === buildGroupKey(b);
}

function getBuildPartGroups(buildId){
  const seenInventoryIds = new Set();
  const linkedRows = state.buildParts
    .filter(bp => Number(bp.build_id) === Number(buildId))
    .filter(bp => {
      const invId = Number(bp.inventory_id);
      if(seenInventoryIds.has(invId)) return false;
      seenInventoryIds.add(invId);
      return true;
    })
    .map(bp => ({ bp, part: state.inventory.find(p => Number(p.id) === Number(bp.inventory_id)) }))
    .filter(row => row.part);

  const groups = new Map();

  linkedRows.forEach(({ part }) => {
    const key = buildGroupKey(part);
    if(!groups.has(key)){
      groups.set(key, {
        ids: [],
        name: part.name || "Unnamed Part",
        category: part.category || "Part",
        source: part.source || "",
        price: Number(part.price || 0),
        qty: 0,
        subtotal: 0
      });
    }

    const group = groups.get(key);
    group.ids.push(Number(part.id));
    group.qty += qtyOf(part);
    group.subtotal += lineCost(part);
  });

  return Array.from(groups.values());
}

function buildCost(buildId){
  return getBuildPartGroups(buildId).reduce((sum, group) => sum + group.subtotal, 0);
}

const expandedBuilds = new Set();
const buildPickerState = new Map();
function pickerState(id){
  if(!buildPickerState.has(id))buildPickerState.set(id,{open:false,filters:false,q:'',category:'',brand:'',source:'',specs:{},sort:'newest'});
  return buildPickerState.get(id);
}
// Filters are view state only, never written to inventory or synchronized.
let appliedBuildSearch={cpu:'',socket:'',gpu:'',status:'',q:''};
function linkedBuildParts(id){
  const ids=new Set(state.buildParts.filter(bp=>Number(bp.build_id)===Number(id)).map(bp=>Number(bp.inventory_id)));
  return state.inventory.filter(p=>ids.has(Number(p.id)));
}
function normalizedSocket(value){return String(value||'').trim().toUpperCase().replace(/[\s-]+/g,'');}
function socketPlatform(s){return /^(AM[0-9]|FM[0-9]|TR[0-9]|STR|SP[0-9])/.test(s)?'AMD':/^LGA/.test(s)?'Intel':'';}
function processorBrand(text){if(/\bi[3579][ -]?\d/i.test(text))return 'Intel';return /\b(?:amd|ryzen|threadripper|athlon|epyc)\b/i.test(text)?'AMD':/\b(?:intel|core\s*(?:ultra|i[3579])|i[3579](?=[- ]?\d)|pentium|celeron|xeon)\b/i.test(text)?'Intel':'';}
function graphicsBrand(text){if(/\brx\s*\d/i.test(text))return 'AMD';return /\b(?:nvidia|geforce|rtx|gtx|quadro)\b/i.test(text)?'NVIDIA':/\b(?:radeon|rx(?=\s*\d)|vega|amd)\b/i.test(text)?'AMD':/\b(?:intel|arc)\b/i.test(text)?'Intel':'';}
function buildMetadata(b){
  const parts=linkedBuildParts(b.id), cpus=new Set(), gpus=new Set(), sockets=new Set(), categories=new Set();
  for(const p of parts){
    categories.add(p.category);
    const text=[p.brand,p.name,p.model].filter(Boolean).join(' ');
    if(p.category==='CPU'||p.category==='Motherboard'){
      const socket=normalizedSocket(p.specs?.socket);if(socket)sockets.add(socket);
      const platform=socketPlatform(socket);if(platform)cpus.add(platform);
      if(p.category==='CPU'){const brand=processorBrand(text);if(brand)cpus.add(brand);}
    }
    if(p.category==='GPU'){const brand=graphicsBrand(text);if(brand)gpus.add(brand);}
    if(p.category==='Full PC'){const cpu=processorBrand(p.specs?.cpu||''),gpu=graphicsBrand(p.specs?.gpu||'');if(cpu)cpus.add(cpu);if(gpu)gpus.add(gpu);}
  }
  // No separate ready flag exists: infer readiness from core component coverage.
  const ready=categories.has('Full PC')||['CPU','GPU','Motherboard','RAM','Storage','PSU','Case','Cooler'].every(k=>categories.has(k));
  const status=Number(b.sale_price||0)>0?'sold':ready?'ready':'progress';
  return {cpus,gpus,sockets,status,search:[b.name,b.created_date,buildCost(b.id),b.sale_price,...parts.map(p=>[p.category,p.brand,p.name,p.model,...Object.values(p.specs||{})].join(' '))].join(' ').toLowerCase()};
}
function matchesBuild(meta,f){return (!f.cpu||meta.cpus.has(f.cpu))&&(!f.socket||meta.sockets.has(f.socket))&&(!f.gpu||meta.gpus.has(f.gpu))&&(!f.status||meta.status===f.status)&&f.q.split(/\s+/).every(word=>meta.search.includes(word));}
function refreshBuildSockets(){
  const select=$('buildSocketFilter'),cpu=$('buildCpuFilter').value,previous=select.value;
  const sockets=new Set(['AM4','AM5','LGA1150','LGA1151','LGA1200','LGA1700','LGA1851']);
  for(const b of state.builds)for(const socket of buildMetadata(b).sockets)sockets.add(socket);
  const options=[...sockets].filter(s=>!cpu||socketPlatform(s)===cpu).sort(filterText);
  select.replaceChildren(new Option('Socket',''),...options.map(s=>new Option(s,s)));
  select.value=options.includes(previous)?previous:'';
}
function applyBuildSearch(){appliedBuildSearch={cpu:$('buildCpuFilter').value,socket:$('buildSocketFilter').value,gpu:$('buildGpuFilter').value,status:$('buildStatusFilter').value,q:$('buildSearch').value.trim().toLowerCase()};renderBuilds();}
function resetBuildSearch(){for(const id of ['buildCpuFilter','buildSocketFilter','buildGpuFilter','buildStatusFilter','buildSearch'])$(id).value='';appliedBuildSearch={cpu:'',socket:'',gpu:'',status:'',q:''};refreshBuildSockets();}
function renderBuilds(){
  if(state.selectedBuildId===null){expandedBuilds.clear();buildPickerState.clear();}
  const existing=new Set(state.builds.map(b=>b.id));
  for(const id of expandedBuilds)if(!existing.has(id)){expandedBuilds.delete(id);buildPickerState.delete(id);}
  refreshBuildSockets();
  const rows=state.builds.filter(b=>matchesBuild(buildMetadata(b),appliedBuildSearch));
  $("buildResults").textContent=`${rows.length} of ${state.builds.length} builds`;
  $("buildsList").innerHTML=rows.map(b=>{
    const groups=getBuildPartGroups(b.id), cost=buildCost(b.id), sale=Number(b.sale_price||0), sold=sale>0, profit=sale-cost, open=expandedBuilds.has(b.id), count=groups.reduce((n,g)=>n+g.qty,0);
    return `<article class="item build-card"><button type="button" class="build-heading" aria-expanded="${open}" onclick="selectBuild(${b.id})"><span class="item-main"><span class="item-title">${escapeHtml(b.name)}</span><span class="item-sub">${count} parts · ${sold?'Sold':buildMetadata(b).status==='ready'?'Ready to sell':'In progress'} · ${escapeHtml(b.created_date||'')}</span></span><span class="build-chevron ${open?'open':''}" aria-hidden="true"></span></button>
      <div class="build-metrics"><div><small>Build cost</small><strong>${money(cost)}</strong></div><div><small>Sale price</small><strong>${sold?money(sale):'Not set'}</strong></div><div><small>Profit</small><strong class="${sold?(profit>=0?'exp-positive':'exp-negative'):'muted'}">${sold?money(profit):'—'}</strong></div></div>
      <div class="item-actions"><button onclick="editBuild(${b.id})">Edit</button><button onclick="setSalePrice(${b.id})">Set Sale</button><button class="danger" onclick="deleteBuild(${b.id})">Delete</button></div>
      ${open?`<div class="build-expanded"><div class="section-heading build-parts-heading"><h2>Parts used (${count})</h2><button class="primary" onclick="toggleBuildPicker(${b.id})" aria-expanded="${pickerState(b.id).open}">${pickerState(b.id).open?'− Close':'＋ Add Part'}</button></div><div id="buildPicker-${b.id}" ${pickerState(b.id).open?'':'hidden'}></div><div class="mini-list">${groups.map(g=>`<div class="mini-row build-part-row"><span class="build-part-info"><small class="muted">${escapeHtml(g.category)}</small><strong>${escapeHtml(g.name)}</strong><em>Qty ${g.qty} · ${money(g.price)} ea</em></span><div class="build-part-actions"><strong>${money(g.subtotal)}</strong><button class="danger" onclick="removePartGroup('${g.ids.join(',')}',${b.id})">Remove</button></div></div>`).join('')||'<p class="muted">No parts assigned yet.</p>'}</div></div>`:''}</article>`;
  }).join('')||'<div class="card"><p class="muted">No builds found.</p></div>';
  for(const b of rows)if(expandedBuilds.has(b.id)&&pickerState(b.id).open)renderBuildPicker(b.id);
}
function selectBuild(id,forceOpen=false){
  id=Number(id);if(!state.builds.some(b=>b.id===id))return;
  if(expandedBuilds.has(id)&&!forceOpen){expandedBuilds.delete(id);buildPickerState.delete(id);}else expandedBuilds.add(id);
  state.selectedBuildId=expandedBuilds.size?[...expandedBuilds].at(-1):null;renderBuilds();
}
function toggleBuildPicker(id){const f=pickerState(id);f.open=!f.open;renderBuilds();}
function renderBuildPicker(id){
  const panel=$('buildPicker-'+id);if(!panel)return;const f=pickerState(id);
  panel.innerHTML=`<div class="build-picker"><input type="search" aria-label="Search available inventory" placeholder="Search available inventory…" data-picker-search><div class="inventory-filter-row"><button type="button" class="filter-toggle" data-picker-toggle aria-expanded="${f.filters}"><span>Filters <span data-picker-count></span></span><span class="build-chevron ${f.filters?'open':''}" aria-hidden="true"></span></button><button type="button" class="filter-reset toolbar-reset" data-picker-reset>Reset filters</button></div><div data-picker-filters ${f.filters?'':'hidden'}><div class="filter-grid"><label>Component type<select data-picker-field="category"></select></label><label>Brand<select data-picker-field="brand"></select></label><label>Source<select data-picker-field="source"></select></label><label>Sort by<select data-picker-field="sort">${$('inventorySort').innerHTML}</select></label></div><div class="filter-grid" data-picker-specs></div></div><p class="muted filter-results" data-picker-results-count></p><div class="build-picker-results" data-picker-results></div></div>`;
  const find=sel=>panel.querySelector(sel), search=find('[data-picker-search]');search.value=f.q;
  search.oninput=()=>{f.q=search.value;renderBuildPickerResults(id);};
  find('[data-picker-toggle]').onclick=()=>{f.filters=!f.filters;find('[data-picker-filters]').hidden=!f.filters;find('[data-picker-toggle]').setAttribute('aria-expanded',String(f.filters));find('[data-picker-toggle] .build-chevron').classList.toggle('open',f.filters);};
  find('[data-picker-reset]').onclick=()=>{Object.assign(f,{category:'',brand:'',source:'',specs:{},sort:'newest'});renderBuildPicker(id);};
  const stock=state.inventory.filter(p=>p.status==='In Stock'&&qtyOf(p)>0), categoryRows=stock.filter(p=>filterMatch(p.category,f.category));
  for(const [key,rows,label] of [['category',stock,'All types'],['brand',categoryRows,'All brands'],['source',categoryRows,'All sources']]){
    const select=find(`[data-picker-field="${key}"]`);fillFilter(select,rows,p=>p[key],label,f[key]);select.onchange=()=>{f[key]=select.value;if(key==='category'){f.brand='';f.source='';f.specs={};}renderBuildPicker(id);};
  }
  const sort=find('[data-picker-field="sort"]');sort.value=f.sort;sort.onchange=()=>{f.sort=sort.value;renderBuildPickerResults(id);};
  const keys=new Map();if(f.category){for(const p of categoryRows)for(const [key,label] of PART_SPECS[p.category]||[])keys.set(key,label);}else{keys.set('socket','Socket type');for(const fields of Object.values(PART_SPECS))for(const [key,label] of fields)if(!keys.has(key)&&stock.some(p=>filterKey(p.specs?.[key])))keys.set(key,label);}
  for(const key of Object.keys(f.specs))if(!keys.has(key))delete f.specs[key];
  for(const [key,label] of keys){const wrap=document.createElement('label'),select=document.createElement('select');wrap.textContent=label;fillFilter(select,categoryRows,p=>p.specs?.[key],'Any',f.specs[key]||'');select.onchange=()=>{f.specs[key]=select.value;renderBuildPickerResults(id);};wrap.append(select);find('[data-picker-specs]').append(wrap);}
  renderBuildPickerResults(id);
}
function renderBuildPickerResults(id){
  const panel=$('buildPicker-'+id);if(!panel)return;const f=pickerState(id),stock=state.inventory.filter(p=>p.status==='In Stock'&&qtyOf(p)>0),rows=inventoryFilterRows(stock,f.q.trim().toLowerCase(),'In Stock',f.category,f.brand,f.source,f.specs,f.sort);
  const count=Number(!!f.category)+Number(!!f.brand)+Number(!!f.source)+Object.values(f.specs).filter(Boolean).length+Number(f.sort!=='newest');
  panel.querySelector('[data-picker-count]').textContent=count?'('+count+')':'';panel.querySelector('[data-picker-toggle]').classList.toggle('filters-active',count>0);
  panel.querySelector('[data-picker-results-count]').textContent=`${rows.length} of ${stock.length} available records`;
  panel.querySelector('[data-picker-results]').innerHTML=rows.map(p=>`<div class="mini-row build-candidate"><span class="item-main"><strong>${escapeHtml(p.name)}</strong><small class="item-sub">${escapeHtml(p.category)} · Qty ${qtyOf(p)} · ${money(p.price)} ea</small></span><button type="button" aria-label="Add ${escapeHtml(p.name)}" onclick="addInventoryPartToBuild(${id},${p.id})">＋</button></div>`).join('')||'<p class="muted">No matching in-stock parts.</p>';
}
async function editBuild(id){const b=state.builds.find(x=>x.id===id);if(!b)return;const name=prompt('Build name:',b.name);if(name===null)return;if(!name.trim())return alert('Enter a build name.');try{await transact(d=>{const row=d.builds.find(x=>x.id===id);if(!row)throw Error('Build no longer exists.');row.name=name.trim();},true);await loadAll();}catch(e){alert(e.message);}}
async function setSalePrice(id){
  const build=state.builds.find(b=>b.id===id);if(!build)return;
  const price=prompt('Sale price (blank or 0 clears sale):',build.sale_price||'');if(price===null)return;
  const sale=Number(String(price).replace(/[$,]/g,''));if(!Number.isFinite(sale)||sale<0)return alert('Enter a valid sale price.');
  try{await transact(d=>{const b=d.builds.find(x=>x.id===id);if(!b)throw Error('Build no longer exists.');b.sale_price=sale;},true);await loadAll();}catch(e){alert(e.message);}
}
async function deleteBuild(id){
  const build=state.builds.find(b=>b.id===id);if(!build||!confirm(`Delete ${build.name} and return its parts to inventory?`))return;
  try{await transact(d=>{if(!d.builds.some(b=>b.id===id))throw Error('Build no longer exists.');const used=d.build_parts.filter(bp=>bp.build_id===id).map(bp=>bp.inventory_id);d.inventory.forEach(p=>{if(used.includes(p.id))p.status='In Stock';});d.build_parts=d.build_parts.filter(bp=>bp.build_id!==id);d.builds=d.builds.filter(b=>b.id!==id);},true);}catch(e){return alert(e.message);}
  expandedBuilds.delete(id);buildPickerState.delete(id);state.selectedBuildId=expandedBuilds.size?[...expandedBuilds].at(-1):null;await loadAll();
}

async function addInventoryPartToBuild(buildId, invId, askQuantity=true, reload=true){
  const part = state.inventory.find(p => Number(p.id) === Number(invId));
  if(!part || part.status !== "In Stock"){
    alert("That part is not in stock.");
    return false;
  }

  const availableQty = qtyOf(part);
  let qtyToUse = 1;

  if(askQuantity && availableQty > 1){
    const answer = prompt(`How many ${part.name || "parts"} do you want to use? Available: ${availableQty}`, "1");
    if(answer === null) return false;

    qtyToUse = Number(answer);
    if(!Number.isInteger(qtyToUse) || qtyToUse < 1 || qtyToUse > availableQty){
      alert(`Enter a quantity from 1 to ${availableQty}.`);
      return false;
    }
  }

  try { await transact(d=>{
    const p=d.inventory.find(p=>p.id===Number(invId));
    if(!p||p.status!=="In Stock"||p.quantity<qtyToUse||!d.builds.some(b=>b.id===Number(buildId)))throw new Error("Part or build changed; refresh and try again.");
    const existing=d.build_parts.filter(bp=>bp.build_id===Number(buildId)).map(bp=>d.inventory.find(p=>p.id===bp.inventory_id)).find(x=>x&&sameStackablePart(x,p));
    if(existing){
      existing.quantity+=qtyToUse;
      d.build_parts.find(bp=>bp.inventory_id===existing.id).quantity=existing.quantity;
      if(p.quantity===qtyToUse)d.inventory=d.inventory.filter(x=>x.id!==p.id);else p.quantity-=qtyToUse;
    }else{
      let used=p;
      if(p.quantity>qtyToUse){p.quantity-=qtyToUse;used=insertRow(d,'inventory',{...p,quantity:qtyToUse,status:'Used'});}else p.status='Used';
      insertRow(d,'build_parts',{build_id:Number(buildId),inventory_id:used.id,quantity:qtyToUse});
    }
  },true); } catch(e){alert(e.message);return false;}
  if(reload) await loadAll();
  return true;
}

async function removePartGroup(idsCsv,buildId){
  const ids=String(idsCsv||'').split(',').map(Number).filter(id=>Number.isSafeInteger(id)&&id>0);
  if(!ids.length||!state.builds.some(b=>b.id===buildId))return;
  if(!confirm('Remove these parts from this build and return them to inventory?'))return;
  try{await transact(d=>{const links=d.build_parts.filter(bp=>bp.build_id===buildId&&ids.includes(bp.inventory_id));const used=links.map(bp=>bp.inventory_id);d.build_parts=d.build_parts.filter(bp=>!links.includes(bp));d.inventory.forEach(p=>{if(used.includes(p.id))p.status='In Stock';});},true);}catch(e){return alert(e.message);}
  await loadAll();
}

async function createNote(){
  const title = prompt("Notepad name:");
  if(!title) return;
  await saveCurrentNoteNow();
  const { data, error } = await local.from("notes").insert({
    title: title.trim(),
    body: "",
    created_date: nowISO(),
    modified_date: nowISO()
  }).select().single();
  if(error) return alert(error.message);
  state.selectedNoteId = data.id;
  await loadAll();
  openNote(data.id);
}

function renderNotes(){
  const q = $("notesSearch").value.toLowerCase();
  const rows = state.notes.filter(n => !q || `${n.title} ${n.body}`.toLowerCase().includes(q));
  $("noteTabs").innerHTML = rows.map(n => `<button class="tab ${Number(n.id)===Number(state.selectedNoteId) ? "active":""}" onclick="openNote(${n.id})">${escapeHtml(n.title)}</button>`).join("");
  if(!state.selectedNoteId && rows.length) openNote(rows[0].id, false);
}

async function openNote(id, rerender=true){
  if(state.selectedNoteId&&state.selectedNoteId!==id) await saveCurrentNoteNow();
  const note = state.notes.find(n => Number(n.id)===Number(id));
  if(!note) return;
  state.selectedNoteId = note.id;
  $("noteTitle").value = note.title || "";
  $("noteBody").value = note.body || "";
  $("noteSaveStatus").textContent = "Saved";
  if(rerender) renderNotes();
}

function scheduleNoteSave(){
  $("noteSaveStatus").textContent = "Saving...";
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(saveCurrentNoteNow, 200);
}

async function saveCurrentNoteNow(){
  if(!state.selectedNoteId) return;
  clearTimeout(state.saveTimer);
  const payload = {
    title: $("noteTitle").value.trim() || "Untitled",
    body: $("noteBody").value,
    modified_date: nowISO()
  };
  const noteId=state.selectedNoteId;
  const previous=state.notes.find(n=>Number(n.id)===Number(noteId));
  if(previous && previous.title===payload.title && previous.body===payload.body){$("noteSaveStatus").textContent="Saved";return;}
  const { error } = await local.from("notes").update(payload).eq("id", noteId);
  if(error){ $("noteSaveStatus").textContent = "Save failed"; return; }
  const note = state.notes.find(n => Number(n.id)===Number(noteId));
  if(note) Object.assign(note, payload);
  $("noteSaveStatus").textContent = "Saved";
  renderNotes();
}

async function deleteNote(){
  if(!state.selectedNoteId) return alert("Select a note first.");
  if(!confirm("Delete this notepad?")) return;
  const { error } = await local.from("notes").delete().eq("id", state.selectedNoteId);
  if(error) return alert(error.message);
  clearTimeout(state.saveTimer);
  state.selectedNoteId = null;
  $("noteTitle").value=""; $("noteBody").value="";
  await loadAll();
}

function escapeHtml(v){
  return String(v ?? "").replace(/[&<>"']/g, s => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[s]));
}

async function exportBackup(){
  try {await saveCurrentNoteNow();const d=await transact(d=>d);const blob=new Blob([JSON.stringify(d,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`pc-flip-backup-${today()}.json`;a.click();recordBackup();setTimeout(()=>URL.revokeObjectURL(url),30000);$("backupStatus").textContent='Backup exported. Save it in Files or iCloud Drive.';}catch(e){alert(e.message);}
}
async function importBackup(event){
  const f=event.target.files[0];event.target.value='';if(!f)return;
  try{const raw=JSON.parse(await f.text());const d=validateBackup(raw);if(!confirm('Replace ALL current data with this backup? Export your current data first if needed.'))return;clearTimeout(state.saveTimer);await transact(old=>{Object.assign(old,d);},true);state.selectedBuildId=null;state.selectedNoteId=null;state.selectedInventoryIds.clear();$("noteTitle").value='';$("noteBody").value='';await loadAll();$("backupStatus").textContent='Backup restored.';}catch(e){alert('Import failed: '+e.message);}
}
window.addEventListener('unhandledrejection',e=>alert('Operation failed: '+(e.reason?.message||e.reason)));
init();
