import {encrypt,decrypt,endpoint,hash,validateData,validateDoc,winner,bookmarksContain,massDeletion,parseBackup,SKEW,PRIVACY,FONTS} from './core.js';
import {capture,apply,preflight,releaseSettings} from './browser.js';
import {WebDAV} from './dav.js';
import {LIST_FORMAT,LIST_FILE,emptyList,browserLabel,installedList,validateList,editList} from './extensions.js';
let busy=false, applying=false, generation=0, pendingEvent=Promise.resolve();
const local=chrome.storage.local, session=chrome.storage.session;
const initial={url:'',username:'',password:'',groups:['bookmarks'],interval:15,auto:false,remember:false,consent:false,extensions:false,deviceName:''};
// Setting APIs only overwrite keys present in the source snapshot.
const appliedData=(group,current,source)=>group==='bookmarks'?{...source,mobile:source.mobile||[]}:{...current,...source};
async function secret() {const s=await session.get('pass'),l=await local.get('pass');return s.pass||l.pass;}
async function backup(data,reason,protectedId) {
  const {backups=[]}=await local.get('backups');
  const record={id:crypto.randomUUID(),time:Date.now(),reason,data};
  const pinned=backups.find(b=>b.id===protectedId);
  const retained=pinned?[record,pinned,...backups.filter(b=>b.id!==protectedId)].slice(0,5):[record,...backups].slice(0,5);
  await local.set({backups:retained});return record.id;
}
async function status(message,ok=false) {await local.set({status:{message,ok,time:Date.now()}});}
async function requireHost(url) {
  const origin=new URL(endpoint(url)).origin+'/*';
  if(!await chrome.permissions.contains({origins:[origin]}))throw Error('[站点权限缺失] 请点击“检测连接”或重新保存配置，并允许访问 WebDAV 站点。也请检查扩展详情中的站点访问限制。');
}
const initializedGroups=(config,state)=>config.groups.every(g=>state.initialized?.[g]);
async function schedule(config,state) {
  await chrome.alarms.clear('periodic');await chrome.alarms.clear('changed');
  if(config.auto&&initializedGroups(config,state))await chrome.alarms.create('periodic',{periodInMinutes:config.interval});
}
async function sync(direction='auto') {
  await pendingEvent;
  if(!['auto','upload','download'].includes(direction))throw Error('未知同步方向。');
  const {config=initial,state={},journal}=await local.get(['config','state','journal']);
  if(journal) throw Error('上次应用数据被中断。请先在备份区恢复，再继续同步。');
  if(!config.consent) throw Error('请先确认覆盖规则并保存配置。');
  if(direction==='auto'&&!initializedGroups(config,state))throw Error('请先选择“覆盖（云端）上传”或“（从云端）覆盖本机”完成首次同步，再使用双向同步。');
  await requireHost(config.url);
  const pass=await secret();if(!pass)throw Error('请填写独立加密口令并保存后同步。');
  const startGeneration=generation;
  const device=state.device||crypto.randomUUID(),manual=direction!=='auto';
  const current={}, records={...state.records}, initialized={...state.initialized};
  for(const group of config.groups) {
    current[group]=validateData(group,await capture(group));
    const digest=await hash(current[group]);
    // Compare stored content, not legacy order-sensitive hashes. Upgrading
    // must not make an unchanged local snapshot appear newer than the cloud.
    if(!records[group] || await hash(records[group].data)!==digest) {
      const mark=(await local.get('changed_'+group))['changed_'+group];
      const observed=mark>(records[group]?.time||0)?mark:Date.now();
      records[group]={data:current[group],time:Math.max(observed,(records[group]?.time||0)+1),device,hash:digest};
    } else records[group]={...records[group],hash:digest};
    if(records[group].time>Date.now()+SKEW) {
      // Stamped while this computer's clock was ahead; only an explicit direction may discard that order.
      if(!manual)throw Error('本机记录的修改时间晚于当前时间（系统时间可能调整过），无法判断新旧。请选择“覆盖（云端）上传”或“（从云端）覆盖本机”。');
      records[group].time=Date.now();
    }
  }
  // Persist observed edits before networking so a retry cannot refresh their timestamps.
  await local.set({state:{...state,device,records,initialized}});
  const dav=new WebDAV(config),remote=await dav.read();
  const cloud=remote.doc?validateDoc(await decrypt(remote.doc,pass),{allowFuture:manual}):{version:1,groups:{}};
  const cloudHash=await hash(cloud);
  for(const r of Object.values(cloud.groups))if(r.time>Date.now()+SKEW)r.time=Date.now();
  if(direction==='download') {
    const missing=config.groups.filter(g=>!cloud.groups[g]);
    if(missing.length)throw Error('云端缺少所选类别：'+missing.map(g=>({bookmarks:'收藏夹',privacy:'隐私偏好',fonts:'字号'})[g]).join('、')+'。请先在来源设备上传；本机未被覆盖。');
  }
  const nextDoc={version:1,groups:{...cloud.groups}},nextLocal={},changes={};
  for(const group of config.groups) {
    const win=direction==='upload'
      ?{data:current[group],time:Math.max(Date.now(),(cloud.groups[group]?.time||0)+1,records[group].time+1),device}
      :direction==='download'?cloud.groups[group]:winner(records[group],cloud.groups[group],false);
    const lost=!manual&&group==='bookmarks'&&(win===records[group]?cloud.groups[group]&&massDeletion(cloud.groups[group].data,win.data):massDeletion(current[group],win.data));
    if(lost)throw Error(`双向同步已停止：${win===records[group]?'云端':'本机'}收藏夹将从 ${lost.from} 条减少到 ${lost.to} 条，可能是浏览器重置或误删。两端均未改动；确认哪一端正确后，请手动选择“覆盖（云端）上传”或“（从云端）覆盖本机”。`);
    nextDoc.groups[group]={data:win.data,time:win.time,device:win.device};
    nextLocal[group]=appliedData(group,current[group],win.data);
    if(await hash(nextLocal[group])!==await hash(current[group])) changes[group]=group==='bookmarks'?nextLocal[group]:win.data;
  }
  validateDoc(nextDoc);
  for(const [g,data] of Object.entries(changes)) await preflight(g,data);
  const assertUnchanged=async()=>{
    if(generation!==startGeneration)throw Error('同步期间本地数据发生变化，已停止应用。请重新同步。');
    for(const g of config.groups) if(await hash(await capture(g))!==await hash(current[g]))throw Error('同步期间本地数据发生变化，请重新同步。');
  };
  await assertUnchanged();
  // A download never writes back to the server, even for first use or missing data.
  const needsWrite=direction!=='download'&&await hash(nextDoc)!==cloudHash;
  let backupId;
  if(Object.keys(changes).length) backupId=await backup(current,'覆盖本机前自动备份');
  if(direction==='upload'&&needsWrite) {
    const oldCloud=Object.fromEntries(config.groups.filter(g=>cloud.groups[g]).map(g=>[g,cloud.groups[g].data]));
    if(Object.keys(oldCloud).length)await backup(oldCloud,'覆盖云端前的云端快照');
  }
  if(needsWrite) {const encrypted=await encrypt(nextDoc,pass);await assertUnchanged();await dav.write(encrypted,remote);}
  await assertUnchanged();
  if(Object.keys(changes).length) {
    await local.set({journal:{backupId,time:Date.now()}});
    applying=true;
    try {for(const [g,data] of Object.entries(changes)) await apply(g,data);}
    finally {applying=false;}
    for(const g of Object.keys(changes)) if(await hash(await capture(g))!==await hash(nextLocal[g]))throw Error('应用结果与云端不一致，请从备份恢复。');
  }
  for(const g of config.groups) {records[g]={...nextDoc.groups[g],data:nextLocal[g],hash:await hash(nextLocal[g])};initialized[g]=true;}
  const nextState={device,records,initialized};
  await local.set({state:nextState});
  await local.remove('journal');
  await schedule(config,nextState);
  await status(`${({auto:'双向同步成功',upload:'上传成功：已用本机覆盖云端',download:'下载成功：已用云端覆盖本机'})[direction]} · ${config.groups.map(g=>({bookmarks:'收藏夹',privacy:'隐私偏好',fonts:'字号'})[g]).join('、')}`,true);
}
async function save(input) {
  const old=(await local.get('config')).config||initial;
  const config={url:endpoint(input.url),username:String(input.username||''),password:String(input.password||''),groups:['bookmarks','privacy','fonts'].filter(g=>input.groups?.includes(g)),interval:Number(input.interval),auto:!!input.auto,remember:!!input.remember,consent:!!input.consent,extensions:!!input.extensions,deviceName:String(input.deviceName||'').trim().slice(0,100)};
  if(!config.groups.length||![5,15,30,60].includes(config.interval)||!config.consent)throw Error('请选择同步项目、有效间隔，并确认覆盖规则。');
  if(config.username.includes(':'))throw Error('WebDAV 账户名不能包含冒号。');
  for(const g of config.groups.filter(g=>g!=='bookmarks'))if(!await chrome.permissions.contains({permissions:[g==='fonts'?'fontSettings':g]}))throw Error('未授予所选设置的权限。');
  if(config.extensions&&!config.deviceName)throw Error('请填写本机名称，用于在插件清单中区分设备。');
  if(config.extensions&&!await chrome.permissions.contains({permissions:['management']}))throw Error('未授予读取已安装插件的权限。');
  await requireHost(config.url);
  const pass=input.pass||await secret();if(!pass||pass.length<12)throw Error('加密口令至少需要 12 个字符。');
  const {journal}=await local.get('journal');if(journal)throw Error('请先恢复中断前的备份，再更改配置。');
  const {state={}}=await local.get('state');
  if(old.url!==config.url||old.username!==config.username) {state.initialized={};state.records={};}
  else for(const g of config.groups) if(!old.groups.includes(g)) {if(state.initialized)delete state.initialized[g];if(state.records)delete state.records[g];}
  await session.set({pass});
  if(config.remember)await local.set({pass});else await local.remove('pass');
  await local.set({config,state});
  await schedule(config,state);
  await status(initializedGroups(config,state)?'配置已保存。':'配置已保存。请先选择上传或下载方向完成首次同步，再使用自动双向同步。');
}
// Runs independently of bookmark sync: it only touches its own cloud file and
// this device's entry, so it needs neither a direction nor the shared lock.
let listQueue=Promise.resolve();
function syncList(edit) {const run=listQueue.then(()=>exchangeList(edit));listQueue=run.catch(()=>{});return run;}
async function exchangeList(edit) {
  const {config=initial,listDevice}=await local.get(['config','listDevice']);
  if(!config.extensions)throw Error('请先勾选“插件清单”并保存配置。');
  if(!await chrome.permissions.contains({permissions:['management']}))throw Error('[插件权限缺失] 请重新保存配置，并允许读取已安装的插件。');
  await requireHost(config.url);
  const pass=await secret();if(!pass)throw Error('请填写独立加密口令并保存，再读取插件清单。');
  const device=listDevice||crypto.randomUUID();if(!listDevice)await local.set({listDevice:device});
  const dav=new WebDAV(config,undefined,LIST_FILE);
  for(let attempt=1;;attempt++) {
    const remote=await dav.read();let doc=emptyList();
    if(remote.doc)doc=validateList(await decrypt(remote.doc,pass,LIST_FORMAT));
    else {
      // A mistyped passphrase must not create a list the other devices cannot open.
      const main=await new WebDAV(config).read();if(main.doc)await decrypt(main.doc,pass);
    }
    const before=await hash(doc),old=doc.devices[device];
    const mine={name:config.deviceName,browser:browserLabel(navigator.userAgentData),extensions:installedList(await chrome.management.getAll(),chrome.runtime.id)};
    if(!old||await hash({...old,...mine})!==await hash(old))doc.devices[device]={...old,...mine,time:Date.now()};
    if(edit)editList(doc,edit,device);
    if(await hash(doc)===before)return {doc,device};
    try {await dav.write(await encrypt(validateList(doc),pass,LIST_FORMAT),remote);return {doc,device};}
    // Another device saved first: reapply this edit to its result.
    catch(e) {if(attempt===3||!/\[HTTP 4(12|23)\]/.test(e.message))throw e;await new Promise(r=>setTimeout(r,300*attempt));}
  }
}
async function restore(id) {
  const {backups=[],state={}}=await local.get(['backups','state']);const b=backups.find(x=>x.id===id);if(!b)throw Error('备份不存在。');
  for(const [g,data] of Object.entries(b.data))await preflight(g,data);
  const before={};for(const g of Object.keys(b.data))before[g]=await capture(g);
  await backup(before,'手动恢复前自动备份',id);
  await local.set({journal:{backupId:id,time:Date.now()}});
  applying=true;try {for(const [g,data] of Object.entries(b.data))await apply(g,data);}finally{applying=false;}
  for(const [g,data] of Object.entries(b.data))if(await hash(await capture(g))!==await hash(appliedData(g,before[g],data)))throw Error('恢复未完成，请检查收藏夹和浏览器设置。');
  const records={...state.records},initialized={...state.initialized};
  for(const [g,data] of Object.entries(b.data)){const applied=appliedData(g,before[g],data);records[g]={data:applied,time:Math.max(Date.now(),(records[g]?.time||0)+1),device:state.device||crypto.randomUUID(),hash:await hash(applied)};initialized[g]=false;}
  await local.set({state:{...state,records,initialized}});await local.remove('journal');
  await status('备份已恢复。自动同步已暂停，请先选择上传或下载方向，再恢复双向同步。',true);
}
async function backupNow() {
  const {config=initial,journal}=await local.get(['config','journal']),data={};
  for(const g of config.groups)data[g]=validateData(g,await capture(g));
  const id=await backup(data,'手动备份',journal?.backupId);
  return (await local.get('backups')).backups.find(b=>b.id===id);
}
async function importBackup(input) {
  const {data,time,source}=parseBackup(input),{journal}=await local.get('journal');
  await backup(data,`导入的${source}${time?'（原备份时间 '+new Date(time).toLocaleString('zh-CN')+'）':''}`,journal?.backupId);
  await status('备份已导入，尚未改动本机数据。请在“本地备份”中核对后点击“恢复”。',true);
}
async function pause() {const {config=initial}=await local.get('config');await local.set({config:{...config,auto:false}});await chrome.alarms.clear('periodic');await chrome.alarms.clear('changed');}
async function keepCurrentBookmarks(id) {
  await pendingEvent;
  const startGeneration=generation;
  const {backups=[],state={},journal}=await local.get(['backups','state','journal']);
  if(!journal||journal.backupId!==id)throw Error('中断恢复点已变化，请刷新页面后重试。');
  const b=backups.find(x=>x.id===id);
  if(!b||Object.keys(b.data).length!==1||!b.data.bookmarks)throw Error('此恢复点不只包含收藏夹或已丢失，请使用备份恢复。');
  const current=await capture('bookmarks'),digest=await hash(current);
  if(!bookmarksContain(current,b.data.bookmarks))throw Error('当前收藏夹缺少恢复点中的内容，未解除中断。请导出当前收藏夹及恢复点备份后处理。');
  const assertUnchanged=async()=>{
    if(generation!==startGeneration||await hash(await capture('bookmarks'))!==digest)throw Error('校验期间收藏夹发生变化，未解除中断，请重试。');
  };
  await backup({bookmarks:current},'保留当前收藏夹解除中断前自动备份',id);
  await assertUnchanged();
  const device=state.device||crypto.randomUUID();
  const records={...state.records,bookmarks:{data:current,time:Math.max(Date.now(),(state.records?.bookmarks?.time||0)+1),device,hash:digest}};
  // Recovery must never choose an overwrite direction on the user's behalf.
  await local.set({state:{...state,device,records,initialized:{...state.initialized,bookmarks:false}}});
  await assertUnchanged();
  await local.remove('journal');
  await status('已保留当前收藏夹并解除中断。自动同步已暂停；请先选择上传或下载方向，再恢复双向同步。',true);
}
async function dispatch(m) {
  if(m.action==='load') {const d=await local.get(['config','status','backups','journal']);return {...d,config:d.config||initial,hasPass:!!await secret(),backups:(d.backups||[]).map(({id,time,reason})=>({id,time,reason}))};}
  if(m.action==='save')return save(m.config);
  if(m.action==='diagnose') {
    const config={url:endpoint(m.config.url),username:String(m.config.username||''),password:String(m.config.password||'')};
    if(config.username.includes(':'))throw Error('WebDAV 账户名不能包含冒号。');
    await requireHost(config.url);
    const result=await new WebDAV(config).diagnose();
    await status(result,true);return result;
  }
  if(m.action==='sync')return sync();
  if(m.action==='upload')return sync('upload');
  if(m.action==='download')return sync('download');
  if(m.action==='clearPass') {await session.remove('pass');await local.remove('pass');await pause();return status('本地加密口令已清除，自动同步已暂停。云端文件未更改。');}
  if(m.action==='restore'){await pause();return restore(m.id);}
  if(m.action==='keepCurrentBookmarks'){await pause();return keepCurrentBookmarks(m.id);}
  if(m.action==='release'){await pause();await releaseSettings();return status('已释放隐私与字号设置控制，自动同步已暂停。');}
  if(m.action==='backupNow')return backupNow();
  if(m.action==='importBackup')return importBackup(m.backup);
  if(m.action==='extensions')return syncList(m.edit);
  if(m.action==='exportBackup'){const {backups=[]}=await local.get('backups');return backups.find(x=>x.id===m.id);}
  throw Error('不支持的操作。');
}
async function locked(fn) {if(busy)throw Error('已有操作正在进行，请稍候。');busy=true;try{return await fn();}finally{busy=false;}}
chrome.runtime.onMessage.addListener((m,sender,respond)=>{
  if(sender.id!==chrome.runtime.id||sender.url!==chrome.runtime.getURL('options.html'))return false;
  // Extension list errors stay in their own card and never replace the sync status.
  if(m.action==='extensions'){dispatch(m).then(data=>respond({ok:true,data})).catch(e=>respond({ok:false,error:e.message}));return true;}
  (m.action==='load'?dispatch(m):locked(()=>dispatch(m))).then(data=>respond({ok:true,data})).catch(async e=>{await status(e.message);respond({ok:false,error:e.message});});return true;
});
chrome.action.onClicked.addListener(()=>chrome.runtime.openOptionsPage());
chrome.alarms.onAlarm.addListener(async a=>{if(a.name==='extensions')return syncList().catch(()=>{});if(!['periodic','changed'].includes(a.name)||busy)return;const {config,state={}}=await local.get(['config','state']);if(config?.auto&&initializedGroups(config,state))await locked(()=>sync()).catch(e=>status(e.message));});
function changed(group){if(applying)return;generation++;const time=Date.now();pendingEvent=pendingEvent.then(()=>local.set({['changed_'+group]:time})).catch(()=>{});chrome.alarms.create('changed',{delayInMinutes:0.5});}
for(const event of ['onCreated','onRemoved','onChanged','onMoved','onChildrenReordered','onImportEnded'])chrome.bookmarks[event]?.addListener(()=>changed('bookmarks'));
for(const p of PRIVACY)p.split('.').reduce((o,k)=>o?.[k],chrome.privacy)?.onChange?.addListener(()=>changed('privacy'));
for(const f of FONTS)chrome.fontSettings?.['on'+f+'Changed']?.addListener(()=>changed('fonts'));
// Keeps the cloud list current even if this browser is later reset. Failures wait
// for the next change, browser start or visit to the settings page.
async function listChanged(){if((await local.get('config')).config?.extensions)await chrome.alarms.create('extensions',{delayInMinutes:0.5});}
function watchExtensions(){for(const event of ['onInstalled','onUninstalled','onEnabled','onDisabled'])chrome.management?.[event]?.addListener(listChanged);}
watchExtensions();
chrome.permissions.onAdded?.addListener(p=>{if(p.permissions?.includes('management'))watchExtensions();});
async function boot(){await local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});const {config,state={}}=await local.get(['config','state']);if(config)await schedule(config,state);await listChanged();}
chrome.runtime.onInstalled.addListener(boot);chrome.runtime.onStartup.addListener(boot);
