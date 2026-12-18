/* TO-1 v4. Every visible save resolves only after its IndexedDB transaction commits. */
(() => {
'use strict';
const DB = 'to1-cranes-v4', LEGACY = 'crane-to1-v1', FORMAT = 'to1-cranes-backup';
const FIELDS = ['number','area','date','surname1','name1','patronymic1','surname2','name2','patronymic2'];
const COMPLETE_RESULTS = new Set(['Выполнено, без замечаний','Выявлены замечания','Не выполнено','Не применимо']);
const MAX_BACKUP = 128 * 1024 * 1024, MAX_IMAGE = 16 * 1024 * 1024, MAX_PIXELS = 16_000_000;
const LIMIT_TEXT = 1_000_000, tokens = new WeakMap();
const blobDigests = new WeakMap(), decodedBlobs = new WeakMap();
const gen = () => (globalThis.crypto?.randomUUID?.() || 'gen-' + Date.now() + '-' + Array.from(crypto.getRandomValues(new Uint32Array(4)), x=>x.toString(16)).join(''));
const fail = (m, n='DataError') => new DOMException(m,n);
const req = r => new Promise((yes,no) => {r.onsuccess=()=>yes(r.result);r.onerror=()=>no(r.error)});
const completion = t => new Promise((yes,no) => {t.oncomplete=()=>yes();t.onabort=()=>no(t.error || fail('Транзакция не завершена','AbortError'));});
let opening;
function open(){
  if(opening) return opening;
  opening = new Promise((yes,no)=>{
    const r=indexedDB.open(DB,1);
    r.onupgradeneeded=()=>{
      const d=r.result;
      d.createObjectStore('meta');
      d.createObjectStore('reports').createIndex('generation','generation');
      const a=d.createObjectStore('attachments');
      a.createIndex('generation','generation');a.createIndex('report',['generation','report']);
      r.transaction.objectStore('meta').put({active:gen(),previous:null,migrated:false,epoch:1},'state');
    };
    r.onerror=()=>no(r.error);
    r.onblocked=()=>no(fail('Закройте другие открытые вкладки приложения.','InvalidStateError'));
    r.onsuccess=()=>{const d=r.result;d.onversionchange=()=>{d.close();opening=null};yes(d)};
  }).catch(e=>{opening=null;throw e});
  return opening;
}
async function tx(mode,exec){
  const d=await open();let t;
  try{t=d.transaction(['meta','reports','attachments'],mode,mode==='readwrite'?{durability:'strict'}:undefined)}
  catch(e){if (!(e instanceof TypeError)) throw e;t=d.transaction(['meta','reports','attachments'],mode)}
  const finished=completion(t);finished.catch(()=>{});
  try {
    const result=await exec({m:t.objectStore('meta'),r:t.objectStore('reports'),a:t.objectStore('attachments')});
    await finished;return result;
  } catch(e) {try{t.abort()}catch{} try{await finished}catch{} throw e}
}
const isObj = x=>x!==null && typeof x==='object' && !Array.isArray(x);
const validId=s=>typeof s==='string' && /^[A-Za-z0-9._:-]{1,160}$/.test(s);
const str=x=>typeof x==='string' && x.length<=LIMIT_TEXT;
const iso=x=>typeof x==='string' && x.length<=35 && Number.isFinite(Date.parse(x));
const allowedImage=t=> t==='image/jpeg' || t==='image/png';
function checkBlob(x,kind){
  if(!(x instanceof Blob)||!allowedImage(x.type)||!x.size||x.size>MAX_IMAGE||(kind==='signature'&&x.type!=='image/png'))throw fail('Недопустимый файл в отчёте.');
}
function check(r){
  if(!isObj(r)||!validId(r.id)||!Number.isInteger(r.crane)||r.crane<0||r.crane>4||
    (r.state!=='draft'&&r.state!=='completed')||!iso(r.createdAt)||!iso(r.updatedAt)||!str(r.result)||
    (r.revisionOf!==null&&!validId(r.revisionOf))||!Number.isSafeInteger(r.revision)||r.revision<1||
    !isObj(r.fields)||!FIELDS.every(k=>str(r.fields[k]))||!Array.isArray(r.signatures)||r.signatures.length!==2||
    !Array.isArray(r.items)||r.items.length!==8) throw fail('Некорректная структура отчёта.');
  for(const b of r.signatures)if(b!==null)checkBlob(b,'signature');
  const ids=new Set();
  for(const item of r.items){
    if(!isObj(item)||!str(item.status)||!str(item.note)||!Array.isArray(item.photos))throw fail('Некорректная операция ТО.');
    for(const p of item.photos){
      if(!isObj(p)||!validId(p.id)||ids.has(p.id))throw fail('Некорректный идентификатор фотографии.');
      ids.add(p.id);checkBlob(p.blob,'photo');
    }
  }
  if(r.state==='completed'){
    const date=r.fields.date;
    const validDate=/^\d{4}-\d{2}-\d{2}$/.test(date) && iso(date) && new Date(date).toISOString().slice(0,10)===date;
    if(!validDate||!FIELDS.every(k=>r.fields[k].trim())||!r.result.trim()||
       !r.signatures.every(Boolean)||!r.items.every(i=>COMPLETE_RESULTS.has(i.status)))
      throw fail('Завершённый отчёт не может содержать незаполненные обязательные поля, результаты или подписи.');
  }
}
function plain(r){
  return {id:r.id,crane:r.crane,state:r.state,createdAt:r.createdAt,updatedAt:r.updatedAt,revisionOf:r.revisionOf,
    revision:r.revision,fields:Object.fromEntries(FIELDS.map(k=>[k,r.fields[k]])),result:r.result,
    signatures:r.signatures.map(x=>x),items:r.items.map(({status,note,photos})=>({status,note,photos:photos.map(p=>({id:p.id,blob:p.blob}))}))};
}
function split(r,g,v){
  const record=plain(r), attachments=[];
  record.generation=g;record.version=v;
  record.signatures=record.signatures.map((blob,i)=>{
    if(!blob)return null;
    const key='s'+i;attachments.push({generation:g,report:r.id,key,blob});return key;
  });
  for(const item of record.items)item.photos=item.photos.map(({id,blob})=>{
    const key='p:'+id;attachments.push({generation:g,report:r.id,key,blob});return {id,key};
  });
  return [record,attachments];
}
function write(s,r,g,v,old,hashes){
  const [record,attachments]=split(r,g,v);
  if(hashes)record.attachmentHashes=hashes;
  const prev=new Set();
  if(old){
    for(const id of old.signatures)if(id)prev.add(id);
    for(const it of old.items)for(const p of it.photos)prev.add(p.key);
  }
  for(const a of attachments){
    // A reused ID can carry a different immutable Blob. Don't acknowledge stale bytes.
    if(!prev.has(a.key)||!hashes||hashes[a.key]!==old?.attachmentHashes?.[a.key]) s.a.put(a,[g,r.id,a.key]);
    prev.delete(a.key);
  }
  for(const key of prev)s.a.delete([g,r.id,key]);
  s.r.put(record,[g,r.id]);
}
function join(record,attachments,epoch){
  const m=new Map(attachments.map(a=>[a.key,a.blob]));
  const get=k=>{const b=m.get(k);if(!(b instanceof Blob))throw fail('Не найдено вложение отчёта.');return b};
  return {...plain({...record,signatures:record.signatures.map(k=>k?get(k):null),items:record.items.map(i=>({...i,photos:i.photos.map(p=>({id:p.id,blob:get(p.key)}))}))}),_version:record.version,_generation:epoch};
}
async function list(){
  return tx('readonly',async s=>{
    const {active,epoch}=await req(s.m.get('state'));
    const [rr,aa]=await Promise.all([req(s.r.index('generation').getAll(active)),req(s.a.index('generation').getAll(active))]);
    const groups=new Map();
    for(const a of aa){if(!groups.has(a.report))groups.set(a.report,[]);groups.get(a.report).push(a)}
    return rr.map(r=>join(r,groups.get(r.id)||[],epoch));
  });
}
async function get(id){
  return tx('readonly',async s=>{
    const {active,epoch}=await req(s.m.get('state'));
    const [r,a]=await Promise.all([req(s.r.get([active,id])),req(s.a.index('report').getAll([active,id]))]);
    return r?join(r,a,epoch):null;
  });
}
// Clone editable values, but share immutable Blob objects (also reuses their verification).
function snapshot(r){
  return {...plain(r),_version:r._version,_generation:r._generation};
}
function verifyVersion(st,old,expected,oldEpoch){
  if((oldEpoch!==undefined&&oldEpoch!==st.epoch)||(old&&old.version!==expected)||(!old&&expected!==undefined))
    throw fail('Отчёт изменился в другой вкладке или был восстановлен. Откройте его заново, чтобы не перезаписать сохранённые данные.','ConflictError');
  if(old?.state==='completed')throw fail('Завершённый отчёт нельзя изменить. Создайте новую ревизию.','NoModificationAllowedError');
}
async function put(r){
  if(!isObj(r?.fields))throw fail('Некорректные поля отчёта.');
  const material={...r,fields:Object.fromEntries(FIELDS.map(k=>[k,r.fields[k]??'']))};
  check(material);
  const candidate=plain(material), expected=r._version, oldEpoch=r._generation;
  const baseline=await tx('readonly',async s=>{
    const st=await req(s.m.get('state')),old=await req(s.r.get([st.active,candidate.id]));
    verifyVersion(st,old,expected,oldEpoch);
    return {epoch:st.epoch,hashes:old?.attachmentHashes};
  });
  const [,attachments]=split(candidate,'',0),hashes={};
  for(const a of attachments){
    const checksum=a.blob.type+':'+await digest(a.blob);
    if(checksum!==baseline.hashes?.[a.key])await decode(a.blob);
    hashes[a.key]=checksum;
  }
  const [v,epoch]=await tx('readwrite',async s=>{
    const st=await req(s.m.get('state')),old=await req(s.r.get([st.active,candidate.id]));
    verifyVersion(st,old,expected,baseline.epoch);
    const next=(old?.version||0)+1;write(s,candidate,st.active,next,old,hashes);return [next,st.epoch];
  });
  // Existing callers can keep the same draft object, but concurrent edits must not
  // receive fields from the earlier snapshot or version tags belonging to a different ID.
  if(r.id===candidate.id){r._version=v;r._generation=epoch;}
  return {...candidate,_version:v,_generation:epoch};
}
function fromBase64(type,b64){
  if(!allowedImage(type)||typeof b64!=='string'||b64.length>Math.ceil(MAX_IMAGE/3)*4||!b64.length||b64.length%4||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw fail('Повреждённые данные изображения.');
  const bin=atob(b64); const b=new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++)b[i]=bin.charCodeAt(i);
  return new Blob([b],{type});
}
function fromURL(v){
  if(typeof v!=='string')throw fail('Неверное вложение предыдущей версии.');
  const m=/^data:(image\/(?:jpeg|png));base64,/.exec(v);
  if(!m)throw fail('Неподдерживаемый тип вложения предыдущей версии.');
  return fromBase64(m[1],v.slice(m[0].length));
}
function dimensions(b,type){
  const v=new DataView(b.buffer,b.byteOffset,b.byteLength);
  if(type==='image/png'){
    if(b.length<33||v.getUint32(0)!==0x89504e47||v.getUint32(4)!==0x0d0a1a0a||v.getUint32(8)!==13||v.getUint32(12)!==0x49484452)throw fail('Повреждённый заголовок PNG.');
    return [v.getUint32(16),v.getUint32(20)];
  }
  if(b.length<4||b[0]!==255||b[1]!==216)throw fail('Повреждённый заголовок JPEG.');
  let i=2;
  while(i+3<b.length){
    if(b[i++]!==255)break;
    while(b[i]===255)i++;
    const mark=b[i++];
    if(mark===0xd9 || mark===0xda || i+2>b.length)break;
    const n=v.getUint16(i);
    if(n<2 || i+n>b.length)break;
    if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(mark)&&n>=8)
      return [v.getUint16(i+5),v.getUint16(i+3)];
    i+=n;
  }
  throw fail('Не найдены размеры JPEG.');
}
function decode(blob){
  if(!decodedBlobs.has(blob))decodedBlobs.set(blob,decodeBytes(blob).catch(e=>{decodedBlobs.delete(blob);throw e}));
  return decodedBlobs.get(blob);
}
async function decodeBytes(blob){
  checkBlob(blob,'photo');const bytes=new Uint8Array(await blob.arrayBuffer());
  const [w,h]=dimensions(bytes,blob.type);
  if(!w||!h||w>10000||h>10000||w*h>MAX_PIXELS)throw fail('Изображение превышает допустимые размеры.');
  const url=URL.createObjectURL(blob);
  try{
    const img=new Image();img.src=url;
    if(img.decode) await img.decode();else await new Promise((yes,no)=>{img.onload=yes;img.onerror=no});
    if(!img.naturalWidth||!img.naturalHeight)throw fail('Изображение не читается.');
    // Draw to a tiny canvas, forcing a decode without allocating a full canvas.
    const cn=document.createElement('canvas');cn.width=cn.height=1;
    cn.getContext('2d').drawImage(img,0,0,1,1);
  } catch {throw fail('Фотография или подпись не декодируется.')}
  finally{URL.revokeObjectURL(url)}
}
async function legacyReports(legacy){
  if(!Array.isArray(legacy)||legacy.length!==5)throw fail('Неверный набор карт ТО предыдущей версии.');
  const out=[],now=new Date().toISOString();
  for(let crane=0;crane<5;crane++){
    const old=legacy[crane];
    if(!isObj(old)||!isObj(old.fields)||!str(old.result)||!Array.isArray(old.items)||old.items.length!==8)throw fail('Неверная карта ТО предыдущей версии.');
    const fields=Object.fromEntries(FIELDS.map(k=>[k,old.fields[k]??'']));
    const signatures=[1,2].map(i=>old.fields['signature'+i]?fromURL(old.fields['signature'+i]):null);
    const items=old.items.map((i,j)=>{
      if(!isObj(i)||!str(i.status)||!str(i.note)||!Array.isArray(i.photos))throw fail('Неверный пункт старого отчёта.');
      return {status:i.status,note:i.note,photos:i.photos.map((p,k)=>({id:'legacy-'+j+'-'+k,blob:fromURL(p)}))}
    });
    if(!Object.values(fields).some(Boolean)&&!old.result&&!signatures.some(Boolean)&&!items.some(i=>i.status||i.note||i.photos.length))continue;
    const r={id:'legacy-'+crane,crane,state:'draft',createdAt:now,updatedAt:now,revisionOf:null,revision:1,fields,result:old.result,signatures,items};
    check(r);
    for(const blob of signatures)if(blob)await decode(blob);
    for(const i of items)for(const p of i.photos)await decode(p.blob);
    out.push(r);
  }
  return out;
}
async function init(){
  const st=await tx('readonly',s=>req(s.m.get('state')));
  if(st.migrated)return {migrated:0,alreadyMigrated:true,warnings:[]};
  let records;
  try{
    const raw=localStorage.getItem(LEGACY);records=raw?await legacyReports(JSON.parse(raw)):[];
  } catch(e) {
    return {migrated:0,alreadyMigrated:false,warnings:['Миграция остановлена. Данные прежней версии не удалены. '+e.message]};
  }
  return tx('readwrite',async s=>{
    const current=await req(s.m.get('state'));
    if(current.migrated)return {migrated:0,alreadyMigrated:true,warnings:[]};
    for(const r of records){
      if(await req(s.r.getKey([current.active,r.id])))throw fail('Миграция не может заменить уже импортированную запись.');
      write(s,r,current.active,1);
    }
    s.m.put({...current,migrated:true},'state');
    return {migrated:records.length,alreadyMigrated:false,warnings:[]};
  });
}
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
function digest(b){
  if(!blobDigests.has(b))blobDigests.set(b,Promise.resolve().then(async()=>hex(await crypto.subtle.digest('SHA-256',await b.arrayBuffer()))).catch(e=>{blobDigests.delete(b);throw e}));
  return blobDigests.get(b);
}
async function digestText(x){return hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(x)))}
function metadataOnly(raw){
  const r=plain(raw);
  const strip=b=>b&&{type:b.type,bytes:b.bytes,sha256:b.sha256};
  r.signatures=r.signatures.map(strip);
  r.items=r.items.map(i=>({...i,photos:i.photos.map(p=>({id:p.id,blob:strip(p.blob)}))}));
  return r;
}
function toBase64(blob){
  return new Promise((yes,no)=>{const r=new FileReader();r.onload=()=>yes(String(r.result).split(',')[1]);r.onerror=()=>no(r.error);r.readAsDataURL(blob)});
}
async function encode(b){
  if(!b)return null;
  await decode(b);
  return {type:b.type,sha256:await digest(b),bytes:b.size,base64:await toBase64(b)};
}
async function importBlob(x,kind){
  if(!isObj(x)||!Number.isSafeInteger(x.bytes)||!(/^[\da-f]{64}$/.test(x.sha256||'')))throw fail('Нет контрольной суммы вложения.');
  const b=fromBase64(x.type,x.base64);checkBlob(b,kind);
  if(b.size!==x.bytes||await digest(b)!==x.sha256)throw fail('Контрольная сумма вложения не совпадает.');
  await decode(b);return b;
}
async function exportBackup(unsavedOverride=null){
  let rr=await list(); const createdAt=new Date().toISOString();
  if(unsavedOverride!==null){
    check(unsavedOverride);
    if(unsavedOverride.state!=='draft')throw fail('Аварийная копия поддерживает только черновик.');
    const at=rr.findIndex(r=>r.id===unsavedOverride.id);
    if(at<0)rr.push(plain(unsavedOverride));
    else if(rr[at].state==='completed'||rr[at]._version!==unsavedOverride._version||rr[at]._generation!==unsavedOverride._generation){
      // Keep the stored version too when another window has since changed it.
      rr.push({...plain(unsavedOverride),id:gen()});
    } else rr[at]=plain(unsavedOverride);
  }
  let approx=rr.reduce((a,r)=>a + r.signatures.reduce((n,b)=>n+(b?.size||0),0) + r.items.reduce((n,i)=>n+i.photos.reduce((v,p)=>v+p.blob.size,0),0),0);
  if(approx*4/3>MAX_BACKUP)throw fail('Резервная копия больше допустимого размера (128 МиБ).','QuotaExceededError');
  const parts=[JSON.stringify({format:FORMAT,version:1,createdAt}).slice(0,-1)+',"reports":['],recordHashes=[];
  for(let ix=0;ix<rr.length;ix++){
    const r=plain(rr[ix]);
    for(let i=0;i<r.signatures.length;i++)r.signatures[i]=await encode(r.signatures[i]);
    for(const it of r.items)for(const p of it.photos)p.blob=await encode(p.blob);
    recordHashes.push(await digestText(JSON.stringify(metadataOnly(r))));
    parts.push((ix?',':'')+JSON.stringify(r));
  }
  const manifestSha256=await digestText(JSON.stringify([FORMAT,1,createdAt,recordHashes]));
  parts.push('],"manifestSha256":"'+manifestSha256+'"}');const b=new Blob(parts,{type:'application/json'});
  if(b.size>MAX_BACKUP)throw fail('Резервная копия больше допустимого размера (128 МиБ).','QuotaExceededError');
  return b;
}
async function inspectBackup(file){
  if(!(file instanceof Blob)||file.size<2||file.size>MAX_BACKUP)throw fail('Размер файла копии вне допустимого диапазона (до 128 МиБ).');
  let data;
  try{data=JSON.parse(await file.text())}catch{throw fail('Резервная копия не является читаемым JSON.')}
  let reports,date=null;
  if(Array.isArray(data))reports=await legacyReports(data);
  else{
    if(!isObj(data)||data.format!==FORMAT||data.version!==1||!Array.isArray(data.reports)||!iso(data.createdAt))throw fail('Неизвестный формат или версия резервной копии.');
    reports=[];date=data.createdAt;
    const ids=new Set(),recordHashes=[];
    for(const raw of data.reports){
      if(!isObj(raw)||!validId(raw.id)||ids.has(raw.id)||!Array.isArray(raw.signatures)||raw.signatures.length!==2||
        !Array.isArray(raw.items)||raw.items.length!==8)throw fail('Неверная структура или повтор ID отчёта.');
      ids.add(raw.id);
      const signatures=[];
      for(const s of raw.signatures)signatures.push(s===null?null:await importBlob(s,'signature'));
      const items=[];
      for(const i of raw.items){
        if(!isObj(i)||!str(i.status)||!str(i.note)||!Array.isArray(i.photos))throw fail('Неверная структура пункта отчёта.');
        const photos=[];
        for(const p of i.photos){
          if(!isObj(p)||!validId(p.id))throw fail('Фотография без допустимого ID.');
          photos.push({id:p.id,blob:await importBlob(p.blob,'photo')});
        }
        items.push({status:i.status,note:i.note,photos});
      }
      const r={...raw,signatures,items};check(r);reports.push(plain(r));
      recordHashes.push(await digestText(JSON.stringify(metadataOnly(raw))));
    }
    if(await digestText(JSON.stringify([FORMAT,1,date,recordHashes]))!==data.manifestSha256)
      throw fail('Контрольная сумма структуры резервной копии не совпадает.');
  }
  const preview=Object.freeze({count:reports.length,date,
    completed:reports.filter(r=>r.state==='completed').length,drafts:reports.filter(r=>r.state==='draft').length,
    photos:reports.reduce((a,r)=>a+r.items.reduce((n,i)=>n+i.photos.length,0),0),
    reports:Object.freeze(reports.map(r=>Object.freeze({crane:r.crane,number:r.fields.number,date:r.fields.date,state:r.state})))
  });
  tokens.set(preview,reports);
  return preview;
}
async function removeGeneration(s,g){
  if(!g)return;
  const [rr,aa]=await Promise.all([req(s.r.index('generation').getAllKeys(g)),req(s.a.index('generation').getAllKeys(g))]);
  for(const k of rr)s.r.delete(k);
  for(const k of aa)s.a.delete(k);
}
async function restore(preview){
  const reports=tokens.get(preview);
  if(!reports)throw fail('Сначала проверьте файл и просмотрите его содержимое.');
  tokens.delete(preview);
  try{return await tx('readwrite',async s=>{
    const st=await req(s.m.get('state')),active=gen();
    await removeGeneration(s,st.previous);
    for(const r of reports)write(s,r,active,1);
    s.m.put({active,previous:st.active,migrated:true,epoch:st.epoch+1},'state');
    return {count:reports.length,canRollback:true};
  });}catch(e){tokens.set(preview,reports);throw e}
}
async function rollback(){
  return tx('readwrite',async s=>{
    const st=await req(s.m.get('state'));
    if(!st.previous)return false;
    // Swap generations; pressing rollback again returns to the replacement.
    s.m.put({...st,active:st.previous,previous:st.active,epoch:st.epoch+1},'state');return true;
  });
}
window.TO1Store=Object.freeze({init,list,get,put,snapshot,exportBackup,inspectBackup,restore,rollback});
})();
