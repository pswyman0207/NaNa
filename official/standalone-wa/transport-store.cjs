'use strict';
const path = require('node:path');
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const workerRoot = path.resolve(__dirname, './worker');
const pgPath = path.join(__dirname,'node_modules','pg');
const {Pool} = require(pgPath);
const {createRealWaPgAuthority} = require(path.join(workerRoot,'vendor/model-real-wa-review/websiteRealWaPgAuthority.cjs'));
const {createAppearanceRuntime} = require(path.join(workerRoot,'vendor/human-vision-runtime-review/source/websiteAppearanceRuntime.js'));
const {createWebsitePgQueries} = require(path.join(workerRoot,'vendor/member-profile-runtime-review/source/websitePgQueries.js'));
const schema = require(path.join(workerRoot,'EXPECTED-SCHEMA.json'));
const host = 'DB_HOST_REDACTED.example.invalid';
const project = 'PROJECT-ID-REDACTED';
const phoneLogin = 'nana_wa_chat_v2';
const transportLogin = 'nana_wa_transport_v2';
const verifiedStores = new WeakSet();

// Passwords enter only from the normal private runtime handoff, never a CLI option or a file here.
async function openTransportStore({phonePassword,transportPassword}, onPoolError) {
  if (typeof onPoolError !== 'function' || [phonePassword,transportPassword].some(p => typeof p !== 'string' || !p || p.includes('\0')))
    throw Error('WA_PRIVATE_HANDOFF_REQUIRED');
  const ca = fs.readFileSync(path.join(workerRoot,'public/supabase-prod-ca-2021.crt'));
  if (createHash('sha256').update(ca).digest('hex') !== '700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7') throw Error('DATABASE_CA_PIN_MISMATCH');
  function pool(login,password) {
    const p = new Pool({host,port:5432,database:'postgres',user:login+'.'+project,password,
      ssl:{rejectUnauthorized:true,servername:host,ca},max:3,connectionTimeoutMillis:10000,
      query_timeout:10000,application_name:'nana-standalone-wa'});
    p.on('error',() => onPoolError('WA_DATABASE_UNAVAILABLE'));
    return p;
  }
  const phonePool=pool(phoneLogin,phonePassword);
  const waPool=pool(transportLogin,transportPassword);
  return bindTransportPools({phonePool,waPool},()=>Promise.all([phonePool.end(),waPool.end()]));
}

// A service host can also lend its existing two pools in-process. It retains ownership of both.
async function bindTransportPools({phonePool,waPool},closeOwnedPools=async()=>{}) {
  let appearance, incomingResources;
  async function close() {
    try { try { await incomingResources?.close(); } finally { if (appearance) await appearance.close(); } }
    finally { await closeOwnedPools(); }
  }
  async function verify(p,login,roleSql) {
    const c=await p.connect();
    let broken=true;
    try {
      await c.query('begin read only');
      const id=(await c.query('select session_user as name, current_user=session_user and rolcanlogin as safe from pg_roles where rolname=session_user')).rows[0];
      if (id?.name!==login || id.safe!==true) throw Error('WORKER_ROLE_UNSAFE');
      await c.query(roleSql);
      const rows=(await c.query('select local_sandbox.website_public_worker_schema() as state')).rows[0]?.state?.components;
      if (!Array.isArray(rows)) throw Error('WORKER_SCHEMA_INCOMPATIBLE');
      const pins=new Map(rows.map(x=>[String(x.version),x.sha256]));
      const exact=set=>Array.isArray(set) && rows.length===set.length && pins.size===set.length
        && set.every(x=>pins.get(String(x.version))===x.sha256);
      if (!exact(schema.components) && !exact(schema.transitionComponents)) throw Error('WORKER_SCHEMA_INCOMPATIBLE');
      await c.query('commit');
      broken=false;
    } finally {c.release(broken);}
  }
  try {
    await verify(phonePool,phoneLogin,'set local role website_chat_worker');
    await verify(waPool,transportLogin,'set local role website_wa_transport');
    const queries=createWebsitePgQueries(phonePool);
    appearance=createAppearanceRuntime({pool:phonePool,actorQuery:queries.actorQuery,mode:'production',
      catalog:require(path.join(workerRoot,'vendor/dog-registry-review/data/public-catalogs.json')),allowSelectedImageTextOnly:true});
    const authority=createRealWaPgAuthority({pool:waPool,appearanceRuntime:appearance});
    let textRoute,media;
    const store = {authority,appearance,close,
      callTextModel(request){if(!textRoute)throw Error('OPENAI_TEXT_ROUTE_UNAVAILABLE');return textRoute.call(request);},
      getTextRoute(){if(!textRoute)throw Error('OPENAI_TEXT_ROUTE_UNAVAILABLE');return textRoute;},
      createIncomingPeer(options){
        if(!incomingResources){
          if(!media||!textRoute)throw Error('WA_IMAGE_NOT_CONFIGURED');
          const {createIncomingImageResources}=require('./worker/media/incoming/incomingImageResources.cjs');
          incomingResources=createIncomingImageResources({...media,
            pythonExecutable:path.join(__dirname,'incoming-decoder-py312-pillow123','python.exe'),
            pythonSha256:'50f885251e42eb8cd1fbf5d4fbcc01efdbe8b9f4d4379e16664d4d0f3d4a9869',openai:textRoute.openai,usage:textRoute.usage,providerReady:()=>true});
        }
        return incomingResources.createPeer({...options,query:authority.query});
      },
      callPetPhotoChoice(request,caps){return textRoute.petChoice(request,caps);},
      openHumanService(descriptor, identity) {
        media=descriptor.media;
        // rewrite startfix 20261206: reuse one OpenAI route; do not re-open for every consumer.
        if(!textRoute)textRoute=require('./standalone-openai-text.cjs').openTextRoute(authority.query);
        return require('./protected-photo-provisioner.cjs').createHumanServiceSupplier(
          descriptor, identity, waPool, textRoute
        );
      }
    };
    verifiedStores.add(store);
    return store;
  } catch(error) {await close();throw error;}
}
module.exports={openTransportStore,bindTransportPools,isVerifiedStore:store=>verifiedStores.has(store)};
