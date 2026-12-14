'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const login = 'nana_wa_transport_v2';
const duty = 'website_wa_transport';
const host = 'DB_HOST_REDACTED.example.invalid';
const ref = 'wwebjs:ca6b6c14c179bc6434ba59cf5264d0515624e611478ba6646e68dc9543dc17d3';
const key = 'bf510e5cd21bda0d188eb46cccb8a4db038c39cdf99c7cce111a1d5b205dad2d';

async function readBinding(db) {
  await db.query('begin read only');
  try {
    await db.query('set local role website_wa_transport');
    const id = (await db.query("select session_user as login,current_user as duty,current_setting('transaction_read_only') as ro")).rows;
    if (id.length !== 1 || id[0].login !== login || id[0].duty !== duty || id[0].ro !== 'on')
      throw Error('HOST_BINDING_IDENTITY_DRIFT');
    const rows = (await db.query('select service_ref,key_id from local_sandbox.website_standalone_wa_binding_v1()')).rows;
    if (rows.length !== 1 || rows[0].service_ref !== ref || rows[0].key_id !== key)
      throw Error('HOST_BINDING_DRIFT');
    await db.query('commit');
    return {serviceAccountRef:rows[0].service_ref,bridgeKeyId:rows[0].key_id};
  } catch(error) {
    await db.query('rollback').catch(()=>{});
    throw error;
  }
}
async function main() {
  // Windows anonymous pipes are sockets in Node; fstat().isFIFO() returns false.
  // The Python host checks its provider pipe with GetFileType before spawning us.
  if (!(process.stdin instanceof require('node:net').Socket) || process.stdin.isTTY)
    throw Error('HOST_BINDING_PIPE_REQUIRED');
  const input = fs.readFileSync(0);
  if (!input.length || input.length > 8192) throw Error('HOST_BINDING_PIPE_REQUIRED');
  let password;
  try { password = JSON.parse(input).transportPassword; } finally { input.fill(0); }
  if (typeof password !== 'string' || !password || password.includes('\0')) throw Error('HOST_BINDING_PIPE_REQUIRED');
  const ca = fs.readFileSync(path.join(__dirname,'worker/public/supabase-prod-ca-2021.crt'));
  if (createHash('sha256').update(ca).digest('hex') !== '700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7')
    throw Error('HOST_BINDING_CA_DRIFT');
  const {Client}=require('./node_modules/pg');
  const db = new Client({host,port:5432,database:'postgres',user:login+'.PROJECT-ID-REDACTED',password,
    ssl:{ca,rejectUnauthorized:true,servername:host},connectionTimeoutMillis:8000,query_timeout:8000});
  try {
    await db.connect();
    const binding = await readBinding(db);
    process.stdout.write(JSON.stringify(binding));
  } finally { await db.end(); }
}
if (require.main===module) main().catch(error=>{
  process.stderr.write(error.code==='42501'?'HOST_BINDING_SELECT_DENIED':'HOST_BINDING_READ_FAILED');
  process.exitCode=1;
});
module.exports={readBinding};
