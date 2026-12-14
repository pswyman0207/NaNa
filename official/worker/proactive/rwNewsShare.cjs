'use strict';
// All-bound-account proactive news/趣事 share + per-account daily 頭條 floors. Fetch failure must never throw to the scheduler.
const fs=require('node:fs');
const path=require('node:path');
const https=require('node:https');
const http=require('node:http');
const {createHash}=require('node:crypto');
const {logCaught:__wLog}=require('../errorTaxonomy.cjs');

const LEGACY_PILOT_ACCOUNT_PREFIX='a46f5275';
const MAX_AGE_MS=3*24*60*60*1000;
const FETCH_TIMEOUT_MS=12000;
const DATA_DIR=path.join(process.env.ProgramData||'C:\\ProgramData','NANA','StandaloneWA');
const CACHE_DIR=path.join(DATA_DIR,'news-share-cache');
const FORCE_MARKER=path.join(DATA_DIR,'force-next-proactive-news-2601.json');
const USED_PATH=path.join(CACHE_DIR,'used-urls.json');
const HEADLINE_MIN_PHOTOS=2;
const HEADLINE_MIN_NEWS=1;
const HEADLINE_MAX_NEWS=2;

const SOURCES=Object.freeze({
  '澳門':Object.freeze([
    Object.freeze({name:'澳門日報',host:'www.macaodaily.com',list:'https://www.macaodaily.com/'}),
    Object.freeze({name:'政府新聞局',host:'www.gcs.gov.mo',list:'https://www.gcs.gov.mo/'}),
    Object.freeze({name:'澳廣視',host:'www.tdm.com.mo',list:'https://www.tdm.com.mo/zh-hant/news'}),
    Object.freeze({name:'HappyMacao',host:'www.happymacao.com',list:'https://www.happymacao.com'})
  ]),
  '香港':Object.freeze([
    Object.freeze({name:'香港電台',host:'news.rthk.hk',list:'https://news.rthk.hk/rthk/ch/latest-news.htm'}),
    Object.freeze({name:'政府新聞網',host:'www.news.gov.hk',list:'https://www.news.gov.hk/chi/index.html'}),
    Object.freeze({name:'MeetHK',host:'www.meethk.com',list:'https://www.meethk.com'}),
    Object.freeze({name:'unwire',host:'unwire.hk',list:'https://unwire.hk'}),
    Object.freeze({name:'HK01',host:'www.hk01.com',list:'https://www.hk01.com'})
  ]),
  '日本':Object.freeze([
    Object.freeze({name:'NHK',host:'www3.nhk.or.jp',list:'https://www3.nhk.or.jp/news/'}),
    Object.freeze({name:'日本觀光局',host:'www.japan.travel',list:'https://www.japan.travel/'})
  ]),
  '旅行':Object.freeze([
    Object.freeze({name:'MeetHK',host:'www.meethk.com',list:'https://www.meethk.com'}),
    Object.freeze({name:'日本觀光局',host:'www.japan.travel',list:'https://www.japan.travel/'}),
    Object.freeze({name:'澳廣視',host:'www.tdm.com.mo',list:'https://www.tdm.com.mo/zh-hant/news'})
  ]),
  'Game':Object.freeze([
    Object.freeze({name:'Nintendo',host:'www.nintendo.com',list:'https://www.nintendo.com/'}),
    Object.freeze({name:'PlayStation',host:'blog.playstation.com',list:'https://blog.playstation.com/'}),
    Object.freeze({name:'Famitsu',host:'www.famitsu.com',list:'https://www.famitsu.com/'}),
    Object.freeze({name:'IGN',host:'www.ign.com',list:'https://www.ign.com/'}),
    Object.freeze({name:'巴哈姆特',host:'www.gamer.com.tw',list:'https://www.gamer.com.tw/'})
  ])
});

const TOPIC_ORDER=Object.freeze(['澳門','香港','旅行','日本','Game']);

function accountPrefix8(accountId){
  if(typeof accountId!=='string')return '';
  const s=accountId.trim().toLowerCase().replace(/[^a-f0-9]/g,'');
  return s.slice(0,8);
}
function isNewsEligibleAccount(accountId){
  return accountPrefix8(accountId).length===8;
}
/** @deprecated kept for import compat; news share is all-bound now */
function isPilotAccount(accountId){
  return isNewsEligibleAccount(accountId);
}
function isBareHomepageUrl(url){
  try{
    const u=new URL(url);
    if(u.protocol!=='https:')return true;
    const p=(u.pathname||'/').replace(/\/+$/,'')||'/';
    if(p==='/'||p==='')return true;
    // section hubs / index pages (not articles)
    if(/\/(index|home|latest-news|latest|news|chi\/index)\.(html?|htm|php|aspx)?$/i.test(p))return true;
    if(/^\/(zh-hant\/)?news\/?$/i.test(p))return true;
    if(/^\/rthk\/ch\/latest-news\.htm$/i.test(p))return true;
    if(/^\/chi\/?$/i.test(p))return true;
    return false;
  }catch{return true;}
}

function ensureCacheDir(){
  try{fs.mkdirSync(CACHE_DIR,{recursive:true});}catch(e){__wLog('proactive/rwNewsShare.cjs:mkdir',e);}
}

function readJson(file,fallback){
  try{
    if(!fs.existsSync(file))return fallback;
    return JSON.parse(fs.readFileSync(file,'utf8'));
  }catch(e){__wLog('proactive/rwNewsShare.cjs:readJson',e);return fallback;}
}

function writeJson(file,value){
  ensureCacheDir();
  const tmp=file+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(value,null,2),'utf8');
  fs.renameSync(tmp,file);
}

function usedUrls(){
  const raw=readJson(USED_PATH,{urls:[]});
  return new Set(Array.isArray(raw.urls)?raw.urls.filter(u=>typeof u==='string'):[]);
}

function rememberUrl(url){
  try{
    const set=usedUrls();
    set.add(url);
    writeJson(USED_PATH,{urls:[...set].slice(-200),updatedAt:new Date().toISOString()});
  }catch(e){__wLog('proactive/rwNewsShare.cjs:rememberUrl',e);}
}

function hostAllowed(url,host){
  try{
    const u=new URL(url);
    return u.protocol==='https:'&&(u.hostname===host||u.hostname.endsWith('.'+host));
  }catch{return false;}
}

function parsePublishedMs(value){
  if(typeof value==='number'&&Number.isFinite(value))return value;
  if(typeof value!=='string'||!value.trim())return null;
  const ms=Date.parse(value);
  return Number.isFinite(ms)?ms:null;
}

function withinLast3Days(publishedMs,now=Date.now()){
  return Number.isFinite(publishedMs)&&publishedMs<=now&&(now-publishedMs)<=MAX_AGE_MS;
}

function metaContent(html,prop){
  const re=new RegExp(`<meta[^>]+(?:property|name)=["']${prop.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}["'][^>]+content=["']([^"']+)["']|<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}["']`,'i');
  const m=html.match(re);
  return m?(m[1]||m[2]||'').trim():'';
}

function decodeEntities(s){
  return String(s||'').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&nbsp;/g,' ');
}

function fetchText(url,{timeoutMs=FETCH_TIMEOUT_MS}={}){
  return new Promise((resolve,reject)=>{
    let settled=false;
    const done=(err,val)=>{if(settled)return;settled=true;clearTimeout(timer);err?reject(err):resolve(val);};
    let req;
    const timer=setTimeout(()=>{try{req&&req.destroy();}catch(_){}
      done(Object.assign(Error('NEWS_FETCH_TIMEOUT'),{code:'NEWS_FETCH_TIMEOUT'}));},timeoutMs);
    try{
      const lib=url.startsWith('https:')?https:http;
      req=lib.get(url,{headers:{'User-Agent':'Mozilla/5.0 NANA-NewsShare/1.0','Accept':'text/html,application/xhtml+xml'},timeout:timeoutMs},res=>{
        if(res.statusCode>=300&&res.statusCode<400&&res.headers.location){
          res.resume();
          const next=new URL(res.headers.location,url).toString();
          fetchText(next,{timeoutMs}).then(v=>done(null,v),done);
          return;
        }
        if(res.statusCode!==200){res.resume();done(Object.assign(Error('NEWS_HTTP_'+res.statusCode),{code:'NEWS_HTTP'}));return;}
        const chunks=[];
        res.on('data',d=>chunks.push(d));
        res.on('end',()=>done(null,Buffer.concat(chunks).toString('utf8')));
        res.on('error',done);
      });
      req.on('error',done);
    }catch(e){done(e);}
  });
}

function fetchBuffer(url,{timeoutMs=FETCH_TIMEOUT_MS}={}){
  return new Promise((resolve,reject)=>{
    let settled=false;
    const done=(err,val)=>{if(settled)return;settled=true;clearTimeout(timer);err?reject(err):resolve(val);};
    let req;
    const timer=setTimeout(()=>{try{req&&req.destroy();}catch(_){}
      done(Object.assign(Error('NEWS_THUMB_TIMEOUT'),{code:'NEWS_THUMB_TIMEOUT'}));},timeoutMs);
    try{
      const lib=url.startsWith('https:')?https:http;
      req=lib.get(url,{headers:{'User-Agent':'Mozilla/5.0 NANA-NewsShare/1.0','Accept':'image/*,*/*'},timeout:timeoutMs},res=>{
        if(res.statusCode>=300&&res.statusCode<400&&res.headers.location){
          res.resume();
          const next=new URL(res.headers.location,url).toString();
          fetchBuffer(next,{timeoutMs}).then(v=>done(null,v),done);
          return;
        }
        if(res.statusCode!==200){res.resume();done(Object.assign(Error('NEWS_THUMB_HTTP_'+res.statusCode),{code:'NEWS_THUMB_HTTP'}));return;}
        const chunks=[];
        res.on('data',d=>chunks.push(d));
        res.on('end',()=>done(null,Buffer.concat(chunks)));
        res.on('error',done);
      });
      req.on('error',done);
    }catch(e){done(e);}
  });
}

function sniffMime(buf,fallback){
  if(buf&&buf.length>=3&&buf[0]===0xff&&buf[1]===0xd8&&buf[2]===0xff)return 'image/jpeg';
  if(buf&&buf.length>=8&&buf[0]===0x89&&buf[1]===0x50&&buf[2]===0x4e&&buf[3]===0x47)return 'image/png';
  if(buf&&buf.length>=12&&buf.toString('ascii',0,4)==='RIFF'&&buf.toString('ascii',8,12)==='WEBP')return 'image/webp';
  return fallback||null;
}

function loadThumbFromPath(thumbPath,expectedSha,expectedMime){
  if(typeof thumbPath!=='string'||!thumbPath)return null;
  if(!fs.existsSync(thumbPath))return null;
  const buf=fs.readFileSync(thumbPath);
  if(!buf.length||buf.length>5_000_000)return null;
  const sha=createHash('sha256').update(buf).digest('hex');
  if(expectedSha&&sha!==expectedSha)return null;
  const mime=sniffMime(buf,expectedMime);
  if(!mime)return null;
  return {thumbBase64:buf.toString('base64'),thumbMime:mime,thumbSha256:sha,thumbBytes:buf.length,thumbPath};
}

function articleFromForce(raw,now=Date.now()){
  if(!raw||typeof raw!=='object')return null;
  const url=typeof raw.url==='string'?raw.url.trim():'';
  const title=typeof raw.title==='string'?raw.title.trim():'';
  const blurb=typeof raw.blurb==='string'?raw.blurb.trim():'';
  const topic=typeof raw.topic==='string'?raw.topic.trim():'';
  const source=typeof raw.source==='string'?raw.source.trim():'';
  const sourceHost=typeof raw.sourceHost==='string'?raw.sourceHost.trim():'';
  const publishedAt=typeof raw.publishedAt==='string'?raw.publishedAt:'';
  const publishedMs=parsePublishedMs(raw.publishedMs!=null?raw.publishedMs:publishedAt);
  if(!url||!title||!blurb||!topic||!source||!sourceHost)return null;
  if(!SOURCES[topic])return null;
  if(!hostAllowed(url,sourceHost))return null;
  if(!withinLast3Days(publishedMs,now))return null;
  const thumb=loadThumbFromPath(raw.thumbPath,raw.thumbSha256,raw.thumbMime);
  if(!thumb)return null;
  return Object.freeze({
    topic,source,sourceHost,title,blurb,url,publishedAt,publishedMs,
    ...thumb,
    force:true
  });
}

function readForceMarker(accountId){
  const marker=readJson(FORCE_MARKER,null);
  if(!marker||typeof marker!=='object')return null;
  const remaining=Number(marker.remaining);
  if(!Number.isFinite(remaining)||remaining<=0)return null;
  const want=accountPrefix8(accountId);
  if(typeof marker.accountPrefix==='string'&&marker.accountPrefix.toLowerCase()!==want)return null;
  const article=articleFromForce(marker.article||marker);
  if(!article)return null;
  return {remaining:Math.floor(remaining),article,marker};
}

function consumeForceMarker(){
  try{
    const marker=readJson(FORCE_MARKER,null);
    if(!marker||typeof marker!=='object')return;
    const rem=Math.max(0,Math.floor(Number(marker.remaining)||0)-1);
    if(rem<=0){
      try{fs.unlinkSync(FORCE_MARKER);}catch(_){
        writeJson(FORCE_MARKER,{...marker,remaining:0,disabled:true,consumedAt:new Date().toISOString()});
      }
    }else{
      writeJson(FORCE_MARKER,{...marker,remaining:rem,consumedAt:new Date().toISOString()});
    }
  }catch(e){__wLog('proactive/rwNewsShare.cjs:consumeForce',e);}
}

function roleTopicPreference(roleType){
  if(roleType==='cat'||roleType==='dog')return ['澳門','香港','旅行','Game','日本'];
  return TOPIC_ORDER.slice();
}

async function verifyArticlePage(url,sourceHost,now=Date.now()){
  if(!hostAllowed(url,sourceHost))return null;
  if(isBareHomepageUrl(url))return null;
  const html=await fetchText(url);
  const title=decodeEntities(metaContent(html,'og:title')||((html.match(/<title[^>]*>([^<]+)/i)||[])[1]||'')).replace(/\s+/g,' ').trim();
  const desc=decodeEntities(metaContent(html,'og:description')||metaContent(html,'description')).replace(/\s+/g,' ').trim();
  const image=metaContent(html,'og:image');
  const publishedAt=metaContent(html,'article:published_time')||metaContent(html,'og:updated_time')||'';
  let publishedMs=parsePublishedMs(publishedAt);
  if(!publishedMs){
    const m=html.match(/datetime=["']([^"']+)["']/i);
    publishedMs=parsePublishedMs(m&&m[1]);
  }
  if(!publishedMs){
    const m=html.match(/20\d{2}-\d{2}-\d{2}[T\s]\d{2}:\d{2}/);
    publishedMs=parsePublishedMs(m&&m[0]);
  }
  if(!title||!desc||!image||!withinLast3Days(publishedMs,now))return null;
  if(!/^https:\/\//i.test(image))return null;
  const thumbBuf=await fetchBuffer(image);
  const mime=sniffMime(thumbBuf,null);
  if(!mime||thumbBuf.length<1024)return null;
  ensureCacheDir();
  const sha=createHash('sha256').update(thumbBuf).digest('hex');
  const ext=mime==='image/jpeg'?'jpg':mime==='image/webp'?'webp':'png';
  const thumbPath=path.join(CACHE_DIR,'live-'+sha.slice(0,16)+'.'+ext);
  if(!fs.existsSync(thumbPath))fs.writeFileSync(thumbPath,thumbBuf);
  return Object.freeze({
    title:title.slice(0,180),
    blurb:desc.slice(0,220),
    url,
    publishedAt:publishedAt||new Date(publishedMs).toISOString(),
    publishedMs,
    thumbPath,
    thumbMime:mime,
    thumbSha256:sha,
    thumbBase64:thumbBuf.toString('base64'),
    thumbBytes:thumbBuf.length,
    force:false
  });
}

function extractCandidateLinks(html,sourceHost,listUrl){
  const out=[];
  const re=/<a\b[^>]*?\shref\s*=\s*["']([^"']+)["']/gi;
  let m;
  while((m=re.exec(html))){
    const value=decodeEntities(m[1]).trim();
    if(!value||value.startsWith('#'))continue;
    let href;
    try{href=new URL(value,listUrl||('https://'+sourceHost+'/')).href;}catch{continue;}
    if(!hostAllowed(href,sourceHost))continue;
    if(/\.(css|js|png|jpe?g|gif|webp|svg|ico|woff2?)(\?|$)/i.test(href))continue;
    if(/wp-content\/uploads|\/feed\/|xmlrpc|favicon/i.test(href))continue;
    const clean=href.split('#')[0].split('?')[0];
    if(isBareHomepageUrl(clean))continue;
    out.push(href.split('#')[0]);
  }
  return [...new Set(out)].slice(0,40);
}

// Share only records that finished verification. A turn's deadline never destroys a late record.
const READY_PATH=path.join(CACHE_DIR,'verified-articles-v1.json');
const INDEX_LIMIT=24; // bounded metadata pool, independent of account count
const heldUrls=new Map(),readyWaiters=new Set();
let refresh=null;
function getIndex(now){
  const entries=readJson(READY_PATH,[]);
  return Array.isArray(entries)?entries.filter(x=>x&&typeof x.url==='string'&&withinLast3Days(x.publishedMs,now)):[];
}
function saveArticle(art,now){
  if(!withinLast3Days(art.publishedMs,now))return;
  const {thumbBase64,thumbPath,...meta}=art; // store verified metadata; image already exists by hash
  const list=getIndex(now).filter(x=>x.url!==art.url);
  writeJson(READY_PATH,[meta,...list].slice(0,INDEX_LIMIT));
  for(const notify of [...readyWaiters])notify();
}
function claimVerified(accountId,now){
  const used=usedUrls();
  for(const [u,end] of heldUrls){if(end<=now)heldUrls.delete(u);}
  for(const m of getIndex(now)){
    if(heldUrls.has(m.url)||used.has(m.url)||!hostAllowed(m.url,m.sourceHost)||isBareHomepageUrl(m.url))continue;
    if(!/^[a-f0-9]{64}$/.test(m.thumbSha256||''))continue;
    const ext=m.thumbMime==='image/jpeg'?'jpg':m.thumbMime==='image/webp'?'webp':'png';
    const file=path.join(CACHE_DIR,'live-'+m.thumbSha256.slice(0,16)+'.'+ext);
    const thumb=loadThumbFromPath(file,m.thumbSha256,null);
    if(!thumb||thumb.thumbMime!==m.thumbMime)continue;
    heldUrls.set(m.url,now+10*60000);
    return Object.freeze({...m,...thumb,force:false,accountId,accountPrefix:accountPrefix8(accountId)});
  }
  return null;
}
async function scanSources(roleType,now){
  const queue=[],lists=new Set(),seen=usedUrls();
  for(const row of getIndex(now))seen.add(row.url);
  for(const topic of roleTopicPreference(roleType)){
    const list=SOURCES[topic],start=Math.floor(now/60000)%list.length;
    for(let i=0;i<list.length;i++){const source=list[(i+start)%list.length];if(!lists.has(source.list)){lists.add(source.list);queue.push({source,topic});}}
  }
  let pos=0, added=0;
  async function crawl(){
    while(pos<queue.length&&added<INDEX_LIMIT){
      const {source,topic}=queue[pos++];
      try{
        const html=await fetchText(source.list);
        const links=extractCandidateLinks(html,source.host,source.list).filter(link=>!seen.has(link));
        // Prefer later links on later rounds too; the first few links may all be section pages.
        const start=links.length?Math.floor(now/60000)%links.length:0;
        for(let i=0;i<Math.min(8,links.length)&&added<INDEX_LIMIT;i++){
          const link=links[(start+i)%links.length];
          if(seen.has(link))continue;
          seen.add(link);
          try{
            const art=await verifyArticlePage(link,source.host,Date.now());
            if(!art)continue;
            saveArticle({...art,topic,source:source.name,sourceHost:source.host},Date.now());
            added++;
          }catch(e){__wLog('proactive/rwNewsShare.cjs:verifyOne',e);}
        }
      }catch(e){__wLog('proactive/rwNewsShare.cjs:listFetch',e);}
    }
  }
  await Promise.all([crawl(),crawl(),crawl()]);
}
async function prepareNewsShare({accountId,roleType,now=Date.now()}={}){
  try{
    if(!isNewsEligibleAccount(accountId)||readHeadlineDaily(accountId,now).news>=HEADLINE_MAX_NEWS)return null;
    ensureCacheDir();
    const forced=readForceMarker(accountId);
    if(forced?.article)return Object.freeze({...forced.article,force:true,forceRemaining:forced.remaining,accountId,accountPrefix:accountPrefix8(accountId)});
    const cached=claimVerified(accountId,now);
    if(cached)return cached;
    if(!refresh){
      refresh=scanSources(roleType,now).catch(e=>__wLog('proactive/rwNewsShare.cjs:prepare',e)).finally(()=>{
        refresh=null;for(const wake of [...readyWaiters])wake(true);
      });
    }
    return await new Promise(resolve=>{
      let timer;
      const finish=value=>{clearTimeout(timer);readyWaiters.delete(wake);resolve(value);};
      const wake=ended=>{
        const checkedAt=Date.now();
        if(readHeadlineDaily(accountId,checkedAt).news>=HEADLINE_MAX_NEWS){finish(null);return;}
        const found=claimVerified(accountId,checkedAt);
        if(found||ended===true)finish(found);
      };
      readyWaiters.add(wake);
      timer=setTimeout(()=>finish(null),20000);
    });
  }catch(e){
    __wLog('proactive/rwNewsShare.cjs:prepare',e);
    return null;
  }
}

function ensureLinkInParts(parts,url){
  const list=Array.isArray(parts)?parts.filter(p=>typeof p==='string'&&p.trim()):[];
  const text=list.join('\n');
  if(text.includes(url))return list.length?list:[url];
  if(!list.length)return [url];
  const copy=list.slice();
  copy[copy.length-1]=copy[copy.length-1].replace(/\s+$/,'')+'\n'+url;
  return copy;
}

function newsPromptBlock(share){ // more-human-20261209 all accounts
  if(!share)return '';
  return [
    '今輪系統已核對過一則近三日真實資訊（非虛構），主題：'+share.topic+'；來源：'+share.source+'。',
    '標題：'+share.title,
    '核對過的重點（只可依此，不可添加文章沒寫過的事實）：'+share.blurb,
    '來源連結（必須原樣附在 reply 內）：'+share.url,
    '按角色同當下對話，自然分享以上核實咗嘅內容。保留原連結，自己揀措辭，唔好發明事實。media 維持 text。'
  ].join('\n');
}

function buildImageSendParts(share,textParts){
  if(!share||!share.thumbBase64||!share.thumbMime)return null;
  const caption=ensureLinkInParts(textParts,share.url).join('\n').trim();
  if(!caption||caption.length>8000)return null;
  return {
    replyParts:Object.freeze([{
      mimetype:share.thumbMime,
      data:share.thumbBase64,
      filename:'nana-news-thumb'+(share.thumbMime==='image/jpeg'?'.jpg':share.thumbMime==='image/webp'?'.webp':'.png')
    }]),
    imageCaption:caption
  };
}

function macauDateKey(now=Date.now()){
  return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Macau',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now));
}
function headlinePhotoMinimum(date){
  if(date>='2026-12-11' && date<'2026-12-13')return 4;
  return HEADLINE_MIN_PHOTOS;
}
function headlineDailyPath(accountId){
  const prefix=accountPrefix8(accountId)||'unknown';
  return path.join(DATA_DIR,'headline-daily-'+prefix+'.json');
}
function readHeadlineDaily(accountId,now=Date.now()){
  const date=macauDateKey(now);
  const prefix=accountPrefix8(accountId);
  let raw=readJson(headlineDailyPath(accountId),null);
  // one-time legacy migrate: old single pilot file -> per-account file for that prefix
  if((!raw||raw.date!==date)&&prefix===LEGACY_PILOT_ACCOUNT_PREFIX){
    const legacy=readJson(path.join(DATA_DIR,'headline-daily-a46f5275.json'),null);
    if(legacy&&legacy.date===date)raw=legacy;
  }
  if(!raw||raw.date!==date)return {date,photos:0,news:0,newsOps:Array.isArray(raw?.newsOps)?raw.newsOps.slice(-256):[],accountPrefix:prefix};
  return {date,photos:Math.max(0,Math.floor(Number(raw.photos)||0)),news:Math.max(0,Math.floor(Number(raw.news)||0)),newsOps:Array.isArray(raw.newsOps)?raw.newsOps:[],accountPrefix:prefix};
}
function writeHeadlineDaily(accountId,state){
  const prefix=accountPrefix8(accountId);
  writeJson(headlineDailyPath(accountId),{
    date:state.date,
    photos:state.photos,
    news:state.news,
    newsOps:state.newsOps||[],
    accountPrefix:prefix,
    minPhotos:headlinePhotoMinimum(state.date),
    minNews:HEADLINE_MIN_NEWS,
    updatedAt:new Date().toISOString()
  });
}
function recordHeadlineNews(accountId,now=Date.now(),operationId){
  if(!isNewsEligibleAccount(accountId))return null;
  const s=readHeadlineDaily(accountId,now);
  if(operationId&&(s.newsOps||[]).includes(operationId))return s;
  if(operationId)s.newsOps=[...(s.newsOps||[]),operationId].slice(-256);
  s.news+=1;writeHeadlineDaily(accountId,s);return s;
}
function recordHeadlinePhoto(accountId,now=Date.now()){
  if(!isNewsEligibleAccount(accountId))return null;
  const s=readHeadlineDaily(accountId,now);s.photos+=1;writeHeadlineDaily(accountId,s);return s;
}
function headlineNewsFloorOpen(accountId,now=Date.now()){return isNewsEligibleAccount(accountId)&&readHeadlineDaily(accountId,now).news<HEADLINE_MIN_NEWS;}
function headlinePhotoFloorOpen(accountId,now=Date.now()){
  if(!isNewsEligibleAccount(accountId))return false;
  const state=readHeadlineDaily(accountId,now);
  return state.photos<headlinePhotoMinimum(state.date);
}

function retireUnconfirmedNews(share){
  if(!share?.url)return;
  rememberUrl(share.url);heldUrls.delete(share.url);
  if(share.force)consumeForceMarker();
}
function markNewsShared(share,operationId){
  if(!share?.url)return;
  const before=readHeadlineDaily(share.accountId);
  if(operationId&&(before.newsOps||[]).includes(operationId))return;
  retireUnconfirmedNews(share);
  try{recordHeadlineNews(share.accountId,Date.now(),operationId);}catch(e){__wLog('proactive/rwNewsShare.cjs:headlineNews',e);}
}

module.exports={
  PILOT_ACCOUNT_PREFIX:LEGACY_PILOT_ACCOUNT_PREFIX,
  LEGACY_PILOT_ACCOUNT_PREFIX,
  SOURCES,
  isPilotAccount,
  isNewsEligibleAccount,
  accountPrefix8,
  isBareHomepageUrl,
  prepareNewsShare,
  newsPromptBlock,
  ensureLinkInParts,
  buildImageSendParts,
  markNewsShared,
  retireUnconfirmedNews,
  readHeadlineDaily,
  recordHeadlineNews,
  recordHeadlinePhoto,
  headlineNewsFloorOpen,
  headlinePhotoFloorOpen,
  HEADLINE_MIN_PHOTOS,
  HEADLINE_MIN_NEWS,
  readForceMarker,
  articleFromForce,
  withinLast3Days,
  CACHE_DIR,
  FORCE_MARKER,
  DATA_DIR
};
