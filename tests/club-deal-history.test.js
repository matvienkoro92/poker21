'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),{createRequire}=require('node:module');
const {processDeal}=require('../lib/club-deal-reversal');

test('old commission and later transfer and reset appear before reversal',async()=>{
  const item={id:'old',status:'confirmed',currency:'rub',amountCents:300000,confirmedAt:'2026-09-04T13:00:00Z',
    owner:{type:'club',id:'1',chatId:'a'},payer:{type:'club',id:'2',chatId:'b'},
    balanceOperation:{ownerDeltaCents:-303000,payerDeltaCents:297000}};
  const values=new Map();
  const p='poker21:telegram-report:';
  values.set(p+'payment-details:old',JSON.stringify(item));
  values.set(p+'payment-merge-history:a',[JSON.stringify({timestamp:'2026-09-04T14:00:00Z',rub:{action:'adjust',cents:303000},comment:'Перенос в основной баланс'})]);
  values.set(p+'chat-balance-history:a',[JSON.stringify({timestamp:'2026-09-04T15:00:00Z',rub:{action:'set',cents:0}})]);
  const run=async cmds=>cmds.map(([op,key])=>{
    if(op==='GET')return values.get(key)??null;
    if(op==='LRANGE')return values.get(key)||[];
    if(op==='LINDEX')return values.get(key)?.[0]??null;
    assert.fail('unexpected write');
  });
  const result=await processDeal('old','owner',undefined,run);
  assert.deepEqual(result.sides.map(s=>[s.ledger,s.fee,s.after]),[['Баланс реквизитов',3000,-297000],['Основной баланс',3000,303000]]);
  assert.equal(result.sides[1].resetValue,0);
  values.set(p+'chat-balance:a','500');
  await assert.rejects(processDeal('old','owner',result.revision,run),/изменились/);
});

test('today report separates matching amounts by time and links to their IDs',async()=>{
  const path=require.resolve('../lib/club-team'),load=createRequire(path),module={exports:{}};
  let now=Date.UTC(2026,10,29,2,48);
  const boundary=Date.UTC(2026,10,29,3);
  const credits=[{id:'abc',confirmedAt:now-60000,clubId:'321',amountCents:300000}];
  const regular={id:'xyz',confirmedAt:new Date(now).toISOString(),amountCents:300000,currency:'rub',status:'confirmed',payer:{name:'B'},owner:{name:'A'}};
  const {Date:NativeDate}=globalThis;
  class Clock extends NativeDate{static now(){return now}}
  vm.runInNewContext(fs.readFileSync(path,'utf8'),{module,Date:Clock,process:{env:{POKER21_WITHDRAWALS_SYNC_KEY:'test'}},AbortSignal,
    fetch:async()=>({ok:true,json:async()=>({credits})}),
    require:id=>id==='./redis'?{pipeline:async cmds=>cmds.map(([op])=>({result:op==='GET'?JSON.stringify({clubs:{}}):op==='SCAN'?['0',['poker21:telegram-report:payment-details:xyz','poker21:telegram-report:payment-details:mirror']]:[JSON.stringify(regular),JSON.stringify({...regular,id:'mirror',reservationId:'abc'})]}))}:load(id)});
  assert.equal((await module.exports.todayDeals('1')).length,0);
  const [message]=await module.exports.todayDeals('388008256');
  assert.match(message.text,/28\.11\.2026 · 06:00–06:00 МСК/);
  assert.match(message.text,/05:47.*321/);assert.match(message.text,/05:48.*B → A/);
  assert.match(message.text,/Итого: 6\s000,00 ₽/);
  assert.deepEqual(Array.from(message.reply_markup.inline_keyboard,row=>new URL(row[0].url).searchParams.get('startapp')),['deal_w_owner-abc','deal_history-xyz']);
  now=boundary;
  credits.push({id:'next',confirmedAt:boundary,clubId:'456',amountCents:100000});
  const [next]=await module.exports.todayDeals('388008256');
  assert.match(next.text,/29\.11\.2026 · 06:00–06:00 МСК/);
  assert.match(next.text,/06:00.*456/);
  assert.doesNotMatch(next.text,/05:47|05:48/);
});

test('club journal exposes the club’s recorded participants only to its owner',async()=>{
  const path=require.resolve('../lib/club-team'),load=createRequire(path),module={exports:{}};
  const state={clubs:{'1':{owner:'11',staff:['22'],names:{'22':'manager'}}}};
  const date='2026-11-30T12:00:00Z';
  const deal={id:'deal',status:'confirmed',amountCents:300000,confirmedAt:date,
    owner:{id:'2',name:'Other club'},payer:{id:'1',name:'Our club'},
    bookingActor:{id:'22'},paymentActor:{id:'11',username:'owner'},confirmationActor:{id:'33'}};
  let includeActors;
  vm.runInNewContext(fs.readFileSync(path,'utf8'),{module,Date,URLSearchParams,AbortSignal,process:{env:{POKER21_WITHDRAWALS_SYNC_KEY:'test'}},
    fetch:async(_,req)=>{
      includeActors=JSON.parse(req.body).includeActors;
      return {ok:true,json:async()=>({credits:[{id:'credit',clubId:'1',amountCents:50000,confirmedAt:Date.parse(date),
        ...(includeActors?{actors:{booking:{id:'tg_22'},confirmation:{id:'tg_33'}}}:{})}]})};
    },
    require:id=>{
      if(id==='./api-auth')return {parseBody:req=>req.body,authRequired:(_,body)=>({
        ok:true,identity:{id:new URLSearchParams(body.initData).get('id'),rawInitData:body.initData}
      })};
      if(id==='./redis')return {pipeline:async cmds=>cmds.map(([op,key])=>{
        if(op==='SCAN')return {result:['0',['poker21:telegram-report:payment-details:deal']]};
        if(op==='MGET')return {result:[JSON.stringify(deal)]};
        if(op==='LRANGE'){
          assert.equal(key,'poker21:club-referrals:1:history');
          return {result:[JSON.stringify({child:'2',credit:6000,currency:'rub',at:date})]};
        }
        assert.equal(op,'GET');
        return {result:JSON.stringify(state)};
      })};
      return load(id);
    }});
  async function history(id){
    let result;
    const res={setHeader(){},status(code){result={code};return this;},json(data){result={...result,...data};return this;}};
    await module.exports.handler({method:'POST',headers:{'x-telegram-init-data':'auth_date='+Math.floor(Date.now()/1000)+'&id='+id},
      body:{action:'transfer-history',clubId:'1'}},res);
    return JSON.parse(JSON.stringify(result));
  }
  const owner=await history('11');
  assert.equal(includeActors,true);
  assert.equal(owner.canSeeActors,true);
  assert.deepEqual(owner.rows.find(row=>row.referral),{at:date,referral:'2',amount:6000,currency:'RUB'});
  assert.deepEqual(owner.rows.find(row=>row.id==='deal').actors,[
    {id:'22',action:'Забронировал',role:'staff',label:'@manager'},
    {id:'11',action:'Отметил оплату',role:'owner',label:'@owner'}
  ]);
  assert.deepEqual(owner.rows.find(row=>!row.id).actors,[{id:'22',action:'Забронировал',role:'staff',label:'@manager'}]);
  const staff=await history('22');
  assert.equal(includeActors,false);
  assert.equal(staff.canSeeActors,undefined);
  assert.ok(staff.rows.every(row=>!row.referral));
  assert.ok(staff.rows.every(row=>row.actors===undefined));
  assert.equal((await history('33')).code,403);
});
