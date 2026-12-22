'use strict';
const {parse,directAccounts}=require('./club-credit');
const {mainLedgerAccount,ledgerAccount}=require('./club-ledger-account');
const {PREFIX,DUE}=require('./financial-outbox');
const {parseTakingFee,takingFeeCents}=require('./requisite-overview');
const history='poker21:club-transfers:history';
const accounts=new Map([['rub','chat-balance'],['usd','chat-balance-usd'],['paymentRub','payment-balance'],['paymentUsd','payment-balance-usd']]);
function reject(message){throw Object.assign(Error(message),{status:409});}
const move=`
if redis.call('GET',KEYS[1])~=ARGV[1] then return 'changed' end
local prior=redis.call('GET',KEYS[2])
if prior then
  if prior==ARGV[2] then return 'ok' else return 'duplicate' end
end
local plan=cjson.decode(ARGV[3])
local function balance(account)
  if account.binding then
    local binding=cjson.decode(redis.call('GET',account.binding) or '{}')
    if binding.type~='club' or tostring(binding.clubId)~=account.club then error('Club binding changed') end
  end
  local raw=redis.call('GET',account.key) or '0'
  local n=tonumber(raw)
  if not n or math.abs(n)>900000000000000 or (raw~='0' and not string.match(raw,'^%-?[1-9]%d*$')) then error('Invalid balance') end
  return n
end
local amount=tonumber(ARGV[4])
local total=0
for _,a in ipairs(plan.sources) do a.n=balance(a);total=total+a.n end
if total<amount then return 'insufficient' end
local credit=tonumber(ARGV[9])
if balance(plan.target)+credit>900000000000000 then return 'overflow' end
for i=3,4 do
  local t=redis.call('TYPE',KEYS[i]).ok
  if t~='none' and t~='zset' then error('Invalid transfer index') end
end
for i=6,7 do
  local t=redis.call('TYPE',KEYS[i]).ok
  if t~='none' and t~='zset' then error('Invalid club transfer index') end
end
local recipientTotal=balance(plan.target)
for _,a in ipairs(plan.otherTargets) do recipientTotal=recipientTotal+balance(a) end
-- Keep empty recipient arrays intact and avoid cjson rounding large cent values.
local notice=string.sub(ARGV[7],1,-2)..string.format(',"beforeDebit":"%.0f","afterDebit":"%.0f","beforeCredit":"%.0f","afterCredit":"%.0f"}',total,total-amount,recipientTotal,recipientTotal+credit)
local remaining=amount
for _,a in ipairs(plan.sources) do
  local debit=math.min(remaining,a.n)
  if debit>0 then redis.call('DECRBY',a.key,debit);remaining=remaining-debit end
end
local recipientAfter=redis.call('INCRBY',plan.target.key,credit)
local record=cjson.decode(ARGV[6])
record.senderAfter=total-amount
record.recipientAfter=recipientAfter
local encoded=cjson.encode(record)
if plan.target.marker then redis.call('SET',plan.target.marker,'1') end
redis.call('SET',KEYS[2],ARGV[2])
redis.call('ZADD',KEYS[3],ARGV[5],encoded)
for i=6,7 do redis.call('ZADD',KEYS[i],ARGV[5],encoded) end
redis.call('SET',KEYS[5],notice)
redis.call('ZADD',KEYS[4],0,ARGV[8])
return 'ok'`;
function clubTransferId(clubId){
  // Prefix the decimal key before conversion to preserve any leading zeroes.
  return 'K-'+BigInt('1'+clubId).toString(36).toUpperCase();
}
async function post({body,id,state,raw,stateKey,names,run,ownerTransfer=false}){
  const {clubId,account,requestId}=body,amount=parse(body.amount);
  const to=typeof body.to==='string'&&/^K-[0-9A-Z]+$/i.test(body.to)
    ?Object.keys(state.clubs).find(key=>/^\d+$/.test(key)&&clubTransferId(key)===body.to.toUpperCase())
    :body.to;
  const sender=state.clubs[clubId],recipient=state.clubs[to];
  if(typeof clubId!=='string'||!/^\d+$/.test(clubId)||!sender)reject('Выберите подключённый клуб для списания.');
  if(!ownerTransfer&&(sender.owner!==id||!names.has(clubId)))reject('Перевод доступен владельцу клуба.');
  if(typeof to!=='string'||!/^\d+$/.test(to)||!recipient||to===clubId||(!ownerTransfer&&(!recipient.owner||!names.has(to))))reject('Укажите ID другого подключённого клуба.');
  if(!accounts.has(account)||!amount||amount>900000000000000||!/^[-a-f0-9]{36}$/i.test(requestId))reject('Проверьте счёт и сумму перевода.');
  const feeBps=ownerTransfer?parseTakingFee(body.feePercent):0;
  if(feeBps===null)reject('Укажите комиссию от 0 до 100%.');
  const fee=takingFeeCents(amount,feeBps);
  const credited=amount-fee;
  const mapping=await require('./api-handlers/telegram-report-webhook').cabinetAccountIds([clubId,to],run);
  const resolveAccount=account.startsWith('payment')?ledgerAccount:mainLedgerAccount;
  function routes(club){
    return [...mapping.get(club)].sort().map(chat=>({
      key:'poker21:telegram-report:'+accounts.get(account)+':'+resolveAccount(chat),club,
      binding:chat==='club-'+club||directAccounts.has(club)?undefined:'poker21:telegram-report:club-chat:'+chat,
      marker:chat==='club-'+club?'poker21:club-cabinet:standalone:'+club:undefined
    }));
  }
  const sources=routes(clubId),targets=[...new Map(routes(to).map(a=>[a.key,a])).values()];
  const [target,...otherTargets]=targets;
  if(sources.some(source=>targets.some(a=>source.key===a.key))||new Set(sources.map(source=>source.key)).size!==sources.length)
    reject('Выбранные клубы используют общий счёт.');
  const transferId='transfer:'+clubId+':'+requestId;
  const entry={transferId,...(ownerTransfer?{actorId:id,manual:true,feeBps,fee,credited}:{}),clubId,to,account,amount,fromName:names.get(clubId)||clubId,toName:names.get(to)||to,at:Date.now()};
  const currency=account.toLowerCase().endsWith('usd')?'$':'₽';
  const label=account.startsWith('payment')?'Реквизиты':'Основной';
  const groups=club=>[...mapping.get(club)].map(ledgerAccount).filter(chat=>/^-[1-9]\d*$/.test(chat));
  const outgoing=groups(clubId),incoming=groups(to),admins=['388008256','5053253480'];
  const groupChats=[...new Set([...outgoing,...incoming])];
  const event={kind:'club-transfer',groupChats,recipients:[...new Set([sender.owner,recipient.owner,...admins].filter(Boolean))],
    currency,fromName:entry.fromName,toName:entry.toName,
    debitViewers:[...outgoing,sender.owner,...admins].filter(Boolean).map(String),
    creditViewers:[...incoming,recipient.owner,...admins].filter(Boolean).map(String),
    text:'Перевод между клубами\n'+entry.fromName+' ('+clubId+') → '+entry.toName+' ('+to+')\n'+label+' · '+(amount/100).toLocaleString('ru-RU')+' '+currency+(ownerTransfer?' · комиссия '+feeBps/100+'% ('+(fee/100).toLocaleString('ru-RU')+' '+currency+') · к зачислению '+(credited/100).toLocaleString('ru-RU')+' '+currency:'')};
  const [status]=await run([['EVAL',move,7,stateKey,'poker21:club-transfers:'+transferId,history,DUE,PREFIX+transferId,history+':'+clubId,history+':'+to,raw,
    JSON.stringify(ownerTransfer?[id,to,account,amount,feeBps]:[id,to,account,amount]),JSON.stringify({sources,target,otherTargets}),amount,entry.at,JSON.stringify(entry),JSON.stringify(event),transferId,credited]]);
  if(status!=='ok')reject(status==='insufficient'?'Недостаточно средств на выбранном счёте.':'Перевод не выполнен. Проверьте данные и повторите.');
  await require('./financial-outbox').drain({budgetMs:2500}).catch(()=>{});
  return {ok:true};
}
async function recentHistory(clubId,read){
  const [records]=await read([['ZREVRANGE',history+':'+clubId,0,9]]);
  return records.map(raw=>{
    const transfer=JSON.parse(raw);
    const outgoing=String(transfer.clubId)===String(clubId);
    const currency=transfer.account.toLowerCase().endsWith('usd')?'usd':'rub';
    const cents=outgoing?-transfer.amount:(transfer.credited??transfer.amount);
    return {label:'Перевод между клубами',entry:{
      after:outgoing?transfer.senderAfter:transfer.recipientAfter,balanceDelta:cents,
      operationId:transfer.transferId,timestamp:new Date(transfer.at).toISOString(),
      actor:transfer.fromName+' → '+transfer.toName,
      comment:transfer.account.startsWith('payment')?'Реквизиты':'Основной баланс',
      [currency]:{action:'adjust',cents}
    }};
  });
}
async function forWeek(week,run){
  const start=Date.parse(week.from+'T06:00:00+03:00');
  const [rows]=await run([['ZREVRANGEBYSCORE',history,'('+(start+7*86400000),start]]);
  return rows.map(row=>JSON.parse(row));
}
// The owner designated this historical fee-free transfer as a deal.
const pentacleSberDealId='transfer:22705583094171:90bd6c75-5fcc-4c1d-8ab6-05103266c6f4';
function isManualDeal(row){
  return row.transferId===pentacleSberDealId || (row.manual===true && row.fee>0);
}
function reportItem(row){
  return {id:row.transferId,status:'confirmed',manual:true,transferDirection:row.fromName+' → '+row.toName,confirmedAt:new Date(row.at).toISOString(),
    currency:row.account.toLowerCase().endsWith('usd')?'usd':'rub',amountCents:row.amount,
    owner:{type:'club',id:row.clubId,name:row.fromName},payer:{type:'club',id:row.to,name:row.toName},
    balanceOperation:{ownerDeltaCents:-row.amount,payerDeltaCents:row.credited??row.amount,feeCents:row.fee??0,ownerFeeCents:0}};
}
module.exports={clubTransferId,post,recentHistory,forWeek,history,isManualDeal,reportItem};
