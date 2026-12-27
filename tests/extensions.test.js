import {test} from 'node:test';
import assert from 'node:assert/strict';
import {browserLabel,installedList,validateList,parseMarks,editList,overview,installLinks,DOWNLOADER} from '../extensions.js';
const id=c=>c.repeat(32),chromeUrl='https://clients2.google.com/service/update2/crx',edgeUrl='https://edge.microsoft.com/extensionwebstorebase/v1/crx';
const ext=(c,name,source='chrome',more={})=>({id:id(c),name,enabled:true,source,homepage:'',...more});
const doc=(devices,retired=[])=>({version:1,retired,devices:Object.fromEntries(Object.entries(devices).map(([k,extensions])=>[k,{name:'设备 '+k,browser:'Edge · Windows',time:1,extensions}]))});
const names=list=>list.map(g=>g.name);
test('Installed list keeps user extensions with their source and skips itself, themes, apps and policy installs',()=>{
  const info=(c,more)=>({id:id(c),name:c,type:'extension',enabled:true,installType:'normal',updateUrl:chromeUrl,homepageUrl:'https://example.com/',...more});
  const list=installedList([info('f',{installType:'development',updateUrl:chromeUrl}),info('b',{updateUrl:edgeUrl,enabled:false}),info('a'),info('c',{type:'theme'}),info('d',{installType:'admin'}),info('e'),info('g',{type:'hosted_app'}),info('h',{updateUrl:'https://other.example/',homepageUrl:'javascript:alert(1)'})],id('e'));
  assert.deepEqual(list.map(e=>[e.name,e.source,e.enabled]),[['a','chrome',true],['b','edge',false],['f','local',true],['h','',true]]);
  assert.equal(list[3].homepage,'');validateList(doc({x:list}));
});
test('Browser label ignores placeholder brands',()=>{
  assert.equal(browserLabel({platform:'Windows',brands:[{brand:'Not_A Brand'},{brand:'Chromium'},{brand:'Microsoft Edge'}]}),'Microsoft Edge · Windows');
  assert.equal(browserLabel({platform:'macOS',brands:[{brand:'Chromium'},{brand:'Not=A?Brand'}]}),'Chromium · macOS');assert.equal(browserLabel(),'Chromium');
});
test('Overview matches the same extension across stores and unpacked folders by ID or name',()=>{
  const v=overview(doc({me:[ext('a','Bitwarden','edge'),ext('b','桥同步','local')],pc:[ext('c',' bitwarden '),ext('d','桥同步','local'),ext('e','沉浸式翻译')],mac:[ext('e','Immersive Translate'),ext('f','Immersive Translate','edge')]}),'me');
  assert.deepEqual(names(v.missing),['沉浸式翻译']);assert.deepEqual(v.missing[0].ids.sort(),[id('e'),id('f')]);assert.deepEqual(v.missing[0].devices,['设备 pc','设备 mac']);
  assert.deepEqual(v.remove,[]);assert.equal(v.devices[0].self,true);assert.deepEqual(v.devices.map(d=>d.count).sort(),[2,2,3]);
});
test('Retired extensions are never suggested, and are flagged where still installed',()=>{
  const base=doc({me:[ext('a','SuperCopy','edge')],pc:[ext('b','Magic VPN'),ext('c','Keep')]});
  editList(base,{type:'retire',items:[{ids:[id('a')],name:'SuperCopy'},{ids:[id('b')],name:''}]},'me');
  let v=overview(base,'me');
  assert.deepEqual(names(v.remove),['SuperCopy']);assert.deepEqual(names(v.missing),['Keep']);
  assert.deepEqual(v.retired.map(r=>[r.name,r.devices]),[['SuperCopy',['设备 me']],['Magic VPN',['设备 pc']]]);
  editList(base,{type:'retire',items:[{ids:[id('b'),id('d')],name:''}]},'me');assert.equal(base.retired.length,2);
  editList(base,{type:'restore',ids:[id('d')]},'me');v=overview(base,'me');assert.deepEqual(names(v.missing).sort(),['Keep','Magic VPN']);
  editList(base,{type:'forget',device:'pc'},'me');assert.deepEqual(Object.keys(base.devices),['me']);
  assert.throws(()=>editList(base,{type:'forget',device:'me'},'me'),/本机/);assert.throws(()=>editList(base,{type:'uninstall'},'me'),/不支持/);
});
test('Marks accept store links, bare IDs and names, one per line',()=>{
  assert.deepEqual(parseMarks(`https://microsoftedge.microsoft.com/addons/detail/magic-vpn/${id('a')}?hl=zh\n\nSuperCopy：${id('b')}\n${id('c')} Greenhub VPN\nhttps://chromewebstore.google.com/detail/${id('d')}`),
    [{ids:[id('a')],name:'magic-vpn'},{ids:[id('b')],name:'SuperCopy'},{ids:[id('c')],name:'Greenhub VPN'},{ids:[id('d')],name:''}]);
  assert.throws(()=>parseMarks('SuperCopy'),/没有找到插件 ID/);assert.throws(()=>parseMarks(' \n'),/请先粘贴/);assert.throws(()=>parseMarks(id('a')+'a'),/没有找到插件 ID/);
});
test('Install links fit the current browser and point unpacked extensions to the downloader',()=>{
  const links=(edge,...entries)=>installLinks({name:'A & B',entries},edge).map(l=>l.url);
  assert.deepEqual(links(true,ext('a','A','edge'),ext('b','A')),['https://chromewebstore.google.com/detail/'+id('b'),'https://microsoftedge.microsoft.com/addons/detail/'+id('a')]);
  assert.deepEqual(links(false,ext('a','A','edge'),ext('b','A')),['https://chromewebstore.google.com/detail/'+id('b')]);
  assert.deepEqual(links(false,ext('a','A','edge')),['https://chromewebstore.google.com/search/A%20%26%20B']);
  assert.deepEqual(links(false,ext('a','A','local')),[DOWNLOADER]);assert.deepEqual(links(true,ext('a','A','',{homepage:'https://a.example/'})),['https://a.example/']);assert.deepEqual(links(true,ext('a','A','')),[]);
});
test('Invalid or newer list documents are rejected',()=>{
  validateList(doc({a:[ext('a','A')]},[{ids:[id('b')],name:'',time:1}]));
  for(const bad of [{version:2},{version:1,devices:{},retired:{}},doc({a:[{...ext('a','A'),id:'../x'}]}),doc({a:[ext('a','A','other')]}),doc({a:[ext('a','A','',{homepage:'javascript:1'})]}),doc({},[{ids:[],name:'',time:1}]),doc({},[{ids:['x'],name:'',time:1}])])assert.throws(()=>validateList(bad),/清单/);
});
