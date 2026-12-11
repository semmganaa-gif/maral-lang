// Offline cache: app shell, word decks and UI translations, so cards and pronunciation work without internet.
// Files fetched later (stroke data of single characters) are cached as they are used and carried over when C changes.
const C='ml-v18';
const SHELL=['./','index.html','sdk.js','manifest.webmanifest','icon.svg','icon-192.png','icon-512.png',
  'data/en.json','data/zh.json','data/ru.json','data/ko.json','data/de.json','data/ja.json','hanzi-writer.min.js','noto-sans-mongolian.woff2','fonts/manrope-cyrillic.woff2','fonts/manrope-latin.woff2','fonts/unbounded-cyrillic.woff2','fonts/unbounded-latin.woff2','data/hz/index.json','data/hz/index-ja.json','data/hz/index-ko.json',
  'data/ui/en.json','data/ui/zh.json','data/ui/ru.json','data/ui/ko.json','data/ui/de.json','data/ui/ja.json','push.json'];
// All or nothing: if one file fails, the install fails and the previous worker keeps serving its complete cache.
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(SHELL.map(u=>new Request(u,{cache:'reload'})))).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil((async()=>{
  const cur=await caches.open(C);
  for(const k of await caches.keys()){
    if(!k.startsWith('ml-')||k===C)continue;
    // Keep what the old cache held beyond the shell, then drop it.
    try{const old=await caches.open(k);for(const q of await old.keys()){if(await cur.match(q))continue;const r=await old.match(q);if(r)await cur.put(q,r)}}catch(err){}
    await caches.delete(k);
  }
  await self.clients.claim();
})())});
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.origin!==location.origin)return;
  e.respondWith((async()=>{
    try{
      const r=await fetch(e.request);
      if(r&&r.ok){const cp=r.clone();e.waitUntil(caches.open(C).then(c=>c.put(e.request,cp)).catch(()=>{}))}
      return r;
    }catch(err){
      const hit=await caches.match(e.request,{ignoreSearch:true});
      if(hit)return hit;
      // Only a page load falls back to the app; a missing script or JSON has to fail, not arrive as HTML.
      if(e.request.mode==='navigate'){const page=await caches.match('index.html');if(page)return page}
      return Response.error();
    }
  })());
});

// Reminders sent by the push relay (push/worker.js). A notification is always shown: iOS withdraws the subscription otherwise.
self.addEventListener('push',e=>{
  let d={};try{d=e.data.json()}catch(err){try{d={title:e.data.text()}}catch(err2){}}
  const n=(d&&d.notification)||d||{};
  e.waitUntil(self.registration.showNotification(n.title||'🔔',{body:n.body||'',tag:n.tag||undefined,icon:'icon-192.png',badge:'icon-192.png',data:{url:n.navigate||n.url||''}}));
});
// A tap opens the app on its 🔔 plan: the open window is brought forward, or a new one is opened.
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  let url=self.registration.scope+'?n=1';
  try{const u=new URL((e.notification.data&&e.notification.data.url)||'',self.registration.scope);if(u.href.startsWith(self.registration.scope))url=u.href}catch(err){}
  e.waitUntil((async()=>{
    for(const c of await self.clients.matchAll({type:'window',includeUncontrolled:true})){
      if(!c.url.startsWith(self.registration.scope))continue;
      c.postMessage({open:url});
      try{await c.focus();return}catch(err){}
    }
    await self.clients.openWindow(url);
  })());
});
