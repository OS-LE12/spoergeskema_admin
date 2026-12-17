/* Spoergeskema-system: brugere og lagring hos Cloudflare (Worker + D1-database, gratis plan).
   Indlaeses efter index.html's eget script og erstatter de funktioner, der talte med GitHub.
   Serveren (worker.js) styrer login og adgang. Udgivne sider hentes af afspilleren (buildPlayerHTML).
   byg.py goer filen ren ASCII (danske tegn bliver til \u-escapes). */

var CLC=window.QS_CLOUD||{};
var CL_API=String(CLC.api||'').replace(/\/+$/,'');
var CL_OK=/^https?:\/\/[^\/]+/.test(CL_API);
var CL_ASSET=window.QS_ASSET||'';
var CL_SES='qs_cloud_session',CL_LACC='qs_cloud_account',CL_INV='qs_cloud_invite';
var CL_PART=700000,CL_PUBW=1120,CL_REQ=1500000,CL_MAXW=25;
var clUser=null,clAcc=null,clAccs=[],clSys=false,clOv=null,clOvNote='',clEmpty=false,clSaved={},clBlobOk={},clBlobCache={},clImgHash={},clPubImg={},clMembers=[],clLegacyRep='',clResetCode='',clResetEmail='';
ghConfig=null;
CARD_FONT_URL=CL_ASSET+'skabeloner/SpaceGrotesk-SemiBold.ttf';
TPL_MANIFEST=CL_ASSET+'skabeloner/skabeloner.json';

function clRand(n){var a=new Uint8Array(n),s='abcdefghijkmnopqrstuvwxyz23456789',o='';crypto.getRandomValues(a);for(var i=0;i<n;i++)o+=s[a[i]%s.length];return o}
function clDocId(id){return String(id||'x').replace(/\//g,'_').slice(0,120)}
function clHex(b){return Array.from(new Uint8Array(b)).map(function(x){return ('0'+x.toString(16)).slice(-2)}).join('')}
async function clSha(s){return clHex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))).slice(0,32)}

// -- Kald til serveren -------------------------------------------------------------------------------
var CL_MSG={
  BAD_LOGIN:'Forkert e-mail eller adgangskode.',
  BAD_OLD:'Den nuv\u00e6rende adgangskode er forkert.',
  TOO_MANY:'For mange fors\u00f8g. Vent et kvarter, og pr\u00f8v igen.',
  EMAIL_EXISTS:'Der findes allerede en bruger med denne e-mail. Log ind i stedet.',
  NEED_INVITE:'Du kan kun oprette en bruger via et invitationslink. Bed en kontoejer om et.',
  NO_SETUP:'Serveren mangler systemadministratorens e-mail (SYSADMIN). Se ops\u00e6tningen.',
  INVITE_GONE:'Invitationen er ugyldig eller udl\u00f8bet. Bed om en ny.',
  INVITE_EMAIL:'Invitationen er sendt til en anden e-mail.',
  RESET_GONE:'Linket er ugyldigt eller udl\u00f8bet. Bed om et nyt.',
  NO_USER:'Der findes ingen bruger med den e-mail.',
  BAD_USER:'Den bruger kan ikke slettes.',
  BAD_MOVE:'Sp\u00f8rgeskemaet kan ikke flyttes dertil.',
  NO_ACCOUNT:'Kontoen findes ikke l\u00e6ngere. Opdat\u00e9r oversigten.',
  NO_SURVEY:'Sp\u00f8rgeskemaet findes ikke l\u00e6ngere p\u00e5 kontoen. Opdat\u00e9r oversigten.',
  SURVEY_EXISTS:'Den anden konto har allerede et sp\u00f8rgeskema med samme id, s\u00e5 det kan ikke flyttes dertil.',
  RESPONSE_EXISTS:'Den anden konto har allerede nogle af de samme svar, s\u00e5 sp\u00f8rgeskemaet kan ikke flyttes dertil.',
  BAD_EMAIL:'Ugyldig e-mailadresse.',
  SESSION:'Du er blevet logget ud. Log ind igen.',
  DENIED:'Ingen adgang.',
  CONFLICT:'Data blev \u00e6ndret samtidig et andet sted. Pr\u00f8v igen.',
  TOO_BIG:'Data er for store til at blive gemt.',
  LIMIT:'Gr\u00e6nsen for gratis brug i dag er n\u00e5et. Pr\u00f8v igen efter kl. 01.'
};
// every call is a POST with JSON as text/plain (no CORS preflight); the login key travels in the body as "t"
async function clCall(route,body,anon){
  body=Object.assign({},body||{});
  if(!anon&&clUser&&clUser.token)body.t=clUser.token;
  var txt=JSON.stringify(body),r=null;
  for(var i=0;;i++){
    try{r=await ghFetch(CL_API+route,{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:txt,cache:'no-store'},GH_PUT_MS);if(r.status<500||i>=3)break}
    catch(e){if(!isNetErr(e)||i>=3)throw new Error('Ingen forbindelse til serveren ('+(e.message||e)+'). Pr\u00f8v igen.')}
    await sleep(1200*(i+1));
  }
  var j={};try{j=await r.json()}catch(e){}
  if(r.status===401&&body.t)clForget();
  return{status:r.status,ok:r.ok,j:j||{}};
}
function clErr(r){
  var c=(r.j&&r.j.error)||'';
  var e=new Error(CL_MSG[c]||(r.status===429?CL_MSG.LIMIT:'Fejl fra serveren ('+r.status+(c?' '+c:'')+'). Pr\u00f8v igen.'));
  e.code=c;e.status=r.status;
  return e;
}
async function clGet(path,anon){
  var r=await clCall('/db/get',{path:path},anon);
  if(r.status===404)return null;
  if(!r.ok)throw clErr(r);
  var d=r.j.doc||{};d._id=path.split('/').pop();
  return d;
}
// ids: only the names of the documents (for deleting)
async function clList(path,ids){
  var out=[],after='';
  do{
    var r=await clCall('/db/list',{path:path,after:after,ids:!!ids});
    if(!r.ok)throw clErr(r);
    if(ids)(r.j.ids||[]).forEach(function(x){out.push({_id:x})});
    else (r.j.docs||[]).forEach(function(x){var d=x[1]||{};d._id=x[0];out.push(d)});
    after=r.j.next||'';
  }while(after);
  return out;
}
function clSet(path,data,pre,mask){var w={path:path,data:data};if(pre)w.pre=pre;if(mask)w.mask=mask;return w}
function clDel(path){return{path:path,del:true}}
// writes in order; split into requests of at most 25 writes / ~1.5 MB
async function clCommit(writes){
  var batch=[],size=0;
  for(var i=0;i<=writes.length;i++){
    var w=writes[i],s=w?JSON.stringify(w).length:0;
    if(batch.length&&(!w||batch.length>=CL_MAXW||size+s>CL_REQ)){
      var r=await clCall('/db/commit',{writes:batch});
      if(!r.ok)throw clErr(r);
      batch=[];size=0;
    }
    if(w){batch.push(w);size+=s}
  }
}

// -- Login ------------------------------------------------------------------------------------------
// the password never leaves the browser: it becomes a key (PBKDF2, salted with the e-mail)
async function clPw(email,pw){
  var te=new TextEncoder(),k=await crypto.subtle.importKey('raw',te.encode(String(pw).normalize('NFC')),'PBKDF2',false,['deriveBits']);
  return clHex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:te.encode('qs1:'+String(email).trim().toLowerCase()),iterations:200000},k,256));
}
async function clAuth(route,body){
  var r=await clCall('/auth/'+route,body,true);
  if(!r.ok)throw clErr(r);
  return r.j;
}
function clSession(j){
  clUser={uid:j.uid,email:String(j.email||'').toLowerCase(),sys:!!j.sys,token:j.token};
  try{localStorage.setItem(CL_SES,JSON.stringify({t:j.token}))}catch(e){}
}
function clForget(){clUser=null;try{localStorage.removeItem(CL_SES)}catch(e){}}
async function clRestore(){
  var t='';try{t=(JSON.parse(localStorage.getItem(CL_SES))||{}).t||''}catch(e){}
  if(!t)return false;
  var r=await clCall('/auth/me',{t:t},true);
  if(r.status===401){clForget();return false}
  if(!r.ok)throw clErr(r);
  r.j.token=t;clSession(r.j);
  return true;
}

// -- Billeder: gemmes for sig (et dokument maa hoejst fylde 1 MB) ------------------------------------
function clCollect(o,out){
  if(typeof o==='string'){if(o.slice(0,11)==='data:image/')out.push(o)}
  else if(o&&typeof o==='object')Object.keys(o).forEach(function(k){clCollect(o[k],out)});
  return out;
}
async function clImgKey(u){if(!clImgHash[u])clImgHash[u]=await clSha(u);return clImgHash[u]}
function clBlobWrites(base,h,u){
  var n=Math.max(1,Math.ceil(u.length/CL_PART)),out=[];
  for(var i=0;i<n;i++)out.push(clSet(base+'/'+h+(i?'_'+i:''),i?{d:u.slice(i*CL_PART,(i+1)*CL_PART)}:{n:n,d:u.slice(0,CL_PART)}));
  return out;
}
// JSON of obj with every image replaced by "qsblob:<hash>"; blobs not yet stored are added to writes
async function clPack(obj,base,writes,fresh){
  var urls=clCollect(obj,[]),map={};
  for(var i=0;i<urls.length;i++){
    var h=await clImgKey(urls[i]),bk=base+'/'+h;map[urls[i]]=h;
    if(!clBlobOk[bk]&&fresh.indexOf(bk)<0){clBlobWrites(base,h,urls[i]).forEach(function(w){writes.push(w)});fresh.push(bk);clBlobCache[bk]=urls[i]}
  }
  return JSON.stringify(obj,function(k,v){return typeof v==='string'&&map[v]?'qsblob:'+map[v]:v});
}
async function clBlob(base,h){
  var bk=base+'/'+h;
  if(clBlobCache[bk])return clBlobCache[bk];
  var d=await clGet(bk);
  if(!d)throw new Error('Et billede mangler i lagringen ('+h.slice(0,8)+').');
  var s=d.d||'';
  for(var i=1;i<(d.n||1);i++){var p=await clGet(bk+'_'+i);if(!p)throw new Error('Et billede er ufuldst\u00e6ndigt ('+h.slice(0,8)+').');s+=p.d||''}
  clImgHash[s]=h;clBlobOk[bk]=1;clBlobCache[bk]=s;
  return s;
}
async function clUnpack(json,base){
  var hs={},m,re=/"qsblob:([0-9a-f]{32})"/g;
  while((m=re.exec(json)))hs[m[1]]=1;
  var vals={};
  await Promise.all(Object.keys(hs).map(function(h){return clBlob(base,h).then(function(s){vals[h]=s})}));
  return JSON.parse(json,function(k,v){return typeof v==='string'&&v.slice(0,7)==='qsblob:'&&vals[v.slice(7)]!==undefined?vals[v.slice(7)]:v});
}
function clBlobsOf(json){var m=String(json).match(/qsblob:[0-9a-f]{32}/g)||[];return m.map(function(x){return x.slice(7)})}

// -- Spoergeskemaer og svar ------------------------------------------------------------------------
var CL_SVF=['purpose','purposeText','slug','created','active','card','deploy','legacy'];
function clBase(){return 'accounts/'+clAcc.id}
async function clSurveyDoc(sv,writes,fresh){
  var o={};CL_SVF.forEach(function(k){if(sv[k]!==undefined&&sv[k]!==null)o[k]=sv[k]});
  o.schemaJson=await clPack(sv.schema,clBase()+'/blobs',writes,fresh);
  return o;
}
async function clSurveyFrom(d){
  var sv={id:d._id};
  CL_SVF.forEach(function(k){if(d[k]!==undefined&&d[k]!==null)sv[k]=d[k]});
  sv.schema=await clUnpack(d.schemaJson||'{}',clBase()+'/blobs');
  if(!sv.schema.questions)sv.schema.questions=[];
  if(!sv.schema.outcomes)sv.schema.outcomes=[];
  if(typeof sv.purposeText!=='string')sv.purposeText='';
  if(typeof sv.slug!=='string')sv.slug='';
  if(!sv.deploy)sv.deploy=null;
  return sv;
}
function clRespFrom(d){
  var r={};try{r=JSON.parse(d.data||'{}')}catch(e){}
  if(!r||typeof r!=='object')r={};
  if(!r.id)r.id=d._id;
  if(!r.survey&&d.survey)r.survey=d.survey;
  if(!r.answers)r.answers={};
  return r;
}
function clRespDoc(r){return{survey:String(r.survey||DEFAULT_ID),key:'',ts:Math.round(respTs(r))||Date.now(),data:JSON.stringify(r)}}
function clByTs(a,b){return respTs(a)-respTs(b)}
function clNewSurvey(){
  var sv=mkSurvey(Object.assign(ds(),PURPOSES[0].defaults),'s'+Date.now().toString(36)+uid().slice(1,4),'matching');
  sv.slug=uniqueSlug(slugify(sv.schema.title),sv.id);
  return sv;
}

saveLocal=function(){};
fillPubFields=function(){};
storePubCfg=function(){};
savePubCfg=function(){};
downloadAdminAccess=function(){};
pubCfg=function(){return{auto:true,repo:CLC.publicRepo||'OS-LE12/spoergeskema',path:'index.html',token:''}};
// a published page no longer depends on the page template, only on the survey itself
contentSig=function(sv){return strHash('v2|'+JSON.stringify(sv.schema))};

ghPull=async function(silent){
  if(!clAcc)return false;
  setGhStatus('saving','Henter...');
  try{
    var docs=await clList(clBase()+'/surveys'),list=[];
    for(var i=0;i<docs.length;i++)list.push(await clSurveyFrom(docs[i]));
    list.sort(function(a,b){return (a.created||0)-(b.created||0)});
    var rs=(await clList(clBase()+'/responses')).map(clRespFrom).sort(clByTs);
    clSaved={};
    for(var j=0;j<list.length;j++)clSaved[list[j].id]=JSON.stringify(await clSurveyDoc(list[j],[],[]));
    var fresh=!list.length;
    clEmpty=fresh&&!!clAcc.only;
    if(clEmpty)throw new Error('Sp\u00f8rgeskemaet, du var inviteret til, findes ikke l\u00e6ngere.');
    if(fresh)list=[clNewSurvey()];
    var keep=fresh&&clAcc.role!=='sys';           // support: opening an empty account writes nothing until something is changed
    surveys=list;responses=rs;
    fixSlugs();useSurvey(activeId);
    savedSnap=keep?'':snap();
    setGhStatus('ok','Hentet \u2014 '+new Date().toLocaleTimeString('da-DK'));
    refreshAll();
    if(!silent)toast('Hentet');
    if(keep)ghSave(true);
    return true;
  }catch(e){setGhStatus('error','Fejl: '+e.message);if(!silent)toast('Fejl: '+e.message);return false}
};
ghSave=async function(auto){
  if(!clAcc)return false;
  if(ghBusy){ghAgain=true;return true}
  ghBusy=true;var ok=false;
  try{ok=await clSaveOnce(auto===true)}finally{ghBusy=false}
  if(ghAgain){ghAgain=false;return ghSave()}
  return ok;
};
async function clSaveOnce(auto){
  setGhStatus('saving','Gemmer...');
  try{
    var writes=[],fresh=[],done={},list=surveys.slice();
    for(var i=0;i<list.length;i++){
      var sv=list[i],doc=await clSurveyDoc(sv,writes,fresh),key=JSON.stringify(doc);
      if(clSaved[sv.id]===key)continue;
      doc.updated=Date.now();doc.by=clUser.email;
      writes.push(clSet(clBase()+'/surveys/'+clDocId(sv.id),doc));
      done[sv.id]=key;
    }
    if(writes.length)await clCommit(writes);
    fresh.forEach(function(k){clBlobOk[k]=1});
    Object.keys(done).forEach(function(id){clSaved[id]=done[id]});
    setGhStatus('ok',(auto?'Automatisk gemt':'Gemt')+' \u2014 '+new Date().toLocaleTimeString('da-DK'));
    toast(auto?'Automatisk gemt':'Gemt');
    savedSnap=snap();
    return true;
  }catch(e){ghLastErr=e.message;setGhStatus('error','Fejl: '+e.message);toast('Fejl: '+e.message);return false}
}
autoSave=function(){
  if(!clAcc||!surveys.length)return;
  if(!document.getElementById('login-overlay').classList.contains('hidden'))return;
  if(snap()===savedSnap)return;
  var bq=firstEmptyQ(surveys);
  if(bq){setGhStatus('error','Ikke gemt: '+qProblemMsg(bq));return}
  ghSave(true);
};
saveAll=function(){ghSave();updateBadge()};

// on an account where the user only has access to single surveys, new surveys are made in the user's own account
function clOnlyMsg(what){alert('P\u00e5 kontoen \u201c'+(clAcc.name||'')+'\u201d har du kun adgang til de sp\u00f8rgeskemaer, du er inviteret til. '+what)}
var clOrigOpenNew=openNewSurvey,clOrigDup=dupSurvey;
openNewSurvey=function(){if(clAcc&&clAcc.only){clOnlyMsg('Skift til din egen konto for at oprette nye.');return}clOrigOpenNew()};
dupSurvey=function(id){if(clAcc&&clAcc.only){clOnlyMsg('Skift til din egen konto for at oprette nye.');return}clOrigDup(id)};
delSurvey=async function(id){
  if(clAcc&&clAcc.only){clOnlyMsg('Kun kontoens ejer kan slette dem.');return}
  if(surveys.length<2){alert('Der skal mindst v\u00e6re \u00e9t sp\u00f8rgeskema.');return}
  var sv=surveys.find(function(x){return x.id===id});if(!sv)return;
  var mine=myResponses(id),live=!!(sv.deploy&&sv.deploy.at);
  if(!confirm('Slet \u201c'+(sv.schema.title||'uden titel')+'\u201d og dets '+mine.length+' besvarelse'+(mine.length===1?'':'r')+'?'
    +(live?'\n\nDen udgivne side lukkes, og adressen holder op med at virke.':'')))return;
  try{
    var w=[clDel(clBase()+'/surveys/'+clDocId(id))];
    (await clList(clBase()+'/responses')).forEach(function(d){if((clRespFrom(d).survey||DEFAULT_ID)===id)w.push(clDel(clBase()+'/responses/'+d._id))});
    if(live){
      var key=clKey(sv),cur=await clGet('public/'+key);
      if(cur&&cur.acc===clAcc.id&&cur.sid===id){
        (await clList('public/'+key+'/blobs',true)).forEach(function(b){w.push(clDel('public/'+key+'/blobs/'+b._id))});
        w.push(clDel('public/'+key));
      }
    }
    await clCommit(w);
  }catch(e){toast('Fejl: '+e.message);return}
  if(clOwn()){
    try{
      var mw=[],did=clDocId(id);
      (await clList(clBase()+'/members')).forEach(function(m){
        if(!m.surveys||!m.surveys[did])return;
        var rest=Object.assign({},m.surveys);delete rest[did];
        if(!Object.keys(rest).length){mw.push(clDel(clBase()+'/members/'+m._id));return}
        var d={role:m.role,email:m.email,uid:m._id,added:m.added||Date.now(),surveys:rest};if(m.invite)d.invite=m.invite;
        mw.push(clSet(clBase()+'/members/'+m._id,d,{exists:true}));
      });
      if(mw.length)await clCommit(mw);
    }catch(e){}
  }
  delete clSaved[id];
  responses=responses.filter(function(r){return (r.survey||DEFAULT_ID)!==id});
  surveys=surveys.filter(function(x){return x.id!==id});
  if(activeId===id)useSurvey(surveys[0].id);
  refreshAll();
  toast('Sp\u00f8rgeskema slettet');
};
delResponse=async function(id){
  var r=responses.find(function(x){return x.id===id});if(!r)return;
  var who=r.contact&&r.contact.name?'besvarelsen fra '+r.contact.name:'denne besvarelse';
  if(!confirm('Slet '+who+'?'))return;
  try{await clCommit([clDel(clBase()+'/responses/'+clDocId(id))])}catch(e){toast('Fejl: '+e.message);return}
  responses=responses.filter(function(x){return x.id!==id});
  renderData();updateBadge();
};
clearR=async function(){
  var mine=myResponses();
  if(!confirm('Slet alle '+mine.length+' svar i \u201c'+(schema.title||'dette sp\u00f8rgeskema')+'\u201d?'))return;
  try{
    var w=[];
    (await clList(clBase()+'/responses')).forEach(function(d){if((clRespFrom(d).survey||DEFAULT_ID)===activeId)w.push(clDel(clBase()+'/responses/'+d._id))});
    await clCommit(w);
  }catch(e){toast('Fejl: '+e.message);return}
  responses=responses.filter(function(r){return (r.survey||DEFAULT_ID)!==activeId});
  renderData();updateBadge();
};
async function clAddResponses(list){
  var have={},add=[],w=[];
  responses.forEach(function(r){have[r.id]=1});
  for(var i=0;i<list.length;i++){
    var r=list[i];if(!r||typeof r!=='object')continue;
    r=JSON.parse(JSON.stringify(r));
    if(!r.id)r.id='x'+(await clSha(JSON.stringify(r))).slice(0,12);
    if(have[r.id])continue;
    have[r.id]=1;add.push(r);
    w.push(clSet(clBase()+'/responses/'+clDocId(r.id),clRespDoc(r)));
  }
  await clCommit(w);
  responses=responses.concat(add).sort(clByTs);
  return add;
}
importResponses=async function(){
  var raw=document.getElementById('rbox').value.trim();if(!raw)return;
  try{
    var d=JSON.parse(raw);if(!Array.isArray(d))throw new Error('Forventede array');
    d.forEach(function(r){if(r&&typeof r==='object'&&!r.survey)r.survey=activeId});
    var add=await clAddResponses(d);
    document.getElementById('rbox').value='';
    toast(add.length+' svar import\u00e9ret!');refreshAll();
  }catch(e){alert('Fejl: '+e.message)}
};

// -- Udgivelse: en kopi af skemaet i public/<adresse>, som afspilleren henter ---------------------------
function clKey(sv){return sv.id===DEFAULT_ID&&!sv.slug?'index':sv.slug}
// a smaller copy of an image for the public page (shown at most 560 px wide)
async function clPublicImg(u){
  if(clPubImg[u])return clPubImg[u];
  var out=u;
  try{
    var im=await loadImage(u),w=im.naturalWidth,h=im.naturalHeight,s=Math.min(1,CL_PUBW/w);
    if(s<1||u.length>400000){
      var cv=document.createElement('canvas');cv.width=Math.max(1,Math.round(w*s));cv.height=Math.max(1,Math.round(h*s));
      var cx=cv.getContext('2d');cx.fillStyle='#fff';cx.fillRect(0,0,cv.width,cv.height);cx.drawImage(im,0,0,cv.width,cv.height);
      var j=cv.toDataURL('image/jpeg',0.82);
      if(j.length<u.length)out=j;
    }
  }catch(e){}
  clPubImg[u]=out;
  return out;
}
// publish (or re-publish) sv; keepSlug: the address must not change (moving from the old system)
async function clPublish(sv,active,keepSlug){
  var key=clKey(sv),changed=false;
  if(!key)throw new Error('Sp\u00f8rgeskemaet mangler en adresse.');
  var cur=await clGet('public/'+key);
  if(cur&&(cur.acc!==clAcc.id||cur.sid!==sv.id)){
    if(keepSlug||key==='index')throw new Error('Adressen '+key+' bruges allerede af et andet sp\u00f8rgeskema.');
    for(var i=0;i<6&&cur;i++){
      sv.slug=uniqueSlug(slugify(sv.schema.title||'spoergeskema')+'-'+randSuffix(),sv.id);
      key=sv.slug;cur=await clGet('public/'+key);
    }
    if(cur)throw new Error('Kunne ikke finde en ledig adresse. Pr\u00f8v igen.');
    changed=true;
  }
  var sch=JSON.parse(JSON.stringify(sv.schema)),urls=clCollect(sch,[]),rep={};
  for(var u=0;u<urls.length;u++)rep[urls[u]]=await clPublicImg(urls[u]);
  sch=JSON.parse(JSON.stringify(sch),function(k,v){return typeof v==='string'&&rep[v]?rep[v]:v});
  var base='public/'+key+'/blobs',bw=[],fresh=[];
  var json=await clPack(sch,base,bw,fresh);
  var doc={acc:clAcc.id,sid:sv.id,active:active!==false,title:String(sv.schema.title||''),schemaJson:json,at:Date.now()};
  // a page that is already out gets its new pictures before the new text; a new page needs the text first
  await clCommit(cur?bw.concat([clSet('public/'+key,doc)]):[clSet('public/'+key,doc)].concat(bw));
  fresh.forEach(function(k){clBlobOk[k]=1});
  try{                                                   // remove pictures the page no longer uses
    var keep={},old=[];clBlobsOf(json).forEach(function(h){keep[h]=1});
    (await clList(base,true)).forEach(function(b){if(!keep[b._id.split('_')[0]])old.push(clDel(base+'/'+b._id))});
    if(old.length)await clCommit(old);
  }catch(e){}
  return{key:key,changed:changed};
}
function clLinkHtml(sv){
  var u=surveyUrl(sv);
  return '<a href="'+esc(u)+'" target="_blank" rel="noopener">'+esc(u)+'</a><button class="btn btnsm" onclick="pubCopy()"><i class="fa-solid fa-copy"></i> Kopi&#233;r link</button>'
    +(CLC.live?'':'<div class="fhint" style="margin-top:6px">Adressen viser stadig den gamle side, indtil omstillingen er sket. Brug <b>Testside</b> til at se den nye.</div>');
}
publishSurvey=async function(){
  var btn=document.getElementById('dl-btn');
  if(btn&&btn.disabled)return;
  var sv=activeSurvey();
  if(sv.active===false){pubSetStatus('err','Sp\u00f8rgeskemaet er deaktiveret. Aktiv\u00e9r det, f\u00f8r du udgiver.');return}
  if(!guardQs(sv.id,'udgivet'))return;
  if(btn)btn.disabled=true;
  pubBusy=true;pubRun++;
  var spin='<i class="fa-solid fa-spinner fa-spin"></i> ';
  try{
    pubSetStatus('busy',spin+'Gemmer sp\u00f8rgeskemaet...');
    while(ghBusy)await sleep(200);
    if(!(await ghSave())){pubSetStatus('err','Sp\u00f8rgeskemaet kunne ikke gemmes, s\u00e5 udgivelsen er afbrudt. Pr\u00f8v igen.'+(ghLastErr?'<br><small>'+esc(ghLastErr)+'</small>':''));return}
    pubSetStatus('busy',spin+'Udgiver...');
    var res=await clPublish(sv,true);
    if(res.changed)toast('Adressen var optaget og er skiftet til '+sv.slug);
    sv.deploy={at:Date.now(),path:res.key,sig:contentSig(sv)};
    ghSave();
    renderSvCtx();renderPublishTab();
    pubSetStatus('ok','<i class="fa-solid fa-circle-check"></i> Udgivet: '+clLinkHtml(sv));
  }catch(e){
    pubSetStatus('err','Udgivelsen mislykkedes: '+esc(e.message));
  }finally{pubBusy=false;if(btn)btn.disabled=sv.active===false}
};
barPublish=async function(btn){
  var sv=activeSurvey(),before=sv.deploy&&sv.deploy.at,label=btn?btn.innerHTML:'';
  if(btn){btn.disabled=true;btn.innerHTML='<i class="fa-solid fa-spinner fa-spin"></i> Udgiver...'}
  try{await publishSurvey();while(ghBusy)await sleep(200)}
  finally{if(btn){btn.disabled=false;btn.innerHTML=label}}
  var st=document.getElementById('pub-status');
  if(sv.deploy&&sv.deploy.at!==before)toast('Udgivet');
  else if(st&&st.classList.contains('err'))showTab('publish');
};
toggleActive=async function(id){
  var sv=surveys.find(function(x){return x.id===id});if(!sv)return;
  var closing=sv.active!==false,live=!!(sv.deploy&&sv.deploy.at);
  var name=sv.schema.title||'uden titel';
  if(closing&&!confirm('Deaktiver \u201c'+name+'\u201d?'+(live?'\n\nSiden p\u00e5 adressen viser i stedet en besked om, at sp\u00f8rgeskemaet er lukket. Du kan aktivere det igen n\u00e5r som helst.':'')))return;
  if(live){
    try{
      toast(closing?'Lukker siden...':'Gen\u00e5bner siden...');
      if(closing){
        var key=clKey(sv);
        await clCommit([clSet('public/'+key,{active:false,at:Date.now()},{exists:true},['active','at'])]);
        sv.deploy=Object.assign({},sv.deploy,{at:Date.now(),sig:''});
      }else{
        var res=await clPublish(sv,true);
        sv.deploy={at:Date.now(),path:res.key,sig:contentSig(sv)};
      }
    }catch(e){toast('Fejl: '+e.message);return}
  }
  sv.active=!closing;
  ghSave();
  pubSetStatus('','');
  refreshAll();
  toast(closing?'Sp\u00f8rgeskemaet er deaktiveret':'Sp\u00f8rgeskemaet er aktiveret');
};
var clOrigRenderPublishTab=renderPublishTab;
renderPublishTab=function(){
  clOrigRenderPublishTab();
  var act=document.querySelector('#tab-publish .pubact');
  if(!act||CLC.live)return;
  var b=document.getElementById('cl-test');
  if(!b){b=document.createElement('button');b.className='btn';b.id='cl-test';b.onclick=function(){clTestPage(activeSurvey())};act.appendChild(b)}
  b.innerHTML='<i class="fa-solid fa-flask"></i> Testside';
  b.disabled=!(activeSurvey().deploy&&activeSurvey().deploy.at);
};

// -- Afspilleren: den offentlige side, der henter det udgivne skema ------------------------------------
function qsCloudPlayer(){
  var C=QSC;
  function key(){
    if(C.key)return C.key;
    var m=/[?&]s=([a-z0-9-]{1,60})/.exec(location.search);if(m)return m[1];
    var seg=location.pathname.split('/').filter(function(x){return x}).slice(C.depth||0);
    if(seg.length&&/\.html?$/i.test(seg[seg.length-1]))seg.pop();
    return seg.length?decodeURIComponent(seg[0]).toLowerCase():'index';
  }
  var K=key(),app=document.getElementById('app');
  function wait(ms){return new Promise(function(r){setTimeout(r,ms)})}
  async function call(route,body){
    for(var i=0;;i++){
      try{var r=await fetch(C.api+route,{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify(body),cache:'no-store'});if(r.status<500||i>=3)return r}
      catch(e){if(i>=3)throw e}
      await wait(800*(i+1));
    }
  }
  function head(t,d){
    document.title=t||'Sp\u00f8rgeskema';
    var h=document.getElementById('qs-t');if(h)h.textContent=t||'Sp\u00f8rgeskema';
    var p=document.getElementById('qs-d');
    if(p){if(d){p.innerHTML=esc(d).replace(/\\n/g,'<br>');p.style.display=''}else p.style.display='none'}
  }
  function box(h,p){
    app.innerHTML='<div class="card"><h2 style="font-size:18px;font-weight:500;margin-bottom:6px">'+h+'</h2>'
      +'<p style="font-size:14px;color:var(--t2);line-height:1.6">'+p+'</p></div>';
  }
  app.innerHTML='<p style="font-size:14px;color:var(--t3)">Henter sp\u00f8rgeskemaet...</p>';
  (async function(){
    var j=null;
    try{
      var r=/^[a-z0-9-]{1,60}$/.test(K)?await call('/pub/load',{key:K}):{status:404};
      if(r.status!==404){if(!r.ok)throw new Error('HTTP '+r.status);j=await r.json()}
    }catch(e){head('');box('Sp\u00f8rgeskemaet kunne ikke hentes','Tjek internetforbindelsen, og pr\u00f8v igen.');return}
    var pub=j&&j.pub;
    if(!pub){head('');box('Siden findes ikke','Tjek adressen, eller scan QR-koden igen.');return}
    if(pub.active!==true){head(pub.title||'');box('Sp\u00f8rgeskemaet er lukket','Det er desv\u00e6rre ikke l\u00e6ngere muligt at besvare dette sp\u00f8rgeskema. Tak for din interesse.');return}
    var bl=j.blobs||{};
    function blob(h){
      var d=bl[h];if(!d)return '';
      var s=d.d||'';
      for(var i=1;i<(d.n||1);i++){var p=bl[h+'_'+i];s+=p?p.d||'':''}
      return s;
    }
    SC=JSON.parse(pub.schemaJson||'{}',function(k,v){return typeof v==='string'&&v.indexOf('qsblob:')===0?blob(v.slice(7)):v});
    if(!SC.questions)SC.questions=[];
    if(!SC.outcomes)SC.outcomes=[];
    head(SC.title,SC.description);
    sendToGitHub=async function(){
      try{
        var best=calcR()[0];
        var resp={id:uid()+Math.random().toString(36).slice(2,6),timestamp:Date.now(),contact:qs.contact,answers:qs.answers,topOutcome:qs.screened||SC.showResults===false?null:(best&&best.title||null),completed:true};
        if(qs.screened){resp.screenedOut=true;resp.screenOut={q:qs.screened.q,o:qs.screened.o}}
        resp.survey=pub.sid;
        var w={path:'accounts/'+pub.acc+'/responses/'+resp.id,data:{survey:pub.sid,key:K,ts:resp.timestamp,data:JSON.stringify(resp)},pre:{exists:false}};
        var r=await call('/db/commit',{writes:[w]});
        return r.ok||r.status===409;
      }catch(e){return false}
    };
    render();
  })();
}
// fixedKey: a page that always shows that address (test page opened from the admin)
function buildPlayerHTML(fixedKey){
  var html=buildUserHTML('{"title":"","description":"","questions":[],"outcomes":[]}','','','','','data.json','player','',false);
  function rep(a,b){
    if(html.indexOf(a)<0)throw new Error('Afspilleren kan ikke bygges: siden er \u00e6ndret ('+a.slice(0,40)+')');
    html=html.split(a).join(b);
  }
  rep('var GH_REPO="";','var GH_REPO="cloud";');
  rep('<div class="hdr"><h1>Sp\u00f8rgeskema</h1></div>','<div class="hdr"><h1 id="qs-t">&#160;</h1><p id="qs-d" style="display:none"></p></div>');
  var cfg={api:CL_API,depth:CLC.publicDepth===undefined?1:CLC.publicDepth,key:fixedKey||''};
  rep('\nrender();\n','\nvar QSC='+JSON.stringify(cfg)+';\n('+qsCloudPlayer.toString()+')();\n');
  return html.replace(/font-size:(\d+(?:\.\d+)?)px/g,'font-size:calc($1px*var(--fs,1))');
}
function clTestPage(sv){
  if(!(sv&&sv.deploy&&sv.deploy.at)){toast('Udgiv f\u00f8rst');return}
  var html;
  try{html=buildPlayerHTML(clKey(sv))}catch(e){toast('Fejl: '+e.message);return}
  var url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));
  var w=window.open(url,'_blank');
  if(!w){toast('Fejl: Pop-op blev blokeret. Tillad pop-op-vinduer for denne side.');return}
  setTimeout(function(){URL.revokeObjectURL(url)},120000);
}
function clDownloadPlayer(){
  try{dlFile(buildPlayerHTML(''),'index.html','text/html;charset=utf-8');toast('Afspilleren er hentet')}
  catch(e){toast('Fejl: '+e.message)}
}

// -- Bordkort-skabeloner: standardskabelonerne ligger ved siden af siden, egne skabeloner pr. konto -----------
tplBytes=async function(path){
  if(path.indexOf('cl:')===0){
    var u=await clBlob(clBase()+'/blobs',path.slice(3)),b=atob(u.slice(u.indexOf(',')+1)),a=new Uint8Array(b.length);
    for(var i=0;i<b.length;i++)a[i]=b.charCodeAt(i);
    return a;
  }
  var r=await fetch(CL_ASSET+path);
  if(!r.ok)throw new Error('Filen '+path+' kunne ikke hentes ('+r.status+')');
  return new Uint8Array(await r.arrayBuffer());
};
tplReadManifest=async function(){
  var base=TPL_DEFAULTS.slice();
  try{var r=await fetch(TPL_MANIFEST,{cache:'no-store'});if(r.ok){var l=tplClean((await r.json()).templates);if(l.length)base=l}}catch(e){}
  base=base.map(function(t){return Object.assign({},t,{builtin:true})});
  var mine=[];
  if(clAcc)mine=(await clList(clBase()+'/templates')).sort(function(a,b){return (a.created||0)-(b.created||0)})
    .map(function(d){return{id:d._id,name:String(d.name||'Skabelon').slice(0,60),file:'cl:'+d.file,thumb:'cl:'+d.thumb}});
  return{list:base.concat(mine),sha:null};
};
tplRender=function(){
  var list=document.getElementById('tpl-list');
  if(!list)return;
  var ro=!!(clAcc&&clAcc.only),up=document.getElementById('tpl-up');
  if(up)up.style.display=ro?'none':'';
  list.innerHTML=cardTpls.map(function(t){
    var id=esc(t.id),b=!!t.builtin||ro;
    return '<div class="tplrow"><img data-p="'+esc(t.thumb)+'" alt=""><div class="tplname"><input type="text" value="'+esc(t.name)+'" maxlength="60" aria-label="Navn p\u00e5 skabelonen" data-id="'+id+'"'
      +(b?' readonly'+(t.builtin?' title="Standardskabelon"':''):' onchange="tplRename(this.dataset.id,this.value)"')+'></div>'
      +(b?(t.builtin?'<span class="fhint" style="white-space:nowrap">Standard</span>':'')
         :'<button class="btn btnsm" data-id="'+id+'" onclick="tplDelete(this.dataset.id)"'+(tplBusy?' disabled':'')+'><i class="fa-solid fa-trash"></i> Slet</button>')+'</div>';
  }).join('');
  tplFillImgs(list);
  tplBtns();
  if(!tplLoadedP)tplLoad().then(tplRender);
};
function clFileUrl(b){return new Promise(function(ok,no){var fr=new FileReader();fr.onload=function(){ok(fr.result)};fr.onerror=function(){no(new Error('Filen kunne ikke l\u00e6ses'))};fr.readAsDataURL(b)})}
tplSavePending=async function(){
  var p=tplPending;
  if(!p||tplBusy)return;
  var name=document.getElementById('tpl-name').value.trim().slice(0,60)||p.name;
  tplBusy=true;tplBtns();
  try{
    tplMsg('Gemmer skabelonen ('+(p.full.size/1048576).toFixed(1).replace('.',',')+' MB)...');
    var full=await clFileUrl(p.full),thumb=await clFileUrl(p.thumb),base=clBase()+'/blobs';
    var hf=await clImgKey(full),ht=await clImgKey(thumb),id='u'+Date.now().toString(36);
    await clCommit(clBlobWrites(base,hf,full).concat(clBlobWrites(base,ht,thumb),[clSet(clBase()+'/templates/'+id,{name:name,file:hf,thumb:ht,created:Date.now()})]));
    clBlobCache[base+'/'+hf]=full;clBlobCache[base+'/'+ht]=thumb;
    await tplLoad(true);
    URL.revokeObjectURL(p.thumbUrl);tplPending=null;
    tplMsg('');toast('Skabelonen er gemt');
  }catch(e){tplMsg('Skabelonen kunne ikke gemmes: '+e.message,true)}
  finally{tplBusy=false;tplRender();tplShowPending();cardRender()}
};
tplRename=async function(id,v){
  v=String(v||'').trim().slice(0,60);
  var t=cardTpls.filter(function(x){return x.id===id})[0];
  if(!v||!t||t.builtin){tplRender();return}
  try{await clCommit([clSet(clBase()+'/templates/'+id,{name:v},{exists:true},['name'])]);t.name=v;toast('Navnet er gemt')}
  catch(e){toast('Fejl: '+e.message)}
  tplRender();cardRender();
};
tplDelete=async function(id){
  var t=cardTpls.filter(function(x){return x.id===id})[0];
  if(!t||t.builtin||tplBusy)return;
  if(!confirm('Slet skabelonen \u201c'+t.name+'\u201d? Sp\u00f8rgeskemaer, der bruger den, skifter til den f\u00f8rste skabelon. Det kan ikke fortrydes.'))return;
  tplBusy=true;tplRender();
  try{
    var w=[clDel(clBase()+'/templates/'+id)],base=clBase()+'/blobs';
    for(var k=0;k<2;k++){
      var h=[t.file,t.thumb][k].slice(3),u=clBlobCache[base+'/'+h],n=1;
      if(u)n=Math.max(1,Math.ceil(u.length/CL_PART));else{var hd=await clGet(base+'/'+h);n=(hd&&hd.n)||1}
      for(var i=0;i<n;i++)w.push(clDel(base+'/'+h+(i?'_'+i:'')));
    }
    await clCommit(w);
    await tplLoad(true);
    toast('Skabelonen er slettet');
  }catch(e){toast('Fejl: '+e.message)}
  finally{tplBusy=false;tplRender();cardRender()}
};

// -- Konti, medlemmer og invitationer ----------------------------------------------------------------
// Hver bruger har sin egen konto (p<uid>). En bidragyder har adgang til hele en konto eller kun til enkelte
// sp\u00f8rgeskemaer (members/<uid>.surveys). Systemadministratoren kan \u00e5bne og \u00e6ndre alle konti.
function clOwn(){return !!clAcc&&(clAcc.role==='owner'||clSys)}
function clAccName(a){return (a.name||a.id)+(a.role==='owner'?'':a.role==='sys'?' (administrator)':' (delt med dig)')}
async function clCreateAccount(){
  var id='p'+clUser.uid;
  try{await clCommit([clSet('accounts/'+id,{name:clUser.email,owner:clUser.uid,created:Date.now(),invites:{}},{exists:false})])}
  catch(e){if(e.status!==409)throw e}
  try{await clCommit([clSet('accounts/'+id+'/members/'+clUser.uid,{role:'owner',email:clUser.email,uid:clUser.uid,added:Date.now()},{exists:false})])}
  catch(e){if(e.status!==409)throw e}
  return id;
}
async function clAccept(code){
  var inv=await clGet('invites/'+code);
  if(!inv)throw new Error('Invitationen findes ikke l\u00e6ngere. Den er m\u00e5ske allerede brugt, eller den er trukket tilbage.');
  if(String(inv.email).toLowerCase()!==clUser.email)throw new Error('Invitationen er sendt til '+inv.email+', men du er logget ind som '+clUser.email+'.');
  if((inv.expires||0)<Date.now())throw new Error('Invitationen er udl\u00f8bet. Bed om en ny.');
  if(inv.type==='member'){
    var have=null;try{have=await clGet('accounts/'+inv.acc+'/members/'+clUser.uid)}catch(e){}
    if(!have){
      var m={role:'editor',email:clUser.email,uid:clUser.uid,invite:code,added:Date.now()};
      if(inv.surveys)m.surveys=inv.surveys;
      await clCommit([clSet('accounts/'+inv.acc+'/members/'+clUser.uid,m)]);
    }
    try{localStorage.setItem(CL_LACC,inv.acc)}catch(e){}
  }
  try{await clCommit([clDel('invites/'+code)])}catch(e){}
}
// own accounts first, then accounts shared with the user
async function clMyAccounts(){
  var r=await clCall('/auth/accounts',{});
  if(!r.ok)throw clErr(r);
  var out=(r.j.list||[]).map(function(x){var a=x.doc||{};a.id=x.id;a.role=x.role;a.only=clSys?null:(x.surveys||null);return a});
  return out.sort(function(a,b){return (a.role==='owner'?0:1)-(b.role==='owner'?0:1)||(a.created||0)-(b.created||0)});
}
function clPendingInvite(v){
  try{
    if(v===null){sessionStorage.removeItem(CL_INV);return ''}
    return sessionStorage.getItem(CL_INV)||'';
  }catch(e){return ''}
}
function clInviteLink(code){return location.origin+location.pathname+'#invite='+code}
function clSvTitle(id){var sv=surveys.find(function(x){return clDocId(x.id)===id});return sv?String(sv.schema.title||'uden titel'):'slettet sp\u00f8rgeskema'}
// scope: '' = all the account's surveys, otherwise the id of one survey
async function clInvite(email,type,scope){
  email=String(email||'').trim().toLowerCase();
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))throw new Error('Skriv en gyldig e-mailadresse.');
  var code='i'+clRand(23),now=Date.now(),inv={};
  var d={type:type,email:email,by:clUser.uid,byEmail:clUser.email,created:now,expires:now+14*86400000};
  var w=[];
  if(type==='member'){
    d.acc=clAcc.id;d.role='editor';d.accName=clAcc.name||'';
    inv[code]={email:email,created:now,expires:d.expires};
    if(scope){d.surveys={};d.surveys[clDocId(scope)]=true;d.svTitle=clSvTitle(clDocId(scope));inv[code].surveys=d.surveys}
    w.push(clSet('invites/'+code,d,{exists:false}));
    w.push(clSet('accounts/'+clAcc.id,{invites:inv},{exists:true},['invites.'+code]));
  }else w.push(clSet('invites/'+code,d,{exists:false}));
  await clCommit(w);
  if(type==='member'){clAcc.invites=clAcc.invites||{};clAcc.invites[code]=inv[code]}
  return clInviteLink(code);
}
async function clRevoke(code){
  if(!confirm('Tr\u00e6k invitationen tilbage?'))return;
  try{
    await clCommit([clDel('invites/'+code),clSet('accounts/'+clAcc.id,{},{exists:true},['invites.'+code])]);
    delete clAcc.invites[code];
    toast('Invitationen er trukket tilbage');
  }catch(e){toast('Fejl: '+e.message)}
  clRenderSettings();
}
async function clRemoveMember(uid,email){
  if(!confirm('Fjern '+email+' fra kontoen? Personen mister adgangen til kontoens sp\u00f8rgeskemaer og svar. Personens egen konto ber\u00f8res ikke.'))return;
  try{await clCommit([clDel('accounts/'+clAcc.id+'/members/'+uid)]);toast('Medlemmet er fjernet')}
  catch(e){toast('Fejl: '+e.message)}
  clRenderSettings();
}
async function clRenameAccount(v){
  v=String(v||'').trim().slice(0,60);
  if(!v||!clOwn())return;
  try{await clCommit([clSet('accounts/'+clAcc.id,{name:v},{exists:true},['name'])]);clAcc.name=v;clSidebar();toast('Navnet er gemt')}
  catch(e){toast('Fejl: '+e.message)}
}
async function clSwitch(id){
  if(snap()!==savedSnap&&!confirm('Du har \u00e6ndringer, der ikke er gemt. Skift konto alligevel?')){clSidebar();clRenderSettings();return}
  var a=clAccs.find(function(x){return x.id===id});if(!a)return;
  clAcc=a;try{localStorage.setItem(CL_LACC,id)}catch(e){}
  clSaved={};clMembers=[];tplLoadedP=null;cardTpls=TPL_DEFAULTS.slice();
  await openAdmin();
}
// the system administrator opens any account
async function clOpenAny(id){
  try{
    if(!clAccs.find(function(x){return x.id===id})){
      var d=await clGet('accounts/'+id);if(!d){toast('Kontoen findes ikke l\u00e6ngere.');return}
      d.id=id;d.role='sys';d.only=null;clAccs.push(d);
    }
    await clSwitch(id);
  }catch(e){toast('Fejl: '+e.message)}
}
// support: the system administrator goes straight to a survey in any account
async function clEditAny(btn){
  var acc=btn.dataset.a,sid=btn.dataset.s;
  if(!clAcc||clAcc.id!==acc){
    await clOpenAny(acc);
    if(!clAcc||clAcc.id!==acc||!document.getElementById('login-overlay').classList.contains('hidden'))return;   // cancelled or not loaded
  }
  var sv=surveys.find(function(x){return clDocId(x.id)===sid});
  if(!sv){toast('Sp\u00f8rgeskemaet findes ikke l\u00e6ngere.');return}
  openSurvey(sv.id);
}
function clHome(){var m=clAccs.find(function(a){return a.role==='owner'});if(m)clSwitch(m.id)}
function clOwnerEmail(a){var u=clOv&&a&&clOv.users.find(function(x){return x.uid===a.owner});return u?u.email:''}
// a bar at the top while the system administrator works in another user's account
function clSupBar(){
  var main=document.querySelector('.main');if(!main)return;
  var b=document.getElementById('cl-sup');
  if(!clAcc||clAcc.role!=='sys'){if(b)b.remove();return}
  if(!b){b=document.createElement('div');b.id='cl-sup';b.setAttribute('role','status');main.insertBefore(b,main.firstChild)}
  var e=clOwnerEmail(clAcc),n=clAcc.name||clAcc.id;
  b.innerHTML='<i class="fa-solid fa-life-ring"></i><span><b>Support:</b> Du arbejder i kontoen \u201c'+esc(n)+'\u201d'+(e&&e!==n?' ('+esc(e)+')':'')+' som systemadministrator. \u00c6ndringer gemmes i brugerens konto.'
    +' Bed brugeren genindl\u00e6se siden, n\u00e5r du er f\u00e6rdig, s\u00e5 brugerens n\u00e6ste gem ikke overskriver dine rettelser.</span>'
    +'<button class="btn btnsm" onclick="clHome()"><i class="fa-solid fa-house"></i> Tilbage til min konto</button>';
}
// who may do what: "ejer", "bidragyder \u00b7 alle sp\u00f8rgeskemaer" or the titles of the surveys
function clScopeTxt(m){
  if(m.role==='owner')return 'ejer';
  if(!m.surveys)return 'bidragyder \u00b7 alle sp\u00f8rgeskemaer';
  return 'bidragyder \u00b7 '+Object.keys(m.surveys).map(function(id){return '\u201c'+clSvTitle(id)+'\u201d'}).join(', ');
}
function clAccessForm(uid){
  var m=clMembers.find(function(x){return x._id===uid}),box=document.getElementById('cl-ab-'+uid);if(!m||!box)return;
  if(box.innerHTML){box.innerHTML='';return}
  box.innerHTML='<div class="cl-accbox">'
    +'<div class="field"><label for="cl-ar-'+uid+'">Rolle</label><select id="cl-ar-'+uid+'" style="width:auto" onchange="clAccessSync(\''+uid+'\')"><option value="editor">Bidragyder</option><option value="owner"'+(m.role==='owner'?' selected':'')+'>Ejer (kan ogs\u00e5 invitere og fjerne andre)</option></select></div>'
    +'<div id="cl-as-'+uid+'"><div class="fhint" style="margin-bottom:4px">Adgang til</div><label class="cl-chk"><input type="checkbox" id="cl-aa-'+uid+'" onchange="clAccessSync(\''+uid+'\')"'+(m.surveys?'':' checked')+'> Alle sp\u00f8rgeskemaer p\u00e5 kontoen, ogs\u00e5 nye</label>'
    +surveys.map(function(sv){var id=clDocId(sv.id);return '<label class="cl-chk"><input type="checkbox" data-s="'+esc(id)+'"'+(m.surveys&&m.surveys[id]?' checked':'')+'> '+esc(sv.schema.title||'uden titel')+'</label>'}).join('')+'</div>'
    +'<div class="pact" style="margin-top:10px"><button class="btn btnp btnsm" onclick="clSaveAccess(\''+uid+'\')"><i class="fa-solid fa-check"></i> Gem adgang</button><button class="btn btnsm" onclick="clAccessForm(\''+uid+'\')">Annull\u00e9r</button></div></div>';
  clAccessSync(uid);
}
function clAccessSync(uid){
  var own=document.getElementById('cl-ar-'+uid).value==='owner',all=document.getElementById('cl-aa-'+uid).checked;
  document.getElementById('cl-as-'+uid).style.display=own?'none':'';
  document.querySelectorAll('#cl-as-'+uid+' input[data-s]').forEach(function(i){i.disabled=all});
}
async function clSaveAccess(uid){
  var m=clMembers.find(function(x){return x._id===uid});if(!m)return;
  var role=document.getElementById('cl-ar-'+uid).value,all=document.getElementById('cl-aa-'+uid).checked,sv={};
  document.querySelectorAll('#cl-as-'+uid+' input[data-s]:checked').forEach(function(i){sv[i.dataset.s]=true});
  if(role!=='owner'&&!all&&!Object.keys(sv).length){alert('V\u00e6lg mindst \u00e9t sp\u00f8rgeskema, eller fjern personen fra kontoen.');return}
  var d={role:role,email:m.email,uid:uid,added:m.added||Date.now()};
  if(m.invite)d.invite=m.invite;
  if(role!=='owner'&&!all)d.surveys=sv;
  try{await clCommit([clSet('accounts/'+clAcc.id+'/members/'+uid,d,{exists:true})]);toast('Adgangen er gemt')}
  catch(e){toast('Fejl: '+e.message)}
  clRenderMembers();
}
// an e-mail that is already a member: give access to one more survey (or all)
async function clGrant(m,scope){
  if(m.role==='owner'||!m.surveys)return m.email+' har allerede adgang til alle kontoens sp\u00f8rgeskemaer.';
  var d={role:'editor',email:m.email,uid:m._id,added:m.added||Date.now()};
  if(m.invite)d.invite=m.invite;
  if(scope){
    if(m.surveys[clDocId(scope)])return m.email+' har allerede adgang til sp\u00f8rgeskemaet.';
    d.surveys=Object.assign({},m.surveys);d.surveys[clDocId(scope)]=true;
  }
  await clCommit([clSet('accounts/'+clAcc.id+'/members/'+m._id,d,{exists:true})]);
  return m.email+' har nu adgang til '+(scope?'\u201c'+clSvTitle(clDocId(scope))+'\u201d':'alle kontoens sp\u00f8rgeskemaer')+'.';
}
function clLinkBox(email,link,subj,body,hint){
  return '<div class="fhint" style="margin:8px 0 6px">'+hint+'</div>'
    +'<div class="urlbox"><span class="urltxt">'+esc(link)+'</span>'
    +'<button class="btn btnsm" data-l="'+esc(link)+'" onclick="copyText(this.dataset.l,\'Link kopieret\')"><i class="fa-solid fa-copy"></i> Kopi\u00e9r</button>'
    +'<a class="btn btnsm" href="mailto:'+encodeURIComponent(email)+'?subject='+encodeURIComponent(subj)+'&body='+encodeURIComponent(body)+'"><i class="fa-solid fa-envelope"></i> \u00c5bn i mail</a></div>';
}
function clErrBox(m){return '<div class="fhint" style="color:#8b1f1f;margin-top:8px">'+esc(m)+'</div>'}
async function clSendInvite(type){
  var inp=document.getElementById(type==='new'?'cl-newemail':'cl-invemail'),out=document.getElementById(type==='new'?'cl-newout':'cl-invout');
  var sel=document.getElementById('cl-invscope'),scope=type==='member'&&sel?sel.value:'';
  var note=function(t){inp.value='';out.innerHTML='<div class="fhint" style="margin-top:8px">'+esc(t)+'</div>'};
  try{
    var email=inp.value.trim().toLowerCase();
    if(type==='member'){
      var ex=clMembers.find(function(m){return m.email===email});
      if(ex){note(await clGrant(ex,scope));clRenderMembers();return}
      if(clSys){                                // a user who already exists gets access at once
        var u=(await clOverview()).users.find(function(x){return x.email===email});
        if(u){
          var m={role:'editor',email:email,uid:u.uid,added:Date.now()};
          if(scope){m.surveys={};m.surveys[clDocId(scope)]=true}
          await clCommit([clSet('accounts/'+clAcc.id+'/members/'+u.uid,m,{exists:false})]);
          note(email+' har allerede en bruger og har nu f\u00e5et adgang. Kontoen vises, n\u00e6ste gang personen logger ind.');
          clRenderMembers();return;
        }
      }
    }
    var link=await clInvite(email,type,scope);
    inp.value='';
    var what=type==='new'?'sp\u00f8rgeskema-systemet, hvor du f\u00e5r din egen konto til dine sp\u00f8rgeskemaer'
      :'at bidrage til '+(scope?'sp\u00f8rgeskemaet \u201c'+clSvTitle(clDocId(scope))+'\u201d':'kontoen \u201c'+(clAcc.name||'')+'\u201d')+' i sp\u00f8rgeskema-systemet';
    var subj='Invitation til sp\u00f8rgeskema-systemet',body='Hej\n\nDu er inviteret til '+what+'. \u00c5bn linket, og opret din bruger med denne e-mail ('+email+'). Har du allerede en bruger, s\u00e5 log ind, n\u00e5r linket er \u00e5bnet:\n\n'+link+'\n\nLinket virker i 14 dage.';
    out.innerHTML=clLinkBox(email,link,subj,body,'Send linket til <b>'+esc(email)+'</b>. Det virker i 14 dage og kun med den e-mail.');
    if(type==='member')clRenderMembers();
  }catch(e){out.innerHTML=clErrBox(e.message)}
}
// a link where the user chooses a new password (there is no e-mail service: the link is sent by hand)
async function clMakeReset(o,outId){
  var out=document.getElementById(outId);if(!out)return;
  try{
    var j=await clAuth('resetlink',Object.assign({t:clUser.token},o));
    var link=location.origin+location.pathname+'#reset='+j.code;
    var subj='Ny adgangskode til sp\u00f8rgeskema-systemet',body='Hej\n\n\u00c5bn linket, og v\u00e6lg en ny adgangskode til sp\u00f8rgeskema-systemet ('+j.email+'):\n\n'+link+'\n\nLinket virker i 3 dage og kun \u00e9n gang.';
    out.innerHTML=clLinkBox(j.email,link,subj,body,'Send linket til <b>'+esc(j.email)+'</b>. Det virker i 3 dage og kun \u00e9n gang.');
    if(o.email){var i=document.getElementById('cl-sysresetemail');if(i)i.value=''}
  }catch(e){out.innerHTML=clErrBox(e.message)}
}
function clPwForm(){
  var box=document.getElementById('cl-pwbox');if(!box)return;
  box.innerHTML='<div class="field" style="margin-top:12px"><label for="cl-old">Nuv\u00e6rende adgangskode</label><input type="password" id="cl-old" autocomplete="current-password"></div>'
    +'<div class="field"><label for="cl-new">Ny adgangskode (mindst 8 tegn)</label><input type="password" id="cl-new" autocomplete="new-password"></div>'
    +'<div class="field"><label for="cl-new2">Gentag den nye adgangskode</label><input type="password" id="cl-new2" autocomplete="new-password"></div>'
    +'<div class="pact"><button class="btn btnp" id="cl-pwgo" onclick="clChangePw()"><i class="fa-solid fa-check"></i> Gem ny adgangskode</button><button class="btn" onclick="clRenderSettings()">Annull\u00e9r</button></div><div id="cl-pwmsg"></div>';
  document.getElementById('cl-old').focus();
}
async function clChangePw(){
  var o=document.getElementById('cl-old').value,n=document.getElementById('cl-new').value,n2=document.getElementById('cl-new2').value;
  var msg=document.getElementById('cl-pwmsg'),btn=document.getElementById('cl-pwgo');
  if(!o){msg.innerHTML=clErrBox('Skriv din nuv\u00e6rende adgangskode.');return}
  if(n.length<8){msg.innerHTML=clErrBox('Den nye adgangskode skal v\u00e6re p\u00e5 mindst 8 tegn.');return}
  if(n!==n2){msg.innerHTML=clErrBox('De to nye adgangskoder er ikke ens.');return}
  btn.disabled=true;msg.innerHTML='';
  try{
    await clAuth('password',{t:clUser.token,old:await clPw(clUser.email,o),pw:await clPw(clUser.email,n)});
    toast('Adgangskoden er skiftet');clRenderSettings();
  }catch(e){msg.innerHTML=clErrBox(e.message);btn.disabled=false}
}
// requests for a new password that this user may answer: uid -> {email, at}
async function clRequests(){
  var out={};
  try{(await clAuth('requests',{t:clUser.token})).list.forEach(function(x){out[x.uid]=x})}catch(e){}
  return out;
}
async function clRenderSysReq(){
  var box=document.getElementById('cl-sysreq');if(!box)return;
  var rq=await clRequests(),ids=Object.keys(rq);
  box.innerHTML=ids.length?'<div class="fhint" style="margin:10px 0 2px">Har bedt om ny adgangskode:</div>'+ids.map(function(u){
    return '<div class="cl-row"><span>'+esc(rq[u].email)+' \u00b7 <i>'+esc(fmtDateTime(rq[u].at))+'</i></span>'
      +'<button class="btn btnsm" data-u="'+esc(u)+'" onclick="clMakeReset({uid:this.dataset.u},\'cl-sysresetout\')"><i class="fa-solid fa-key"></i> Lav link</button></div>';
  }).join(''):'';
}

// -- Flytning fra det gamle system (data.json i GitHub) -------------------------------------------------
async function clLegacyData(){
  var cfg=null;try{cfg=JSON.parse(localStorage.getItem('qs_v4_ghconfig'))}catch(e){}
  if(cfg&&cfg.token&&cfg.repo){
    try{
      var r=await fetch('https://api.github.com/repos/'+cfg.repo+'/contents/'+(cfg.filename||'data.json'),{cache:'no-store',headers:{'Authorization':'token '+cfg.token,'Accept':'application/vnd.github.raw'}});
      if(r.ok)return JSON.parse(await r.text());
    }catch(e){}
  }
  var url=CLC.legacyUrl||'https://raw.githubusercontent.com/OS-LE12/spoergeskema_admin/main/data.json';
  var r2;
  try{r2=await fetch(url,{cache:'no-store'})}catch(e){throw new Error('Det gamle systems data kunne ikke hentes. Tjek forbindelsen.')}
  if(!r2.ok)throw new Error('Det gamle systems data kunne ikke hentes ('+r2.status+').');
  return await r2.json();
}
function clMovedAway(id){return !!(clAcc&&clAcc.moved&&clAcc.moved[clDocId(id)])}
function clLegacySig(o){return strHash(JSON.stringify([o.schema,o.purpose,o.purposeText||'',o.slug||'',o.active===false,o.card||null]))}
// full: also surveys (and their published pages). Otherwise only answers that are not here yet.
async function clMigrate(full,silent){
  var data=await clLegacyData(),old=remoteSurveys(data)||[],lines=[],now=Date.now();
  if(full){
    while(ghBusy)await sleep(200);
    var starter=surveys.length===1&&!surveys[0].legacy&&!surveys[0].schema.questions.length&&!myResponses(surveys[0].id).length&&!(surveys[0].deploy&&surveys[0].deploy.at)?surveys[0]:null;
    var toPub=[];
    old.forEach(function(o){
      var sig=clLegacySig(o),cur=surveys.find(function(x){return x.id===o.id}),title=(o.schema&&o.schema.title)||o.id;
      var pub=!!(o.deploy&&o.deploy.at);
      if(!cur&&clMovedAway(o.id)){lines.push([title,'flyttet til en anden konto']);return}
      if(cur&&cur.legacy&&cur.legacy.sig===sig){lines.push([title,'ingen \u00e6ndringer i det gamle']);if(pub&&!(cur.deploy&&cur.deploy.at))toPub.push(cur);return}
      if(cur&&cur.legacy&&cur.legacy.mine&&cur.legacy.mine!==contentSig(cur)){lines.push([title,'\u00e6ndret i begge systemer: det nye er beholdt']);return}
      if(cur&&!cur.legacy){lines.push([title,'findes allerede her: ikke overskrevet']);return}
      var sv=cur||{id:o.id};
      sv.purpose=o.purpose||'matching';sv.purposeText=o.purposeText||'';sv.slug=o.slug||'';sv.created=o.created||0;
      sv.schema=JSON.parse(JSON.stringify(o.schema||ds()));
      if(!sv.schema.questions)sv.schema.questions=[];
      if(!sv.schema.outcomes)sv.schema.outcomes=[];
      if(o.active===false)sv.active=false;else delete sv.active;
      sv.card=o.card?JSON.parse(JSON.stringify(o.card)):undefined;
      if(!cur){sv.deploy=null;if(sv.id===DEFAULT_ID)surveys.unshift(sv);else surveys.push(sv)}
      sv.legacy={sig:sig,at:now,mine:contentSig(sv)};
      lines.push([title,cur?'opdateret':'hentet']);
      if(pub)toPub.push(sv);
    });
    if(starter&&surveys.length>1){      // the empty survey a new account starts with
      surveys=surveys.filter(function(x){return x!==starter});
      if(clSaved[starter.id]){try{await clCommit([clDel(clBase()+'/surveys/'+clDocId(starter.id))])}catch(e){}}
      delete clSaved[starter.id];
    }
    useSurvey(activeId);
    if(!(await ghSave()))throw new Error('Sp\u00f8rgeskemaerne kunne ikke gemmes: '+ghLastErr);
    for(var i=0;i<toPub.length;i++){
      var sv2=toPub[i];
      var res=await clPublish(sv2,sv2.active!==false,true);
      sv2.deploy={at:Date.now(),path:res.key,sig:sv2.active===false?'':contentSig(sv2)};
    }
    if(toPub.length&&!(await ghSave()))throw new Error('Udgivelserne kunne ikke gemmes: '+ghLastErr);
  }
  var ids={};surveys.forEach(function(s){ids[s.id]=1});
  var src=(data.responses||[]).map(function(r){var c=JSON.parse(JSON.stringify(r||{}));if(!c.survey)c.survey=DEFAULT_ID;return c});
  var skipped=src.filter(function(r){return !ids[r.survey]&&!clMovedAway(r.survey)}).length;
  var add=await clAddResponses(src.filter(function(r){return ids[r.survey]}));
  if(clAcc.role==='owner'){
    var lg=Object.assign({},clAcc.legacy||{},{at:Date.now()});
    if(full)lg.sync=true;
    try{await clCommit([clSet('accounts/'+clAcc.id,{legacy:lg},{exists:true},['legacy'])]);clAcc.legacy=lg}catch(e){}
  }
  refreshAll();
  if(full){
    var h='<table class="cl-tab"><tr><th>Sp\u00f8rgeskema</th><th>Skema</th><th>Svar i det gamle</th><th>Svar her</th></tr>';
    old.forEach(function(o){
      var n0=src.filter(function(r){return r.survey===o.id}).length,n1=myResponses(o.id).length,l=lines.find(function(x){return x[0]===((o.schema&&o.schema.title)||o.id)});
      var away=!surveys.some(function(x){return x.id===o.id})&&clMovedAway(o.id);
      h+='<tr><td>'+esc((o.schema&&o.schema.title)||o.id)+'</td><td>'+esc(l?l[1]:'')+'</td><td>'+n0+'</td><td>'+(away?'\u2013':n1+(n1>=n0?' <i class="fa-solid fa-circle-check" style="color:#3a7d44"></i>':' <i class="fa-solid fa-triangle-exclamation" style="color:#8b1f1f"></i>'))+'</td></tr>';
    });
    h+='</table><div class="fhint" style="margin-top:6px">'+add.length+' nye svar hentet.'+(skipped?' '+skipped+' svar h\u00f8rer til sp\u00f8rgeskemaer, der ikke findes l\u00e6ngere, og er ikke hentet.':'')+'</div>';
    clLegacyRep=h;
  }
  if(!silent||add.length)toast(add.length+' nye svar hentet fra det gamle system');
  return add.length;
}
async function clMigrateBtn(btn){
  if(!confirm('Hent sp\u00f8rgeskemaer og svar fra det gamle system til kontoen \u201c'+(clAcc.name||'')+'\u201d?\n\nDet gamle system \u00e6ndres ikke. Du kan g\u00f8re det igen senere, s\u00e5 kommer kun det nye med.'))return;
  var l=btn.innerHTML;btn.disabled=true;btn.innerHTML='<i class="fa-solid fa-spinner fa-spin"></i> Henter...';
  try{await clMigrate(true,false)}catch(e){clLegacyRep='<div class="fhint" style="color:#8b1f1f">'+esc(e.message)+'</div>'}
  finally{btn.disabled=false;btn.innerHTML=l;clRenderSettings()}
}
async function clLegacySync(on){
  var lg=Object.assign({},clAcc.legacy||{},{sync:!!on});
  try{await clCommit([clSet('accounts/'+clAcc.id,{legacy:lg},{exists:true},['legacy'])]);clAcc.legacy=lg;toast(on?'Nye svar hentes automatisk':'Flytningen er afsluttet')}
  catch(e){toast('Fejl: '+e.message)}
  clRenderSettings();
}

// -- Indstillinger ---------------------------------------------------------------------------------
renderSettings=function(){clRenderSettings();tplRender()};
function clRenderSettings(){
  var el=document.getElementById('cl-settings');if(!el||!clAcc)return;
  var own=clOwn(),lg=clAcc.legacy||{};
  var roleTxt=clAcc.role==='owner'?'ejer':clAcc.role==='sys'?'systemadministrator':clAcc.only?'bidragyder til enkelte sp\u00f8rgeskemaer':'bidragyder';
  var h='<div class="card"><div class="ch"><div class="ct"><i class="fa-solid fa-user"></i> Konto</div></div>'
    +(clAccs.length>1?'<div class="field"><label for="cl-acc-sel">Aktiv konto</label><select id="cl-acc-sel" style="width:auto;max-width:100%" onchange="clSwitch(this.value)">'
      +clAccs.map(function(a){return '<option value="'+esc(a.id)+'"'+(a.id===clAcc.id?' selected':'')+'>'+esc(clAccName(a))+'</option>'}).join('')+'</select></div>':'')
    +'<div class="field"><label for="cl-accname">Kontoens navn</label><input type="text" id="cl-accname" maxlength="60" value="'+esc(clAcc.name||'')+'"'+(own?' onchange="clRenameAccount(this.value)"':' readonly')+'></div>'
    +'<div class="fhint">Logget ind som <b>'+esc(clUser.email)+'</b> ('+roleTxt+').</div>'
    +'<div id="cl-pwbox"><div class="pact" style="margin-top:12px"><button class="btn btnsm" onclick="clPwForm()"><i class="fa-solid fa-key"></i> Skift adgangskode</button></div></div></div>'
    +'<div class="card"><div class="ch"><div class="ct"><i class="fa-solid fa-users"></i> Medlemmer</div></div><div id="cl-members"><div class="fhint">Henter...</div></div><div id="cl-resetout"></div>'
    +(own?'<div class="field" style="margin-top:12px"><label for="cl-invemail">Invit\u00e9r en bidragyder (e-mail)</label><div style="display:flex;gap:8px;flex-wrap:wrap"><input type="email" id="cl-invemail" style="flex:1;min-width:200px">'
      +'<select id="cl-invscope" style="width:auto;max-width:100%" aria-label="Adgang til">'
      +surveys.map(function(sv){return '<option value="'+esc(sv.id)+'"'+(sv.id===activeId?' selected':'')+'>Kun \u201c'+esc(sv.schema.title||'uden titel')+'\u201d</option>'}).join('')
      +'<option value="">Alle sp\u00f8rgeskemaer p\u00e5 kontoen</option></select>'
      +'<button class="btn btnp" onclick="clSendInvite(\'member\')"><i class="fa-solid fa-user-plus"></i> Invit\u00e9r</button></div><div id="cl-invout"></div></div>':'')
    +'</div>';
  if(clSys&&clAcc.role==='owner'&&(!lg.at||lg.sync)){      // only the system administrator moves the old data
    h+='<div class="card"><div class="ch"><div class="ct"><i class="fa-solid fa-truck-arrow-right"></i> Flyt fra det gamle system</div></div>'
      +'<div class="fhint" style="margin-bottom:10px">'+(lg.at?'Sidst hentet '+fmtDateTime(lg.at)+'. Nye svar i det gamle system hentes automatisk, n\u00e5r nogen logger ind.':'Henter sp\u00f8rgeskemaer, svar og udgivelser fra det gamle system. Det gamle system \u00e6ndres ikke.')+'</div>'
      +'<div class="pact"><button class="btn btnp" onclick="clMigrateBtn(this)"><i class="fa-solid fa-cloud-arrow-down"></i> '+(lg.at?'Hent igen':'Hent fra det gamle system')+'</button>'
      +(lg.sync?'<button class="btn" onclick="if(confirm(\'Afslut flytningen? Nye svar i det gamle system hentes s\u00e5 ikke l\u00e6ngere.\'))clLegacySync(false)"><i class="fa-solid fa-flag-checkered"></i> Afslut flytning</button>':'')+'</div>'
      +(clLegacyRep?'<div style="margin-top:12px;overflow-x:auto">'+clLegacyRep+'</div>':'')+'</div>';
  }
  if(clSys){
    h+='<div class="card"><div class="ch"><div class="ct"><i class="fa-solid fa-shield-halved"></i> Systemadministration</div></div>'
      +'<div class="field"><label for="cl-newemail">Invit\u00e9r en ny bruger, der f\u00e5r sin egen konto (e-mail)</label><div style="display:flex;gap:8px;flex-wrap:wrap"><input type="email" id="cl-newemail" style="flex:1;min-width:200px"><button class="btn btnp" onclick="clSendInvite(\'new\')"><i class="fa-solid fa-user-plus"></i> Invit\u00e9r</button></div><div id="cl-newout"></div></div>'
      +'<div class="field" style="margin-top:12px"><label for="cl-sysresetemail">Link til ny adgangskode for en bruger (e-mail)</label><div style="display:flex;gap:8px;flex-wrap:wrap"><input type="email" id="cl-sysresetemail" style="flex:1;min-width:200px"><button class="btn" onclick="clMakeReset({email:document.getElementById(\'cl-sysresetemail\').value},\'cl-sysresetout\')"><i class="fa-solid fa-key"></i> Lav link</button></div><div id="cl-sysreq"></div><div id="cl-sysresetout"></div></div>'
      +'<div class="pact" style="margin-top:12px"><button class="btn btnsm" onclick="clDownloadPlayer()"><i class="fa-solid fa-download"></i> Hent afspiller-fil (index.html)</button></div></div>'
      +'<div class="card"><div class="ch"><div class="ct"><i class="fa-solid fa-sitemap"></i> Alle konti og brugere</div></div><div id="cl-ov"><div class="fhint">Henter...</div></div></div>';
  }
  el.innerHTML=h;
  clRenderMembers();
  if(clSys){clRenderSysReq();clRenderOverview()}
}
async function clRenderMembers(){
  var box=document.getElementById('cl-members');if(!box)return;
  try{clMembers=(await clList('accounts/'+clAcc.id+'/members')).sort(function(a,b){return (a.added||0)-(b.added||0)})}
  catch(e){box.innerHTML='<div class="fhint" style="color:#8b1f1f">'+esc(e.message)+'</div>';return}
  var own=clOwn(),emails={},inv0=clAcc.invites||{},used=[];
  if(own){                                   // invitations that have been used or withdrawn are no longer listed
    await Promise.all(Object.keys(inv0).map(function(c){return clGet('invites/'+c).then(function(d){if(!d)used.push(c)},function(){})}));
    if(used.length){
      try{await clCommit([clSet('accounts/'+clAcc.id,{},{exists:true},used.map(function(c){return 'invites.'+c}))]);used.forEach(function(c){delete inv0[c]})}catch(e){}
    }
  }
  var rq=clSys?await clRequests():{};
  var h=clMembers.map(function(m){
    emails[m.email]=1;
    var me=m._id===clUser.uid,ed=own&&!me&&m._id!==clAcc.owner,pw=clSys&&!me;
    return '<div class="cl-row"><span><b>'+esc(m.email)+'</b> \u00b7 '+esc(clScopeTxt(m))+(me?' (dig)':'')+(rq[m._id]?' \u00b7 <i>har bedt om ny adgangskode</i>':'')+'</span>'
      +(pw||ed?'<span style="display:flex;gap:6px;flex-wrap:wrap">'
        +(pw?'<button class="btn btnsm" data-u="'+esc(m._id)+'" onclick="clMakeReset({uid:this.dataset.u},\'cl-resetout\')"><i class="fa-solid fa-key"></i> Ny adgangskode</button>':'')
        +(ed?'<button class="btn btnsm" data-u="'+esc(m._id)+'" onclick="clAccessForm(this.dataset.u)"><i class="fa-solid fa-sliders"></i> Adgang</button>'
          +'<button class="btn btnsm" data-u="'+esc(m._id)+'" data-e="'+esc(m.email)+'" onclick="clRemoveMember(this.dataset.u,this.dataset.e)"><i class="fa-solid fa-user-minus"></i> Fjern</button>':'')+'</span>':'')
      +'<div id="cl-ab-'+esc(m._id)+'" style="flex-basis:100%"></div></div>';
  }).join('');
  var inv=clAcc.invites||{};
  Object.keys(inv).forEach(function(c){
    var i=inv[c];if(!i||emails[i.email])return;
    var gone=(i.expires||0)<Date.now();
    h+='<div class="cl-row"><span>'+esc(i.email)+' \u00b7 <i>'+(gone?'invitation udl\u00f8bet':'inviteret til '+esc(i.surveys?Object.keys(i.surveys).map(function(id){return '\u201c'+clSvTitle(id)+'\u201d'}).join(', '):'alle sp\u00f8rgeskemaer')+', ikke oprettet endnu')+'</i></span>'
      +(own?'<span style="display:flex;gap:6px">'+(gone?'':'<button class="btn btnsm" data-l="'+esc(clInviteLink(c))+'" onclick="copyText(this.dataset.l,\'Link kopieret\')"><i class="fa-solid fa-copy"></i> Link</button>')
        +'<button class="btn btnsm" data-c="'+esc(c)+'" onclick="clRevoke(this.dataset.c)"><i class="fa-solid fa-xmark"></i> '+(gone?'Fjern':'Tr\u00e6k tilbage')+'</button></span>':'')+'</div>';
  });
  box.innerHTML=h||'<div class="fhint">Ingen medlemmer.</div>';
}
// the system administrator: all accounts with their surveys and members, and all users
async function clOverview(){
  var r=await clCall('/admin/overview',{});
  if(!r.ok)throw clErr(r);
  clOv=r.j;
  return clOv;
}
function clDay(t){return t?new Date(t).toLocaleDateString('da-DK'):''}
async function clRenderOverview(){
  var box=document.getElementById('cl-ov');if(!box)return;
  try{await clOverview()}catch(e){box.innerHTML=clErrBox(e.message);return}
  var um={},accs=clOv.accounts.slice().sort(function(a,b){return (a.created||0)-(b.created||0)});
  clOv.users.forEach(function(u){um[u.uid]=u});
  var many=accs.length>1;
  var h='<div class="fhint" style="margin-bottom:4px">'+accs.length+' konti og '+clOv.users.length+' brugere. Med <b>Redig\u00e9r</b> g\u00e5r du direkte til et sp\u00f8rgeskema, fx for at rette en fejl som support. \u00c5bn en konto for at se alle dens sp\u00f8rgeskemaer og svar og styre adgangen under Medlemmer.'
    +(many?' Med <b>Flyt</b> flytter du et sp\u00f8rgeskema og dets svar til en anden konto.':'')+'</div>'
    +(clOvNote?'<div class="cl-accbox" style="font-size:14px"><i class="fa-solid fa-circle-check" style="color:#3a7d44"></i> '+clOvNote+'</div>':'');
  accs.forEach(function(a){
    var t={},cur=a.id===clAcc.id;
    a.surveys.forEach(function(s){t[s.id]=s.title||'uden titel'});
    h+='<div class="cl-acc"><div class="cl-head"><span><b>'+esc(a.name||a.id)+'</b>'+(um[a.owner]?' \u00b7 ejer '+esc(um[a.owner].email):' \u00b7 <i>ejeren er slettet</i>')+(cur?' \u00b7 <i>\u00e5ben nu</i>':'')+'</span>'
      +'<button class="btn btnsm" data-a="'+esc(a.id)+'" onclick="clOpenAny(this.dataset.a)"'+(cur?' disabled':'')+'><i class="fa-solid fa-folder-open"></i> \u00c5bn</button></div>'
      +'<div class="cl-sub">'+(a.surveys.length?a.surveys.map(function(s){
        return '<div class="cl-sv"><span><i class="fa-regular fa-file-lines"></i> '+esc(s.title||'uden titel')+' \u00b7 '+s.responses+' svar'+(s.pub?' \u00b7 udgivet':'')+(s.active?'':' \u00b7 deaktiveret')+'</span>'
          +'<span style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn btnsm" data-a="'+esc(a.id)+'" data-s="'+esc(s.id)+'" onclick="clEditAny(this)"><i class="fa-solid fa-pen"></i> Redig\u00e9r</button>'
          +(many?'<button class="btn btnsm" data-a="'+esc(a.id)+'" data-s="'+esc(s.id)+'" onclick="clMoveForm(this)"><i class="fa-solid fa-right-left"></i> Flyt</button>':'')+'</span></div>';
      }).join(''):'Ingen sp\u00f8rgeskemaer')+'</div><div class="cl-mv"></div>'
      +'<div class="cl-sub">'+a.members.map(function(m){return '<i class="fa-regular fa-user"></i> '+esc(m.email)+' \u00b7 '+(m.role==='owner'?'ejer':'bidragyder'+(m.surveys?' ('+Object.keys(m.surveys).map(function(x){return '\u201c'+esc(t[x]||'slettet sp\u00f8rgeskema')+'\u201d'}).join(', ')+')':''))}).join('<br>')+'</div></div>';
  });
  h+='<div class="fhint" style="margin:16px 0 2px"><b>Brugere</b></div><div id="cl-ovout"></div>';
  clOv.users.forEach(function(u){
    var where=accs.filter(function(a){return a.members.some(function(m){return m.uid===u.uid})}).map(function(a){return a.name||a.id});
    var act=u.uid!==clUser.uid&&!u.sys;
    h+='<div class="cl-row"><span><b>'+esc(u.email)+'</b>'+(u.sys?' \u00b7 systemadministrator':'')+' \u00b7 oprettet '+esc(clDay(u.created))+(u.req?' \u00b7 <i>har bedt om ny adgangskode</i>':'')
      +'<br><small style="color:var(--t2)">'+(where.length?'Konti: '+esc(where.join(', ')):'Ingen konti')+'</small></span>'
      +(act?'<span style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn btnsm" data-u="'+esc(u.uid)+'" onclick="clMakeReset({uid:this.dataset.u},\'cl-ovout\')"><i class="fa-solid fa-key"></i> Ny adgangskode</button>'
        +'<button class="btn btnsm" data-u="'+esc(u.uid)+'" data-e="'+esc(u.email)+'" onclick="clDelUser(this.dataset.u,this.dataset.e)"><i class="fa-solid fa-user-slash"></i> Slet bruger</button></span>':'')+'</div>';
  });
  box.innerHTML=h;
}
// the system administrator moves a survey with its answers to another account (e.g. to the user who made it)
function clOvAcc(id){return clOv&&clOv.accounts.find(function(x){return x.id===id})}
function clMoveForm(btn){
  var from=btn.dataset.a,sid=btn.dataset.s,box=btn.closest('.cl-acc').querySelector('.cl-mv');
  var a=clOvAcc(from),s=a&&a.surveys.find(function(x){return x.id===sid});
  if(!s||!box)return;
  if(box.dataset.s===sid&&box.innerHTML){box.innerHTML='';box.dataset.s='';return}
  var um={};clOv.users.forEach(function(u){um[u.uid]=u.email});
  var opts=clOv.accounts.filter(function(x){return x.id!==from}).map(function(x){var n=x.name||x.id,e=um[x.owner]||'';return{id:x.id,t:n+(e&&e!==n?' \u00b7 '+e:'')}})
    .sort(function(x,y){return x.t.localeCompare(y.t,'da')});
  box.dataset.s=sid;
  box.innerHTML='<div class="cl-accbox"><div style="font-size:14px;margin-bottom:8px">Flyt <b>'+esc(s.title||'uden titel')+'</b> og dets '+s.responses+' svar til kontoen:</div>'
    +'<select aria-label="Kontoen, sp\u00f8rgeskemaet flyttes til" style="width:100%"><option value="">V\u00e6lg konto</option>'
    +opts.map(function(o){return '<option value="'+esc(o.id)+'">'+esc(o.t)+'</option>'}).join('')+'</select>'
    +'<div class="fhint" style="margin:8px 0 10px">Svar, billeder og en egen bordkort-skabelon f\u00f8lger med.'+(s.pub?' Adressen og QR-koden virker som f\u00f8r.':'')
    +' Bidragydere til sp\u00f8rgeskemaet f\u00e5r samme adgang p\u00e5 den nye konto.</div>'
    +'<div class="pact"><button class="btn btnp" data-a="'+esc(from)+'" data-s="'+esc(sid)+'" onclick="clMove(this)"><i class="fa-solid fa-right-left"></i> Flyt</button>'
    +'<button class="btn" onclick="var b=this.closest(\'.cl-mv\');b.innerHTML=\'\';b.dataset.s=\'\'">Annull\u00e9r</button></div><div class="cl-mvout"></div></div>';
}
async function clMove(btn){
  var box=btn.closest('.cl-mv'),from=btn.dataset.a,sid=btn.dataset.s,to=box.querySelector('select').value,out=box.querySelector('.cl-mvout');
  var A=clOvAcc(from),B=clOvAcc(to),s=A&&A.surveys.find(function(x){return x.id===sid});
  if(!B){out.innerHTML=clErrBox('V\u00e6lg den konto, sp\u00f8rgeskemaet skal flyttes til.');return}
  if(!s)return;
  var t=s.title||'uden titel',an=A.name||A.id,bn=B.name||B.id;
  if(!confirm('Flyt \u201c'+t+'\u201d og dets '+s.responses+' svar fra kontoen \u201c'+an+'\u201d til kontoen \u201c'+bn+'\u201d?\n\n'
    +(s.pub?'Adressen og QR-koden virker som f\u00f8r. ':'')+'Sp\u00f8rgeskemaet forsvinder fra \u201c'+an+'\u201d. Du kan flytte det tilbage igen.'))return;
  var l=btn.innerHTML;btn.disabled=true;btn.innerHTML='<i class="fa-solid fa-spinner fa-spin"></i> Flytter...';out.innerHTML='';
  try{
    if(clAcc&&(clAcc.id===from||clAcc.id===to)){        // unsaved changes in an open account are saved first
      while(ghBusy)await sleep(200);
      if(snap()!==savedSnap&&!(await ghSave()))throw new Error('Dine \u00e6ndringer kunne ikke gemmes f\u00f8rst: '+ghLastErr);
      var lsv=clAcc.id===from&&surveys.find(function(x){return clDocId(x.id)===sid});
      if(lsv)t=lsv.schema.title||t;
    }
    var r=await clCall('/admin/move',{from:from,to:to,sid:sid});
    if(!r.ok)throw clErr(r);
    var j=r.j||{};
    clOvNote='\u201c'+esc(t)+'\u201d er flyttet til '+esc(bn)+' med '+(j.responses||0)+' svar.'
      +(j.pages?' Adressen og QR-koden virker som f\u00f8r.':'')
      +(j.members?' '+j.members+' bidragyder'+(j.members===1?'':'e')+' har f\u00e5et adgang p\u00e5 den nye konto.':'')
      +(j.invites?' '+j.invites+' invitation'+(j.invites===1?'':'er')+' til sp\u00f8rgeskemaet er trukket tilbage.':'');
    toast('Sp\u00f8rgeskemaet er flyttet');
  }catch(e){out.innerHTML=clErrBox(e.message);btn.disabled=false;btn.innerHTML=l;return}
  try{await clMoved(from,to)}catch(e){}
  clRenderOverview();
}
// after a move: the accounts' invitations and moved surveys, and the open account's surveys and answers
async function clMoved(from,to){
  for(var i=0;i<2;i++){
    var id=[from,to][i],d=await clGet('accounts/'+id);if(!d)continue;
    clAccs.concat(clAcc?[clAcc]:[]).forEach(function(x){if(x.id===id){x.invites=d.invites;x.moved=d.moved}});
  }
  if(clAcc&&(clAcc.id===from||clAcc.id===to)){await ghPull(true);clRenderMembers()}
}
async function clDelUser(uid,email){
  if(!confirm('Slet brugeren '+email+'?\n\nPersonen kan ikke l\u00e6ngere logge ind og mister adgangen til alle konti. Sp\u00f8rgeskemaer og svar i personens egen konto bevares og kan stadig \u00e5bnes her.'))return;
  var r=await clCall('/admin/deluser',{uid:uid});
  if(!r.ok){toast('Fejl: '+clErr(r).message);return}
  toast(email+' er slettet');
  clRenderOverview();clRenderMembers();
}
function clSidebar(){
  var lg=document.querySelector('.slogo');if(!lg||!clAcc)return;
  var p=document.getElementById('cl-acc');
  if(!p){p=document.createElement('p');p.id='cl-acc';lg.appendChild(p)}
  if(clAccs.length>1)p.innerHTML='<select aria-label="Konto" onchange="clSwitch(this.value)">'
    +clAccs.map(function(a){return '<option value="'+esc(a.id)+'"'+(a.id===clAcc.id?' selected':'')+'>'+esc(clAccName(a))+'</option>'}).join('')+'</select>';
  else p.textContent=clAcc.name||'';
  clSupBar();
}

// -- Login-skaermen --------------------------------------------------------------------------------
function clErrMsg(t,ok){
  var e=document.getElementById('lerr');if(!e)return;
  e.textContent=t||'';e.style.display=t?'block':'none';
  e.style.color=ok?'#2f5d36':'';e.style.background=ok?'rgba(58,125,68,.08)':'';
}
function clField(id,label,type,ac,val,ro){
  return '<div class="lf"><label for="'+id+'">'+label+'</label><input type="'+type+'" id="'+id+'" autocomplete="'+ac+'"'+(val?' value="'+esc(val)+'"':'')+(ro?' readonly':'')+'></div>';
}
function clLinkBtn(txt,js){return '<button type="button" class="cl-lnk" onclick="'+js+'">'+txt+'</button>'}
function clView(mode,o){
  o=o||{};
  var box=document.getElementById('cl-login');if(!box)return;
  document.getElementById('login-overlay').classList.remove('hidden');
  var h='',go=null;
  if(mode==='setup'){
    h='<p class="cl-p">Den nye lagring er ikke sat op endnu: <b>config.js</b> mangler adressen p\u00e5 serveren hos Cloudflare.</p><p class="cl-p">Brug den nuv\u00e6rende admin, indtil ops\u00e6tningen er f\u00e6rdig.</p>';
  }else if(mode==='busy'){
    h='<p class="cl-p"><i class="fa-solid fa-spinner fa-spin"></i> '+(o.text||'Logger ind...')+'</p><div class="lerr" id="lerr"></div>';
  }else if(mode==='login'){
    h=clField('cl-email','E-mail','email','username',o.email)+clField('cl-pw','Adgangskode','password','current-password')
      +'<div class="lerr" id="lerr"></div><button class="lbtn" id="cl-go">Log ind <i class="fa-solid fa-arrow-right"></i></button>'
      +'<div class="lsep"></div><div class="cl-links">'+clLinkBtn('Glemt adgangskode?','clView(\'forgot\',{email:document.getElementById(\'cl-email\').value})')
      +clLinkBtn('Ny bruger? Opret dig','clView(\'register\',{email:document.getElementById(\'cl-email\').value})')+'</div>';
    go=clDoLogin;
  }else if(mode==='forgot'){
    h='<p class="cl-p">Skriv din e-mail. Systemadministratoren f\u00e5r besked og kan sende dig et link, hvor du v\u00e6lger en ny adgangskode.</p>'+clField('cl-email','E-mail','email','username',o.email)
      +'<div class="lerr" id="lerr"></div><button class="lbtn" id="cl-go">Bed om ny adgangskode <i class="fa-solid fa-paper-plane"></i></button>'
      +'<div class="lsep"></div><div class="cl-links">'+clLinkBtn('Tilbage til log ind','clView(\'login\')')+'</div>';
    go=clDoForgot;
  }else if(mode==='register'){
    h=(o.invite?'<p class="cl-p">Du er inviteret'+(o.svTitle?' til at bidrage til sp\u00f8rgeskemaet <b>'+esc(o.svTitle)+'</b>':o.accName?' til kontoen <b>'+esc(o.accName)+'</b>':'')+'. V\u00e6lg en adgangskode for at oprette din bruger. Har du allerede en bruger, s\u00e5 log ind i stedet.</p>'
        :'<p class="cl-p">Nye brugere skal inviteres. \u00c5bn linket i din invitation for at oprette dig.</p>')
      +clField('cl-email','E-mail','email','username',o.email,!!o.invite)+clField('cl-pw','Adgangskode (mindst 8 tegn)','password','new-password')
      +clField('cl-pw2','Gentag adgangskoden','password','new-password')
      +'<div class="lerr" id="lerr"></div><button class="lbtn" id="cl-go">Opret bruger <i class="fa-solid fa-arrow-right"></i></button>'
      +'<div class="lsep"></div><div class="cl-links">'+clLinkBtn('Har du allerede en bruger? Log ind','clView(\'login\',{email:document.getElementById(\'cl-email\').value})')+'</div>';
    go=clDoRegister;
  }else if(mode==='noacc'){
    h='<p class="cl-p">Du er logget ind som <b>'+esc(clUser&&clUser.email)+'</b>, men har ikke adgang til en konto endnu. Bed en kontoejer om en invitation, og \u00e5bn linket i den.</p>'
      +'<div class="lerr" id="lerr"></div><div class="lsep"></div><div class="cl-links">'+clLinkBtn('Log ud','clLogout()')+'</div>';
  }else if(mode==='reset'){
    h='<p class="cl-p">V\u00e6lg en ny adgangskode.</p>'+clField('cl-email','E-mail','email','username',o.email,true)
      +clField('cl-pw','Ny adgangskode (mindst 8 tegn)','password','new-password')+clField('cl-pw2','Gentag adgangskoden','password','new-password')
      +'<div class="lerr" id="lerr"></div><button class="lbtn" id="cl-go">Gem og log ind <i class="fa-solid fa-arrow-right"></i></button>'
      +'<div class="lsep"></div><div class="cl-links">'+clLinkBtn('Tilbage til log ind','clResetCode=\'\';clView(\'login\')')+'</div>';
    go=clDoReset;
  }else if(mode==='retry'){
    h='<p class="cl-p">Data kunne ikke hentes.</p><div class="lerr" id="lerr"></div><button class="lbtn" onclick="openAdmin()">Pr\u00f8v igen</button><div class="lsep"></div><div class="cl-links">'+clLinkBtn('Log ud','clLogout()')+'</div>';
  }
  box.innerHTML=h;
  if(go){
    var b=document.getElementById('cl-go');
    b.addEventListener('click',go);
    box.querySelectorAll('input').forEach(function(i){i.addEventListener('keydown',function(e){if(e.key==='Enter')go()})});
    var f=box.querySelector('input:not([readonly])');if(f&&!f.value)f.focus();
  }
}
function clVal2(id){var e=document.getElementById(id);return e?e.value.trim():''}
async function clBusy(fn){
  var b=document.getElementById('cl-go'),l=b?b.innerHTML:'';
  if(b){if(b.disabled)return;b.disabled=true;b.innerHTML='<i class="fa-solid fa-spinner fa-spin"></i>'}
  clErrMsg('');
  try{await fn()}catch(e){clErrMsg(e.message)}
  finally{if(b&&document.body.contains(b)){b.disabled=false;b.innerHTML=l}}
}
function clDoLogin(){
  return clBusy(async function(){
    var em=clVal2('cl-email').toLowerCase(),pw=document.getElementById('cl-pw').value;
    if(!em||!pw)throw new Error('Skriv din e-mail og adgangskode.');
    clSession(await clAuth('login',{email:em,pw:await clPw(em,pw)}));
    await clEnter();
  });
}
function clDoForgot(){
  return clBusy(async function(){
    var em=clVal2('cl-email').toLowerCase();
    if(!em)throw new Error('Skriv din e-mail.');
    await clAuth('forgot',{email:em});
    clErrMsg('Tak. Har e-mailen en bruger, kan systemadministratoren nu se, at du har bedt om en ny adgangskode. Haster det, s\u00e5 kontakt systemadministratoren direkte.',true);
  });
}
function clNewPw(){
  var pw=document.getElementById('cl-pw').value,pw2=document.getElementById('cl-pw2').value;
  if(pw.length<8)throw new Error('Adgangskoden skal v\u00e6re p\u00e5 mindst 8 tegn.');
  if(pw!==pw2)throw new Error('De to adgangskoder er ikke ens.');
  return pw;
}
function clDoRegister(){
  return clBusy(async function(){
    var em=clVal2('cl-email').toLowerCase();
    if(!em)throw new Error('Skriv din e-mail.');
    var pw=clNewPw(),b={email:em,pw:await clPw(em,pw)},code=clPendingInvite();
    if(code)b.invite=code;
    clSession(await clAuth('signup',b));
    await clEnter();
  });
}
function clDoReset(){
  return clBusy(async function(){
    var pw=clNewPw();
    clSession(await clAuth('reset',{code:clResetCode,pw:await clPw(clResetEmail,pw)}));
    clResetCode='';
    await clEnter();
  });
}
function clLogout(){
  var t=clUser&&clUser.token,go=function(){location.reload()};
  clForget();
  if(t)clCall('/auth/logout',{t:t},true).then(go,go);else go();
}
doLogout=function(){
  if(snap()!==savedSnap&&!confirm('Du har \u00e6ndringer, der ikke er gemt. Log ud alligevel?'))return;
  if(snap()===savedSnap&&!confirm('Log ud?'))return;
  clLogout();
};
async function clEnter(){
  clView('busy');
  try{
    clSys=!!clUser.sys;
    var code=clPendingInvite(),note='';
    if(code){try{await clAccept(code)}catch(e){note=e.message}clPendingInvite(null)}
    clAccs=await clMyAccounts();
    if(!clAccs.some(function(a){return a.role==='owner'})){
      await clCreateAccount();
      clAccs=await clMyAccounts();
    }
    if(!clAccs.length){clView('noacc');clErrMsg(note);return}
    var want='';try{want=localStorage.getItem(CL_LACC)||''}catch(e){}
    clAcc=clAccs.find(function(a){return a.id===want})||clAccs[0];
    await openAdmin();
    if(note)toast(note);
  }catch(e){clView('login',{email:clUser&&clUser.email});clErrMsg(e.message)}
}
openAdmin=async function(){
  clView('busy',{text:'Henter dine sp\u00f8rgeskemaer...'});
  clSaved={};surveys=[];responses=[];
  clEmpty=false;
  var ok=await ghPull(true);
  if(!ok&&clEmpty){                                // the only shared survey is gone: open the user's own account
    var mine=clAccs.find(function(a){return a.role==='owner'&&a.id!==clAcc.id});
    if(mine){clAcc=mine;try{localStorage.setItem(CL_LACC,mine.id)}catch(e){}await openAdmin();toast('Sp\u00f8rgeskemaet, du var inviteret til, findes ikke l\u00e6ngere.');return}
  }
  if(!ok){clView('retry');clErrMsg(document.getElementById('gh-info').textContent);return}
  document.getElementById('login-overlay').classList.add('hidden');
  document.getElementById('gh-bar').style.display='flex';
  clSidebar();
  tplLoadedP=null;
  updateBadge();startAutoSave();nav('dashboard');
  var lg=clAcc.legacy||{};
  if(lg.sync&&!clAcc.only)clMigrate(false,true).catch(function(e){console.warn('Hentning fra det gamle system:',e)});
};

(async function clBoot(){
  var st=document.createElement('style');
  st.textContent='.cl-p{font-size:14px;color:var(--t2);line-height:1.55;margin-bottom:14px}'
    +'.cl-links{display:flex;flex-direction:column;gap:6px;align-items:flex-start}'
    +'.cl-lnk{background:none;border:none;padding:0;font:inherit;font-size:13px;color:var(--t2);text-decoration:underline;cursor:pointer}'
    +'.cl-sec{background:transparent;color:var(--t);border:.5px solid var(--bd2)}.cl-sec:hover{background:var(--bg2)}'
    +'.cl-row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 0;border-bottom:.5px solid var(--bd);font-size:14px;flex-wrap:wrap}'
    +'.cl-tab{border-collapse:collapse;font-size:13px;width:100%}.cl-tab th,.cl-tab td{text-align:left;padding:6px 8px;border-bottom:.5px solid var(--bd)}'
    +'.cl-chk{display:flex;gap:8px;align-items:center;font-size:14px;margin:4px 0;cursor:pointer}.cl-chk input{width:auto;margin:0}'
    +'.cl-accbox{margin:8px 0 4px;padding:12px 14px;border:.5px solid var(--bd2);border-radius:8px;background:var(--bg2)}'
    +'.cl-acc{padding:10px 0;border-bottom:.5px solid var(--bd)}.cl-head{display:flex;justify-content:space-between;align-items:center;gap:10px;font-size:14px;flex-wrap:wrap}'
    +'.cl-sub{font-size:13px;color:var(--t2);line-height:1.7;margin-top:4px}.cl-sub i{width:14px;opacity:.7}'
    +'.cl-sv{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:2px 0}.cl-sv .btn i{width:auto;opacity:1}'
    +'#cl-sup{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 1.25rem;background:#fbefcf;border-bottom:.5px solid #e2c777;font-size:13px;color:#6b4800;line-height:1.5}#cl-sup span{flex:1;min-width:220px}'
    +'#cl-acc select{background:transparent;color:inherit;border:.5px solid var(--bdd);border-radius:4px;font:inherit;font-size:11px;padding:2px 4px;margin-top:4px;max-width:100%;width:100%}#cl-acc option{color:#1a1a1a}';
  document.head.appendChild(st);
  var m=/[#&]invite=([A-Za-z0-9]{16,40})/.exec(location.hash);
  if(m){try{sessionStorage.setItem(CL_INV,m[1])}catch(e){}history.replaceState(null,'',location.pathname+location.search)}
  var r=/[#&]reset=([A-Za-z0-9_-]{20,60})/.exec(location.hash);
  if(r){clResetCode=r[1];history.replaceState(null,'',location.pathname+location.search)}
  window.addEventListener('hashchange',function(){if(/[#&](invite|reset)=/.test(location.hash))location.reload()});
  if(!CL_OK){clView('setup');return}
  if(clResetCode){                      // a link for a new password
    clView('busy',{text:'Henter...'});
    try{clResetEmail=(await clAuth('resetinfo',{code:clResetCode})).email;clView('reset',{email:clResetEmail});return}
    catch(e){clResetCode='';clView('login');clErrMsg(e.message);return}
  }
  var has=false;try{has=!!localStorage.getItem(CL_SES)}catch(e){}
  if(has){
    clView('busy');
    try{if(await clRestore()){await clEnter();return}}
    catch(e){clView('login');clErrMsg(e.message);return}
  }
  var code=clPendingInvite();
  if(code){
    try{
      var inv=await clGet('invites/'+code,true);
      if(inv&&(inv.expires||0)>Date.now()){clView('register',{invite:code,email:inv.email,accName:inv.type==='member'?inv.accName:'',svTitle:inv.type==='member'?inv.svTitle:''});return}
    }catch(e){}
    clPendingInvite(null);
    clView('login');clErrMsg('Invitationen er ugyldig eller udl\u00f8bet. Bed om en ny.');
    return;
  }
  clView('login');
})();
