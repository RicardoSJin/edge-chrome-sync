import {endpoint,LIMIT} from './core.js';
import {overview,installLinks,parseMarks} from './extensions.js';
const $=id=>document.getElementById(id);
const groups=['bookmarks','privacy','fonts'];
let dirty=false,listEnabled=false;
async function send(action,rest={}){const r=await chrome.runtime.sendMessage({action,...rest});if(!r?.ok)throw Error(r?.error||'无法连接后台，请重新加载扩展。');return r.data;}
function notify(text){$('status').textContent=text;}
function fields(){return Object.fromEntries(['url','username','password','pass','interval','deviceName'].map(k=>[k,$(k).value]).concat(['auto','remember','consent','extensions'].map(k=>[k,$(k).checked]),[['groups',groups.filter(k=>$(k).checked)]]));}
function fill(c){for(const k of ['url','username','password','interval','deviceName'])$(k).value=c[k]??'';for(const k of ['auto','remember','consent','extensions'])$(k).checked=!!c[k];$('deviceNameField').hidden=!c.extensions;for(const g of groups)$(g).checked=c.groups.includes(g);}
async function refresh(reset=false){
  const d=await send('load');listEnabled=!!d.config.extensions;if(reset){fill(d.config);$('pass').value='';dirty=false;}
  $('keyState').textContent=d.hasPass?'加密口令已保存在本机':'加密口令未设置 / 会话已锁定';
  $('pass').placeholder=d.hasPass?'已保存；留空保留现有口令':'至少 12 个字符，两端必须一致';
  if(d.status){notify(d.status.message);$('statusTime').textContent=new Date(d.status.time).toLocaleString();}
  $('recovery').hidden=!d.journal;if(d.journal)$('recovery').textContent='检测到未完成的覆盖操作。请恢复“中断恢复点”备份；若要保留当前收藏夹，可点击该备份下的“保留当前收藏夹并解除中断”，校验通过后解除。';
  $('backups').replaceChildren();
  if(!d.backups.length)$('backups').textContent='还没有备份';
  for(const b of d.backups){const item=document.createElement('div');item.className='backup';const text=document.createElement('p');text.textContent=new Date(b.time).toLocaleString()+' · '+b.reason+(d.journal?.backupId===b.id?' · 中断恢复点':'');item.append(text);
    const restore=document.createElement('button');restore.textContent='恢复';restore.onclick=()=>run(async()=>{if(confirm('恢复这份备份将覆盖对应的本地数据，并暂停自动同步。继续？')){await send('restore',{id:b.id});await refresh(true);}});
    const exportButton=document.createElement('button');exportButton.textContent='导出';exportButton.onclick=()=>run(async()=>download(await send('exportBackup',{id:b.id})));item.append(restore,exportButton);$('backups').append(item);
    if(d.journal?.backupId===b.id){const keep=document.createElement('button');keep.textContent='保留当前收藏夹并解除中断';keep.onclick=()=>run(async()=>{if(confirm('将检查当前收藏夹是否包含恢复点中的全部内容，保存当前备份并暂停自动同步；检查通过后解除中断记录。不会覆盖收藏夹或写入云端。继续？')){await send('keepCurrentBookmarks',{id:b.id});await refresh(true);}});item.append(keep);}
  }
}
function download(data){const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='bridge-backup-'+data.time+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
async function run(fn){document.querySelectorAll('button').forEach(b=>b.disabled=true);try{await fn();}catch(e){try{await refresh();}catch{}notify(e.message);}finally{document.querySelectorAll('button').forEach(b=>b.disabled=false);}}
const edge=/\bEdg\//.test(globalThis.navigator?.userAgent||'');
function make(tag,props={},...children){const n=Object.assign(document.createElement(tag),props);n.append(...children);return n;}
function row(title,detail,...actions){return make('div',{className:'list-row'},make('strong',{textContent:title}),make('small',{textContent:detail}),make('div',{className:'list-actions'},...actions));}
const listButton=(label,fn)=>make('button',{type:'button',textContent:label,onclick:fn});
function renderList({doc,device}){
  const {remove,missing,retired,devices}=overview(doc,device),editing=edit=>()=>loadList(edit);
  $('listStatus').textContent=devices.length>1?`已对照 ${devices.length} 台设备。`:'已上传本机清单。其他设备也勾选“插件清单”并保存后，这里会列出差异。';
  $('listRemove').hidden=!remove.length;
  $('listRemove').replaceChildren(make('h3',{textContent:`建议从本机删除（${remove.length}）`}),...remove.map(g=>row(g.name,'已标记为不再安装',...g.here.map(e=>listButton('打开扩展详情',()=>chrome.tabs.create({url:'chrome://extensions/?id='+e.id}))))));
  $('listMissing').replaceChildren(...(missing.length?[make('h3',{textContent:`本机缺少（${missing.length}）`})]:devices.length>1?[make('p',{textContent:'本机没有缺少的插件。'})]:[]),...missing.map(g=>{
    const links=installLinks(g,edge);
    return row(g.name,`装在：${g.devices.join('、')}${g.disabled?'（已停用）':''}${links.length?'':' · 来源未知，请自行查找'}`,...links.map(l=>make('a',{href:l.url,target:'_blank',rel:'noreferrer',textContent:l.label})),
      listButton('不再安装',()=>confirm(`把“${g.name}”标记为不再安装？所有设备都不再提示安装，仍装着它的设备（${g.devices.join('、')}）会提醒删除。`)&&loadList({type:'retire',items:[{ids:g.ids,name:g.name}]})));
  }));
  $('retiredTitle').textContent=`不再安装（${retired.length}）`;
  $('listRetired').replaceChildren(...retired.map(r=>row(r.name,r.devices.length?'仍装在：'+r.devices.join('、'):'没有设备装着它',listButton('取消标记',editing({type:'restore',ids:r.ids})))));
  $('deviceTitle').textContent=`设备（${devices.length}）`;
  $('listDevices').replaceChildren(...devices.map(d=>row(d.name+(d.self?'（本机）':''),`${d.browser} · ${d.count} 个插件 · 最后变动 ${new Date(d.time).toLocaleString()}`,...(d.self?[]:[listButton('移除',()=>confirm(`从云端清单中移除“${d.name}”？不影响那台设备上的插件；它仍在使用时会重新出现。`)&&loadList({type:'forget',device:d.id}))]))));
  $('listBody').hidden=false;
}
let listRound=0;
async function loadList(edit){
  const round=++listRound;$('listRefresh').hidden=!listEnabled;
  if(!listEnabled){$('listBody').hidden=true;$('listStatus').textContent='未开启。勾选“插件清单”、填写本机名称并保存配置后，可以查看本机比其他设备少了哪些插件。';return;}
  $('listStatus').textContent=edit?'正在保存…':'正在对照各设备的插件…';
  try{const result=await send('extensions',edit?{edit}:{});if(round===listRound)renderList(result);return true;}
  catch(e){if(round===listRound)$('listStatus').textContent=e.message;}
}
$('listRefresh').onclick=()=>loadList();
$('retireAdd').onclick=async()=>{let items;try{items=parseMarks($('retireInput').value);}catch(e){$('listStatus').textContent=e.message;return;}if(await loadList({type:'retire',items}))$('retireInput').value='';};
$('extensions').onchange=()=>{$('deviceNameField').hidden=!$('extensions').checked;};
$('config').addEventListener('input',()=>{dirty=true;});
$('config').onsubmit=e=>{e.preventDefault();return run(async()=>{
  const c=fields();c.url=endpoint(c.url);
  // Request optional permissions directly from the user's save gesture.
  const granted=await chrome.permissions.request({origins:[new URL(c.url).origin+'/*'],permissions:[...(c.groups.includes('privacy')?['privacy']:[]),...(c.extensions?['management']:[])]});
  if(!granted)throw Error('权限未授予，配置尚未保存。');
  await send('save',{config:c});await refresh(true);loadList();
});};
$('sync').onclick=()=>run(async()=>{if(dirty)throw Error('配置已修改，请先点击“保存配置”。');notify('正在加密并同步，请稍候…');await send('sync');await refresh();});
for(const action of ['upload','download'])$(action).onclick=()=>run(async()=>{
  if(dirty)throw Error('配置已修改，请先点击“保存配置”。');
  const prompt=action==='upload'?'将用本机已保存配置中勾选的数据覆盖云端对应类别。云端旧快照将先保存为本地备份。继续？':'将用云端快照覆盖本机已保存配置中勾选的数据。本机当前数据将先备份。继续？';
  if(!confirm(prompt))return;
  notify(action==='upload'?'正在加密并上传本机快照…':'正在下载云端快照并覆盖本机…');
  await send(action);await refresh();
});
$('diagnose').onclick=()=>run(async()=>{
  const c=fields();const url=endpoint(c.url);
  if(!await chrome.permissions.request({origins:[new URL(url).origin+'/*']}))throw Error('[站点权限缺失] 未允许访问 WebDAV，未发送检测请求。');
  notify('正在检测 WebDAV 目录，不会写入数据…');
  const result=await send('diagnose',{config:{url,username:c.username,password:c.password}});await refresh();notify(result);
});
$('backupNow').onclick=()=>run(async()=>{const data=await send('backupNow');await refresh();download(data);notify('已备份并导出当前数据。文件为明文，请妥善保管。');});
$('importBackup').onclick=()=>$('backupFile').click();
$('backupFile').onchange=()=>run(async()=>{const input=$('backupFile'),file=input.files[0];try{if(!file)return;if(file.size>LIMIT)throw Error('备份文件过大。');let backup;try{backup=JSON.parse(await file.text());}catch{throw Error('备份文件不是有效的 JSON。');}await send('importBackup',{backup});await refresh();}finally{input.value='';}});
$('clearPass').onclick=()=>run(async()=>{await send('clearPass');$('pass').value='';await refresh(true);});
$('release').onclick=()=>run(async()=>{await send('release');await refresh(true);});
document.querySelectorAll('[data-reveal]').forEach(b=>b.onclick=()=>{const input=$(b.dataset.reveal);input.type=input.type==='password'?'text':'password';b.textContent=input.type==='password'?'显示':'隐藏';});
$('copy').onclick=()=>run(async()=>{const c=fields();delete c.password;delete c.pass;delete c.remember;delete c.consent;delete c.deviceName;const text=JSON.stringify({format:'bridge-connection-v1',config:c},null,2);$('transfer').value=text;try{await navigator.clipboard.writeText(text);notify('连接配置已复制，不含服务器密码或加密口令。');}catch{notify('配置已放入文本框，请手动复制。');}});
$('import').onclick=()=>run(async()=>{const d=JSON.parse($('transfer').value);if(d.format!=='bridge-connection-v1'||!d.config||!Array.isArray(d.config.groups))throw Error('不是桥同步连接配置。');const c=d.config;endpoint(c.url);fill({...c,password:'',auto:false,remember:false,consent:false,deviceName:$('deviceName').value});$('pass').value='';dirty=true;notify('已填入连接配置。请填写密码和加密口令，然后保存。');});
refresh(true).then(()=>loadList()).catch(e=>notify(e.message));
