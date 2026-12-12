// WeBox's clean implementation of the public Widget contract.
(function(nativeSync, nativeAsync, nativeLog, nativeCryptoResource){
var module = {exports:{}};
var exports = module.exports;
var Widget = {};
var hostCapabilities=JSON.parse(nativeSync(JSON.stringify({method:'runtime.capabilities',params:{}})))||{};
Widget.capabilities=Object.freeze({protocol:'0.0.9',memoryHls:true,mediaProcessor:!!hostCapabilities.mediaProcessor,livePlaylist:true,binary:!!hostCapabilities.binary,cencMp4:!!hostCapabilities.cencMp4,imageDecoder:!!hostCapabilities.imageDecoder,
  compute:!!hostCapabilities.compute,browserSession:!!hostCapabilities.browserSession,browserMedia:!!hostCapabilities.browserMedia,browserTap:!!hostCapabilities.browserTap,browserHeaders:!!hostCapabilities.browserHeaders,browserHtmlCheck:!!hostCapabilities.browserHtmlCheck,browserFailureDetails:!!hostCapabilities.browserSession,dom:!!hostCapabilities.dom,cencDash:!!hostCapabilities.cencDash});
var callSwiftSync = function(methodName, params) {
  return JSON.parse(nativeSync(JSON.stringify({method:methodName,params:params||{}})));
};
var callSwiftAsync = function(methodName, params, callback) {
  return nativeAsync(JSON.stringify({method:methodName,params:params||{}})).then(callback);
};
var callAsyncInternal = async function(methodName, params) {
  var raw = await nativeAsync(JSON.stringify({method:methodName,params:params||{}}));
  var result = raw;
  if (typeof raw === 'string') { try { result=JSON.parse(raw); } catch (error) { if (!(error instanceof SyntaxError)) throw error; } }
  if (result && result.error) throw new Error(result.error);
  return result;
};
Widget.binary={
  size:function(handle){return callSwiftSync('binary.size',{handle:handle});},
  read:function(handle,offset,length){var s=atob(callSwiftSync('binary.read',{handle:handle,offset:offset,length:length})),a=new Uint8Array(s.length);for(var i=0;i<s.length;i++)a[i]=s.charCodeAt(i);return a;},
  slice:function(handle,offset,length){var p={handle:handle,offset:offset};if(length!==undefined)p.length=length;return callSwiftSync('binary.slice',p);},
  write:function(handle,offset,bytes){if(!bytes||bytes.length>65536)throw Error('单次写入超过 64 KiB');var s='';for(var i=0;i<bytes.length;i++)s+=String.fromCharCode(bytes[i]);return callSwiftSync('binary.write',{handle:handle,offset:offset,data:btoa(s)});},
  patch:function(handle,patches){return callSwiftSync('binary.patch',{handle:handle,patches:patches.map(function(p){var s='';for(var i=0;i<p.bytes.length;i++)s+=String.fromCharCode(p.bytes[i]);return {offset:p.offset,data:btoa(s)};})});},
  concat:function(handles){return callSwiftSync('binary.concat',{handles:handles});}
};
Widget.callSync = callSwiftSync;
Widget.resolveUrl=function(url,base){return callSwiftSync('url.resolve',{url:String(url),base:String(base)});};
// Shared library is resolved on first use, before or after a module's top-level code.
Object.defineProperty(globalThis,'CryptoJS',{configurable:true,get:function(){
  if(!globalThis.__compatCryptoJS)(0,eval)(nativeCryptoResource(''));
  var library=globalThis.__compatCryptoJS;
  Object.defineProperty(globalThis,'CryptoJS',{value:library,writable:true,configurable:true});
  return library;
},set:function(value){Object.defineProperty(globalThis,'CryptoJS',{value:value,writable:true,configurable:true});}});
function createCryptoJS(){return globalThis.CryptoJS;}
var require=function(name){if(name==='crypto-js'||name==='CryptoJS')return globalThis.CryptoJS;throw new Error('应用未提供依赖：'+name);};
globalThis.crypto={getRandomValues:function(array){
  if(!ArrayBuffer.isView(array)||array instanceof DataView||array instanceof Float32Array||array instanceof Float64Array)throw new TypeError('需要整数类型数组');
  var bytes=callSwiftSync('crypto.random',{size:array.byteLength});
  new Uint8Array(array.buffer,array.byteOffset,array.byteLength).set(bytes);return array;
}};
Widget.crypto={
  gzip:function(text,options){return callSwiftSync('crypto.gzip',Object.assign({},options||{},{text:String(text)}));},
  aesEncrypt:function(text,key,iv,options){return callSwiftSync('crypto.aes',Object.assign({},options||{},{text:String(text),key:String(key),iv:String(iv||''),decrypt:false}));},
  aesDecrypt:function(text,key,iv,options){return callSwiftSync('crypto.aes',Object.assign({},options||{},{text:String(text),key:String(key),iv:String(iv||''),decrypt:true}));},
  hash:function(algorithm,text,options){return callSwiftSync('crypto.hash',Object.assign({},options||{},{algorithm:algorithm,text:String(text)}));},
  hmac:function(algorithm,text,key,options){return callSwiftSync('crypto.hmac',Object.assign({},options||{},{algorithm:algorithm,text:String(text),key:String(key)}));},
  md5:function(text){return callSwiftSync('crypto.hash',{algorithm:'MD5',text:String(text)});},
  base64Encode:function(text){return callSwiftSync('crypto.encode',{text:String(text),from:'utf8',to:'base64'});},
  base64Decode:function(text){return callSwiftSync('crypto.encode',{text:String(text),from:'base64',to:'utf8'});}
};
var btoa=function(text){return callSwiftSync('crypto.encode',{text:String(text),from:'latin1',to:'base64'});};
var atob=function(text){return callSwiftSync('crypto.encode',{text:String(text),from:'base64',to:'latin1'});};
function loadJSEncrypt(){return function(){
  this.setPublicKey=function(key){this.key=key;};this.setPrivateKey=function(key){this.key=key;};
  this.encrypt=function(text){try{return callSwiftSync('crypto.rsa',{key:this.key,text:String(text)});}catch(_){return false;}};
  this.decrypt=function(text){try{return callSwiftSync('crypto.rsa',{key:this.key,text:String(text),decrypt:true});}catch(_){return false;}};
};}
globalThis.JSEncrypt=loadJSEncrypt();
Widget.callAsync = callAsyncInternal;
Widget.compute={run:function(options){return callAsyncInternal('compute',options||{});}};
function __rexI18nLookup(value) {
  if (typeof value !== 'string') return value;
  var meta = globalThis.WidgetMetadata;
  var dict = (typeof meta === 'object' && meta && meta.i18n && typeof meta.i18n === 'object') ? meta.i18n : null;
  if (!dict) return value;
  var rawTag = String(hostCapabilities.language || '').trim().replace(/_/g, '-');
  if (!rawTag) return value;
  var lowerTag = rawTag.toLowerCase();
  var parts = lowerTag.split('-').filter(Boolean);
  var base = parts[0] || '';
  var candidates = [lowerTag];
  if (base === 'zh') {
    if (parts.indexOf('hant') >= 0 || parts.indexOf('tw') >= 0 || parts.indexOf('hk') >= 0 || parts.indexOf('mo') >= 0) {
      candidates.push('zh-hant');
    } else if (parts.indexOf('hans') >= 0 || parts.indexOf('cn') >= 0 || parts.indexOf('sg') >= 0) {
      candidates.push('zh-hans');
    }
  }
  if (base && candidates.indexOf(base) < 0) candidates.push(base);
  var keys = Object.keys(dict);
  for (var i = 0; i < candidates.length; i += 1) {
    var target = candidates[i];
    for (var j = 0; j < keys.length; j += 1) {
      if (keys[j].trim().replace(/_/g, '-').toLowerCase() === target) {
        var table = dict[keys[j]];
        if (table && typeof table === 'object' && typeof table[value] === 'string' && table[value].length > 0) {
          return table[value];
        }
      }
    }
  }
  return value;
}
Widget.i18n = function(value) {
  if (typeof value !== 'string') return value;
  var localized = __rexI18nLookup(value);
  return localized !== value ? localized : callSwiftSync('i18n',{value:value});
};
Widget.storage = {
  get:function(key){return callSwiftSync('storage.getItem',{key:key});},
  set:function(key,value){callSwiftSync('storage.setItem',{key:key,value:value});},
  remove:function(key){callSwiftSync('storage.removeItem',{key:key});},
  clear:function(){callSwiftSync('storage.clear',{});},
  keys:function(){return callSwiftSync('storage.keys',{})||[];}
};
Widget.sharedCache = {
  get:function(namespace,key){return callSwiftSync('sharedCache.getItem',{namespace:namespace,key:key});},
  set:function(namespace,key,value){callSwiftSync('sharedCache.setItem',{namespace:namespace,key:key,value:value});},
  remove:function(namespace,key){callSwiftSync('sharedCache.removeItem',{namespace:namespace,key:key});},
  keys:function(namespace){return callSwiftSync('sharedCache.keys',{namespace:namespace})||[];}
};
Widget.http = {};
['get','post','put','delete'].forEach(function(name) {
  Widget.http[name] = async function(url, data, options) {
    var hasBody=name==='post'||name==='put';
    var opt=(hasBody?options:data)||{};
    var request={url:url,method:name.toUpperCase(),headers:opt.headers,params:opt.params,
      allow_redirects:opt.allow_redirects,timeout:opt.timeout,decodable:opt.decodable!==false,base64Data:opt.base64Data||false};
    if (hasBody) request.data=data;
    if (name==='get'||name==='post') request.zlibMode=opt.zlibMode||false;
    return callAsyncInternal('request',request);
  };
});
Widget.http.request=function(options){return callAsyncInternal('request',options||{});};
Widget.tmdb={get:function(api,options){return callAsyncInternal('tmdb',{api:api,params:(options||{}).params||{}});}};
Widget.html={load:function(html,options,isDocument){return globalThis.cheerio.load(String(html),options,isDocument);}};
var consoleObj={};
['log','info','debug','warn','error'].forEach(function(level){
  consoleObj[level]=function(){nativeLog(JSON.stringify({level:level,message:Array.prototype.map.call(arguments,function(x){try{return typeof x==='string'?x:JSON.stringify(x);}catch(_){return String(x);}}).join(' ')}));};
});
function __weboxMetadata() {
  if(typeof globalThis.__wbHasSource==='function'&&globalThis.__wbHasSource())return globalThis.__wbMetadata();
  var meta=globalThis.WidgetMetadata;
  if(typeof meta!=='object'||!meta) throw new Error('缺少 WidgetMetadata');
  return JSON.stringify(meta);
}
async function __weboxInvoke(name, argsJson) {
  var fn=globalThis[name];
  if(typeof fn!=='function') throw new Error('模块没有定义函数：'+name);
  var result=await fn.apply(globalThis,JSON.parse(argsJson));
  if(result===null||result===undefined) return 'null';
  return typeof result==='string'?result:JSON.stringify(result);
}
globalThis.module=module;
globalThis.exports=exports;
globalThis.Widget=Widget;
globalThis.callSwiftSync=callSwiftSync;
globalThis.callSwiftAsync=callSwiftAsync;
globalThis.createCryptoJS=createCryptoJS;
globalThis.require=require;
globalThis.btoa=btoa;
globalThis.atob=atob;
globalThis.loadJSEncrypt=loadJSEncrypt;
globalThis.console=consoleObj;
globalThis.__weboxMetadata=__weboxMetadata;
globalThis.__weboxInvoke=__weboxInvoke;
})(globalThis.__nativeSync, globalThis.__nativeAsync, globalThis.__nativeLog, globalThis.__nativeCryptoResource);
