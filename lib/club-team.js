'use strict';
const referrals=require('./club-referrals');
const credit=require('./club-credit');
const crypto = require('node:crypto');
const {pipeline} = require('./redis');
const {authRequired,parseBody} = require('./api-auth');
const directory=require('../data/union-directory.json');
const latestLeagues=require('../data/union-league-player-tops.json');
const periods=require('../data/union-periods.json').periods;
const rakeArchive=require('../data/union-club-rake-rub.json');
const names=new Map();
const detailed=new Set();
const summaries=new Map();

function addDirectory(rows){
  for(const row of rows){
    const id=String(row.id);
    if(!names.has(id))names.set(id,row.name);
    detailed.add(id);
  }
}
function addSummary(row,start,end,rakeRub){
  const id=String(row.clubId);
  if(!names.has(id))names.set(id,row.club);
  const previous=summaries.get(id);
  if(!previous||previous.period[1]<end)
    summaries.set(id,{summaryOnly:true,name:row.club,rakeRub,activePlayers:row.activePlayers,period:[start,end]});
}
function addLeagues(report){
  for(const league of report?.leagues||[])
    for(const row of league.clubs||[])addSummary(row,report.startDate,report.endDate,row.rakeRub);
}
addDirectory(directory.clubs);
addLeagues(latestLeagues);
for(const period of [...periods].sort((a,b)=>b.endDate.localeCompare(a.endDate))){
  addDirectory(period.directory?.clubs||[]);
  addLeagues(period.leaguePlayerTops);
}
for(const [week,leagues] of Object.entries(rakeArchive).sort(([a],[b])=>b.localeCompare(a))){
  const [start,end]=week.split('_');
  for(const rows of Object.values(leagues))
    for(const row of rows)addSummary(row,start,end,row.rake);
}
const clubs=new Map([...names].sort(([,a],[,b])=>a.localeCompare(b,'ru')));
function clubDirectory(state){
  const directory=new Map([...clubs,...Object.entries(state.clubs).filter(([,c])=>c.customName).map(([id,c])=>[id,c.customName])]);
  for(const id of Object.keys(state.deletedClubs||{}))directory.delete(id);
  return directory;
}
async function cabinetClubName(id){
  const [raw]=await run([['GET',stateKey]]);
  return JSON.parse(raw||'{}').clubs?.[id]?.customName||clubs.get(String(id));
}
const {defaultTakingFeeBps,parseTakingFee,takingFeeCents}=require('./requisite-overview');
async function clubTakingFeeBps(clubId){
  const [raw]=await run([['GET',stateKey]]);
  return JSON.parse(raw||'{}').clubs?.[clubId]?.takingFeeBps??defaultTakingFeeBps;
}
const primaryIssuer=process.env.CLUB_KEY_ISSUER_ID||'388008256';
const issuers = new Set([primaryIssuer, '5053253480']);
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const stateKey = 'poker21:club-cabinet:access:v1';
function fail(message,status=403){throw Object.assign(Error(message),{status});}
function invitationKey(nonce){
  const secret=process.env.TELEGRAM_BOT_TOKEN||process.env.telegram_bot_token||process.env.TELEGRAM_TOKEN||process.env.BOT_TOKEN;
  if(!nonce||!secret)return null;
  return crypto.createHmac('sha256',secret).update('poker21:club-invite:v1:'+nonce).digest().subarray(0,18).toString('base64url');
}
function pendingClubKeys(state,clubId){
  return Object.entries(state.invites).filter(([,i])=>i.clubId===clubId&&i.until>Date.now()).map(([digest,i])=>{
    const key=invitationKey(i.nonce);
    return {target:i.target,key:key&&hash(key)===digest?key:null};
  });
}
function authenticate(req) {
  const initData=String(req.headers['x-telegram-init-data']||'');
  const token=process.env.TELEGRAM_BOT_TOKEN||process.env.telegram_bot_token||process.env.TELEGRAM_TOKEN||process.env.BOT_TOKEN;
  const auth=authRequired({query:{}},{initData},token);
  const age=Date.now()/1000-Number(new URLSearchParams(initData).get('auth_date'));
  if(!auth.ok || !auth.identity.rawInitData || !Number.isFinite(age) || age< -60 || age>86400) fail('Откройте кабинет заново в Telegram.',401);
  return {id:String(auth.identity.id), username:login(auth.identity.telegramUsername), displayName:[auth.identity.firstName,auth.identity.lastName].filter(Boolean).join(" "),
    signedAt:Number(new URLSearchParams(auth.identity.rawInitData).get('auth_date')),
    startParam:new URLSearchParams(auth.identity.rawInitData).get('start_param')};
}
function login(value) {
  const name=String(value||'').trim().replace(/^@/, '').toLowerCase();
  return /^[a-z][a-z0-9_]{0,31}$/.test(name)?'@'+name:'';
}
function memberLabel(club,user){
  return login(club.names?.[user])||'Логин не указан';
}
function syncMemberLogin(state,id,username){
  let changed=false;
  for(const club of Object.values(state.clubs)){
    if(!role(club,id)||(club.names?.[id]||'')===username)continue;
    club.names ||= {};
    if(username)club.names[id]=username;else delete club.names[id];
    changed=true;
  }
  return changed;
}
function role(club,id){return club?.owner===id?'owner':club?.staff?.includes(id)?'staff':'';}
const reportOwners=new Set(['388008256','5053253480']);
const requisitesTransferClubs=new Set(['680649','758417']);
function canTransferToRequisites(userId,clubId){
  return userId===primaryIssuer&&requisitesTransferClubs.has(clubId);
}
function miniAppInviteUrl(id) {
  const base=[process.env.TELEGRAM_MINI_APP_LINK,process.env.MINI_APP_URL].find(link=>/^https:\/\/t\.me\//i.test(link||''));
  const url=new URL(base||'https://t.me/poker21app_bot/start');
  url.searchParams.delete('startapp');
  if(!reportOwners.has(id))url.searchParams.set('startapp','cabinet_ref_'+id);
  return url.href;
}
function describe(state,id) {
  const directory=clubDirectory(state);
  const roster=c=>[c.owner,...c.staff].filter(Boolean).map(user=>({
    id:user,label:memberLabel(c,user),role:c.owner===user?'owner':'staff'
  }));
  const memberships=Object.entries(state.clubs).filter(([,c])=>role(c,id)).map(([clubId,c])=>({
    clubId,transferId:require('./club-transfers').clubTransferId(clubId),name:directory.get(clubId)||clubId,role:role(c,id),members:roster(c)
  }));
  return {memberships,miniAppInviteUrl:miniAppInviteUrl(id),canInspectClubs:reportOwners.has(id),canRenameClub:id===primaryIssuer,...(issuers.has(id)?{directory:Array.from(directory,([clubId,name])=>({
    clubId,name,custom:!clubs.has(clubId),creditCents:state.clubs[clubId]?.creditCents??null,takingFeeBps:state.clubs[clubId]?.takingFeeBps??defaultTakingFeeBps,members:state.clubs[clubId]?roster(state.clubs[clubId]):[]
  }))}:{})};
}
function change(state,id,body,identity={}) {
  for(const [key,i] of Object.entries(state.invites)) if(i.until<=Date.now()) delete state.invites[key];
  if(body.action==='delete-club'){
    if(!reportOwners.has(id))fail('Раздел доступен владельцу.');
    const clubId=String(body.clubId), club=state.clubs[clubId];
    if(!Object.hasOwn(state.clubs,clubId))fail('Клуб не найден.',404);
    state.deletedClubs ||= {};
    state.deletedClubs[clubId]=true;
    state.blockedUsers ||= {};
    for(const user of [club.owner,...club.staff]){
      if(user&&!reportOwners.has(user))state.blockedUsers[user]=true;
    }
    for(const [key,invite] of Object.entries(state.invites)){
      if(invite.clubId===clubId)delete state.invites[key];
    }
    delete state.clubs[clubId];
    return {};
  }
  if(state.deletedClubs?.[body.clubId])fail('Клуб удалён.');
  if(['create-club','rename-club'].includes(body.action)){
    const rename=body.action==='rename-club';
    if(rename?id!==primaryIssuer:!issuers.has(id))fail('Нет доступа к изменению справочника клубов.');
    const name=typeof body.name==='string'?body.name.trim().replace(/\s+/g,' '):'';
    if(!name||name.length>80)fail('Введите название клуба до 80 символов.',400);
    const normalize=value=>value.normalize('NFKC').replace(/\s+/g,' ').trim().toLocaleLowerCase('ru');
    const directory=clubDirectory(state);
    if(rename&&!directory.has(body.clubId))fail('Клуб не найден.',404);
    for(const [clubId,existing] of directory){
      if(normalize(existing)!==normalize(name))continue;
      if(!rename)return {selectedClubId:clubId,existing:true};
      if(clubId!==body.clubId)fail('Клуб с таким названием уже есть.',409);
    }
    if(rename){
      state.clubs[body.clubId] ||= {owner:null,staff:[]};
      state.clubs[body.clubId].customName=name;
      return {selectedClubId:body.clubId};
    }
    let clubId;
    do{clubId=String(crypto.randomInt(10000000000000,99999999999999));}while(directory.has(clubId)||state.clubs[clubId]);
    state.clubs[clubId]={owner:null,staff:[],customName:name};
    return {selectedClubId:clubId};
  }
  if(body.action==='activate'){
    const digest=hash(String(body.key||'').trim()), i=state.invites[digest];
    if(!i)fail('Ключ не найден. Проверьте, что скопировали его целиком. Если ключ уже использован или прошло больше 24 часов, запросите новый.');
    if(i.target!==id && !(identity.username && i.target===identity.username))fail('Ключ выписан на другой Telegram-аккаунт. Переключите аккаунт или попросите организатора выписать новый ключ на ваш Telegram ID.');
    if(i.target.startsWith('@') && !(identity.signedAt>=i.issuedAt))fail('Откройте кабинет заново в Telegram, чтобы подтвердить текущий логин.');
    if(!issuers.has(i.by))fail('Запросите новый ключ у организатора.');
    const c=state.clubs[i.clubId];
    if(i.role==='owner'){
      c.owner=id;c.staff=c.staff.filter(s=>s!==id);
      for(const [k,v] of Object.entries(state.invites))if(v.clubId===i.clubId && v.role==='owner')delete state.invites[k];
    }else{
      if(c.owner===id)fail('Вы уже владелец клуба.');
      if(!c.staff.includes(id))c.staff.push(id);
    }
    c.names ||= {};
    if(identity.username)c.names[id]=identity.username;
    delete state.invites[digest];return {};
  }
  const clubId=String(body.clubId||''),rawTarget=String(body.target||'').trim(),action=body.action;
  const target=/^[1-9]\d{0,15}$/.test(rawTarget)?rawTarget:login(rawTarget);
  if(!(clubs.has(clubId)||state.clubs[clubId]?.customName)||!target)fail('Проверьте клуб и логин Telegram.',400);
  const c=state.clubs[clubId];
  if(!issuers.has(id)||!['owner','staff','revoke'].includes(action))fail('Доступом управляет организатор.');
  const creditCents=credit.parse(body.credit);
  if(action!=='revoke'&&creditCents===null)fail('Укажите кредитный лимит в рублях. Для работы без кредита введите 0.',400);
  const takingFeeBps=body.takingFee===undefined?c?.takingFeeBps??defaultTakingFeeBps:parseTakingFee(body.takingFee);
  if(action!=='revoke'&&takingFeeBps===null)fail('Укажите комиссию от 0 до 100% с точностью до двух знаков.',400);
  if(action==='staff' && c?.staff.includes(target))fail('Менеджер уже подключён.',409);
  for(const [k,v] of Object.entries(state.invites))if(v.clubId===clubId && (action==='owner'?v.role==='owner':v.role==='staff'&&v.target===target))delete state.invites[k];
  if(action==='revoke'){if(c){c.staff=c.staff.filter(s=>s!==target);if(c.owner===target)c.owner=null;if(c.names)delete c.names[target];}return {};}
  state.clubs[clubId] ||= {owner:null,staff:[]};
  state.clubs[clubId].creditCents=creditCents;
  state.clubs[clubId].takingFeeBps=takingFeeBps;
  if(body.requestId!==undefined&&!/^[a-f0-9-]{36}$/i.test(body.requestId))fail('Некорректный номер запроса.',400);
  const nonce=crypto.randomBytes(24).toString('base64url');
  const key=invitationKey(nonce)||crypto.randomBytes(18).toString('base64url');
  state.invites[hash(key)]={nonce,requestId:body.requestId,clubId,target,role:action,by:id,issuedAt:Math.floor(Date.now()/1000),until:Date.now()+86400000};
  return {key};
}
async function run(commands){
  const rows=await pipeline(commands,{throwOnError:true,context:'club-cabinet'});
  if(!rows || rows.length!==commands.length || rows.some(r=>r.error))throw Error('Storage unavailable');
  return rows.map(r=>r.result);
}
const latestRequisitesBroadcastKey='poker21:club-cabinet:latest-requisites-broadcast';
async function requisitesBroadcastStatus(){
  const [eventKey]=await run([['GET',latestRequisitesBroadcastKey]]);
  if(!eventKey)return null;
  const [[raw,snapshot]]=await run([['MGET',eventKey,eventKey+':targets']]);
  if(!raw)return null;
  const {createdAt}=JSON.parse(raw);
  if(!snapshot)return {createdAt,total:null};
  const targets=JSON.parse(snapshot);
  const status={createdAt,total:targets.length,sent:0,skipped:0,retrying:0,pending:0};
  for(let start=0;start<targets.length;start+=40){
    const keys=targets.slice(start,start+40).map(id=>eventKey+':recipient:'+id);
    const [rows]=await run([['MGET',...keys.flatMap(key=>[key,key+':skipped',key+':error'])]]);
    keys.forEach((_,i)=>{
      const [sent,skipped,error]=rows.slice(i*3,i*3+3);
      status[sent?'sent':skipped?'skipped':error?'retrying':'pending']++;
    });
  }
  return status;
}
async function withdrawalRequest(action,clubId,userId,item,receipt,notice,account,splitOptions={}){
  const key=process.env.POKER21_WITHDRAWALS_SYNC_KEY;
  if(!key)fail('Связь с реестром выводов не настроена.',503);
  const response=await fetch('https://poker-app-ebon.vercel.app/api/poker21-withdrawals',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
    headers:{'Content-Type':'application/json','Authorization':'Bearer '+key},
    body:JSON.stringify({action,clubId,userId,item,receipt,notice,account,...splitOptions})
  });
  if(!response.ok){
    const detail=await response.json().catch(()=>({}));
    fail(detail.error||'Реестр выводов временно недоступен.',[400,403,409].includes(response.status)?response.status:503);
  }
  return response.json();
}
async function queueClaimNotice(notice){
  const outbox=require('./financial-outbox');
  const kind=['withdrawal-paid','withdrawal-cancelled','withdrawal-extended','withdrawal-expired'].includes(notice.kind)?notice.kind:'withdrawal-claim';
  const id=kind+':'+notice.id;
  const [original]=kind==='withdrawal-claim'?[]:await run([['GET',outbox.PREFIX+'withdrawal-claim:'+notice.id]]);
  const booking=JSON.parse(original||'{}');
  const event={kind,details:booking.details||notice.details,contactId:booking.contactId||notice.contactId,expiresAt:notice.expiresAt,reservationId:notice.id,hasReceipt:notice.hasReceipt===true,club:await cabinetClubName(notice.clubId)||notice.clubId,clubId:notice.clubId,amountCents:notice.amountCents};
  await run([['EVAL',`
    if not redis.call('GET',KEYS[1]) then
      redis.call('ZADD',KEYS[2],0,ARGV[1])
      redis.call('SET',KEYS[1],ARGV[2])
    end
    return 1
  `,2,outbox.PREFIX+id,outbox.DUE,id,JSON.stringify(event)]]);
  if(kind==='withdrawal-paid'&&notice.hasReceipt&&/^[1-9]\d*$/.test(notice.sender)){
    const senderId='sender-withdrawal:'+notice.id;
    const senderEvent={kind:'sender-receipt',sender:notice.sender,owner:'Два Туза',amount:(notice.amountCents/100).toLocaleString('ru-RU')+' ₽',
      confirmation:'withdrawal-daily:'+notice.id,reservationId:notice.id};
    await run([['EVAL',"if redis.call('SET',KEYS[1],ARGV[1],'NX') then redis.call('ZADD',KEYS[2],0,ARGV[2]) end return 1",
      2,outbox.PREFIX+senderId,outbox.DUE,JSON.stringify(senderEvent),senderId]]);
  }
  await withdrawalRequest('ack-claim-notice',undefined,undefined,undefined,undefined,notice);
  return id;
}
async function canConfirmWithdrawal(userId){
  if(reportOwners.has(userId))return true;
  const [raw]=await run([['GET',stateKey]]);
  return Boolean(role(JSON.parse(raw||'{}').clubs?.['758417'],userId));
}
async function confirmWithdrawal(userId,reservationId){
  if(!await canConfirmWithdrawal(userId))fail('Доступ к подтверждению закрыт.');
  return withdrawalRequest('telegram-confirm','758417',userId,reservationId);
}
async function withdrawalReceipt(id){
  const result=await withdrawalRequest('notice-receipt',undefined,undefined,id);
  return result.receipt;
}
async function reportClubDirectory(){
  const [raw]=await run([['GET',stateKey]]);
  return clubDirectory(JSON.parse(raw||'{"clubs":{}}'));
}
async function dailyDealsEvent(confirmedAt,history){
  const {DAY_MS,dealDayStart}=require('./club-deal-day');
  const start=dealDayStart(confirmedAt);
  const end=start+DAY_MS;
  const {confirmedDeals}=require('./club-week-deals');
  const rows=[],clubRows=[];
  const [items,directory]=await Promise.all([savedDealItems(),reportClubDirectory()]);
  const deals=confirmedDeals(items,history,directory);
  for(const deal of deals){
    if(!(deal.at>=start&&deal.at<end))continue;
    const entry={linkId:deal.id,payer:deal.payer,receiver:deal.owner,amount:deal.amount,currency:deal.currency,time:deal.at};
    (deal.withdrawal?rows:clubRows).push(entry);
  }
  rows.sort((a,b)=>a.time-b.time);
  return {kind:'withdrawal-daily',confirmedAt,dayStartedAt:start,rows,clubRows};
}
async function todayDeals(userId){
  if(!reportOwners.has(String(userId)))return [];
  const now=Date.now();
  const {credits}=await withdrawalRequest('confirmed-withdrawals');
  const event=await dailyDealsEvent(now,credits);
  const heading='Сделки за '+new Date(event.dayStartedAt).toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow'})+' · 06:00–06:00 МСК';
  if(!event.rows.length&&!event.clubRows.length)return [heading+'\nЗавершённых сделок пока нет.'];
  const rows=[...event.rows,...event.clubRows].sort((a,b)=>a.time-b.time);
  const parts=[],totals=new Map(),format=(c,currency)=>(c/100).toLocaleString('ru-RU',{minimumFractionDigits:2})+(currency==='usd'?' $':' ₽');
  for(let offset=0;offset<rows.length;offset+=12){
    const lines=[heading],buttons=[];
    for(const [i,r] of rows.slice(offset,offset+12).entries()){
      const time=new Date(r.time).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'}),n=offset+i+1;
      lines.push(n+'. '+time+' · '+r.payer+' → '+(r.receiver||'Два туза')+' · '+format(r.amount,r.currency));
      const currency=r.currency||'rub';totals.set(currency,(totals.get(currency)||0)+r.amount);
      buttons.push([{text:'Открыть сделку №'+n+' · '+time,url:require('./requisite-widget').dealUrl(r.linkId)}]);
    }
    if(offset+12>=rows.length)lines.push('Итого: '+[...totals].map(([currency,c])=>format(c,currency)).join(' + '));
    parts.push({text:lines.join('\n'),reply_markup:{inline_keyboard:buttons}});
  }
  return parts;
}
async function weekDeals(userId,previous=false,selection){
  if(!reportOwners.has(String(userId)))return [];
  const [items,{credits},directory]=await Promise.all([savedDealItems(),withdrawalRequest('confirmed-withdrawals'),reportClubDirectory()]);
  const now=Date.now();
  const report=require('./club-week-deals');
  const start=report.reportStart(now,previous,selection);
  if(!Number.isSafeInteger(start)||start<0||start>now)return [];
  const transfers=require('./club-transfers');
  const rows=await transfers.forWeek({from:new Date(start).toISOString().slice(0,10)},run);
  return report.messages(items.concat(rows.filter(transfers.isManualDeal).map(transfers.reportItem)),credits,directory,now,previous,selection);
}
async function queueDailyDeals(credit,history){
  const {PREFIX,DUE}=require('./financial-outbox');
  const event=await dailyDealsEvent(credit.confirmedAt,history);
  if(!event.rows.length)throw Error('Не найдены подтверждённые сделки за день');
  const [original]=await run([['GET',PREFIX+'withdrawal-claim:'+credit.id]]);
  event.contactId=JSON.parse(original||'{}').contactId;
  event.reservationId=credit.id;
  event.clubId=credit.clubId;
  event.confirmedDeal={payer:await cabinetClubName(credit.clubId)||credit.clubId,amount:credit.amountCents};
  const id='withdrawal-daily:'+credit.id;
  const groupId='withdrawal-group:'+credit.id;
  const groups=await require('./api-handlers/telegram-report-webhook').dealClubGroups([credit.clubId,'758417'],run);
  const [posted]=await run([['GET','poker21:telegram-report:payment-details:deposit-'+credit.id]]);
  const item=JSON.parse(posted||'null');
  const groupEvent=item&&item.status==='confirmed'&&{kind:'withdrawal-group',groupChats:{payer:groups.get(String(credit.clubId))||[],owner:groups.get('758417')||[]},
    item,ownerAfter:item.ownerAfter,payerAfter:item.payerAfter};
  await run([['EVAL',`
    if redis.call('EXISTS',KEYS[1])==0 then
      redis.call('ZADD',KEYS[2],ARGV[3],ARGV[1])
      redis.call('SET',KEYS[1],ARGV[2])
    end
    if ARGV[5]~='null' and redis.call('SET',KEYS[3],ARGV[5],'NX') then
      redis.call('ZADD',KEYS[2],ARGV[3],ARGV[4])
    end
    return 1
  `,3,PREFIX+id,DUE,PREFIX+groupId,id,JSON.stringify(event),credit.confirmedAt,groupId,JSON.stringify(groupEvent||null)]]);
  const outbox=require('./financial-outbox');
  await outbox.drain({eventId:id,budgetMs:8000});
  if(groupEvent)await outbox.drain({eventId:groupId,budgetMs:8000});
}
async function settleWithdrawalCredits(clubId){
  if(!process.env.POKER21_WITHDRAWALS_SYNC_KEY)return;
  const {credits}=await withdrawalRequest('pending-credits',clubId);
  const service=require('./api-handlers/telegram-report-webhook');
  let history;
  for(const credit of credits){
    try{
      await service.creditDepositWithdrawal(credit,run);
      history ||= (await withdrawalRequest('confirmed-withdrawals')).credits;
      await queueDailyDeals(credit,history);
      await withdrawalRequest('ack-credit',undefined,undefined,credit.id);
    }catch(error){console.error('withdrawal-credit',credit.id,error.message);}
  }
}
async function recoverClaimNotices(){
  if(!process.env.POKER21_WITHDRAWALS_SYNC_KEY)return;
  await settleWithdrawalCredits();
  await recoverBookingNotices();
}
async function recoverBookingNotices(){
  if(!process.env.POKER21_WITHDRAWALS_SYNC_KEY)return;
  const {notices}=await withdrawalRequest('pending-claim-notices');
  for(const notice of notices){
    const eventId=await queueClaimNotice(notice);
    await require('./financial-outbox').drain({eventId,budgetMs:8000});
  }
}
async function withdrawalOperation(action,clubId,id,item,receipt,chatId,splitOptions){
          const account=action==='take'?await require('./api-handlers/telegram-report-webhook').withdrawalAccount(clubId,chatId,run):undefined;
          const options=action==='take'?{...splitOptions,takingFeeBps:await clubTakingFeeBps(clubId)}:splitOptions;
          const result=await withdrawalRequest(action,clubId,id,item,receipt,undefined,account,options);
          if(result.notice){
            try{
              const eventId=await queueClaimNotice(result.notice);
              await require('./financial-outbox').drain({eventId,budgetMs:8000});
            }catch(error){console.error('withdrawal-claim-notice',error.message);}
          }
  return result;
}
async function widgetAccount(id){
  const [raw]=await run([['GET',stateKey]]);
  const memberships=Object.entries(JSON.parse(raw||'{}').clubs||{}).filter(([,c])=>role(c,id));
  if(!memberships.length)return null;
  if(memberships.length>1)return {needsSelection:true};
  const clubId=memberships[0][0];
  const registry=await require('./api-handlers/telegram-report-webhook').cabinetRequisites(clubId,id,{action:'list'});
  if(!registry.chatId)return {needsSelection:true};
  return {clubId,chatId:registry.chatId,items:registry.items};
}
function widgetTakeToken(account,item){
  return hash(JSON.stringify([account.clubId,account.chatId,item.id,item.amount,item.number,item.bank])).slice(0,32);
}
async function widgetOffers(id){
  const account=await widgetAccount(id);
  if(!account)return {items:[],keyRequired:true};
  const offers=await openRequisites();
  if(!account.needsSelection){
    const native=new Set(account.items.filter(row=>!row.mine&&!row.taker).map(row=>row.id));
    for(const item of offers.items){
      const ownWithdrawal=item.id.startsWith('withdrawal:')&&account.clubId==='758417';
      if(!item.bookingPaused&&!item.minimumCents&&!ownWithdrawal&&(item.id.startsWith('withdrawal:')||native.has(item.id)))item.takeToken=widgetTakeToken(account,item);
    }
  }
  return offers;
}
async function widgetTake(id,token){
  const account=await widgetAccount(id);
  if(!account)fail('Подключите ключ клуба, чтобы видеть реквизиты.',403);
  if(account.needsSelection)fail('Выберите клуб в кабинете.');
  const {items}=await openRequisites();
  const item=items.find(row=>widgetTakeToken(account,row)===token);
  if(!item)fail('Заявка изменилась. Обновите список.',409);
  if(item.bookingPaused)fail('Бронирование на паузе до 06:00 МСК.',409);
  if(item.id.startsWith('withdrawal:')){
    const result=await withdrawalOperation('take',account.clubId,id,item.id.slice(11),undefined,account.chatId);
    return 'withdrawal:'+result.notice.id;
  }
  await require('./api-handlers/telegram-report-webhook').cabinetRequisites(account.clubId,id,{action:'take',chatId:account.chatId,item:item.id});
  return item.id;
}
function guestOffers({items,withdrawalError}){
  return {items:items.map(({id,bank,amount,currency,bookingPaused})=>({id,bank,amount,currency,bookingPaused})),withdrawalError};
}
async function openRequisites(){
      const items=await require('./api-handlers/telegram-report-webhook').openRequisites();
      let withdrawalError=false;
      try{
        const withdrawals=await withdrawalRequest('list','758417','0');
        for(const row of withdrawals.items)if(!row.taker)items.push({id:row.id,bookingPaused:row.bookingPaused,number:row.number,bank:row.bank,amount:row.amount,minimumCents:row.minimumCents||0,currency:'rub'});
      }catch{withdrawalError=true;}
  return {items,withdrawalError};
}
async function savedDealItems(){
  const prefix='poker21:telegram-report:payment-details:',keys=new Set();
  let cursor='0';
  do{
    const [page]=await run([['SCAN',cursor,'MATCH',prefix+'*','COUNT','500']]);
    cursor=String(page[0]);for(const key of page[1])if(key!==prefix+'index')keys.add(key);
  }while(cursor!=='0');
  const all=[...keys],items=[];
  for(let n=0;n<all.length;n+=100){
    const [values]=await run([['MGET',...all.slice(n,n+100)]]);
    for(const value of values)if(value)items.push(JSON.parse(value));
  }
  return items;
}
async function attachSettlementTotals(activity,visible,items,credits,range,read){
  const byClub=new Map(visible.map(({id},index)=>{
    const totals={rub:{delta:0,fee:0,referral:0,referralReceived:0,debits:0,credits:0},usd:{delta:0,fee:0,referral:0,referralReceived:0,debits:0,credits:0}};
    activity[index].settlement=totals;
    return [String(id),totals];
  }));
  function recordReferral(source,currency,entry){
    if(!Number.isSafeInteger(entry.credit)||!entry.credit)return;
    source.referral+=entry.credit;
    // Attribute to the recipient recorded at settlement, even after a rule change.
    const recipient=byClub.get(String(entry.parent??entry.clubId))?.[currency];
    if(recipient)recipient.referralReceived+=entry.credit;
  }
  const pending=[];
  const posted=new Map(items.filter(i=>i.reservationId).map(i=>[String(i.reservationId),i]));
  function add(item,at){
    if(item.status!=='confirmed'||(range&&!(at>=range.start&&at<range.end)))return;
    const currency=item.currency||'rub';
    const op=item.balanceOperation;
    for(const side of ['owner','payer']){
      const party=item[side];
      const totals=party?.type!=='union'&&byClub.get(String(party?.id))?.[currency];
      if(!totals)continue;
      const delta=op?.[side+'DeltaCents'];
      if(!Number.isSafeInteger(delta)){totals.incomplete=true;continue;}
      totals.delta+=delta;
      // Legacy postings may omit the fee split. Recover it from the actual signed posting.
      const gross=side==='owner'?-item.amountCents:item.amountCents;
      const fee=Number.isSafeInteger(item.amountCents)?gross-delta:
        (side==='owner'?op.ownerFeeCents??op.feeCents:op.feeCents);
      if(Number.isSafeInteger(fee))totals.fee+=fee;
      else totals.feeIncomplete=true;
      if(delta<0)totals.debits+=delta;
      else totals.credits+=delta;
      if(side==='payer'){
        if(item.referral)recordReferral(totals,currency,item.referral);
        else if(item.reservationId)pending.push({id:item.id,totals,currency});
      }
    }
  }
  for(const item of items){
    if(!item.id.startsWith('deposit-')&&!item.reservationId)add(item,Date.parse(item.confirmedAt));
  }
  for(const c of credits){
    const item=posted.get(String(c.id));
    if(item)add(item,Number(c.confirmedAt));
    else if(!range||(c.confirmedAt>=range.start&&c.confirmedAt<range.end)){
      for(const id of [String(c.clubId),'758417'])if(byClub.has(id))byClub.get(id).rub.incomplete=true;
    }
  }
  // Earlier withdrawal postings stored the actual referral credit only in the outbox.
  for(let i=0;i<pending.length;i+=100){
    const batch=pending.slice(i,i+100);
    const [values]=await read([['MGET',...batch.map(r=>'poker21:financial-outbox:referral-credit:'+r.id)]]);
    values.forEach((value,j)=>{if(value)recordReferral(batch[j].totals,batch[j].currency,JSON.parse(value));});
  }
}
function publicClubActivity(connected,items,credits,range,withdrawalPublications=[],withJournal=false,roster=null){
  const includes=timestamp=>{
    if(!range)return true;
    const at=typeof timestamp==='number'?timestamp:Date.parse(timestamp);
    return at>=range.start&&at<range.end;
  };
  const feeByClub=new Map(connected.map(c=>[c.id,c.takingFeeBps]));
  const activity=new Map(connected.map(({id,name})=>[id,{name,netAfterFeeCents:{rub:0,usd:0},placed:0,taken:0,placedCents:{rub:0,usd:0},takenCents:{rub:0,usd:0},placedCompleted:0,takenCompleted:0,placedCompletedCents:{rub:0,usd:0},takenCompletedCents:{rub:0,usd:0}}]));
  if(withJournal)for(const club of activity.values())club.journal=[];
  const members=new Map();
  function memberRow(label){
    return {label,takenCompleted:0,placedCompleted:0,takenCompletedCents:{rub:0,usd:0},placedCompletedCents:{rub:0,usd:0}};
  }
  if(roster){
    for(const id of new Set([roster.owner,...(roster.staff||[])].filter(Boolean))){
      const title=id===roster.owner?'Владелец':'Менеджер';
      members.set(String(id),memberRow(title+' · '+(login(roster.names?.[id])||'ID '+id)));
    }
  }
  function record(club,label,time,cents,currency,item,side,credit){
    if(roster){
      const actor=side==='payer'
        ? credit?.actors?.payment?.id||item?.paymentActor?.id||credit?.actors?.booking?.id||item?.bookingActor?.id
        : credit?.actors?.publication?.id||item?.publicationActor?.id||item?.createdBy;
      const id=String(actor||'').replace(/^tg_/,'');
      const key=members.has(id)?id:id?'other':'unknown';
      if(!members.has(key))members.set(key,{...memberRow(id?'Вне текущего состава':'Без установленного автора'),unattributed:!id});
      const row=members.get(key),field=side==='payer'?'takenCompleted':'placedCompleted';
      row[field]++;
      row[field+'Cents'][currency]+=Math.abs(cents);
    }
    if(withJournal)club.journal.push({label,at:typeof time==='number'?time:Date.parse(time),cents,currency,sent:side==="payer",balanceDealId:item?.id,side,after:item?.[side+"After"],balanceDelta:item?.balanceOperation?.[side+"DeltaCents"]});
  }
  const publications=new Set();
  const withdrawalIds=new Set(credits.map(credit=>String(credit.id)));
  for(const item of items){
    // Withdrawal ledger entries are transfers, separate from published requisites.
    if(!item.id||item.id.startsWith('deposit-')||withdrawalIds.has(String(item.reservationId)))continue;
    const owner=activity.get(String(item.owner?.id));
    const publication=item.publicationId||item.id;
    const currency=item.currency==='usd'?'usd':'rub';
    const amount=Number.isSafeInteger(item.amountCents)&&item.amountCents>0?item.amountCents:0;
    if(owner&&item.owner.type!=='union'&&includes(item.createdAt)){
      if(!publications.has(publication)){
        publications.add(publication);
        owner.placed++;
      }
      owner.placedCents[currency]+=amount;
    }
    const payer=activity.get(String(item.payer?.id));
    if(payer&&item.payer.type!=='union'&&['claimed','awaiting_receipt','paid','confirmed'].includes(item.status)&&includes(item.claimedAt||item.receiptRequestedAt||item.paidAt||item.confirmedAt)){
      payer.taken++;
      payer.takenCents[currency]+=amount;
    }
    if(item.status==='confirmed'&&includes(item.confirmedAt)){
      if(owner&&item.owner.type!=='union'){
        owner.netAfterFeeCents[currency]+=item.balanceOperation?.ownerDeltaCents??-amount;
        owner.placedCompleted++;
        owner.placedCompletedCents[currency]+=amount;
        record(owner,'Получено',item.confirmedAt,-amount,currency,item,'owner');
      }
      if(payer&&item.payer.type!=='union'){
        payer.netAfterFeeCents[currency]+=item.balanceOperation?.payerDeltaCents??amount;
        payer.takenCompleted++;
        payer.takenCompletedCents[currency]+=amount;
        record(payer,'Отправлено',item.confirmedAt,amount,currency,item,'payer');
      }
    }
  }
  const house=activity.get('758417');
  if(house){
    for(const offer of withdrawalPublications){
      if(!offer.id||publications.has(offer.id)||!Number.isSafeInteger(offer.amountCents)||
        offer.amountCents<=0||!includes(offer.createdAt))continue;
      publications.add(offer.id);
      house.placed++;
      house.placedCents.rub+=offer.amountCents;
    }
  }
  const posted=new Map(items.filter(item=>item.reservationId).map(item=>[String(item.reservationId),item]));
  for(const credit of credits){
    const payer=activity.get(String(credit.clubId));
    if(!Number.isSafeInteger(credit.amountCents)||credit.amountCents<=0||!includes(Number(credit.confirmedAt)))continue;
    if(posted.get(String(credit.id))?.status==='voided')continue;
    if(payer){
      payer.taken++;
      payer.takenCents.rub+=credit.amountCents;
    }
    const operation=posted.get(String(credit.id))?.balanceOperation;
    if(payer){
      payer.netAfterFeeCents.rub+=operation?.payerDeltaCents??(credit.amountCents-takingFeeCents(credit.amountCents,credit.takingFeeBps??feeByClub.get(String(credit.clubId))));
      payer.takenCompleted++;
      payer.takenCompletedCents.rub+=credit.amountCents;
      record(payer,'Вывод отправлен',Number(credit.confirmedAt),credit.amountCents,'rub',posted.get(String(credit.id)),'payer',credit);
    }
    if(house){
      house.netAfterFeeCents.rub+=operation?.ownerDeltaCents??-credit.amountCents;
      house.placedCompleted++;
      house.placedCompletedCents.rub+=credit.amountCents;
      record(house,'Вывод проведён',Number(credit.confirmedAt),-credit.amountCents,'rub',posted.get(String(credit.id)),'owner',credit);
    }
  }
  return [...activity.values()].map(club=>({
    ...club,
    ...(roster?{members:[...members.values()]}:{}),
    completed:club.placedCompleted+club.takenCompleted,
    completedCents:{
      rub:club.placedCompletedCents.rub+club.takenCompletedCents.rub,
      usd:club.placedCompletedCents.usd+club.takenCompletedCents.usd,
    },
  }));
}
function journalActors(club, steps){
  return steps.flatMap(([action, actor])=>{
    const id=String(actor?.id||'').replace(/^tg_/,'');
    if(!/^[1-9]\d*$/.test(id))return [];
    const memberRole=role(club,id);
    return [{id,action,role:memberRole||'participant',label:login(actor.username)||login(club.names?.[id])||actor.name||'ID '+id}];
  });
}
function networkDealTotals(items,credits){
  const summary={count:0,rub:0,usd:0};
  for(const deal of require('./club-week-deals').confirmedDeals(items,credits,clubs)){
    summary.count++;
    summary[deal.currency==='usd'?'usd':'rub']+=deal.amount;
  }
  return summary;
}
let networkTotalsCache;
function publicNetworkTotals(){
  const now=Date.now();
  if(networkTotalsCache&&now<networkTotalsCache.expires)return networkTotalsCache.result;
  const result=Promise.all([savedDealItems(),withdrawalRequest('confirmed-withdrawals')])
    .then(([items,{credits}])=>networkDealTotals(items,credits));
  networkTotalsCache={expires:now+60000,result};
  return result;
}
async function handler(req,res){
  res.setHeader('Cache-Control','private, no-store');
  try{
    if(req.method!=='POST')return res.status(405).end();
    const body=parseBody(req);
    if(body.action==='network-deal-totals')return res.json(await publicNetworkTotals());
    if(body.action==='deposit-club-deals'){
      const key=process.env.POKER21_WITHDRAWALS_SYNC_KEY;
      if(!key||req.headers.authorization!=='Bearer '+key)return res.status(403).end();
      const {start,end}=body;
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<=start||end-start>366*86400000)
        fail('Некорректный период сделок.',400);
      const deals=[];
      for(const item of await savedDealItems()){
        if(item.status!=='confirmed'||item.id?.startsWith('deposit-')||item.reservationId)continue;
        const at=Date.parse(item.confirmedAt);
        if(!(at>=start&&at<end)||!Number.isSafeInteger(item.amountCents)||item.amountCents<=0)continue;
        const taken=item.payer?.type!=='union'&&String(item.payer?.id)==='758417';
        const provided=item.owner?.type!=='union'&&String(item.owner?.id)==='758417';
        if(taken===provided)continue;
        const club=taken?item.owner:item.payer;
        if(!club?.id)continue;
        deals.push({id:item.id,clubId:String(club.id),clubName:club.name,at,
          amount:item.amountCents,currency:item.currency==='usd'?'usd':'rub',
          direction:taken?'sent':'received',actorId:item.confirmationActor?.id||item.paymentActor?.id||''});
      }
      return res.json({deals});
    }
    if(['connected-clubs','public-club-list','own-club-activity'].includes(body.action)){
      const key=process.env.POKER21_WITHDRAWALS_SYNC_KEY;
      if(body.action==='connected-clubs'&&(!key||req.headers.authorization!=='Bearer '+key))return res.status(403).end();
      const [raw]=await run([['GET',stateKey]]);
      const state=JSON.parse(raw||'{}'),directory=clubDirectory(state);
      const connected=Object.entries(state.clubs||{}).filter(([,club])=>club.owner||club.staff?.length)
        .map(([id])=>({id,name:directory.get(id)||id})).sort((a,b)=>a.name.localeCompare(b.name,'ru'));
      if(body.action==='connected-clubs')return res.json({clubs:connected});
      const own=body.action==='own-club-activity';
      let userId;
      if(own)userId=authenticate(req).id;
      else if(req.headers['x-telegram-init-data']){
        try{userId=authenticate(req).id;}catch(error){if(error.status!==401)throw error;}
      }
      const clubId=String(body.clubId||'');
      if(own&&!role(state.clubs?.[clubId],userId))fail('Статистика доступна участникам своего клуба.',403);
      const visible=own?[{id:clubId,name:directory.get(clubId)||clubId}]
        :connected.filter(({name})=>name.trim().toLowerCase()!=='тест');

      if(!own&&!reportOwners.has(userId))return res.json({clubs:visible.map(club=>club.name)});
      const period=body.period??(own?'current-week':'all');
      if(!['current-week','previous-week','all'].includes(period))fail('Выберите период активности клубов.',400);
      const {DAY_MS,dealWeekStart}=require('./club-deal-day');
      const now=Date.now(),monday=dealWeekStart(now),week=7*DAY_MS;
      const range=period==='all'?null:period==='current-week'
        ?{start:monday,end:monday+week}:{start:monday-week,end:monday};
      const roster=own&&(role(state.clubs[clubId],userId)==='owner'||reportOwners.has(userId))?state.clubs[clubId]:null;
      const [items,withdrawals]=await Promise.all([
        savedDealItems(),
        withdrawalRequest('confirmed-withdrawals',undefined,undefined,undefined,undefined,undefined,undefined,{includePublications:true,includeActors:Boolean(roster)}).catch(()=>null),
      ]);
      const withJournal=!own&&(userId===primaryIssuer||userId==='5053253480');
      const activity=publicClubActivity(visible.map(c=>({...c,takingFeeBps:state.clubs[c.id]?.takingFeeBps})),items,withdrawals?.credits||[],range,withdrawals?.publications,withJournal,roster);
      if(own)return res.json({weekStart:monday,activity:activity[0],withdrawalsUnavailable:!Array.isArray(withdrawals?.publications)});
      await attachSettlementTotals(activity,visible,items,withdrawals?.credits||[],range,run);
      const personal=await require('./api-handlers/telegram-report-webhook').personalBalanceChanges(visible.map(c=>c.id),userId,range,run);
      visible.forEach((c,i)=>{activity[i].personal=personal.get(c.id);});
      const transferBalances=new Map(visible.map(({id},index)=>{
        const balance={rub:0,usd:0};
        activity[index].transferNetCents=balance;
        return [id,activity[index]];
      }));
      const transfers=require('./club-transfers');
      const [transferRows]=await run([['ZRANGEBYSCORE',transfers.history,range?String(range.start):'-inf',range?'('+range.end:'+inf']]);
      for(const raw of transferRows){
        const transfer=JSON.parse(raw);
        const currency=transfer.account.toLowerCase().endsWith('usd')?'usd':'rub';
        const sender=transferBalances.get(String(transfer.clubId));
        const recipient=transferBalances.get(String(transfer.to));
        if(sender){
          sender.transferNetCents[currency]-=transfer.amount;
          sender.settlement[currency].debits-=transfer.amount;
        }
        if(recipient){
          const credited=transfer.credited??transfer.amount;
          recipient.transferNetCents[currency]+=credited;
          recipient.settlement[currency].credits+=credited;
          recipient.settlement[currency].fee+=transfer.amount-credited;
        }
      }
      if(withJournal){
        await require("./club-operation-balances").fillDealBalances(activity.flatMap(club=>club.journal),run);
        for(const [index,{id}] of visible.entries()){
          const club=state.clubs[id];
          activity[index].contacts=[...new Set([club.owner,...(club.staff||[])])]
            .filter(member=>/^\d+$/.test(member))
            .map(member=>({id:String(member),username:login(club.names?.[member])}));
        }
      }
      return res.json({weekStart:monday,clubs:activity.map(club=>club.name),activity,withdrawalsUnavailable:!Array.isArray(withdrawals?.publications)});
    }
    if(body.action==='open-requisites')return res.json(guestOffers(await openRequisites()));
    const identity=authenticate(req),id=identity.id;
    if(body.action==='merge-club-requisite-balances'){
      if(!reportOwners.has(id))fail('Доступно только владельцу.',403);
      if(!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(body.requestId||''))
        fail('Откройте подтверждение переноса заново.',400);
      const [raw]=await run([['GET',stateKey]]);
      const state=JSON.parse(raw||'{}'),directory=clubDirectory(state);
      const clubs=Object.fromEntries(Object.keys(state.clubs||{}).map(clubId=>[clubId,directory.get(clubId)||clubId]));
      const result=await require('./api-handlers/telegram-report-webhook')
        .mergeCabinetRequisiteBalances('cabinet:'+body.requestId,id,clubs,run);
      if(!result)fail('Не удалось подтвердить перенос. Повторите запрос.',503);
      return res.json(result);
    }
    if(body.action==='broadcast-requisites-status'){
      if(!reportOwners.has(id))fail('Рассылка доступна главным администраторам.',403);
      return res.json({broadcast:await requisitesBroadcastStatus()});
    }
    if(body.action==='broadcast-requisites'){
      if(!reportOwners.has(id))fail('Рассылка доступна главным администраторам.',403);
      if(!/^[a-f0-9-]{36}$/i.test(body.requestId||''))fail('Откройте подтверждение рассылки заново.',400);
      const outbox=require('./financial-outbox');
      const eventId='requisites-list:'+id+':'+body.requestId;
      const eventKey=outbox.PREFIX+eventId;
      if(!(await run([['GET',eventKey]]))[0]){
        const {items,withdrawalError}=await openRequisites();
        const offers=items.filter(item=>!item.bookingPaused).map(item=>({
          amountCents:Math.round(item.amount*100),currency:item.currency==='usd'?'usd':'rub',minimumCents:item.minimumCents,
          bank:String(item.bank||'').replace(/\s+/gu,' ').slice(0,60)
        }));
        if(!offers.length)fail(withdrawalError?'Не удалось проверить свободные заявки.':'Свободных реквизитов для рассылки нет.',withdrawalError?503:409);
        const createdAt=Date.now();
        const event={id:eventId,kind:'requisites-list',offers,withdrawalError,createdAt,expiresAt:createdAt+600000};
        await run([['EVAL',"if redis.call('SET',KEYS[1],ARGV[1],'NX','EX',86400) then redis.call('ZADD',KEYS[2],0,ARGV[2]); redis.call('SET',KEYS[3],KEYS[1],'EX',86400) end return 1",
          3,eventKey,outbox.DUE,latestRequisitesBroadcastKey,JSON.stringify(event),eventId]]);
      }
      await require('./published-offer').dispatch(eventId);
      return res.json({queued:true});
    }
    if(body.action==='pending-club-confirmations'){
      if(!reportOwners.has(id))fail('Раздел доступен главным администраторам.',403);
      const deals=await require('./api-handlers/telegram-report-webhook').pendingClubConfirmations();
      return res.json({deals});
    }
    if(['deal-preview','deal-void'].includes(body.action)){
      if(!reportOwners.has(id))fail('Доступно только владельцу.',403);
      if(body.action==='deal-void'&&typeof body.revision!=='string')fail('Откройте предпросмотр.',400);
      return res.json(await require('./club-deal-reversal').processDeal(body.item,id,body.action==='deal-void'?body.revision:undefined,run));
    }
    if(['manual-deal-list','manual-deal-post'].includes(body.action)){
      if(!reportOwners.has(id))fail('Раздел доступен главному администратору.');
      const posting=body.action==='manual-deal-post';
      if(posting&&!/^[a-f0-9-]{36}$/i.test(body.reservationId||''))fail('Выберите подтверждённую бронь.',400);
      const {credits}=await withdrawalRequest('confirmed-withdrawals',undefined,undefined,undefined);
      const service=require('./api-handlers/telegram-report-webhook');
      if(!posting)return res.json({credits:credits.map(c=>({...c,name:clubs.get(c.clubId)||c.clubId}))});
      const credit=credits.find(c=>c.id===body.reservationId);
      if(!credit)fail('Подтверждённая бронь не найдена.',409);
      const result=await service.postManualWithdrawal(credit,id,identity.username,run);
      if(result.status!=='legacy'){
        await queueDailyDeals(credit,credits);
      }
      return res.json(result);
    }
    if(body.action==='status'){
      const referrer=/^cabinet_ref_([1-9]\d{0,15})$/.exec(identity.startParam||'')?.[1];
      if(referrer&&referrer!==id&&!reportOwners.has(referrer)){
        await run([['SET','poker21:miniapp:referrer:'+id,referrer,'NX']]);
      }
    }
    for(let retry=0;retry<5;retry++){
      const [raw]=await run([['GET',stateKey]]);
      const state=raw?JSON.parse(raw):{clubs:{},invites:{}};
      if(state.blockedUsers?.[id])fail('Доступ заблокирован.');
      const directory=clubDirectory(state);
      if(body.action==='receipt-journal'){
        if(!reportOwners.has(id))fail('Только для главного администратора.',403);
        const page=await require('./receipt-attempts').list(run,body.date,body.offset??0,directory);
        if(!page)fail('Проверьте дату и номер страницы.',400);
        return res.json(page);
      }
      if(body.action==='receipt-attempt'){
        const clubId=String(body.clubId||'');
        if(!directory.has(clubId)||!role(state.clubs[clubId],id))fail('Нет доступа к клубу.',403);
        if(!await require('./receipt-attempts').client(run,body,clubId,id))fail('Некорректное событие.',400);
        return res.json({ok:true});
      }
      const seeded = reportOwners.has(id) && ['status','issued-clubs'].includes(body.action) && referrals.seedKampashka(state);
      if(body.action==='status' || seeded){
        const loginChanged = body.action==='status' && syncMemberLogin(state,id,identity.username);
        if(loginChanged || seeded){
          const [saved]=await run([['EVAL',"if (redis.call('GET',KEYS[1]) or '')~=ARGV[1] then return 0 end redis.call('SET',KEYS[1],ARGV[2]);return 1",1,stateKey,raw||'',JSON.stringify(state)]]);
          if(!Number(saved))continue;
        }
        if(body.action==='status')return res.json(describe(state,id));
      }
      if(body.action==='issued-key-result'){
        if(!issuers.has(id))fail('Доступом управляет организатор.');
        if(typeof body.requestId!=='string'||!/^[a-f0-9-]{36}$/i.test(body.requestId))fail('Некорректный номер запроса.',400);
        for(const [digest,i] of Object.entries(state.invites)){
          if(i.by!==id||i.requestId!==body.requestId||i.until<=Date.now())continue;
          const key=invitationKey(i.nonce);
          if(key&&hash(key)===digest){
            const club=state.clubs[i.clubId];
            return res.json({key,creditCents:club.creditCents,takingFeeBps:club.takingFeeBps});
          }
        }
        fail('Приглашение не найдено.',404);
      }
      if(body.action==='owner-balance-adjust'){
        if(!reportOwners.has(id))fail('Доступно только владельцу.',403);
        if(typeof body.clubId!=='string'||!/^\d+$/.test(body.clubId)||!Object.hasOwn(state.clubs,body.clubId))fail('Клуб не найден.',404);
        return res.json(await require('./api-handlers/telegram-report-webhook').adjustCabinetBalance(body,id,run));
      }
      if(body.action==='owner-club-transfer'){
        if(!reportOwners.has(id))fail('Доступно только владельцу.',403);
        return res.json(await require('./club-transfers').post({body,id,state,raw,stateKey,names:directory,run,ownerTransfer:true}));
      }
      if(body.action==='club-transfer')return res.json(await require('./club-transfers').post({body,id,state,raw,stateKey,names:directory,run}));
      if(body.action==='main-to-requisites'){
        const {clubId,account,amountCents,requestId}=body;
        if(!canTransferToRequisites(id,clubId))fail('Перенос недоступен для этого аккаунта или клуба.');
        if(typeof clubId!=='string'||!Object.hasOwn(state.clubs,clubId))fail('Клуб не найден.',404);
        if(typeof account!=='string'||!account||!Number.isSafeInteger(amountCents)||amountCents<=0||
          typeof requestId!=='string'||!/^[a-f0-9-]{36}$/.test(requestId))fail('Проверьте счёт и сумму переноса.',400);
        return res.json(await require('./api-handlers/telegram-report-webhook')
          .transferMainToRequisites(clubId,directory.get(clubId)||clubId,account,amountCents,requestId,id,run));
      }
      if(['issued-clubs','issued-balances','issued-weeks'].includes(body.action)){
        if(!reportOwners.has(id))fail('Раздел доступен владельцу.');
        const ids=Object.keys(state.clubs);
        if(body.action==='issued-clubs'){
          let totals;
          try{totals=await require('./api-handlers/telegram-report-webhook').clubBalanceTotals(ids,run);}
          catch{totals=null;}
          return res.json({balanceError:!totals,clubs:ids.map(clubId=>{
          const c=state.clubs[clubId];
          const members=[c.owner,...c.staff].filter(Boolean).map(user=>memberLabel(c,user));
          const invites=Object.values(state.invites).filter(i=>i.clubId===clubId&&i.until>Date.now()).map(i=>i.target);
          return {clubId,rule:c.referralRules?.at(-1)||null,takingFeeBps:c.takingFeeBps??defaultTakingFeeBps,balance:totals?.get(clubId)??null,name:directory.get(clubId)||clubId,members,invites,creditCents:c.creditCents??null};
        }).sort((a,b)=>a.name.localeCompare(b.name,'ru'))});
        }
        if(body.action==='issued-balances'){
          if(!ids.includes(body.clubId))fail('Клуб не найден.',404);
          const balances=await require('./api-handlers/telegram-report-webhook').clubBalances(body.clubId,true,canTransferToRequisites(id,body.clubId));
          return res.json({...balances,inviteKeys:pendingClubKeys(state,body.clubId),referral:await referrals.balance(body.clubId,true,run,state,directory)});
        }
        const date=body.date||new Date(require('./club-deal-day').dealDayStart(Date.now())).toISOString().slice(0,10);
        if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))fail('Выберите дату.',400);
        const [items,{credits}]=await Promise.all([savedDealItems(),withdrawalRequest('confirmed-withdrawals')]);
        const transfers=require('./club-transfers'),weekly=require('./club-requisite-weeks');
        const periods=weekly.weeklyReport([],date);
        const groups=await Promise.all(periods.map(week=>transfers.forWeek(week,run)));
        const reportItems=items.concat(groups.flat().filter(transfers.isManualDeal).map(transfers.reportItem));
        const deals=require('./club-week-deals').confirmedDeals(reportItems,credits,directory);
        const weeks=weekly.weeklyReport(reportItems,date,undefined,deals);
        weeks.forEach((week,index)=>{week.transfers=groups[index].filter(row=>!transfers.isManualDeal(row));});
        return res.json({weeks});
      }
      if(body.action==='transfer-history'){
        const clubId=String(body.clubId||'');
        const club=state.clubs[clubId];
        const viewerRole=role(club,id);
        if(!viewerRole)fail('История доступна только участникам клуба.');
        const canSeeActors=viewerRole==='owner'||reportOwners.has(id);
        const [items,{credits}]=await Promise.all([
          savedDealItems(),
          process.env.POKER21_WITHDRAWALS_SYNC_KEY?withdrawalRequest('confirmed-withdrawals',undefined,undefined,undefined,undefined,undefined,undefined,{includeActors:canSeeActors}):{credits:[]},
        ]);
        const itemById=new Map(items.map(item=>[item.id,item]));
        const creditById=new Map(credits.map(credit=>[credit.id,credit]));
        const key='club:'+clubId;
        const deals=require('./club-week-deals').confirmedDeals(items,credits,directory);
        const rows=deals.filter(deal=>deal.payerKey===key||deal.ownerKey===key).map(deal=>{
          const item=itemById.get(deal.withdrawal?'deposit-'+deal.id.slice('withdrawal:owner-'.length):deal.id.slice('history-'.length));
          const canVoid=!!item&&reportOwners.has(id)&&require('./club-deal-reversal').eligible(item);
          const takenByClub=deal.payerKey===key;
          const row={id:item?.id,at:item?.confirmedAt||deal.at,payer:deal.payer,owner:deal.owner,
            takenByClub,amount:deal.amount,currency:deal.currency==='usd'?'USD':'RUB',canVoid};
          if(canSeeActors){
            const credit=deal.withdrawal?creditById.get(deal.id.slice('withdrawal:owner-'.length)):null;
            const actors=credit?.actors;
            const steps=takenByClub
              ? [['Забронировал',actors?.booking||item?.bookingActor],['Отметил оплату',actors?.payment||item?.paymentActor]]
              : [['Разместил реквизиты',actors?.publication||item?.publicationActor||(item?.createdBy?{id:item.createdBy}:null)],['Подтвердил оплату',actors?.confirmation||item?.confirmationActor]];
            row.actors=journalActors(club,steps);
          }
          return row;
        });
        if(canSeeActors){
          const entries=await referrals.history(clubId,run,directory);
          for(const r of entries)rows.push({at:r.at,referral:r.name,amount:r.credit,currency:r.currency.toUpperCase()});
        }
        rows.sort((a,b)=>new Date(b.at)-new Date(a.at));
        return res.json({rows,...(canSeeActors?{canSeeActors:true}:{})});
      }
      if(['dashboard','balances'].includes(body.action)){
        const clubId=String(body.clubId||'');
        if(!directory.has(clubId)||!role(state.clubs[clubId],id) || (body.action==='dashboard' && role(state.clubs[clubId],id)!=='owner'))fail('Сводка доступна администратору своего клуба.');
        const service=require('./api-handlers/telegram-report-webhook');
        if(body.action==='balances'){
          const owner=role(state.clubs[clubId],id)==='owner';
          const balances=await service.clubBalances(clubId,owner);
          return res.json({...balances,referral:await referrals.balance(clubId,owner,run,state,directory)});
        }
        if(!detailed.has(clubId))return res.json(summaries.get(clubId)||{summaryOnly:true,period:[]});
        return res.json(await service.clubDashboard(clubId,false,body.week));
      }
      if(['confirm','receipt'].includes(body.action)&&String(body.item).startsWith('withdrawal:')){
        const booking=String(body.item).slice('withdrawal:'.length);
        if(body.clubId!=='758417'||!await canConfirmWithdrawal(id))fail('Доступ к брони закрыт.');
        if(!/^[a-f0-9-]{36}$/.test(booking))fail('Бронь не найдена.',404);
        if(body.action==='receipt')return res.json({receipt:await withdrawalReceipt(booking)});
        return res.json(await withdrawalRequest('telegram-confirm','758417',id,booking));
      }
      if(['edit-start','edit-resume','edit-draft','edit-renew','edit-cancel','edit-save','resume','split','request-requisites','remove-requisite-request','dialog','message','list','place','take','extend','paid','cancel','remove','confirm','reject','receipt','remind','recheck','report-paid'].includes(body.action)){
        const clubId=String(body.clubId||'');
        const canResume=reportOwners.has(id)||state.clubs['758417']?.staff?.includes(id);
        if(body.action==='resume'){
          if(!canResume)fail('Снять ночную паузу может только администратор или менеджер Двух Тузов.');
          const item=String(body.item||'');
          if(item.startsWith('withdrawal:'))await withdrawalOperation('resume','758417',id,item.slice(11));
          else if(!item.startsWith('legacy:'))await require('./api-handlers/telegram-report-webhook').resumeHouseOffer(item);
          else if(clubId!=='758417')fail('Заявка другого клуба.');
          if(!item.startsWith('legacy:'))return res.json({ok:true});
        }
        if(body.action!=='resume'&&(!directory.has(clubId)||!role(state.clubs[clubId],id)))fail('Активируйте ключ этого клуба.');
        if(body.action==='request-requisites')return res.json(await require('./requisite-requests').create(body,clubId,directory.get(clubId),id));
        if(body.action==='remove-requisite-request')return res.json(await require('./requisite-requests').remove(body.token,clubId,id));
        if(['dialog','message'].includes(body.action)){
          const author=identity.username?'@'+identity.username.replace(/^@/,''):identity.displayName||'Администратор';
          return res.json(await require('./api-handlers/telegram-report-webhook').cabinetRequisites(clubId,id,{...body,author}));
        }
        if(body.action==='split' && (clubId!=='758417'||!String(body.item).startsWith('withdrawal:')))fail('Настройка доступна только своему клубу.');
        if(['split','take','extend','paid','cancel','remove'].includes(body.action) && String(body.item).startsWith('withdrawal:')){
          if(body.action==='cancel'&&body.cancelPaidAt!==undefined&&!reportOwners.has(id))
            fail('После отправки чека отменить бронь может только главный администратор.',403);
          const perform=()=>withdrawalOperation(body.action,clubId,id,body.item.slice('withdrawal:'.length),body.receipt,body.chatId,{takeCents:body.takeCents,minimum:body.minimum,...(body.action==='cancel'?{cancelPaidAt:body.cancelPaidAt}:{})});
          const result=body.action==='paid'?await require('./receipt-attempts').upload(run,body,clubId,id,perform):await perform();
          return res.json(body.action==='take'&&result.notice?.id?{ok:true,bookingId:'withdrawal:'+result.notice.id}:{ok:true});
        }
        if(body.action==='paid'&&body.receipt)
          return res.json(await require('./receipt-attempts').upload(run,body,clubId,id,()=>
            require('./api-handlers/telegram-report-webhook').cabinetRequisites(clubId,id,{...body,actorUsername:identity.username})));
        if(['extend','paid','cancel','confirm','reject','receipt','remind','recheck','report-paid'].includes(body.action))
          return res.json(await require('./api-handlers/telegram-report-webhook').cabinetRequisites(clubId,id,{...body,actorUsername:identity.username}));
        const legacyItem=['resume','remove','take'].includes(body.action) && String(body.item).startsWith('legacy:');
        if(['edit-start','edit-resume','edit-draft','edit-renew','edit-cancel','edit-save','place'].includes(body.action)||(['remove','take'].includes(body.action)&&!legacyItem))
          return res.json(await require('./api-handlers/telegram-report-webhook').cabinetRequisites(clubId,id,body,null,reportOwners.has(id)));
        const ledgerKey='poker21:club-cabinet:requisites:'+clubId;
        const [stored]=await run([['GET',ledgerKey]]);
        const items=stored?JSON.parse(stored):[];
        if(body.action==='list'){
          const registry=await require('./api-handlers/telegram-report-webhook').cabinetRequisites(clubId,id,body);
          const legacy=items.filter(x=>!x.removedByAdmin&&(!x.taker||x.taker===id||x.by===id)).map(x=>({id:'legacy:'+x.id,publisherClub:directory.get(clubId)||clubId,bookingPaused:clubId==='758417'&&!x.taker&&require('./house-booking-pause')(Date.now(),x.resumeUntil),amount:x.amount,mine:x.by===id,taker:!!x.taker,...(x.by===id||x.taker===id?{details:x.details}:{})}));
          registry.requests=await require('./requisite-requests').list(clubId,id);
          registry.items.push(...legacy);
          try{
            const withdrawals=await withdrawalRequest('list',clubId,id,body.bookingId,undefined,undefined,undefined,{ownerOverview:clubId==='758417'});
            if(withdrawals.selectedBooking)registry.selectedBooking={...withdrawals.selectedBooking,clubName:directory.get(String(withdrawals.selectedBooking.clubId))};
            for(const item of withdrawals.items){
              item.publisherClub=directory.get('758417')||'Два туза';
              for(const booking of item.bookings||[])booking.clubName=directory.get(String(booking.clubId))||'';
            }
            for(const row of withdrawals.items){
              const {number,details,...offer}=row;
              registry.items.push(row.mine||row.taker?row:offer);
            }
          }catch{
            registry.withdrawalError=true;
          }
          return res.json({...registry,canResumeHousePause:!!canResume,canDeleteRequisites:reportOwners.has(id),serverNow:Date.now()});
        }
        {
          const item=items.find(x=>!x.removedByAdmin&&'legacy:'+x.id===body.item);
          if(body.action==='resume'){
            const pause=require('./house-booking-pause'),now=Date.now();
            if(!item||item.taker||!pause(now,item.resumeUntil))fail('Заявка не находится на ночной паузе.',409);
            item.resumeUntil=pause.pauseEnd(now);
          }else if(body.action==='remove'){
            if(!item||(!reportOwners.has(id)&&(item.by!==id||item.taker)))fail('Можно снять только свою свободную заявку.',409);
            if(reportOwners.has(id))item.removedByAdmin=id;
            else items.splice(items.indexOf(item),1);
          }else{
          if(!item||item.by===id||(item.taker && item.taker!==id))fail('Заявка недоступна.',409);
          if(!item.taker&&clubId==='758417'&&require('./house-booking-pause')(Date.now(),item.resumeUntil))fail('Бронирование на паузе до 06:00 МСК.',409);
          item.taker=id;
          }
        }
        const [ok]=await run([['EVAL',"if redis.call('GET',KEYS[1])~=ARGV[1] or (redis.call('GET',KEYS[2]) or '')~=ARGV[2] then return 0 end redis.call('SET',KEYS[2],ARGV[3]);return 1",2,stateKey,ledgerKey,raw,stored||'',JSON.stringify(items)]]);
        if(Number(ok))return res.json({ok:true});
      }else{
        let result={};
        if(body.action==='edit-referrals'){
          if(!reportOwners.has(id))fail('Раздел доступен владельцу.');
          if(!Array.isArray(body.edits)||!body.edits.length||body.edits.length>Object.keys(state.clubs).length)fail('Проверьте список клубов.',400);
          const seen=new Set();
          try{
            result.rules=body.edits.map(edit=>{
              if(!edit||typeof edit.clubId!=='string'||typeof edit.parent!=='string'||seen.has(edit.clubId))throw Error('Проверьте список клубов.');
              seen.add(edit.clubId);
              return {clubId:edit.clubId,rule:referrals.updateRule(state,edit.clubId,edit.parent,edit.percent,edit.previous)};
            });
          }catch(error){fail(error.message,400);}
        }else if(body.action==='edit-referral'){
          if(!reportOwners.has(id))fail('Раздел доступен владельцу.');
          if(typeof body.parent!=='string')fail('Выберите клуб.',400);
          try{result.rule=referrals.updateRule(state,body.clubId,body.parent,body.percent,body.previous);}
          catch(error){fail(error.message,400);}
        }else if(body.action==='edit-credit'){
          if(!reportOwners.has(id)||!state.clubs[body.clubId])fail('Нет доступа к клубу.');
          const cents=credit.parse(body.credit);
          if(cents===null)fail('Введите неотрицательную сумму с точностью до копейки.',400);
          if((state.clubs[body.clubId].creditCents??null)!==body.previous)fail('Лимит изменился. Откройте список заново.',409);
          state.clubs[body.clubId].creditCents=cents;
          result={creditCents:cents};
        }else result=change(state,id,body,identity);
        const changesCredit=['edit-credit','staff','owner'].includes(body.action);
        const writes=changesCredit?[credit.key(body.clubId),String(state.clubs[body.clubId].creditCents)]:[];

        const [ok]=await run([['EVAL',"if (redis.call('GET',KEYS[1]) or '')~=ARGV[1] then return 0 end redis.call('MSET',KEYS[1],ARGV[2],unpack(ARGV,3));return 1",1,stateKey,raw||'',JSON.stringify(state),...writes]]);
        if(Number(ok)){
          if(result.key&&body.requestId){
            const club=state.clubs[body.clubId];
            return res.json({key:result.key,creditCents:club.creditCents,takingFeeBps:club.takingFeeBps});
          }
          return res.json({...describe(state,id),...result});
        }
      }
    }
    fail('Данные изменились. Повторите действие.',409);
  }catch(e){return res.status(e.status||503).json({error:e.status?e.message:'Кабинет временно недоступен.'});}
}
async function hasClubPaymentAccess(clubId,userId){
  if(!clubId||!userId)return false;
  const [raw]=await run([['GET',stateKey]]);
  const state=raw&&JSON.parse(raw);
  return !state?.blockedUsers?.[userId] && !!role(state?.clubs[String(clubId)],String(userId));
}
async function ownerBalanceClubs(userId){
  if(!reportOwners.has(String(userId)))return null;
  const [raw]=await run([['GET',stateKey]]);
  const state=JSON.parse(raw||'{}'),directory=clubDirectory(state);
  return new Map(Object.entries(state.clubs||{}).filter(([,club])=>club.owner||club.staff?.length)
    .map(([id])=>[id,directory.get(id)||id]));
}
async function clubMemberships(userId){
  const [raw]=await run([['GET',stateKey]]);
  const state=raw&&JSON.parse(raw);
  return state && !state.blockedUsers?.[userId] ? describe(state,String(userId)).memberships
    .map(({clubId,name,role})=>({clubId,name,role})) : [];
}
async function botAccessBlocked(userId,clubId){
  const [raw]=await run([['GET',stateKey]]);
  const state=raw&&JSON.parse(raw);
  return Boolean(state?.blockedUsers?.[userId] || state?.deletedClubs?.[clubId]);
}
module.exports={clubDirectory,botAccessBlocked,ownerBalanceClubs,clubMemberships,clubTakingFeeBps,recoverBookingNotices,todayDeals,weekDeals,settleWithdrawalCredits,cabinetClubName,widgetOffers,widgetTake,openRequisites,handler,change,describe,hasClubPaymentAccess,recoverClaimNotices,confirmWithdrawal,withdrawalReceipt};
