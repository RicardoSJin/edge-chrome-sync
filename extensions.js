// Extension lists live in their own encrypted file: versions up to 1.2.0 reject
// any document containing an unknown category, which would block bookmark sync.
export const LIST_FORMAT='bridge-extensions-v1';
export const LIST_FILE='bridge-extensions-v1.enc.json';
const ID=/^[a-p]{32}$/;
const text=(v,n)=>typeof v==='string'&&v.length<=n;
const web=u=>/^https?:\/\//i.test(u||'')?String(u).slice(0,500):'';
const norm=s=>String(s||'').normalize('NFKC').toLowerCase().trim();
const overlap=(a,b)=>a.some(x=>b.includes(x));
export const emptyList=()=>({version:1,devices:{},retired:[]});
export function browserLabel(data) {
  const brand=(data?.brands||[]).map(b=>b.brand).find(b=>!/not.?a.?brand|^chromium$/i.test(b.replace(/[^a-z]+/gi,' ')))||'Chromium';
  return [brand,data?.platform].filter(Boolean).join(' · ').slice(0,100);
}
// This extension runs on every listed device, themes are not extensions, and
// policy-installed ones cannot be chosen by the user.
export function installedList(infos,self) {
  return infos.filter(e=>e.type==='extension'&&e.id!==self&&e.installType!=='admin').map(e=>({
    id:e.id,name:String(e.name||'').slice(0,200),enabled:!!e.enabled,
    source:e.installType==='development'?'local':/^https:\/\/clients2\.google\.com\//.test(e.updateUrl||'')?'chrome':/^https:\/\/edge\.microsoft\.com\//.test(e.updateUrl||'')?'edge':'',
    homepage:web(e.homepageUrl)
  })).sort((a,b)=>a.id<b.id?-1:1);
}
export function validateList(doc) {
  const bad=()=>{throw Error('云端插件清单的数据无效，未做任何改动。');};
  if(doc?.version!==1) throw Error('不支持的插件清单版本，请更新桥同步。');
  if(!doc.devices||typeof doc.devices!=='object'||Array.isArray(doc.devices)||Object.keys(doc.devices).length>100||!Array.isArray(doc.retired)||doc.retired.length>1000) bad();
  for(const d of Object.values(doc.devices)) {
    if(!d||!text(d.name,100)||!text(d.browser,100)||!Number.isSafeInteger(d.time)||!Array.isArray(d.extensions)||d.extensions.length>1000) bad();
    for(const e of d.extensions) if(!ID.test(e?.id)||!text(e.name,200)||typeof e.enabled!=='boolean'||!['local','chrome','edge',''].includes(e.source)||!text(e.homepage,500)||e.homepage&&!web(e.homepage)) bad();
  }
  for(const r of doc.retired) if(!Array.isArray(r?.ids)||!r.ids.length||r.ids.length>100||!r.ids.every(id=>ID.test(id))||!text(r.name,200)||!Number.isSafeInteger(r.time)) bad();
  return doc;
}
// Lines of store links or IDs, optionally with a name next to the ID.
export function parseMarks(input) {
  const items=[];
  for(const line of String(input).split(/\r?\n/).filter(l=>l.trim())) {
    const id=line.match(/(?<![a-z0-9])[a-p]{32}(?![a-z0-9])/)?.[0];
    if(!id) throw Error('没有找到插件 ID：'+line.trim().slice(0,60)+'。请粘贴商店链接，或扩展管理页中的 32 位 ID。');
    let name=line.replace(id,' ').trim();
    if(/https?:\/\//i.test(line)) {name=line.match(/\/detail\/([^/?#\s]+)\/[a-p]{32}/)?.[1]||'';try{name=decodeURIComponent(name);}catch{}}
    items.push({ids:[id],name:name.replace(/\s+/g,' ').replace(/^[\s·:：,，|()（）-]+|[\s·:：,，|()（）-]+$/g,'').slice(0,200)});
  }
  if(!items.length) throw Error('请先粘贴插件 ID 或商店链接。');
  return items;
}
// The only edits a device may make besides replacing its own entry.
export function editList(doc,edit,self) {
  if(edit.type==='retire') for(const {ids,name} of edit.items) {
    const same=doc.retired.filter(r=>overlap(r.ids,ids));
    doc.retired=doc.retired.filter(r=>!same.includes(r));
    doc.retired.push({ids:[...new Set([...same.flatMap(r=>r.ids),...ids])],name:name||same.find(r=>r.name)?.name||'',time:Date.now()});
  }
  else if(edit.type==='restore') doc.retired=doc.retired.filter(r=>!overlap(r.ids,edit.ids));
  else if(edit.type==='forget') {if(edit.device===self)throw Error('不能移除本机的清单。');delete doc.devices[edit.device];}
  else throw Error('不支持的操作。');
  return validateList(doc);
}
// The two stores give one extension different IDs and unpacked copies get an ID
// per folder, so entries are the same extension when either ID or name matches.
export function overview(doc,self) {
  let groups=[];
  for(const [device,d] of Object.entries(doc.devices)) for(const e of d.extensions) {
    const names=e.name?[norm(e.name)]:[],same=groups.filter(g=>g.ids.includes(e.id)||overlap(g.names,names));
    groups=groups.filter(g=>!same.includes(g));
    groups.push({ids:[...new Set([...same.flatMap(g=>g.ids),e.id])],names:[...new Set([...same.flatMap(g=>g.names),...names])],entries:[...same.flatMap(g=>g.entries),{...e,device,deviceName:d.name}]});
  }
  const marks=(r,g)=>overlap(r.ids,g.ids)||!!r.name&&g.names.includes(norm(r.name));
  const items=groups.map(g=>({...g,name:g.entries.find(e=>e.name)?.name||g.ids[0],here:g.entries.filter(e=>e.device===self),retired:doc.retired.some(r=>marks(r,g))})).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
  const where=entries=>[...new Map(entries.map(e=>[e.device,e.deviceName])).values()];
  return {
    remove:items.filter(g=>g.retired&&g.here.length),
    missing:items.filter(g=>!g.retired&&!g.here.length).map(g=>({...g,devices:where(g.entries),disabled:g.entries.every(e=>!e.enabled)})),
    retired:doc.retired.map(r=>({...r,name:r.name||items.find(g=>marks(r,g))?.name||r.ids[0],devices:where(items.filter(g=>marks(r,g)).flatMap(g=>g.entries))})),
    devices:Object.entries(doc.devices).map(([id,d])=>({id,name:d.name,browser:d.browser,time:d.time,count:d.extensions.length,self:id===self})).sort((a,b)=>b.self-a.self||b.time-a.time)
  };
}
export const DOWNLOADER='https://github.com/RicardoSJin/github-extension-loader/releases';
// Chrome and other Chromium browsers cannot install from the Edge store.
export function installLinks(item,edge) {
  const links=new Map(),add=(label,url)=>links.has(url)||links.set(url,label);
  for(const e of item.entries) if(e.source==='chrome')add('Chrome 商店','https://chromewebstore.google.com/detail/'+e.id);
  for(const e of item.entries) if(e.source==='edge'&&edge)add('Edge 商店','https://microsoftedge.microsoft.com/addons/detail/'+e.id);
  if(!links.size&&item.entries.some(e=>e.source==='edge'))add('在 Chrome 商店搜索','https://chromewebstore.google.com/search/'+encodeURIComponent(item.name));
  if(item.entries.some(e=>e.source==='local'))add('GitHub 插件下载器',DOWNLOADER);
  if(!links.size)for(const e of item.entries)if(e.homepage)add('插件主页',e.homepage);
  return [...links].map(([url,label])=>({label,url}));
}
