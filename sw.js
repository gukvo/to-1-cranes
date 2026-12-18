'use strict';
const CACHE='to1-v4-rc1';
const ASSETS=['./','./index.html','./style.css','./data.js','./app.js','./store.js','./pdf.js','./preview.js','./manifest.webmanifest','./icon-192.png','./icon-512.png','./vendor/jspdf.umd.min.js','./vendor/LiberationSans-Regular.ttf','./vendor/LiberationSans-Bold.ttf','./vendor/pdf-preview.min.mjs','./vendor/pdf-preview.worker.min.mjs'];
const scope=new URL(self.registration.scope);
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS.map(path=>new Request(new URL(path,scope),{cache:'reload'}))))));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
 // Do not purge v3 until the v4 shell is fully installed. CacheStorage is scoped by
 // origin, not repository path: only replace caches containing our own URL.
 for(const key of await caches.keys()){
  if(key===CACHE || !/^to1-/.test(key))continue;
  const c=await caches.open(key);const owned=(await c.keys()).filter(req=>req.url.startsWith(scope.href));
  for(const request of owned)await c.delete(request);
  if(owned.length && !(await c.keys()).length)await caches.delete(key);
 }
 await self.clients.claim();
})()));
self.addEventListener('message',e=>{
 if(e.data==='TO1_ACTIVATE_UPDATE')self.skipWaiting();
 if(e.data==='TO1_OFFLINE_STATE')e.ports[0]?.postMessage({cache:CACHE,scope:scope.href});
});
self.addEventListener('fetch',e=>{
 const req=e.request,u=new URL(req.url);
 if(req.method!=='GET'||u.origin!==scope.origin||!u.href.startsWith(scope.href))return;
 const shell=new URL('./index.html',scope).href;
 e.respondWith((async()=>{
  const c=await caches.open(CACHE);
  if(req.mode==='navigate'&&(u.pathname===scope.pathname||u.pathname===new URL(shell).pathname)){
    return await c.match(shell)||fetch(req);
  }
  return await c.match(req)||fetch(req);
 })());
});
