'use strict';
const {randomUUID}=require('node:crypto');
const day=86400000;
const date=ms=>new Date(ms+10800000).toISOString().slice(0,10);
const key=d=>'poker21:receipt-attempts:v1:'+d;
const clientCodes=new Set(['large','empty','format','busy','reading','sending','readError','timeout','network','http','invalidResponse']);
const validId=s=>typeof s==='string'&&/^[a-zA-Z0-9:_-]{1,100}$/.test(s);
function attempt(body,clubId,actor){
  if(!validId(body.item))return null;
  return {item:body.item,clubId,actor,attempt:validId(body.attempt)?body.attempt:randomUUID()};
}
async function record(run,base,code,extra={}){
  const at=Date.now(),k=key(date(at));
  const row=JSON.stringify({...base,at,code,...extra});
  await run([['EVAL',`redis.call('LPUSH',KEYS[1],ARGV[1])
    redis.call('LTRIM',KEYS[1],0,19999)
    redis.call('EXPIRE',KEYS[1],2678400)
    return 1`,1,k,row]]);
}
async function client(run,body,clubId,actor){
  const base=attempt(body,clubId,actor);
  if(!base||!validId(body.attempt)||!clientCodes.has(body.code))return false;
  const extra={when:Date.now()};
  if(Number.isFinite(body.amount)&&body.amount>0&&body.amount<1e10){
    extra.amount=body.amount;extra.currency=body.currency==='usd'?'usd':'rub';
  }
  if(Number.isSafeInteger(body.bytes)&&body.bytes>=0)extra.bytes=body.bytes;
  if(body.code==='http'&&Number.isInteger(body.status)&&body.status>=400&&body.status<=599)extra.status=body.status;
  if(Number.isSafeInteger(body.when)&&Math.abs(Date.now()-body.when)<day)extra.when=body.when;
  await record(run,base,body.code,extra);
  return true;
}
function reason(e){
  if(e?.name==='TimeoutError'||e?.name==='AbortError')return 'upstreamTimeout';
  if(/бронь больше недоступна|резерв уже обработан/i.test(e?.message))return 'unavailable';
  if(/формат|JPEG|JPG|нужен чек|PNG|PDF/i.test(e?.message))return 'badFile';
  return ({400:'invalid',403:'denied',404:'missing',409:'conflict',413:'largeServer',429:'limited',503:'service'})[e?.status]||'serverError';
}
async function upload(run,body,clubId,actor,operation){
  if(!body.receipt)return operation();
  const base=attempt(body,clubId,actor);
  if(!base)return operation();
  const log=code=>record(run,base,code).catch(()=>console.warn('receipt-attempt log unavailable',code));
  const start=log('received');
  let result;
  try{result=await operation();}
  catch(e){await Promise.all([start,log(reason(e))]);throw e;}
  await Promise.all([start,log('saved')]);
  return result;
}
async function list(run,d,offset,directory){
  if(typeof d!=='string'||!/^\d{4}-\d\d-\d\d$/.test(d)||!Number.isSafeInteger(offset)||offset<0||offset>=20000)return null;
  const [values]=await run([['LRANGE',key(d),offset,offset+99]]);
  return {rows:values.map(raw=>{const row=JSON.parse(raw);return {...row,club:directory.get(row.clubId)||row.clubId};})};
}
module.exports={client,upload,list};
