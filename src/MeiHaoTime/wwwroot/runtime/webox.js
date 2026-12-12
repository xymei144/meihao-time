// WeBox Script 1.0 native host. Site algorithms never belong in this file.
(function(){
 const backendCallSync=Widget.callSync,backendCallAsync=Widget.callAsync,backendCapabilities=Widget.capabilities,backendHtml=Object.freeze(Object.assign({},Widget.html)),backendBinary=Object.freeze(Object.assign({},Widget.binary)),backendCrypto=Object.freeze(Object.assign({},Widget.crypto)),hostConsole=Object.freeze(Object.assign({},console));
 const sync=(method,params)=>backendCallSync(method,params||{});
 const asyncCall=(method,params)=>backendCallAsync(method,params||{});
 const assert={ok(v,message){if(!v)throw Error(message||'脚本数据格式无效');},equal(a,b,message){if(a!==b)throw Error(message||'脚本字段不匹配');},notEqual(a,b,message){if(a===b)throw Error(message||'脚本字段冲突');}};
const own=(x,k)=>Object.prototype.hasOwnProperty.call(x,k);
const object=x=>assert.ok(x && typeof x==='object' && !Array.isArray(x),'object required');
const text=(x,max=1024,empty=false)=>assert.ok(typeof x==='string' && (empty || x.trim().length>0) && x.length<=max,'invalid string');
const unique=xs=>assert.equal(new Set(xs).size,xs.length,'duplicate identity');
function keys(x,allowed){object(x);for(const k of Object.keys(x))assert.ok(allowed.includes(k),'unknown field: '+k);}
function url(x,allowHttp=true){text(x,8192);return sync('url.validate',{url:x,allowHttp:!!allowHttp});}

function value(f,v,allowHttp=true){
 if(v===undefined){assert.ok(!f.required,'required: '+f.key);return v;}
 if(f.type==='boolean')assert.equal(typeof v,'boolean');
 else if(f.type==='number'){
  assert.ok(typeof v==='number'&&Number.isFinite(v));
  if(f.min!==undefined)assert.ok(v>=f.min);if(f.max!==undefined)assert.ok(v<=f.max);
  if(f.step!==undefined){const n=(v-(f.min??0))/f.step;assert.ok(Math.abs(n-Math.round(n))<1e-8);}
 }else{
  assert.equal(typeof v,'string');assert.ok(v.length<=(f.maxLength??(f.type==='url'?8192:1024)));
  if(!v.length){assert.ok(!f.required);if(f.type==='select')assert.ok(f.options.some(o=>o.value===''));return v;}
  if(f.required)assert.ok(v.trim().length>0);
  if(f.type==='select')assert.ok(f.options.some(o=>o.value===v));
  if(f.type==='url')url(v.trim(),allowHttp);
 }
 return f.type==='url'&&v?v.trim():v;
}
function fields(fs,{filter=false,allowHttp=true}={}){
 assert.ok(Array.isArray(fs)&&fs.length<=64);unique(fs.map(f=>f.key));
 for(const f of fs){
  keys(f,['key','label','type','default','required','help','placeholder','maxLength','min','max','step','options','showWhen','sensitive','searchable']);
  assert.ok(/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(f.key)&&!['constructor','prototype','__proto__'].includes(f.key));text(f.label,80);
  assert.ok((filter?['select']:['text','url','secret','select','number','boolean']).includes(f.type));
  for(const k of ['required','sensitive','searchable'])if(own(f,k))assert.equal(typeof f[k],'boolean');
  for(const k of ['help','placeholder'])if(own(f,k))text(f[k],1024,true);
  if(f.type==='secret')assert.ok(!own(f,'default')&&f.sensitive!==false);
  if(own(f,'maxLength'))assert.ok(Number.isInteger(f.maxLength)&&f.maxLength>0&&f.maxLength<=8192);
  if(f.type==='select'){
   assert.ok(Array.isArray(f.options)&&f.options.length>0&&f.options.length<=500);unique(f.options.map(o=>o.value));
   for(const o of f.options){keys(o,['label','value','home']);text(o.label,80);text(o.value,1024,true);if(own(o,'home')){assert.ok(['1.2','1.3','1.4','1.5'].includes(source?.api),'home 声明需要 api 1.2 或更高');assert.equal(typeof o.home,'boolean');}}
  }
  if(f.type==='number'){
   for(const k of ['min','max','step'])if(own(f,k))assert.ok(typeof f[k]==='number'&&Number.isFinite(f[k]));
   if(own(f,'min')&&own(f,'max'))assert.ok(f.min<=f.max);if(own(f,'step'))assert.ok(f.step>0);
  }
  if(own(f,'default'))value(f,f.default,allowHttp);
  if(f.showWhen){keys(f.showWhen,['key','equals','oneOf']);assert.notEqual(own(f.showWhen,'equals'),own(f.showWhen,'oneOf'));const parent=fs.find(x=>x.key===f.showWhen.key);assert.ok(parent,'unknown dependency');const candidates=own(f.showWhen,'oneOf')?f.showWhen.oneOf:[f.showWhen.equals];assert.ok(Array.isArray(candidates)&&candidates.length>0);for(const c of candidates)value({...parent,required:false},c,allowHttp);}
 }
 const done=new Set(),active=new Set();
 function visit(f){assert.ok(!active.has(f.key),'cyclic dependency');if(done.has(f.key))return;active.add(f.key);if(f.showWhen)visit(fs.find(x=>x.key===f.showWhen.key));active.delete(f.key);done.add(f.key);}
 fs.forEach(visit);return fs;
}
function inputs(fs,supplied={},options={}){
 fields(fs,options);object(supplied);for(const k of Object.keys(supplied))assert.ok(fs.some(f=>f.key===k),'undeclared input');
 const out=Object.create(null),seen=new Set();
 function resolve(f){
  if(seen.has(f.key))return;seen.add(f.key);
  if(f.showWhen){const p=fs.find(x=>x.key===f.showWhen.key);resolve(p);if(!own(out,p.key)||!(own(f.showWhen,'oneOf')?f.showWhen.oneOf:[f.showWhen.equals]).includes(out[p.key]))return;}
  const v=own(supplied,f.key)?supplied[f.key]:f.default;
  const checked=value(f,v,options.allowHttp);if(checked!==undefined)out[f.key]=checked;
 }
 fs.forEach(resolve);return Object.freeze(out);
}
function manifest(s){
 s=Object.assign({allowHttp:true},s);
 keys(s,['api','id','name','version','settings','filters','list','detail','play','search','cache','requires','media','icon','allowHttp','category','live','programmes']);
 assert.ok(['1.0','1.1','1.2','1.3','1.4','1.5'].includes(s.api),'此脚本需要更新的 WeBox 原生接口');assert.ok(/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(s.id));text(s.name,80);assert.ok(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(s.version));
 for(const k of ['list','detail','play'])assert.equal(typeof s[k],'function');
 for(const k of ['filters','search','programmes'])if(own(s,k))assert.equal(typeof s[k],'function');
 if(own(s,'allowHttp'))assert.equal(typeof s.allowHttp,'boolean');
 if(own(s,'category')){assert.ok(['1.3','1.4','1.5'].includes(s.api),'内容类别需要 WeBox API 1.3 或更新接口');assert.ok(['js','podcast','radio','live'].includes(s.category),'资源类别无效');}
 if(s.programmes)assert.equal(s.category,'live','programmes 仅用于视频直播源');
 if(s.live){
  assert.equal(s.category,'live','live 配置仅用于视频直播源');keys(s.live,['epgUrl','epgSetting','catchupDays']);
  if(s.live.epgUrl)url(s.live.epgUrl,s.allowHttp);
  if(s.live.epgSetting)assert.ok((s.settings?.fields||[]).some(f=>f.key===s.live.epgSetting&&f.type==='url'),'epgSetting 必须指向 URL 配置项');
  if(own(s.live,'catchupDays'))assert.ok(Number.isInteger(s.live.catchupDays)&&s.live.catchupDays>=0&&s.live.catchupDays<=30,'回看天数无效');
 }
 if(s.icon){if(typeof s.icon==='string' && s.icon.startsWith('data:'))sync('image.validateIcon',{value:s.icon});else url(s.icon,s.allowHttp);}
 if(s.settings){keys(s.settings,['fields']);fields(s.settings.fields,{allowHttp:s.allowHttp});}
 if(s.cache){keys(s.cache,['list','detail','filters']);for(const v of Object.values(s.cache))assert.ok(Number.isInteger(v)&&v>=0&&v<=86400);}
  if(s.requires){assert.ok(Array.isArray(s.requires));unique(s.requires);for(const c of s.requires)assert.ok(['html','crypto','compute','memoryHls','mediaProcessor','livePlaylist','binary','dom','audio','imageDecoder','browserSession','cencMp4','cencDash'].includes(c));}
 if(s.media){keys(s.media,['request','response','playlist']);for(const f of Object.values(s.media))assert.equal(typeof f,'function');}
 return s;
}
// Public image references remain strings for ordinary covers. The private envelope
// carries an explicitly declared decoder to the native image loader, never to HTTP.
function imageRef(x,allowHttp=true){
 if(typeof x==='string')return url(x,allowHttp);
 keys(x,['url','headers','decode','fallbacks']);url(x.url,allowHttp);
 if(own(x,'fallbacks')){assert.ok(Array.isArray(x.fallbacks)&&x.fallbacks.length>0&&x.fallbacks.length<=3&&!own(x,'decode'),'封面备用地址无效');for(const fallback of x.fallbacks)url(fallback,allowHttp);}
 if(own(x,'headers')){object(x.headers);const seen=new Set();for(const [k,v]of Object.entries(x.headers)){const name=k.toLowerCase();assert.ok(['user-agent','referer','origin','accept'].includes(name)&&!seen.has(name));seen.add(name);text(v,1024);assert.ok(!/[\x00-\x1f\x7f]/.test(v));}}
 if(!own(x,'decode'))return;
 assert.ok(['1.4','1.5'].includes(source.api) && source.requires?.includes('imageDecoder'),'加密封面需要 WeBox API 1.4 和 imageDecoder');
 keys(x.decode,['algorithm','key','iv','padding']);assert.equal(x.decode.algorithm,'aes-cbc');
 assert.ok(typeof x.decode.key==='string' && /^(?:[0-9a-f]{32}|[0-9a-f]{48}|[0-9a-f]{64})$/i.test(x.decode.key),'invalid image key');
 assert.ok(typeof x.decode.iv==='string' && /^[0-9a-f]{32}$/i.test(x.decode.iv),'invalid image iv');
 assert.ok(['none','pkcs7'].includes(x.decode.padding),'invalid image padding');
}
function imagePath(x){return !x?'':typeof x==='string'?x:'webox:image:'+JSON.stringify({url:x.url,...(x.headers?{headers:x.headers}:{}),...(x.decode?{decode:x.decode}:{}),...(x.fallbacks?{fallbacks:x.fallbacks}:{})});}
function card(x,allowHttp=true){
 keys(x,['id','title','kind','poster','subtitle','summary','rating','catchupDays','epgName','externalUrl']);text(x.id);text(x.title,240);assert.ok(['movie','series','live','unknown'].includes(x.kind));
 if(own(x,'externalUrl'))url(x.externalUrl,allowHttp);
 if(source.category==='live')assert.equal(x.kind,'live','视频直播源只能返回直播频道');
 if(own(x,'epgName')){assert.equal(source.category,'live');text(x.epgName,240);}
 if(own(x,'catchupDays'))assert.ok(source.category==='live'&&Number.isInteger(x.catchupDays)&&x.catchupDays>=0&&x.catchupDays<=(source.live?.catchupDays||0),'频道回看天数无效');
 if(own(x,'summary'))text(x.summary,65536,true);
 if(x.poster)imageRef(x.poster,allowHttp);if(own(x,'subtitle'))text(x.subtitle,1024,true);
 if(x.rating){keys(x.rating,['value','scale','label']);assert.ok(Number.isFinite(x.rating.value)&&Number.isFinite(x.rating.scale)&&x.rating.scale>0&&x.rating.value>=0&&x.rating.value<=x.rating.scale);text(x.rating.label,80);}
}
function page(p,seen=new Set(),allowHttp=true){
 keys(p,['items','nextCursor']);assert.ok(Array.isArray(p.items)&&p.items.length<=1000);p.items.forEach(x=>card(x,allowHttp));
 assert.ok(own(p,'nextCursor'));if(p.nextCursor!==null){text(p.nextCursor,2048);assert.ok(!seen.has(p.nextCursor),'repeated cursor');seen.add(p.nextCursor);}return p;
}
function detail(d,id,allowHttp=true){
 keys(d,['id','title','kind','poster','summary','subtitle','rating','groups','catchupDays','epgName','externalUrl']);assert.equal(d.id,id);card(Object.assign({title:id},Object.fromEntries(Object.entries(d).filter(([k])=>!['groups','summary'].includes(k)))),allowHttp);
 if(own(d,'summary'))text(d.summary,65536,true);assert.ok(Array.isArray(d.groups));unique(d.groups.map(g=>g.id));
 for(const g of d.groups){keys(g,['id','name','episodes']);text(g.id);text(g.name,240);assert.ok(Array.isArray(g.episodes));unique(g.episodes.map(e=>e.id));if(d.kind==='movie')assert.ok(g.episodes.length<=1);for(const e of g.episodes){keys(e,['id','name','subtitle','poster']);text(e.id);text(e.name,240);if(own(e,'subtitle'))text(e.subtitle,1024,true);if(e.poster)imageRef(e.poster,allowHttp);}}return d;
}
function play(p,source){
 keys(p,['sources']);assert.ok(Array.isArray(p.sources));unique(p.sources.map(s=>s.id));
 for(const s of p.sources){
   keys(s,['id','name','url','manifest','baseUrl','mime','headers','downloadable','processor','summary','cenc','cencDash']);text(s.id);text(s.name,240);assert.notEqual(own(s,'url'),own(s,'manifest'));
  if(own(s,'url'))url(s.url,source.allowHttp);else{assert.ok(source.requires?.includes('memoryHls'));text(s.manifest,2*1024*1024);assert.ok(s.manifest.startsWith('#EXTM3U'));url(s.baseUrl,source.allowHttp);}
  if(s.summary)text(s.summary,65536,true);if(s.mime)text(s.mime,120);if(own(s,'downloadable'))assert.equal(typeof s.downloadable,'boolean');
  if(s.headers){object(s.headers);for(const [k,v]of Object.entries(s.headers)){assert.ok(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(k));text(v,16384,true);assert.ok(!/[\r\n]/.test(v));}}
   if(s.cenc){assert.ok(source.requires?.includes('cencMp4'),'需要 cencMp4 能力声明');object(s.cenc);assert.ok(!s.processor&&!s.manifest,'CENC 片源不能混合其他处理器');}
   if(s.cencDash){
    assert.ok(source.requires?.includes('cencDash'),'需要 cencDash 能力声明');object(s.cencDash);
    assert.ok(!s.cenc&&!s.processor&&!s.manifest,'DASH CENC 片源不能混合其他处理器');
    for(const track of [s.cencDash.video,s.cencDash.audio]){object(track);url(track.url,source.allowHttp);}
   }
  if(s.processor){keys(s.processor,['request','response','playlist','context']);assert.ok(s.processor.request||s.processor.response||s.processor.playlist);assert.ok(source.requires?.includes('mediaProcessor'));for(const k of ['request','response','playlist'])if(s.processor[k])assert.ok(s.processor[k]===k&&typeof source.media?.[k]==='function');object(s.processor.context??{});}
 }return p;
}

let source=null,settings={},ready=false,invocationRefresh=false;
const chains=new Map();
function freeze(v){if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;}
function clone(v){return JSON.parse(JSON.stringify(v));}
function fail(code,message,details){assert.ok(['CONFIG_REQUIRED','AUTH_REQUIRED','NETWORK','RATE_LIMITED','NOT_FOUND','UNSUPPORTED','INVALID_RESPONSE','CANCELLED','TIMEOUT','INTERACTION_REQUIRED','BROWSER_REJECTED','SESSION_SYNC_FAILED','SESSION_CHANGED'].includes(code));text(message,800);throw Error('WBX_ERROR:'+JSON.stringify({code,message,sourceId:source?.id||"",details:details||{}}));}
function fieldParams(definitions){return definitions.map(f=>({name:f.key,title:f.label,type:f.type==='select'?'enumeration':f.type,
 required:!!f.required,value:own(f,'default')?String(f.default):undefined,enumOptions:(f.options||[]).map(o=>({title:o.label,value:o.value,...(own(o,'home')?{home:o.home}:{})})),
 belongTo:f.showWhen?[{paramName:f.showWhen.key,value:own(f.showWhen,'equals')?[String(f.showWhen.equals)]:f.showWhen.oneOf.map(String)}]:[],
 description:f.help||'',placeholder:f.placeholder||'',nativeField:Object.assign({},f,{_allowHttp:!!source.allowHttp}),sensitive:f.type==='secret'||!!f.sensitive}));}
function metadata(definitions=[],configured=false){
 if(!source)throw Error('缺少 WeBox.define 注册');
 const globals=fieldParams(source.settings?.fields||[]).map(p=>Object.assign({},p,{name:'__wbSetting_'+p.name,belongTo:p.belongTo.map(d=>Object.assign({},d,{paramName:'__wbSetting_'+d.paramName}))})),params=fieldParams(definitions);
 const cache=source.cache||{};
 const m={id:source.id,title:source.name,version:source.version,requiredVersion:'0.0.7',hostProtocol:'webox',nativeApi:source.api,sourceCategory:source.category||'js',
 liveGuideUrl:source.live?.epgSetting?(typed(source.settings?.fields||[],settings)[source.live.epgSetting]||source.live.epgUrl||''):(source.live?.epgUrl||''),liveCatchupDays:source.live?.catchupDays||0,liveProgrammes:typeof source.programmes==='function',
 catalogReady:!source.filters||configured,globalParams:globals,detailCacheDuration:cache.detail??60,icon:source.icon||'',
 allowHttp:!!source.allowHttp,requires:Array.isArray(source.requires)?source.requires.slice():[],modules:[{id:'native-list',title:source.name,functionName:'__wbList',cacheDuration:cache.list??300,
 params:params.concat([{name:'__wb_page',type:'page'}])},{id:'native-play',title:'播放',functionName:'__wbPlay',type:'stream',cacheDuration:0,params:[]}]};
 if(source.search)m.search={id:'native-search',title:'搜索',functionName:'__wbSearch',cacheDuration:0,
 params:[{name:'keyword',title:'关键词',type:'input',required:true},{name:'__wb_page',type:'page'}].concat(params.filter(p=>p.nativeField?.searchable))};
 return m;
}
function typed(definitions,raw){
 const values=Object.create(null);
 for(const f of definitions){if(!own(raw,f.key))continue;let v=raw[f.key];
  if(f.type==='boolean'){if(v===true||v==='true')v=true;else if(v===false||v==='false')v=false;else fail('CONFIG_REQUIRED','请检查'+f.label,{fields:[f.key]});}
  if(f.type==='number'){if(v==='')continue;if(typeof v==='string')v=Number(v);}
  values[f.key]=v;
 }
 try{return inputs(definitions,values,{allowHttp:source.allowHttp});}
 catch(e){fail('CONFIG_REQUIRED','请检查内容源配置或筛选条件');}
}
async function request(method,address,options={},followRedirects=true){
 url(address,source.allowHttp);assert.ok(['json','text','bytes'].filter(k=>own(options,k)).length<=1,'请求只能包含一种正文');
 if(method==='GET')assert.ok(!own(options,'json')&&!own(options,'text')&&!own(options,'bytes'),'GET 不接受正文');
 const type=options.responseType||'json';assert.ok(['json','text','base64'].includes(type));
 if(own(options,'mediaProbe')){assert.equal(typeof options.mediaProbe,'boolean');assert.ok(!options.mediaProbe || method==='GET'&&type==='base64'&&source.requires?.includes('mediaProcessor'),'媒体预检需要二进制 GET 和 mediaProcessor');}
 const timeout=options.timeoutMs??18000;assert.ok(Number.isInteger(timeout)&&timeout>=1&&timeout<=60000);
 if(own(options,'maxResponseBytes'))assert.ok(Number.isInteger(options.maxResponseBytes)&&options.maxResponseBytes>0&&options.maxResponseBytes<=4194304,'响应上限无效');
 const headers=Object.assign({},options.headers||{});
 if(own(options,'json')&&!Object.keys(headers).some(k=>k.toLowerCase()==='content-type'))headers['Content-Type']='application/json';
 const p={url:address,method,headers,params:options.query,maxResponseBytes:options.maxResponseBytes,timeout:timeout/1000,native:true,httpsOnly:!source.allowHttp,
 decodable:false,base64Data:type==='base64',zlibMode:!!options.decodeContent,mediaProbe:options.mediaProbe===true,allow_redirects:followRedirects};
 if(own(options,'json'))p.data=JSON.stringify(options.json);if(own(options,'text'))p.data=options.text;if(own(options,'bytes')){text(options.bytes,12*1024*1024,true);p.bodyBase64=options.bytes;}
 const result=await asyncCall('request',p),responseHeaders={};
 url(result.url,source.allowHttp);
 for(const [k,v]of Object.entries(result.headers||{}))if(k.toLowerCase()!=='set-cookie')responseHeaders[k.toLowerCase()]=v;
 let data=result.data;
 if(type==='json'){try{data=JSON.parse(data);}catch(e){fail('INVALID_RESPONSE','接口返回的 JSON 无效');}}
 return {status:result.statusCode,url:result.url,headers:responseHeaders,data,...(Number.isInteger(result.size)?{size:result.size}:{})};
}
function context(followRedirects=true){
 const configured=typed(source.settings?.fields||[],settings);
 return Object.freeze({settings:freeze(clone(configured)),signal:Object.freeze({get aborted(){return !!sync('native.cancelled');},throwIfAborted(){if(sync('native.cancelled'))fail('CANCELLED','操作已取消');}}),
  cache:Object.freeze({get generation(){return sync('native.cache.generation');},seconds:n=>sync('native.cache.seconds',{seconds:n})}),
   capabilities:Object.freeze({cardSummary:true,detailSubtitle:true,detailRating:true,imageHeaders:true,imageFallbacks:true,cencMp4:!!backendCapabilities.cencMp4,cencDash:!!backendCapabilities.cencDash,html:true,crypto:true,memoryHls:true,mediaProcessor:!!backendCapabilities.mediaProcessor,livePlaylist:!!backendCapabilities.livePlaylist,binary:!!backendCapabilities.binary,compute:backendCapabilities.compute,dom:!!backendCapabilities.dom,audio:true,episodeMetadata:true,imageDecoder:!!backendCapabilities.imageDecoder,browserSession:!!backendCapabilities.browserSession,browserMedia:!!backendCapabilities.browserMedia,browserTap:!!backendCapabilities.browserTap,browserHeaders:!!backendCapabilities.browserHeaders,browserHtmlCheck:!!backendCapabilities.browserHtmlCheck,externalUrl:true,browserFailureDetails:!!backendCapabilities.browserFailureDetails}),
  fail,log(level,message){assert.ok(['debug','info','warn','error'].includes(level));hostConsole[level](String(message));},
  url:Object.freeze({resolve:(r,b)=>sync('url.resolve',{url:String(r),base:String(b)}),origin:u=>sync('url.origin',{url:u})}),
  http:Object.freeze({get:(u,o)=>request('GET',u,o,followRedirects),post:(u,o)=>request('POST',u,o,followRedirects)}),
  store:Object.freeze({get:async k=>sync('native.store.get',{key:k}),set:async(k,v)=>{sync('native.store.set',{key:k,value:v});},remove:async k=>{sync('native.store.remove',{key:k});}}),
  html:backendHtml,binary:backendBinary,
  crypto:Object.freeze(Object.assign({},backendCrypto,{rsaEncrypt:(t,k)=>sync('crypto.rsa',{text:String(t),key:k}),rsaDecrypt:(t,k)=>sync('crypto.rsa',{text:String(t),key:k,decrypt:true})})),
  compute:Object.freeze({run:o=>asyncCall('compute',{code:o.code,input:o.input,binaries:o.binaries,timeout:(o.timeoutMs||60000)/1000})}),
  browser:Object.freeze({run:o=>{assert.ok(source.api==='1.5'&&source.requires?.includes('browserSession'),'网页会话需要 API 1.5 和 browserSession 声明');assert.ok(backendCapabilities.browserSession,'当前宿主缺少网页会话能力');return asyncCall('browser',clone(o)).catch(e=>{const raw=String(e.message||'');const start=raw.indexOf('WBX_BROWSER:');if(start>=0){try{const error=JSON.parse(raw.slice(start+12));fail(error.code,error.message,error.details);}catch(parsed){if(String(parsed.message).includes('WBX_ERROR:'))throw parsed;}}throw e;});}}),
  dom:Object.freeze({userAgent:()=>{assert.ok(source.requires?.includes('dom')&&backendCapabilities.dom,'缺少声明或 DOM 验证能力');return asyncCall('dom.userAgent',{});},run:o=>{assert.ok(source.requires?.includes('dom')&&backendCapabilities.dom,'缺少声明或 DOM 验证能力');keys(o,['code','codeBase64','compression','messageType','errorType','userAgent','timeoutMs']);const p=clone(o);delete p.timeoutMs;p.timeout=(o.timeoutMs??20000)/1000;assert.ok(Number.isInteger(p.timeout)&&p.timeout>=1&&p.timeout<=30,'DOM 时限无效');return asyncCall('dom',p);}})
 });
}
let definitions=[],definitionsUntil=0;
async function configure(preserveChains=false){
 const c=context();definitions=source.filters?await source.filters(c,freeze({})):[];fields(definitions,{filter:true,allowHttp:source.allowHttp});fields(definitions.filter(f=>f.searchable),{filter:true,allowHttp:source.allowHttp});
 ready=true;definitionsUntil=Date.now()+sync('native.cache.seconds',{seconds:source.cache?.filters??3600})*1000;if(!preserveChains)chains.clear();return metadata(definitions,true);
}
function entry(x){
 return {id:x.id,type:'url',title:x.title,link:'webox:content:'+encodeURIComponent(x.id),posterPath:imagePath(x.poster),description:x.subtitle||'',overview:x.summary||'',
  ...(x.externalUrl?{externalUrl:x.externalUrl}:{}),...(x.kind==='movie'?{mediaType:'movie'}:x.kind==='series'?{mediaType:'tv'}:{}),
 rating:x.rating?String(x.rating.value):'',ratingSource:x.rating?.label||'',isLive:x.kind==='live',liveEpgName:x.epgName||'',liveCatchupDays:source.category==='live'?(x.catchupDays??source.live?.catchupDays??0):0,isAudio:source.category==='podcast'||source.category==='radio'};
}
async function browse(p,search){
 if(!ready || (source.filters && Date.now()>=definitionsUntil))await configure(true);
 const c=context(),all=search?definitions.filter(f=>f.searchable):definitions;
 const selected=typed(all,p),number=Number(p.__wb_page||1);assert.ok(Number.isInteger(number)&&number>0);
  const query=String(p.keyword||'').trim();if(search && (!query||query.length>200))fail('INVALID_RESPONSE','请输入有效搜索词');
  const surface=p.__wb_surface==='home'?'home':'browse';
  const key=JSON.stringify([search,selected,query,settings,surface]);
 let chain=chains.get(key);if(number===1||!chain){chain=new Map([[1,null]]);if(chains.size>=32)chains.delete(chains.keys().next().value);chains.set(key,chain);}
 if(!chain.has(number))fail('INVALID_RESPONSE','分页状态已失效，请刷新列表');
 const cursor=chain.get(number);if(number>1&&cursor===null)return {items:[],hasMore:false};
  const req=freeze({filters:clone(selected),cursor,limit:30,refresh:invocationRefresh,...(search?{query}:{}),...(['1.2','1.3','1.4','1.5'].includes(source.api)?{surface}:{})});
 const result=await (search?source.search:source.list)(c,req);
 const previous=new Set(Array.from(chain.entries()).filter(([n,v])=>n<=number&&v!==null).map(([n,v])=>v));
 page(result,previous,source.allowHttp);chain.set(number+1,result.nextCursor);
 return {items:result.items.map(entry),hasMore:result.nextCursor!==null,filters:fieldParams(definitions)};
}
function identity(link){
 assert.ok(typeof link==='string'&&link.startsWith('webox:episode:'));
 const data=JSON.parse(decodeURIComponent(link.slice(14)));keys(data,['contentId','groupId','episodeId','live']);
 for(const k of ['contentId','groupId','episodeId'])text(data[k]);return data;
}
globalThis.WeBox=Object.freeze({define(s){
 assert.ok(!source,'只能注册一个 WeBox 内容源');s=manifest(s);
 for(const capability of s.requires||[]){assert.ok(capability!=='browserSession'||s.api==='1.5','网页会话需要 API 1.5');assert.ok(capability!=='compute'||backendCapabilities.compute,'缺少独立计算能力');assert.ok(capability!=='dom'||backendCapabilities.dom,'缺少 DOM 验证能力，请更新 WeBox 应用');}
 if(Array.isArray(s.requires))s.requires=Object.freeze(s.requires.slice());
 source=Object.freeze(s);
 ['callSync','callAsync','http','tmdb','sharedCache','compute'].forEach(k=>{try{delete globalThis.Widget[k];}catch(_){}});
 ['callSwiftSync','callSwiftAsync'].forEach(k=>{try{if(!delete globalThis[k])globalThis[k]=undefined;}catch(_){try{globalThis[k]=undefined;}catch(__){}}});
}});
globalThis.__wbHasSource=()=>!!source;globalThis.__wbPolicy=()=>source?JSON.stringify({allowHttp:!!source.allowHttp,requires:Array.isArray(source.requires)?source.requires.slice():[]}):'';
globalThis.__wbMetadata=()=>JSON.stringify(metadata());
globalThis.__wbSetRefresh=value=>{invocationRefresh=!!value;};
globalThis.__wbSetSettings=raw=>{const next=JSON.parse(raw);if(JSON.stringify(next)!==JSON.stringify(settings)){settings=next;ready=false;chains.clear();}};
globalThis.__wbConfigure=async()=>configure();
globalThis.__wbList=async p=>browse(p,false);
// Built-in audio homes share one engine evaluation while their independent HTTP requests overlap.
globalThis.__wbHome=async requests=>{
 assert.ok(['dev.webox.builtin.radio','dev.webox.builtin.podcasts'].includes(source.id),'仅内置音频目录支持首页批量读取');
 assert.ok(Array.isArray(requests)&&requests.length>0&&requests.length<=4,'首页分区数量无效');
 unique(requests.map(x=>x.index));
 for(const request of requests){keys(request,['index','params']);assert.ok(Number.isInteger(request.index)&&request.index>=0&&request.index<16);object(request.params);assert.equal(request.params.__wb_surface,'home');}
 if(!ready || (source.filters && Date.now()>=definitionsUntil))await configure(true);
 await Promise.all(requests.map(async request=>{
  let outcome;
  try{outcome={index:request.index,result:await browse(request.params,false)};}
  catch(error){context().signal.throwIfAborted();if(/\bout of memory\b/i.test(String(error.message||error)))throw error;outcome={index:request.index,error:String(error.message||error).slice(0,4096)};}
  await asyncCall('native.catalog.progress',outcome);
 }));
 return {completed:requests.length};
};
globalThis.__wbSearch=async p=>browse(p,true);
globalThis.__wbDetail=async p=>{
 const id=typeof p==='string'&&p.startsWith('webox:content:')?decodeURIComponent(p.slice(14)):p;
 const d=await source.detail(context(),freeze({id}));detail(d,id,source.allowHttp);
 const names=d.groups.map(g=>g.name);
 return Object.assign(entry(d),{title:d.title||'',overview:d.summary||'',childItems:d.groups.flatMap(g=>g.episodes.map(e=>({id:JSON.stringify([d.id,g.id,e.id]),type:'url',title:e.name,description:e.subtitle||'',posterPath:imagePath(e.poster||d.poster),
 episodeGroup:names.filter(n=>n===g.name).length>1?g.name+' · '+g.id:g.name,
 isLive:d.kind==='live',isAudio:source.category==='podcast'||source.category==='radio',link:'webox:episode:'+encodeURIComponent(JSON.stringify({contentId:d.id,groupId:g.id,episodeId:e.id,live:d.kind==='live'}))})))});
};
globalThis.__wbPlay=async p=>{
 const id=identity(p.link);if(id.live&&p.__wbPurpose==='download')fail('UNSUPPORTED','直播不支持下载');
 const archive=own(p,'__wbStartTime')||own(p,'__wbEndTime');let time={};
 if(archive){const start=Number(p.__wbStartTime),end=Number(p.__wbEndTime),now=Math.floor(Date.now()/1000);assert.ok(source.category==='live'&&Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&end>start&&end<=now&&now-start<=(source.live?.catchupDays||0)*86400,'回看时间范围无效');time={startTime:start,endTime:end};}
 const result=await source.play(context(),freeze(Object.assign({contentId:id.contentId,groupId:id.groupId,episodeId:id.episodeId,purpose:p.__wbPurpose||'playback',refresh:p.__weboxRefresh==='true'},time)));play(result,source);
 return result.sources.filter(s=>p.__wbPurpose!=='download'||s.downloadable!==false).map(s=>{
  const v=Object.assign({},s,{sourceId:s.id,mimeType:s.mime||'',isLive:!!id.live&&!archive,isAudio:source.category==='podcast'||source.category==='radio',audioSummary:s.summary||''});
  if(s.processor)v.processor={request:s.processor.request?'__wbMediaRequest':'',response:s.processor.response?'__wbMediaResponse':'',...(s.processor.playlist?{playlist:'__wbMediaPlaylist'}:{}),context:s.processor.context||{}};
  return v;
 });
};
globalThis.__wbProgrammes=async input=>{
 assert.ok(source.category==='live'&&typeof source.programmes==='function','这个源未提供原生节目单');
 text(input.contentId,1024);
 const result=await source.programmes(context(),freeze({contentId:input.contentId,refresh:!!input.refresh}));
 keys(result,['items']);assert.ok(Array.isArray(result.items)&&result.items.length<=3000,'节目单超过支持上限');
 const identities=new Set();
 return result.items.map(p=>{
  keys(p,['id','title','startTime','endTime','catchup','poster']);text(p.id,240);text(p.title,1024);
  assert.ok(!identities.has(p.id),'节目身份重复');identities.add(p.id);
  assert.ok(Number.isSafeInteger(p.startTime)&&Number.isSafeInteger(p.endTime)&&p.startTime>0&&p.endTime>p.startTime&&p.endTime-p.startTime<=86400,'节目时间无效');
  if(own(p,'catchup'))assert.equal(typeof p.catchup,'boolean');if(p.poster)url(p.poster,source.allowHttp);
  return Object.assign({},p,{catchup:p.catchup===true});
 }).sort((a,b)=>a.startTime-b.startTime);
};
globalThis.__wbMediaRequest=async input=>{
 const result=await source.media.request(context(),freeze(clone(input)));if(result.url)url(result.url,source.allowHttp);return result;
};
globalThis.__wbMediaPlaylist=async input=>{
 const result=await source.media.playlist(context(),freeze(clone(input)));
 keys(result,['manifest','baseUrl']);text(result.manifest,512*1024);assert.ok(result.manifest.startsWith('#EXTM3U'));url(result.baseUrl,source.allowHttp);return result;
};
globalThis.__wbHongguoDanmakuPage=async input=>{
 assert.ok(source?.id==='dev.webox.hongguo'&&typeof globalThis.__weboxHongguoDanmakuPage==='function','红果弹幕入口不可用');
 return globalThis.__weboxHongguoDanmakuPage(context(false),freeze(clone(input)));
};
globalThis.__wbMediaResponse=async input=>{
 const result=await source.media.response(context(),freeze(clone(Object.assign({},input,{status:input.statusCode}))));
 return {body:result.body||input.body,mimeType:result.mime||''};
};
})();

if(typeof performance==='undefined')globalThis.performance={now:function(){return Date.now();}};
if(typeof TextEncoder==='undefined')globalThis.TextEncoder=function(){this.encode=function(text){var raw=unescape(encodeURIComponent(String(text))),a=new Uint8Array(raw.length);for(var i=0;i<a.length;i++)a[i]=raw.charCodeAt(i);return a;};};
if(typeof TextDecoder==='undefined')globalThis.TextDecoder=function(){this.decode=function(bytes){var raw='';for(var i=0;i<bytes.length;i++)raw+=String.fromCharCode(bytes[i]);try{return decodeURIComponent(escape(raw));}catch(e){return raw;}};};
