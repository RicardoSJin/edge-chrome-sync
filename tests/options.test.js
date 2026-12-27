import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {editList} from '../extensions.js';
let round=0;
async function setup(){
  const manifest=JSON.parse(await readFile(new URL('../manifest.json',import.meta.url),'utf8'));
  const previous={chrome:globalThis.chrome,document:globalThis.document,confirm:globalThis.confirm};
  const elements=new Map(),requests=[],messages=[],prompts=[],tabs=[];
  let config={url:'https://nas.example/sync/',username:'test',password:'',groups:['bookmarks'],interval:15,auto:false,remember:false,consent:true},backups=[],journal,status,allowConfirm=true,fail=false,list,listError;
  const node=tag=>({tag,value:'',checked:false,children:[],events:{},addEventListener(event,fn){this.events[event]=fn;},replaceChildren(...children){this.children=children;},append(...children){this.children.push(...children);}});
  const element=id=>{if(!elements.has(id))elements.set(id,node('element'));return elements.get(id);};
  globalThis.document={getElementById:element,querySelectorAll:()=>[],createElement:node};
  globalThis.confirm=prompt=>{prompts.push(prompt);return allowConfirm;};
  globalThis.chrome={tabs:{create:t=>tabs.push(t.url)},permissions:{async request(request){for(const permission of request.permissions||[])assert.ok(manifest.optional_permissions.includes(permission),'Permission cannot be requested as optional: '+permission);requests.push(request);return true;}},runtime:{async sendMessage(m){
    messages.push(m);
    if(m.action==='load')return {ok:true,data:{config,hasPass:true,backups,journal,status}};
    if(m.action==='save'){config=m.config;return {ok:true};}
    if(m.action==='importBackup')return {ok:true};
    if(m.action==='extensions'){if(listError)return {ok:false,error:listError};if(m.edit)editList(list,m.edit,'me');return {ok:true,data:{doc:list,device:'me'}};}
    if(['upload','download','sync'].includes(m.action)){
      if(fail){backups=[{id:'point',time:1,reason:'覆盖本机前自动备份'}];journal={backupId:'point'};status={message:'模拟应用中断',time:Date.now()};return {ok:false,error:status.message};}
      status={message:m.action+' success',time:Date.now()};return {ok:true};
    }
    throw Error('Unexpected action: '+m.action);
  }}};
  await import('../options.js?test='+(++round));await new Promise(resolve=>setImmediate(resolve));
  return {manifest,element,requests,messages,prompts,get config(){return config;},set allowConfirm(v){allowConfirm=v;},set fail(v){fail=v;},set list(v){list=v;},set listError(v){listError=v;},tabs,close(){Object.assign(globalThis,previous);}};
}
test('Saving font sync only requests declared optional permissions and preserves selected groups',async()=>{
  const f=await setup();try{
    assert.ok(f.manifest.permissions.includes('fontSettings'));assert.ok(!f.manifest.optional_permissions.includes('fontSettings'));
    f.element('fonts').checked=true;await f.element('config').onsubmit({preventDefault(){}});
    assert.deepEqual(f.requests[0],{origins:['https://nas.example/*'],permissions:[]});assert.deepEqual(f.config.groups,['bookmarks','fonts']);
    f.element('privacy').checked=true;await f.element('config').onsubmit({preventDefault(){}});
    assert.deepEqual(f.requests[1],{origins:['https://nas.example/*'],permissions:['privacy']});assert.deepEqual(f.config.groups,['bookmarks','privacy','fonts']);
  }finally{f.close();}
});
test('Overwrite buttons send their chosen direction, allow cancellation and block unsaved configuration',async()=>{
  const f=await setup();try{
    await f.element('upload').onclick();await f.element('download').onclick();
    assert.deepEqual(f.messages.filter(m=>m.action!=='load').map(m=>m.action),['upload','download']);
    assert.match(f.prompts[0],/本机.*覆盖云端/);assert.match(f.prompts[1],/云端.*覆盖本机/);
    const before=f.messages.length;f.allowConfirm=false;await f.element('upload').onclick();assert.equal(f.messages.length,before);
    f.allowConfirm=true;f.element('config').events.input();
    for(const action of ['upload','download','sync'])await f.element(action).onclick();
    assert.deepEqual(f.messages.filter(m=>m.action!=='load').map(m=>m.action),['upload','download']);assert.match(f.element('status').textContent,/先点击.*保存配置/);
  }finally{f.close();}
});
test('An application failure immediately refreshes the recovery point and its backup in the UI',async()=>{
  const f=await setup();try{
    f.fail=true;await f.element('download').onclick();
    assert.equal(f.element('recovery').hidden,false);assert.match(f.element('status').textContent,/模拟应用中断/);
    const point=f.element('backups').children[0];assert.ok(point);
    assert.match(point.children[0].textContent,/覆盖本机前自动备份.*中断恢复点/);
    assert.ok(point.children.some(c=>c.textContent==='保留当前收藏夹并解除中断'));
  }finally{f.close();}
});
test('Backup export and import buttons send the parsed file, reject invalid JSON and reset the picker',async()=>{
  const f=await setup();try{
    const input=f.element('backupFile');
    input.files=[{size:10,text:async()=>'{"data":{"bookmarks":{}}}'}];input.value='x';await input.onchange();
    assert.deepEqual(f.messages.filter(m=>m.action==='importBackup').map(m=>m.backup),[{data:{bookmarks:{}}}]);assert.equal(input.value,'');
    input.files=[{size:10,text:async()=>'not json'}];await input.onchange();assert.match(f.element('status').textContent,/不是有效的 JSON/);
    input.files=[{size:20*1024*1024,text:async()=>'{}'}];await input.onchange();assert.match(f.element('status').textContent,/过大/);
    assert.equal(f.messages.filter(m=>m.action==='importBackup').length,1);
  }finally{f.close();}
});
test('Extension list asks for its permission only when enabled and renders differences, marks and errors separately',async()=>{
  const f=await setup();try{
    assert.equal(f.element('listBody').hidden,true);assert.match(f.element('listStatus').textContent,/未开启/);assert.ok(!f.messages.some(m=>m.action==='extensions'));
    const id=c=>c.repeat(32),ext=(c,name,source='chrome')=>({id:id(c),name,enabled:true,source,homepage:''});
    f.list={version:1,retired:[{ids:[id('a')],name:'SuperCopy',time:1}],devices:{me:{name:'本机 ego',browser:'Chromium',time:1,extensions:[ext('a','SuperCopy','edge')]},pc:{name:'台式机',browser:'Edge',time:1,extensions:[ext('b','Beta')]}}};
    f.element('extensions').checked=true;f.element('extensions').onchange();assert.equal(f.element('deviceNameField').hidden,false);f.element('deviceName').value='本机 ego';
    await f.element('config').onsubmit({preventDefault(){}});await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(f.requests[0].permissions,['management']);assert.equal(f.config.deviceName,'本机 ego');
    const [title,beta]=f.element('listMissing').children;assert.match(title.textContent,/本机缺少（1）/);assert.equal(beta.children[0].textContent,'Beta');assert.match(beta.children[1].textContent,/台式机/);
    const [store,retire]=beta.children[2].children;assert.equal(store.href,'https://chromewebstore.google.com/detail/'+id('b'));
    f.element('listRemove').children[1].children[2].children[0].onclick();assert.deepEqual(f.tabs,['chrome://extensions/?id='+id('a')]);
    f.allowConfirm=false;await retire.onclick();assert.equal(f.messages.filter(m=>m.edit).length,0);f.allowConfirm=true;await retire.onclick();
    assert.match(f.prompts.at(-1),/台式机/);assert.match(f.element('listMissing').children[0].textContent,/没有缺少/);assert.match(f.element('retiredTitle').textContent,/2/);
    f.element('retireInput').value='nothing';await f.element('retireAdd').onclick();assert.match(f.element('listStatus').textContent,/没有找到插件 ID/);assert.equal(f.element('retireInput').value,'nothing');
    f.element('retireInput').value='Gone '+id('c');await f.element('retireAdd').onclick();assert.equal(f.element('retireInput').value,'');assert.match(f.element('retiredTitle').textContent,/3/);
    const main=f.element('status').textContent;f.listError='模拟断网';await f.element('listRefresh').onclick();assert.equal(f.element('listStatus').textContent,'模拟断网');assert.equal(f.element('status').textContent,main);
    f.element('copy').onclick();await new Promise(resolve=>setImmediate(resolve));assert.ok(!f.element('transfer').value.includes('deviceName'));assert.match(f.element('transfer').value,/"extensions": true/);
  }finally{f.close();}
});
