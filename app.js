'use strict';
(() => {
const $=id=>document.getElementById(id);
const app=$('app'), warning=$('warning'), saveState=$('save-state');
const FIELDS=[['number','Инвентарный номер'],['area','Участок'],['date','Дата проверки'],['surname1','Фамилия'],['name1','Имя'],['patronymic1','Отчество'],['surname2','Фамилия'],['name2','Имя'],['patronymic2','Отчество']];
const STATUSES=['','Выполнено, без замечаний','Выявлены замечания','Не выполнено','Не применимо'];
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=d=>/^\d{4}-\d{2}-\d{2}$/.test(d||'')?d.split('-').reverse().join('.'):String(d||'');
const now=()=>new Date().toISOString();
const id=()=>crypto.randomUUID();
const msg=(t)=>{saveState.textContent=t;saveState.dataset.tone=/не сохран|недостаточно|не удалось|не выполн/i.test(t)?'warn':/сохран[её]н|записано|журнал открыт/i.test(t)?'ok':'neutral'};
let current=null, step=0, queue=null, pending=false, mutation=0, storageError=null, actionBusy=false, fileBusy=false, reportURL=null, mediaURLs=[], builtPDF=null, backupPreview=null, swReg=null, reloadRequested=false, filter={crane:'',date:'',number:''}, journal=[];
const blockLeave=()=>pending||!!queue||!!storageError||fileBusy||actionBusy;
function setBeforeUnload(e){if(blockLeave()){e.preventDefault();e.returnValue='';}}
addEventListener('beforeunload',setBeforeUnload);
function objURL(blob){const u=URL.createObjectURL(blob);mediaURLs.push(u);return u}
function clearURLs(){mediaURLs.forEach(u=>URL.revokeObjectURL(u));mediaURLs=[]}
function storageBanner(err){
 storageError=err||null;
 warning.hidden=!err;
 if(err){
  const quota=err.name==='QuotaExceededError'||/quota|disk full|space|мест/i.test(err.message);
  $('warning-text').textContent=quota?'Недостаточно места. Последние изменения НЕ сохранены. Не закрывайте приложение: скачайте аварийную копию или освободите место.':'Последние изменения НЕ сохранены: '+(err.message||'ошибка хранилища')+'. Скачайте аварийную копию перед закрытием.';
  $('retry-save').hidden=!current;
  $('rescue-backup').hidden=!current;
  msg('Не сохранено');
 }
}
function lockUI(on){app.querySelectorAll('button, input, select, textarea').forEach(el=>el.disabled=on)}
function mark(){
 if(!current||current.state!=='draft')return;
 current.updatedAt=now(); mutation+=1;pending=true; msg(storageError?'Не сохранено':'Сохранение…');
 if(!storageError)void drain();
}
function drain(){
 if(queue)return queue;
 if(!pending||!current)return Promise.resolve(!storageError);
 const owner=current;
 queue=(async()=>{
  while(pending&&current===owner){
   pending=false;
   const snap=TO1Store.snapshot(owner);
   try{
    const saved=await TO1Store.put(snap);
    for(const k of ['_version','_generation']) if(saved[k]!==undefined)owner[k]=saved[k];
    storageBanner(null);
    msg(pending?'Сохранение…':'Данные сохранены на устройстве');
   }catch(e){pending=true;storageBanner(e);return false;}
  }
  return true;
 })().finally(()=>{queue=null; if(pending&&!storageError&&current===owner)void drain()});
 return queue;
}
async function readyToLeave(){if(fileBusy||actionBusy)return false;if(storageError)return false;return await drain()}
function invalidate(){if(current?.state==='draft')current.signatures=[null,null]}
function blank(crane){return {id:id(),crane,state:'draft',createdAt:now(),updatedAt:now(),revisionOf:null,revision:1,fields:{},result:'',signatures:[null,null],items:TO1_TASKS.map(()=>({status:'',note:'',photos:[]}))}}
async function refreshHome(){
 clearURLs();current=null;pending=false;storageBanner(null);step=0;
 journal=await TO1Store.list();
 app.innerHTML=`<section class="crane-section" aria-labelledby="home-title">
 <h1 id="home-title">Краны</h1>
 <h2 class="group-title">Новое ТО</h2>
 <div class="inset-list">
 ${TO1_CRANES.map((value,i)=>{
   const [model,area]=value.split(' — ');
   return `<button type="button" class="list-row" data-new-crane="${i}">
     <span class="row-title">${esc(model)}</span>
     <span class="row-value">${esc(area)}</span>
     <span class="chevron" aria-hidden="true"></span>
   </button>`;
 }).join('')}
 </div></section>
 <section class="journal-panel" aria-labelledby="journal-title"><h2 id="journal-title" class="section-heading">Отчёты</h2>
 <details class="filter-panel"><summary>Фильтры журнала</summary><div class="control-grid filters">
 <label>Кран<select id="filterCrane"><option value="">Все краны</option>${TO1_CRANES.map((v,i)=>`<option value="${i}">${esc(v)}</option>`).join('')}</select></label>
 <label>Дата<input id="filterDate" type="date"></label>
 <label>Инвентарный номер<input id="filterNumber" type="search" placeholder="Поиск по номеру"></label></div></details>
 <div class="controls"><button type="button" class="secondary" id="open-journal" aria-haspopup="dialog">Открыть журнал</button></div>
 <h3 class="group-title">Завершённые</h3><div id="completed" class="report-list"></div>
 </section>
 <dialog id="journal-dialog" aria-labelledby="journal-heading">
 <h2 id="journal-heading">Журнал ТО</h2>
 <button type="button" class="secondary" id="close-journal" autofocus>Закрыть</button>
 <h3 class="group-title">Завершённые</h3><div id="journal-completed" class="report-list"></div>
 <h3 class="group-title">Черновики</h3><div id="drafts" class="report-list"></div>
 </dialog>
 <section class="utility-panel"><h2 class="group-title">Резервные копии</h2><div class="inset-list utility-list">
 <button id="backup-export" class="secondary">Скачать резервную копию</button>
 <label class="button secondary">Проверить и восстановить копию<input id="backup-import" type="file" accept=".json,application/json" hidden></label>
 <button id="backup-rollback" class="secondary">Отменить восстановление</button></div>
 <p class="subtle">Копия содержит фотографии, ФИО и подписи. Храните её отдельно и не отправляйте посторонним.</p></section>
 <section class="help-panel"><details><summary>Как установить на iPhone и работать без интернета</summary>
 <ol><li>Откройте страницу в Safari, не во встроенном браузере мессенджера.</li>
 <li>В меню «Поделиться» выберите «На экран Домой». Если есть переключатель «Открывать как веб‑приложение», включите его.</li>
 <li>Первый раз откройте с иконки при наличии интернета. Дождитесь «Приложение готово к работе без интернета» и сделайте пробный запуск в авиарежиме.</li>
 <li>Без связи можно заполнить ТО и сохранить PDF. Интернет для WhatsApp, Telegram и почты понадобится при отправке.</li></ol></details></section>`;
 for(const [key,element] of Object.entries({crane:'filterCrane',date:'filterDate',number:'filterNumber'})){
  $(element).value=filter[key];$(element).addEventListener('input',()=>{filter[key]=$(element).value;listCards()});
 }
 app.querySelectorAll('[data-new-crane]').forEach(button=>button.onclick=()=>run(async()=>{
  const r=blank(Number(button.dataset.newCrane));
  current=await TO1Store.put(r);mutation++;msg('Новый черновик сохранён');go(0);
 }));
 $('open-journal').onclick=()=>$('journal-dialog').showModal();
 $('close-journal').onclick=()=>$('journal-dialog').close();
 $('backup-export').onclick=()=>run(()=>exportBackup());
 $('backup-import').onchange=e=>{const f=e.target.files?.[0];e.target.value='';if(f)void run(()=>inspectBackup(f));};
 $('backup-rollback').onclick=()=>run(async()=>{
  if(!confirm('Вернуть журнал, который был перед последним восстановлением? Текущий журнал будет заменён.'))return;
  if(await TO1Store.rollback()){await refreshHome();msg('Предыдущий журнал возвращён');}
  else msg('Нет предыдущей версии для возврата');
 });
 listCards();window.scrollTo(0,0);
}
function listCards(){
 const filtered=journal.filter(r=>(filter.crane===''||Number(filter.crane)===r.crane)&&(!filter.date||r.fields.date===filter.date)&&(!filter.number||String(r.fields.number||'').toLowerCase().includes(filter.number.trim().toLowerCase())));
 for(const [state,key] of [['draft','drafts'],['completed','completed'],['completed','journal-completed']]){
  const rows=filtered.filter(r=>r.state===state).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  $(key).innerHTML=rows.length?rows.map(r=>`<div class="report-card"><button class="report-link" data-open="${esc(r.id)}"><span><strong>${esc(TO1_CRANES[r.crane])}</strong><small>${esc(r.fields.number||'без номера')} · ${esc(fmt(r.fields.date)||'без даты')}</small></span><span class="chevron" aria-hidden="true"></span></button><small class="record-status ${state}">${state==='draft'?`${r.items.filter(x=>x.status).length}/8 заполнено`:'Завершён'} · ревизия ${r.revision}</small></div>`).join(''):'<p class="empty-state">Нет отчётов.</p>';
 }
 app.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>run(async()=>{
  current=await TO1Store.get(b.dataset.open);if(!current)throw Error('Отчёт не найден');
  pending=false;storageBanner(null);mutation++;step=current.state==='completed'?9:0;
  if($('journal-dialog').open)$('journal-dialog').close();
  render();
 }));
}
async function run(fn, {flush=false}={}){
 if(actionBusy||fileBusy)return;
 actionBusy=true;lockUI(true);
 try{
  if(flush&&(storageError||!await drain()))return;
  await fn();
 }catch(e){msg(e.message||'Операция не выполнена');}
 finally{actionBusy=false;lockUI(false);}
}
function field(k,label){return `<label for="field-${k}">${label}<input id="field-${k}" name="${k}" type="${k==='date'?'date':'text'}" value="${esc(current.fields[k])}" autocomplete="off"></label>`}
function results(){
 const missing=[];
 for(const [k,label] of FIELDS)if(!String(current.fields[k]||'').trim())missing.push([0,`field-${k}`,label+(k.endsWith('1')?' электромеханика № 1':k.endsWith('2')?' электромеханика № 2':'')]);
 current.items.forEach((x,i)=>{if(!STATUSES.slice(1).includes(x.status))missing.push([i+1,'op-status','Результат операции № '+(i+1)]);});
 if(!current.result.trim())missing.push([9,'result','Итог ТО']);
 for(let i=0;i<2;i++)if(!current.signatures[i])missing.push([9,`sign-button-${i}`,'Подпись электромеханика № '+(i+1)]);
 return missing;
}
function updateMissing(){
 if(!$('missing'))return;
 const miss=results();$('missing').innerHTML=miss.length?`<p>До завершения заполните:</p><ul>${miss.map(([s,f,t])=>`<li><button class="secondary" data-jump="${s}" data-focus="${f}">${esc(t)}</button></li>`).join('')}</ul>`:'<p class="receipt">Обязательные поля заполнены. Можно завершить ТО.</p>';
 app.querySelectorAll('[data-jump]').forEach(b=>b.onclick=()=>{const s=Number(b.dataset.jump),f=b.dataset.focus;go(s);$(f)?.focus()});
}
function go(s){step=s;render();window.scrollTo(0,0)}
function render(){
 clearURLs();
 if(!current)return;
 const r=current, title=TO1_CRANES[r.crane], complete=r.state==='completed';
 app.innerHTML=`<section class="report-hero">
 <div class="report-headbar"><button id="home" class="back-link"><span class="chevron" aria-hidden="true"></span> Краны</button><span class="report-state">${complete?'Завершён':'Черновик'}</span></div>
 <h1 id="report-title">${esc(title)}</h1><p class="report-meta">${esc(r.fields.number||'Без номера')}${r.revision>1?' · Ревизия '+r.revision:''}</p>
 ${!complete?`<div class="steps-label"><span>${step===0?'Реквизиты':step===9?'Итог и подписи':'Операция '+step+' из 8'}</span><b>Шаг ${step+1} из 10</b></div><progress aria-label="Прогресс заполнения" max="10" value="${step+1}"></progress>`:''}</section><section class="panel form-panel" id="body-panel"></section>`;
 $('home').onclick=()=>void run(refreshHome,{flush:true});
 const box=$('body-panel');
 if(complete){
  box.innerHTML=`<h2>Завершённый отчёт</h2><p>${esc(fmt(r.fields.date))} · Инв. ${esc(r.fields.number)} · ${esc(r.fields.area)}</p>
  <p>Выполнено полей результата: ${r.items.filter(i=>i.status).length}/8. Фотографий: ${r.items.reduce((n,i)=>n+i.photos.length,0)}.</p>
  <p>${esc(r.result)}</p>
  ${pdfControls()}<p><button id="revise" class="secondary">Создать новую ревизию</button></p>`;
  bindPDF();
  $('revise').onclick=()=>run(async()=>{
   if(!confirm('Создать отдельный черновик? Завершённый отчёт останется в журнале, в новой ревизии подписи нужно поставить заново.'))return;
   const { _version,_generation,...previous }=structuredClone(r);
   current=await TO1Store.put({...previous,id:id(),state:'draft',createdAt:now(),updatedAt:now(),revisionOf:r.id,revision:r.revision+1,signatures:[null,null]});
   mutation++;msg('Создана новая ревизия, подписи сброшены');go(0);
  });
  return;
 }
 if(step===0){
  const fields=FIELDS.map(([k,l])=>field(k,l));
  box.innerHTML=`<h2>Данные ТО</h2><div class="control-grid">${fields.slice(0,3).join('')}</div>
  <h3>Электромеханик № 1</h3><div class="control-grid">${fields.slice(3,6).join('')}</div>
  <h3>Электромеханик № 2</h3><div class="control-grid">${fields.slice(6).join('')}</div>`;
  for(const [k] of FIELDS)$('field-'+k).addEventListener('input',e=>{r.fields[k]=e.target.value;invalidate();mark()});
 }else if(step<9){
  const op=step-1,item=r.items[op];
  box.innerHTML=`<h2>${step}. ${esc(TO1_TASKS[op])}</h2>
  <label>Результат<select id="op-status">${STATUSES.map(s=>`<option ${s===item.status?'selected':''} value="${esc(s)}">${esc(s||'Выберите результат')}</option>`).join('')}</select></label>
  <label>Замечания<textarea id="op-note">${esc(item.note)}</textarea></label>
  <div class="controls">${nativeCameraControl()}<label class="button secondary photo-picker">${usesNativeCamera(navigator)?"Из галереи":"Выбрать файл"}<input id="photos-input" type="file" accept="image/*" multiple></label></div>
  <p class="subtle" id="photos-count">Фото: ${item.photos.length}</p><div class="photo-grid">${item.photos.map((p,i)=>`<figure><img alt="Фото № ${i+1}" loading="lazy" src="${objURL(p.blob)}"><button data-delete-photo="${esc(p.id)}" class="secondary">Удалить фото</button></figure>`).join('')}</div>`;
  $('op-status').onchange=e=>{item.status=e.target.value;invalidate();mark()};
  $('op-note').oninput=e=>{item.note=e.target.value;invalidate();mark()};
  for(const name of ['camera-input','photos-input']){
   const input=$(name);if(input)input.onchange=()=>{
    const files=Array.from(input.files||[]);input.value='';
    if(files.length&&current===r&&step===op+1)void addPhotos(op,files);
   };
  }
  if($('webcam-open'))$('webcam-open').onclick=()=>void openWebcam(r,op);
  box.querySelectorAll('[data-delete-photo]').forEach(b=>b.onclick=()=>{
   if(fileBusy||actionBusy)return;
   const i=item.photos.findIndex(p=>p.id===b.dataset.deletePhoto);
   if(i>=0){item.photos.splice(i,1);invalidate();mark();render();}
  });
 }else{
  box.innerHTML=`<h2>Итог ТО и подписи</h2><label>Итог ТО<textarea id="result" placeholder="Введите фактический итог">${esc(r.result)}</textarea></label>
  <p class="subtle">Подписывайте после заполнения. Изменение данных сбрасывает обе подписи.</p>
  <div id="signature-controls"></div><div id="missing" aria-live="polite"></div>
  <button id="finalize">Завершить ТО</button>
  <p class="subtle">До завершения PDF будет помечен «ЧЕРНОВИК».</p>${pdfControls()}`;
  $('result').oninput=e=>{r.result=e.target.value;invalidate();mark();showSignatures();updateMissing()};
  showSignatures();updateMissing();bindPDF();
  $('finalize').onclick=()=>void run(async()=>{
    const missing=results();
    if(missing.length){updateMissing();$('missing').scrollIntoView({block:'center'});msg('Заполните обязательные поля из списка');return;}
    const snap={...TO1Store.snapshot(r),state:'completed',updatedAt:now()};
    try{current=await TO1Store.put(snap);}
    catch(e){storageBanner(e);return;}
    mutation++;msg('Завершённый отчёт сохранён');render();
  },{flush:true});
 }
 box.insertAdjacentHTML('beforeend',`<div class="controls form-nav"><button id="back" class="secondary">${step?'Назад':'К журналу'}</button>${step<9?'<button id="next">Далее</button>':''}</div>`);
 $('back').onclick=()=>void run(async()=>{if(step)go(step-1);else await refreshHome()},{flush:true});
 if($('next'))$('next').onclick=()=>void run(()=>go(step+1),{flush:true});
}
function showSignatures(){
 const zone=$('signature-controls');if(!zone)return;
 zone.innerHTML=current.signatures.map((s,i)=>`<section><h3>Электромеханик № ${i+1}</h3>${s?`<img class="sign-thumb" src="${objURL(s)}" alt="Подпись № ${i+1}">`:'<p>Подпись не поставлена</p>'}
 <div class="controls"><button id="sign-button-${i}" data-sign="${i}">${s?'Переподписать':'Поставить подпись'}</button>${s?`<button class="secondary" data-clear-sign="${i}">Удалить подпись</button>`:''}</div></section>`).join('');
 zone.querySelectorAll('[data-sign]').forEach(b=>b.onclick=()=>openSign(Number(b.dataset.sign)));
 zone.querySelectorAll('[data-clear-sign]').forEach(b=>b.onclick=()=>{
  current.signatures[Number(b.dataset.clearSign)]=null;mark();render();
 });
}
function usesNativeCamera(n){
 const ua=n.userAgent||'';
 return n.userAgentData?.mobile===true||/Android|iPhone|iPad|iPod/i.test(ua)||(/Macintosh/i.test(ua)&&n.maxTouchPoints>1);
}
function nativeCameraControl(){
 return usesNativeCamera(navigator)
  ? '<label class="button photo-picker">Снять фото<input id="camera-input" type="file" accept="image/*" capture="environment"></label>'
  : '<button id="webcam-open" type="button">Снять фото</button>';
}
const webcamDialog=$('webcam-dialog'), webcamVideo=$('webcam-video');
const webcamShot=$('webcam-shot'), webcamStatus=$('webcam-status');
let webcamSession=null;
function stopWebcamStream(stream){for(const track of stream?.getTracks()||[])track.stop();}
function stopWebcam(){
 const session=webcamSession;webcamSession=null;
 stopWebcamStream(session?.stream);
 webcamVideo.srcObject=null;webcamVideo.hidden=true;webcamShot.disabled=true;
}
function closeWebcam(){stopWebcam();if(webcamDialog.open)webcamDialog.close();}
webcamDialog.addEventListener('cancel',e=>{e.preventDefault();closeWebcam();});
webcamDialog.addEventListener('close',()=>{if(!webcamDialog.open)stopWebcam();});
$('webcam-close').onclick=closeWebcam;
addEventListener('pagehide',closeWebcam);
async function openWebcam(report,op){
 if(webcamDialog.open||fileBusy||actionBusy||storageError||current!==report)return;
 const session={report,op,stream:null};webcamSession=session;
 webcamVideo.hidden=true;webcamShot.disabled=true;
 webcamStatus.textContent='Разрешите браузеру использовать камеру.';
 webcamDialog.showModal();
 try{
  if(!navigator.mediaDevices?.getUserMedia)throw Error('Unsupported');
  const stream=await navigator.mediaDevices.getUserMedia({video:true,audio:false});
  if(webcamSession!==session||!webcamDialog.open){stopWebcamStream(stream);return;}
  session.stream=stream;
  const track=stream.getVideoTracks()[0];
  if(!track||track.readyState!=='live')throw Error('NoVideoTrack');
  track.addEventListener('ended',()=>{
   if(webcamSession!==session)return;
   stopWebcam();webcamStatus.textContent='Камера отключилась. Закройте окно и попробуйте снова или выберите файл.';
  },{once:true});
  webcamVideo.srcObject=stream;webcamVideo.hidden=false;
  await webcamVideo.play();
  if(webcamSession!==session||!webcamDialog.open)return;
  webcamShot.disabled=false;
  webcamStatus.textContent='Камера включена.';
 }catch(error){
  if(webcamSession!==session||!webcamDialog.open)return;
  stopWebcam();
  webcamStatus.textContent=(error.name==='NotAllowedError'?'Нет разрешения на камеру.':error.name==='NotFoundError'?'Камера не найдена.':'Не удалось включить камеру.')+' Закройте окно и выберите фото из файла.';
 }
}
webcamShot.onclick=async()=>{
 const session=webcamSession;
 if(!session?.stream||!webcamDialog.open||webcamShot.disabled)return;
 if(!webcamVideo.videoWidth||!webcamVideo.videoHeight||webcamVideo.readyState<2){
  webcamStatus.textContent='Кадр ещё не готов. Попробуйте снова.';return;
 }
 webcamShot.disabled=true;
 const frame=document.createElement('canvas');
 const scale=Math.min(1,1600/Math.max(webcamVideo.videoWidth,webcamVideo.videoHeight));
 frame.width=Math.max(1,Math.round(webcamVideo.videoWidth*scale));
 frame.height=Math.max(1,Math.round(webcamVideo.videoHeight*scale));
 try{
  frame.getContext('2d',{alpha:false}).drawImage(webcamVideo,0,0,frame.width,frame.height);
  const blob=await canvasBlob(frame,'image/jpeg',.92);
  if(webcamSession!==session||!webcamDialog.open)return;
  closeWebcam();
  if(current===session.report&&step===session.op+1)await addPhotos(session.op,[new File([blob],'Камера.jpg',{type:'image/jpeg'})]);
 }catch{
  if(webcamSession===session&&webcamDialog.open){
   webcamShot.disabled=false;webcamStatus.textContent='Не удалось сделать снимок. Попробуйте ещё раз.';
  }
 }
};
async function photoBlob(file){
 const im=new Image(),url=URL.createObjectURL(file);
 try{
  im.src=url;await im.decode();
  if(!im.naturalWidth||!im.naturalHeight)throw Error('Пустой снимок');
  const scale=Math.min(1,1600/Math.max(im.naturalWidth,im.naturalHeight));
  const c=document.createElement('canvas');c.width=Math.max(1,Math.round(im.naturalWidth*scale));c.height=Math.max(1,Math.round(im.naturalHeight*scale));
  const ctx=c.getContext('2d',{alpha:false});ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(im,0,0,c.width,c.height);
  return await canvasBlob(c,'image/jpeg',.84);
 }finally{URL.revokeObjectURL(url)}
}
function canvasBlob(c,type,quality){return new Promise((resolve,reject)=>c.toBlob(b=>b?resolve(b):reject(Error('Не удалось сохранить изображение')),type,quality))}
async function addPhotos(op,files){
 if(!current||storageError||fileBusy||actionBusy)return;
 fileBusy=true;lockUI(true);
 try{
  if(!await drain())return;
  const failures=[];let saved=0;
  for(const [i,file] of files.entries()){
   let blob;msg(`Фото: обработка ${i+1}/${files.length}, записано ${saved}`);
   try{blob=await photoBlob(file)}catch{failures.push(file.name);continue;}
   current.items[op].photos.push({id:id(),blob});invalidate();mark();
   if(!await drain())break;
   saved++;
  }
  if(!storageError)msg(`Записано фото: ${saved}`+(failures.length?`. Не удалось прочитать: ${failures.join(', ')}. При необходимости выберите JPEG.`:''));
  else $('warning-text').textContent+=` Из этой партии записано ${saved} из ${files.length}. После спасения копии снова выберите необработанные снимки.`;
  render();
 }finally{fileBusy=false;lockUI(false)}
}
const canvas=$('sign-canvas'),ctx=canvas.getContext('2d');
let signer=-1,stroke=null,ink=false;
function clearSign(){ctx.clearRect(0,0,canvas.width,canvas.height);ink=false;stroke=null;$('sign-message').textContent=''}
function openSign(i){signer=i;clearSign();$('sign-heading').textContent='Подпись электромеханика № '+(i+1);$('sign-dialog').showModal()}
function point(e){const r=canvas.getBoundingClientRect();return [(e.clientX-r.left)*canvas.width/r.width,(e.clientY-r.top)*canvas.height/r.height]}
canvas.onpointerdown=e=>{
 if(stroke!==null)return;e.preventDefault();stroke=e.pointerId;canvas.setPointerCapture(e.pointerId);
 const [x,y]=point(e);ctx.strokeStyle=ctx.fillStyle='#142b50';ctx.lineWidth=6;ctx.lineCap='round';ctx.lineJoin='round';
 ctx.beginPath();ctx.arc(x,y,3,0,Math.PI*2);ctx.fill();ctx.beginPath();ctx.moveTo(x,y);ink=true;
};
canvas.onpointermove=e=>{if(e.pointerId===stroke){e.preventDefault();ctx.lineTo(...point(e));ctx.stroke();}};
for(const type of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(type,e=>{if(e.pointerId===stroke)stroke=null;});
$('clear-signature').onclick=clearSign;
$('cancel-signature').onclick=()=>$('sign-dialog').close();
$('save-signature').onclick=async()=>{
 if(!ink){$('sign-message').textContent='Сначала поставьте подпись.';return;}
 if($('save-signature').disabled)return;
 $('save-signature').disabled=true;
 try{
  current.signatures[signer]=await canvasBlob(canvas,'image/png');mark();await drain();$('sign-dialog').close();render();
 }catch(e){$('sign-message').textContent=e.message;}
 finally{$('save-signature').disabled=false}
};
function pdfControls(){return '<div class="controls pdf-actions"><button id="preview-pdf" class="secondary">Предпросмотр</button><button id="download-pdf">Скачать PDF</button><button id="share-pdf" class="secondary">Поделиться PDF</button></div>'}
function bindPDF(){for(const [btn,mode] of [['preview-pdf','preview'],['download-pdf','download'],['share-pdf','share']])$(btn).onclick=()=>void preparePDF(mode)}
function safeName(x){return String(x??'').normalize('NFC').replace(/[^\p{L}\p{N}._ -]+/gu,'-').trim().replace(/\s+/g,'-').replace(/-+/g,'-').replace(/^[. -]+|[. -]+$/g,'').slice(0,60)}
function filename(r){
 const crane=TO1_CRANES[r.crane].replace(/(\d)\s+т(?=\s|$)/u,'$1т').split(/\s+—\s+/).map(safeName).join('_');
 const serial=safeName(r.fields.number)||'без-номера';
 const date=safeName(fmt(r.fields.date||now().slice(0,10)));
 return `ТО-1_${crane}_${serial}_${date}${r.state==='draft'?'_ЧЕРНОВИК':''}.pdf`;
}
function saveURL(u,name){
 const a=document.createElement('a');a.href=u;a.download=name;document.body.append(a);a.click();a.remove();
}
function downloadBlob(blob,name){
 const u=URL.createObjectURL(blob);saveURL(u,name);setTimeout(()=>URL.revokeObjectURL(u),60000);
}
async function mountPDF(mode, binary, name){
 if(reportURL)URL.revokeObjectURL(reportURL);
 reportURL=URL.createObjectURL(binary);
 $('open-pdf').href=reportURL;$('open-pdf').hidden=false;
 $('save-pdf-ready').hidden=false;
 $('save-pdf-ready').onclick=()=>saveURL(reportURL,name);
 $('share-now').hidden=mode!=='share';
 $('share-now').onclick=()=>void sharePDF(binary,name);
 if(mode==='preview'){
  const box=$('pdf-canvas-preview');box.hidden=false;
  await TO1Preview.mount(binary,box);
 }
}
function resetPDF(){
 const box=$('pdf-canvas-preview');box.hidden=true;
 window.TO1Preview?.clear(box);
 for(const k of ['open-pdf','share-now','save-pdf-ready'])$(k).hidden=true;
 $('open-pdf').removeAttribute('href');
}
async function preparePDF(mode){
 if(actionBusy||fileBusy||!current)return;
 await run(async()=>{
  const r=current,name=filename(r), key=r.id+'|'+mutation+'|'+r.state;
  if(r.state==='completed'&&results().length)throw Error('В завершённом отчёте не хватает обязательных полей. Создайте новую ревизию.');
  resetPDF();
  $('pdf-heading').textContent=r.state==='draft'?'PDF · ЧЕРНОВИК':'Итоговый PDF';
  if(mode!=='download')$('pdf-dialog').showModal();
  $('pdf-status').textContent='Формирование PDF…';
  if(!builtPDF||builtPDF.key!==key){
   msg('Формирование PDF…');
   try{
    const blob=await makeReportPDF(r,{draft:r.state!=='completed',onProgress:(stage)=>{if(typeof stage==='string'){msg(stage);$('pdf-status').textContent=stage;}}});
    builtPDF={key,blob};
   }catch(e){$('pdf-status').textContent=e.message||'Не удалось создать PDF';throw e}
  }
  if(mode==='download'){downloadBlob(builtPDF.blob,name);msg('PDF готов: '+name);return;}
  if(!$('pdf-dialog').open)return;
  try{await mountPDF(mode,builtPDF.blob,name);}
  catch(e){$('pdf-status').textContent='Предпросмотр недоступен. PDF сохранён для скачивания и открытия отдельно.';return;}
  if(!$('pdf-dialog').open)return;
  $('pdf-status').textContent=mode==='share'?'PDF готов. Нажмите «Отправить PDF» или скачайте файл.':'В предпросмотре открыт тот же файл, который скачивается.';
  msg('PDF готов: '+name);
 },{flush:true});
}
async function sharePDF(blob,name){
 const b=$('share-now'); if(b.disabled)return;b.disabled=true;
 try{
  const f=new File([blob],name,{type:'application/pdf'});
  if(!navigator.share||!navigator.canShare?.({files:[f]})){
   $('pdf-status').textContent='Системное меню недоступно. Скачайте PDF и отправьте его из приложения «Файлы».';
   return;
  }
  await navigator.share({files:[f],title:name});
 }catch(e){if(e.name!=='AbortError')$('pdf-status').textContent='Меню отправки недоступно. Скачайте готовый PDF.';}
 finally{b.disabled=false;}
}
$('close-pdf').onclick=()=>$('pdf-dialog').close();
$('pdf-dialog').addEventListener('close',()=>{
 resetPDF();if(reportURL){URL.revokeObjectURL(reportURL);reportURL=null;}
});
async function exportBackup(override=null){
 msg('Подготовка резервной копии…');
 const blob=await TO1Store.exportBackup(override);
 downloadBlob(blob,`ТО-1_резервная_${now().slice(0,10)}.json`);msg('Резервная копия подготовлена');
}
async function inspectBackup(file){
 msg('Проверка структуры, контрольных сумм и изображений…');
 try{
  backupPreview=await TO1Store.inspectBackup(file);
  const p=backupPreview;
  $('backup-preview').innerHTML=`<p>Отчётов: ${p.count}; черновиков: ${p.drafts}; завершённых: ${p.completed}; фото: ${p.photos}.</p>
  <ul>${p.reports.slice(0,20).map(r=>`<li>${esc(TO1_CRANES[r.crane])} · ${esc(r.number||'без номера')} · ${esc(fmt(r.date)||'без даты')}</li>`).join('')}</ul>
  ${p.reports.length>20?`<p>Ещё отчётов: ${p.reports.length-20}</p>`:''}`;
  msg('Резервная копия прошла проверку');$('backup-dialog').showModal();
 }catch(e){backupPreview=null;msg('Копия отклонена, журнал не изменён: '+e.message);}
}
const backupDialog=$('backup-dialog');
let backupRestoring=false;
backupDialog.addEventListener('cancel',e=>{if(backupRestoring)e.preventDefault()});
backupDialog.addEventListener('close',()=>{if(!backupRestoring)backupPreview=null});
$('cancel-backup').onclick=()=>{
 if(backupRestoring)return;
 backupPreview=null;backupDialog.close();
};
$('apply-backup').onclick=()=>{
 if(!backupPreview||backupRestoring||actionBusy||fileBusy)return;
 const preview=backupPreview, apply=$('apply-backup'), cancel=$('cancel-backup'), label=apply.textContent;
 backupRestoring=true;apply.disabled=cancel.disabled=true;apply.textContent='Восстановление…';
 void run(async()=>{
  // Hold the main journal lock until the backup commits and its view refreshes.
  // Escape must not silently detach the modal during this interval.
  try{await TO1Store.restore(preview);}
  catch(e){msg('Восстановление не выполнено: '+e.message);alert('Восстановление не выполнено. Журнал не изменён.');return;}
  backupPreview=null;
  try{await refreshHome();msg('Копия восстановлена. Доступен откат.');}
  catch(e){
   // Never keep showing the previous generation if the storage operation
   // committed but the UI couldn't read the newly active generation.
   const hint=document.createElement('p'), retry=document.createElement('button');
   hint.textContent='Копия восстановлена, но журнал не обновился. Откройте его заново.';
   retry.textContent='Заново открыть журнал';
   retry.onclick=()=>location.reload();
   app.replaceChildren(hint,retry);
   msg(hint.textContent);
  }
  finally{backupDialog.close();}
 }).finally(()=>{backupRestoring=false;apply.disabled=cancel.disabled=false;apply.textContent=label;});
};
$('retry-save').onclick=async()=>{
 if(!current)return;
 if(!pending){storageBanner(null);msg('Данные сохранены на устройстве');return;}
 await drain();
};
$('rescue-backup').onclick=async()=>{
 if(!current||$('rescue-backup').disabled)return;
 $('rescue-backup').disabled=true;
 try{await exportBackup(current);}catch(e){msg('Не удалось создать аварийную копию: '+e.message);}
 finally{$('rescue-backup').disabled=false;}
};
async function service(){
 if(!('serviceWorker' in navigator)){$('offline-state').textContent='В этом браузере нет офлайн‑режима';return}
 const status=$('offline-state'),button=$('apply-update');
 let healthCheck=0;
 function syncStatus(){
  const seq=++healthCheck;
  if(!swReg)return;
  if(!navigator.serviceWorker.controller){status.textContent='Подготовка офлайн‑режима…';return}
  const c=new MessageChannel();
  const pendingText='Готовность офлайн‑режима ещё не подтверждена';
  const show=t=>{if(seq===healthCheck){status.textContent=t;status.dataset.tone=t.startsWith('Приложение готово')?'ok':t.startsWith('Офлайн‑кэш неполон')?'warn':'neutral';}};
  const timer=setTimeout(()=>{c.port1.close();show(pendingText)},2500);
  c.port1.onmessage=e=>{
   clearTimeout(timer);c.port1.close();
   if(e.data?.ready===true)show('Приложение готово к работе без интернета');
   else if(e.data?.missing>0)show('Офлайн‑кэш неполон. Не начинайте ТО без связи; подключитесь к сети и проверьте обновление.');
   else show(pendingText);
  };
  navigator.serviceWorker.controller.postMessage('TO1_OFFLINE_STATE',[c.port2]);
 }
 try{
  swReg=await navigator.serviceWorker.register('./sw.js',{scope:'./',updateViaCache:'none'});
  button.hidden=!swReg.waiting;
  swReg.addEventListener('updatefound',()=>{
   const w=swReg.installing;w?.addEventListener('statechange',()=>{if(w.state==='installed'&&navigator.serviceWorker.controller)button.hidden=false;});
  });
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
   if(reloadRequested){location.reload();return}
   syncStatus();
  });
  button.onclick=async()=>{
   if(!(await readyToLeave())){msg('Сначала сохраните изменения или сделайте аварийную копию');return;}
   if(!swReg.waiting){button.hidden=true;return;}
   reloadRequested=true;button.disabled=true;swReg.waiting.postMessage('TO1_ACTIVATE_UPDATE');
  };
  addEventListener('online',()=>{syncStatus();void swReg.update().catch(()=>{})});
  addEventListener('offline',syncStatus);
  addEventListener('pageshow',syncStatus);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){syncStatus();if(navigator.onLine)void swReg.update().catch(()=>{});}});
  syncStatus();
 }catch{status.textContent='Офлайн‑режим не подготовлен. Откройте приложение онлайн ещё раз.'}
}
async function start(){
 try{
  const init=await TO1Store.init();
  await refreshHome();
  if(init?.warnings?.length)msg(init.warnings.join(' '));
  else msg(init?.migrated?`Перенесено черновиков: ${init.migrated}`:'Журнал открыт');
 }catch(err){
  app.replaceChildren(Object.assign(document.createElement('p'),{textContent:'Журнал не открыт. Не очищайте данные сайта. '+(err.message||'Проверьте доступ к хранилищу.')}));
  storageBanner(err);
 }finally{app.setAttribute('aria-busy','false')}
 void service();
}
void start();
})();
