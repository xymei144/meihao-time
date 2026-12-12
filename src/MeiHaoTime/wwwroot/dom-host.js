// Trusted parent. Native code polls this page; no JavascriptInterface is exposed.
(function(){
 'use strict';
 let active=null;
 window.runDom=function(raw,token){
  if(active)throw Error('DOM task already started');
  const request=JSON.parse(raw),frame=document.createElement('iframe');
  const task={token,frame,reply:null};active=task;
  frame.setAttribute('sandbox','allow-scripts');
  frame.setAttribute('aria-hidden','true');
  frame.setAttribute('allow',"camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'; usb 'none'; clipboard-read 'none'; clipboard-write 'none'");
  frame.style.cssText='position:absolute;inset:0;width:100%;height:100%;border:0;pointer-events:none;';
  function finish(reply){
   if(task.reply)return;
   window.removeEventListener('message',receive);
   try{if(JSON.stringify(reply).length>65536)reply={ok:false,error:'DOM result exceeds 64 KiB'};}catch(_){reply={ok:false,error:'DOM result is not JSON'};}
   task.reply=reply;frame.remove();
  }
  function receive(event){
   if(event.source!==frame.contentWindow)return;
   const data=event.data;
   if(!data||typeof data!=='object'||Array.isArray(data))return;
   if(data.type===request.errorType){finish({ok:false,error:'DOM task reported a failure'});return;}
   if(data.type!==request.messageType)return;
   if(data.blocked){finish({ok:false,error:'Website rejected this browser environment'});return;}
   if(!data.result||typeof data.result!=='object'){finish({ok:false,error:'DOM task returned no structured result'});return;}
   const viewport=[window.innerWidth,window.innerHeight];
   if(viewport.some(n=>!Number.isInteger(n)||n<=0||n>32768)){finish({ok:false,error:'DOM viewport is unavailable'});return;}
   finish({ok:true,value:{result:data.result,viewport,userAgent:navigator.userAgent}});
  }
  window.addEventListener('message',receive);
  // Serialize the source as data, not HTML; eval receives the original unchanged code.
  const source=JSON.stringify(request.code).replace(/</g,'\\u003c');
  const boot='try{(0,eval)('+source+')}catch(_){parent.postMessage({type:'+JSON.stringify(request.errorType)+'},"*")}';
  frame.srcdoc='<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\' \'unsafe-eval\'; style-src \'unsafe-inline\'; connect-src \'none\'; img-src \'none\'; media-src \'none\'; object-src \'none\'; frame-src \'none\'; worker-src \'none\'; form-action \'none\'; base-uri \'none\'"></head><body><script>'+boot+'<\/script></body></html>';
  document.body.appendChild(frame);
 };
 window.domPoll=function(token){return active&&active.token===token?active.reply:null;};
})();
