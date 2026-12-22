const { pipeline } = require('./redis');
const { randomUUID } = require('crypto');
const PREFIX = 'poker21:financial-outbox:';
const DUE = `${PREFIX}due`;
const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const money = value => `${(Number(value) / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₽`;

function keyHolders(clubs={}){
  return [...new Set(Object.values(clubs).flatMap(club=>[club.owner,...(club.staff||[])])
    .map(String).filter(id=>/^[1-9]\d*$/.test(id)))];
}
const moscowTime=ms=>new Date(ms).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'})+' МСК';
function openBooking(id){
  return {text:'Открыть сделку',url:require('./requisite-widget').dealUrl('withdrawal:owner-'+id)};
}
function bookingRows(event){
  const rows=[[openBooking(event.reservationId)]];
  if(/^[1-9]\d*$/.test(event.contactId||''))rows.push([{text:'Связаться с клубом',url:'tg://user?id='+event.contactId}]);
  return rows;
}
function bookingText(event,status){
  const club=event.club&&String(event.club)!==String(event.clubId)?'Клуб «'+event.club+'»':'Клуб '+event.clubId;
  return [club,status,event.details&&'Реквизиты\n'+event.details].filter(Boolean).join('\n\n');
}
function groupDealMessages(event){
  const {item}=event;
  const amount = cents => (Number(cents)/100).toLocaleString('ru-RU',{minimumFractionDigits:Number(cents)%100?2:0,maximumFractionDigits:2}).replace(/^-/, '−')+(item.currency==='usd'?' $':' ₽');
  const recipients=[];
  const groups=new Map();
  for(const side of ['payer','owner']){
    const chats=event.groupChats[side];
    for(const chat of new Set(Array.isArray(chats)?chats:[chats])){
      if(!/^-[1-9]\d*$/.test(chat))continue;
      if(!groups.has(chat))groups.set(chat,[]);
      groups.get(chat).push(side);
    }
  }
  for(const [chat_id,sides] of groups){
    const status=sides.length===2?'Перевод':sides[0]==='payer'?'Исходящий перевод':'Входящий перевод';
    const icon=sides.length===2?'↔️':sides[0]==='payer'?'🔴':'🟢';
    const lines=[icon+' '+status+' подтверждён','💸 <b>'+amount(item.amountCents)+'</b>',
      '🏷️ '+esc(item.payer.name)+' → '+esc(item.owner.name),''];
    for(const side of sides){
      const after=side==='owner'?event.ownerAfter:event.payerAfter;
      const delta=item.balanceOperation[side+'DeltaCents'];
      if(after==null||!Number.isSafeInteger(Number(after)))continue;
      const label=sides.length===2?'⚖️ '+esc(item[side].name)+': ':'⚖️ ';
      lines.push(label+(Number.isSafeInteger(delta)?'было <b>'+amount(after-delta)+'</b> → ':'')+'стало <b>'+amount(after)+'</b>');
    }
    recipients.push({chat_id,parse_mode:'HTML',text:lines.join('\n'),
      reply_markup:{inline_keyboard:[[{text:'Операции этой недели',callback_data:'balmenu:payment:current-week'}]]}});
  }
  return recipients;
}
function messages(event, clubs = {}) {
  if(event.kind==='referral-credit'){
    const amount=cents=>money(cents).replace('₽',event.currency==='usd'?'$':'₽');
    const text='💰 Реферальное начисление +'+amount(event.credit)+' от клуба «'+event.child+'»\nРеферальный баланс: было '+amount(event.balance-event.credit)+' → стало '+amount(event.balance);
    return [...new Set(event.groupChats)].filter(id=>/^-[1-9]\d*$/.test(id)).map(chat_id=>({chat_id,text}));
  }
  if(event.kind==='club-deal-owner-update'){
    return require('./club-deal-owner-updates').ownerIds.filter(id=>id!==event.senderAlreadyNotified)
      .map(chat_id=>({chat_id,text:event.text,...event.attachment}));
  }
  if(event.kind==='withdrawal-group')return event.item ? groupDealMessages(event) : [...new Set(event.groupChats)]
    .filter(chat=>/^-[1-9]\d*$/u.test(chat))
    .map(chat_id=>({chat_id,text:'✅ Сделка завершена · '+money(event.amountCents)+'\n'+event.payer+' → Два туза'}));
  if(event.kind==='club-transfer'){
    const amount=n=>(Number(n)/100).toLocaleString('ru-RU',{maximumFractionDigits:2})+' '+event.currency;
    return [...new Set([...event.recipients,...(event.groupChats||[])].map(String))].map(chat_id=>{
      const lines=[];
      for(const [side,name] of [['Debit',event.fromName],['Credit',event.toName]]){
        if(!event[side.toLowerCase()+'Viewers']?.includes(chat_id))continue;
        const before=event['before'+side],after=event['after'+side];
        if(![before,after].every(n=>n!=null&&Number.isSafeInteger(Number(n))))continue;
        lines.push('⚖️ '+esc(name)+': было <b>'+amount(before)+'</b> → стало <b>'+amount(after)+'</b>');
      }
      if(!lines.length)return {chat_id,text:event.text};
      return {chat_id,parse_mode:'HTML',text:[esc(event.text),'',...lines].join('\n')};
    });
  }
  const platformOwner=String(process.env.CLUB_KEY_ISSUER_ID || '388008256');
  const dealOwners=new Set([platformOwner,'388008256','5053253480']);
  if(event.kind==='without-receipt'||event.kind==='receipt-required'){
    const request=event.kind==='without-receipt';
    const text=request?'Клуб «'+event.payer+'» сообщил об оплате '+event.amount+', но не смог прикрепить чек. Если возможно, проверьте поступление без чека и подтвердите его.':
      'Клуб «'+event.owner+'» просит чек на '+event.amount+'. Прикрепите его в карточке заявки.';
    const buttons=request?[{text:'Нужен чек',callback_data:'norc:need:'+event.itemId},{text:'Подтвердить',callback_data:'norc:confirm:'+event.itemId}]:
      [{text:'Прикрепить чек',url:require('./requisite-widget').dealUrl(event.itemId)}];
    return keyHolders({club:clubs[event.clubId]||{}}).map(chat_id=>({chat_id,text,reply_markup:{inline_keyboard:[buttons]}}));
  }
  if(event.kind==='receiver-receipt'){
    const club=clubs[event.clubId]||{};
    const recipients=keyHolders({club});
    return recipients.map(chat_id=>({chat_id,cabinetReceipt:event.cabinetReceipt,
      text:'Клуб «'+event.payer+'» отправил чек на '+event.amount+'. Проверьте поступление.',
      reply_markup:{inline_keyboard:[[{text:'Проверить оплату',url:require('./requisite-widget').dealUrl(event.itemId)}]]}}));
  }
  if(event.kind==='sender-receipt')return [{chat_id:event.sender,text:'Чек на '+event.amount+' отправлен. Ожидается подтверждение клуба «'+event.owner+'».',
    ...(event.fromMessage?{from_chat_id:event.fromChat,message_id:Number(event.fromMessage),copyReceipt:true}:event.cabinetReceipt?{cabinetReceipt:event.cabinetReceipt}:{receiptId:event.reservationId})}];
  if(event.kind==='requisite-proposal'){
    const members=keyHolders({club:clubs[event.clubId]||{}});
    return members.includes(event.author)?[{chat_id:event.author,text:event.text}]:[];
  }
  if(event.kind==='requisites-list'){
    return keyHolders(clubs).map(chat_id=>({chat_id}));
  }
  if(event.kind==='published-offer'||event.kind==='requisite-request'){
    const authorized=new Set(keyHolders(clubs));
    const text=event.kind==='requisite-request'&&event.expiresAt?event.text+'\nАктуален до '+new Date(event.expiresAt).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'})+' МСК':event.kind==='published-offer'?event.text.replace(/\nПосмотреть реквизиты: \/реквизиты$/,''):event.text;
    return (event.recipients || [...authorized]).filter(id=>authorized.has(id) && id!==event.author).map(chat_id=>({chat_id,text}));
  }
  if(['withdrawal-claim','withdrawal-cancelled','withdrawal-expired','withdrawal-extended','withdrawal-paid','withdrawal-daily'].includes(event.kind)){
    const staff=clubs['758417']?.staff||[];
    const recipients=new Set(['388008256','5053253480',...staff.map(String)]);
    if(event.kind==='withdrawal-daily'){
      const day=new Date(event.dayStartedAt??event.confirmedAt).toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow'});
      const heading='Сделки за '+day+(event.dayStartedAt==null?' · МСК':' · 06:00–06:00 МСК');
      if(event.confirmedDeal)recipients.add(platformOwner);
      return [...recipients].filter(id=>/^[1-9]\d*$/.test(id)).flatMap(chat_id=>{
        const rows=dealOwners.has(chat_id)
          ? [...event.rows,...(event.clubRows||[])].sort((a,b)=>a.time-b.time) : event.rows;
        const totals=new Map();
        const format=(amount,currency)=>currency==='usd'?money(amount).replace('₽','$'):money(amount);
        const lines=rows.map(row=>{
          const currency=row.currency||'rub';
          totals.set(currency,(totals.get(currency)||0)+row.amount);
          return row.payer+' → '+(row.receiver||'Два туза')+' · '+format(row.amount,currency);
        });
        lines.push('Итого: '+[...totals].map(([currency,amount])=>format(amount,currency)).join(' + '));
        const deal=event.confirmedDeal;
        const parts=[dealOwners.has(chat_id)&&deal
          ? '✅ Сделка завершена · '+format(deal.amount,'rub')+'\n'+deal.payer+' → Два туза\n\n'+heading
          : heading];
        for(const line of lines){
          if(parts[parts.length-1].length+line.length+1>4000)parts.push(heading);
          parts[parts.length-1]+='\n'+line;
        }
        return parts.map((text,index)=>({chat_id,text,...(index===0&&deal&&event.reservationId&&dealOwners.has(chat_id)?{reply_markup:{inline_keyboard:bookingRows(event)}}:{})}));
      });
    }
    if(event.kind==='withdrawal-paid'){
      const text=bookingText(event,'Оплата отмечена · '+money(event.amountCents))+'\n\n'+(event.hasReceipt?'Чек приложен.':'Клуб не приложил чек.')+'\n\nПодтвердите после проверки поступления.';
      return [...recipients].filter(id=>/^[1-9]\d*$/.test(id)).map(chat_id=>({chat_id,text,
        ...(event.hasReceipt?{receiptId:event.reservationId}:{}),
        reply_markup:{inline_keyboard:[[{text:'Подтвердить оплату',callback_data:'depconfirm:'+event.reservationId}],...bookingRows(event)]}}));
    }
    const text=bookingText(event,'Забронирован реквизит из Депозитов · '+money(event.amountCents))+(event.expiresAt?'\n\nБронь до '+moscowTime(event.expiresAt)+'.':'');
    return [...recipients].filter(id=>/^[1-9]\d*$/.test(id)).map(chat_id=>({chat_id,text,reply_markup:{inline_keyboard:bookingRows(event)}}));
  }
  if (event.kind === 'club-dialog' && event.route) {
    const admin=String(clubs[event.route.clubId]?.owner || '');
    return [{chat_id:/^[1-9]\d*$/.test(admin)?admin:null,
      text:'Заявка '+event.item+' · '+event.message.club+' · '+event.message.author+'\n\n'+event.message.text,
      reply_markup:{force_reply:true,input_field_placeholder:'Ответить клубу по этой заявке'}}];
  }
  if (event.kind === 'club-dialog') return [];
  const target=String(clubs[event.clubId]?.owner||'');
  const admin=/^[1-9]\d*$/.test(target)?target:null;
  if (event.kind === 'summary') return [];
  if (event.kind === 'payment-recheck') return [{chat_id:admin,text:`Клуб «${event.payer}» просит повторно проверить поступление ${event.amount}. Прежний чек доступен в карточке заявки.`}];
  if (event.kind === 'payment-rejected') return [{
    chat_id: admin,
    text: `Клуб «${event.owner}» сообщает, что платёж на ${event.amount} не поступил. Проверьте перевод. В карточке заявки можно запросить повторную проверку, приложить новый чек или отменить бронь.`,
  }];
  if (event.kind === 'club-balance-merge') {
    const byClub = new Map();
    for (const transfer of event.transfers) {
      if (!byClub.has(transfer.clubId)) byClub.set(transfer.clubId, []);
      byClub.get(transfer.clubId).push(transfer);
    }
    return [...byClub].flatMap(([clubId, transfers]) => {
      const club = clubs[clubId] || {};
      const owner = String(club.owner || '');
      const recipients = /^[1-9]\d*$/.test(owner) ? [owner] : keyHolders({club});
      const lines = transfers.map(transfer => {
        const format = cents => transfer.currency === 'usd' ? money(cents).replace('₽', '$') : money(cents);
        return `Сумма переноса: ${format(transfer.amount)}\nОсновной баланс: ${format(transfer.before)} → ${format(transfer.after)}`;
      });
      const targets=new Set(recipients.length ? recipients : [null]);
      if(event.notifyGroups===true){
        for(const transfer of transfers){
          if(!Array.isArray(transfer.groupIds))continue;
          for(const chat of transfer.groupIds){
            if(/^-[1-9]\d*$/.test(String(chat)))targets.add(String(chat));
          }
        }
      }
      return [...targets].map(chat_id => ({
        chat_id, clubId, parse_mode: 'HTML',
        text: `<b>${esc(transfers[0].clubName)} · перенос баланса реквизитов</b>\n\n${lines.join('\n\n')}\n\nПеренесённые балансы реквизитов обнулены.`,
      }));
    });
  }
  if (event.kind === 'merge') return event.transfers.map(t => ({
    chat_id: String(t.chatId), parse_mode: 'HTML',
    text: `✅ <b>Баланс реквизитов перенесён в основной</b>\nПеренос: ${esc(event.id)}\nСумма: <b>${money(t.amount)}</b>\n\nКлубный баланс: ${money(t.before)} → <b>${money(t.after)}</b>\nБаланс реквизитов: ${money(t.amount)} → <b>0,00 ₽</b>\n\nИстория сохранена. Дополнительная комиссия не списывалась.`,
  }));
  const {item} = event;
  const amount = cents => (Number(cents)/100).toLocaleString('ru-RU',{minimumFractionDigits:Number(cents)%100?2:0,maximumFractionDigits:2}).replace(/^-/, '−')+(item.currency==='usd'?' $':' ₽');
  function sideSummary(side){
    const owner=side==='owner';
    const fee=owner?(item.balanceOperation.ownerFeeCents??item.balanceOperation.feeCents):item.balanceOperation.feeCents;
    const after=Number(owner?event.ownerAfter:event.payerAfter);
    const delta=owner?item.balanceOperation.ownerDeltaCents:item.balanceOperation.payerDeltaCents;
    const balance=Number.isSafeInteger(delta)?'Баланс до: '+amount(after-delta)+' → после: '+amount(after):'Баланс после: '+amount(after);
    return item[side].name+' · комиссия '+amount(fee)+'\n'+balance;
  }
  const recipients = ['owner','payer'].map(side => {
    const party=item[side],admin=String(clubs[party.id]?.owner||'');
    const details=dealOwners.has(admin)?['payer','owner'].map(sideSummary).join('\n\n'):sideSummary(side);
    return {chat_id: party.type !== 'union' && /^[1-9]\d*$/.test(admin) ? admin : null,
      text: `✅ Сделка завершена · ${amount(item.amountCents)}\n${item.payer.name} → ${item.owner.name}\n\n${details}`};
  });
  if(event.kind==='deal') for(const chat_id of dealOwners){
    if(!/^[1-9]\d*$/.test(chat_id)||recipients.some(message=>message.chat_id===chat_id))continue;
    recipients.push({
      chat_id,
      text:`✅ Сделка завершена · ${amount(item.amountCents)}\n${item.payer.name} → ${item.owner.name}`,
    });
  }
  if(event.kind==='deal' && event.groupChats)recipients.push(...groupDealMessages(event));
  return recipients;
}

function confirmedMessage(text){
  return text.replace(/\s+Подтвердите после проверки поступления\.$/u,'')+'\n\n✅ Сделка завершена. Оплата подтверждена.';
}

async function syncBookingMessage(event,chatId,call,send){
  const receipt=PREFIX+'withdrawal-claim:'+event.reservationId+':recipient:'+chatId;
  const kinds=['withdrawal-cancelled','withdrawal-expired','withdrawal-extended'];
  const [cancelled,expired,extended,messageId]=await call([...kinds.map(kind=>['GET',PREFIX+kind+':'+event.reservationId]),['GET',receipt]]);
  const raw=cancelled||expired||extended;
  if(!raw||!Number(messageId))return;
  const change=JSON.parse(raw),marker=receipt+':'+change.kind;
  if((await call([['GET',marker]]))[0])return;
  const [claimRaw]=await call([['GET',PREFIX+'withdrawal-claim:'+event.reservationId]]);
  const booking={...event,...JSON.parse(claimRaw||'{}')};
  const status=cancelled?'Бронь отменена':expired?'Срок брони истёк в '+moscowTime(change.expiresAt):'Бронь продлена до '+moscowTime(change.expiresAt);
  const text=bookingText(booking,status+' · '+money(event.amountCents));
  const result=await send({chat_id:chatId,message_id:Number(messageId),text,reply_markup:{inline_keyboard:bookingRows(booking)},editOnly:true});
  if(!result.ok && !/message to edit not found|message can.t be edited/i.test(result.description||'') && result.error_code!==403)throw Error('Не удалось обновить сообщение о брони');
  await call([['SET',marker,'1']]);
}

async function syncConfirmedMessage(id,chatId,call,send){
  const paidKey=PREFIX+'withdrawal-paid:'+id;
  const receipt=paidKey+':recipient:'+chatId;
  const [confirmed,paid,messageId,done]=await call([['GET',PREFIX+'withdrawal-daily:'+id],['GET',paidKey],['GET',receipt],['GET',receipt+':confirmed']]);
  if(!paid||!Number(messageId)||done)return;
  if(!confirmed&&!(await call([['GET',PREFIX+'withdrawal-confirmed:'+id]]))[0])return;
  const event=JSON.parse(paid);
  const original=messages(event,{})[0].text;
  const body={chat_id:chatId,message_id:Number(messageId),reply_markup:{inline_keyboard:bookingRows(event)}};
  body[event.hasReceipt?'caption':'text']=confirmedMessage(original);
  const result=await send(body);
  if(!result.ok)throw Error('Не удалось обновить статус сообщения об оплате');
  await call([['SET',receipt+':confirmed','1']]);
}

async function syncSenderReceipt(receiptId,call,send){
  const key=PREFIX+receiptId;
  const [raw,message,done]=await call([['GET',key],['GET',key+':sent:0'],['GET',key+':confirmed']]);
  if(!raw||!Number(message)||done)return;
  const event=JSON.parse(raw);
  const [confirmed]=await call([['GET',PREFIX+event.confirmation]]);
  if(!confirmed)return;
  if(event.confirmation.startsWith('deal:')){
    const {item}=JSON.parse(confirmed);
    if(receiptId!=='sender-receipt:'+item.id+':'+item.paidAt)return;
  }
  const result=await send({chat_id:event.sender,message_id:Number(message),editOnly:true,caption:'✅ Оплата подтверждена клубом «'+event.owner+'» · '+event.amount});
  if(!result.ok){
    if(result.error_code===403||/message to edit not found|message can't be edited/i.test(result.description||''))return;
    throw Error('Не удалось обновить чек отправителя');
  }
  await call([['SET',key+':confirmed','1']]);
}

async function sendTelegram({editOnly=false,...body}) {
  const token = process.env.TELEGRAM_BOT_TOKEN || process.env.telegram_bot_token || process.env.TELEGRAM_TOKEN || process.env.BOT_TOKEN;
  if(body.copyReceipt){
    const response=await fetch('https://api.telegram.org/bot'+token+'/copyMessage',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({chat_id:body.chat_id,from_chat_id:body.from_chat_id,message_id:body.message_id,caption:body.text}),signal:AbortSignal.timeout(8000)});
    return response.json();
  }
  if(body.receiptId||body.cabinetReceipt){
    const receipt=body.cabinetReceipt?(await pipeline([['GET','poker21:cabinet-receipt:'+body.cabinetReceipt]],{throwOnError:true}))[0].result:await require('./club-team').withdrawalReceipt(body.receiptId);
    const match=/^data:(image\/jpeg|image\/png|application\/pdf);base64,(.+)$/.exec(receipt);
    if(!match)throw Error('Не удалось прочитать чек');
    const ext={'image/jpeg':'jpg','image/png':'png','application/pdf':'pdf'}[match[1]];
    const form=new FormData();
    form.set('chat_id',body.chat_id);
    form.set('caption',body.text);
    if(body.reply_markup)form.set('reply_markup',JSON.stringify(body.reply_markup));
    form.set('document',new Blob([Buffer.from(match[2],'base64')],{type:match[1]}),'Чек.'+ext);
    const response=await fetch('https://api.telegram.org/bot'+token+'/sendDocument',{method:'POST',body:form,signal:AbortSignal.timeout(12000)});
    return response.json();
  }
  const method = body.caption ? 'editMessageCaption' : body.message_id ? 'editMessageText' : 'sendMessage';
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
  });
  const result = await response.json();
  if (!result.ok && body.message_id && /message is not modified/i.test(result.description || '')) return { ok: true, result: { message_id: body.message_id } };
  if (!editOnly && !result.ok && body.message_id && /message to edit not found|message can't be edited/i.test(result.description || '')) {
    const { message_id, ...fallback } = body;
    if(body.caption){fallback.text=body.caption;delete fallback.caption;}
    return sendTelegram(fallback);
  }
  return result;
}

async function drain({ redis = pipeline, send = sendTelegram, now = Date.now, eventId, minuteRecovery = false, budgetMs = 18000 } = {}) {
  const started = now();
  const call = async commands => {
    const rows = await redis(commands, { context: 'financial-outbox', timeoutMs: 3000 });
    if (!Array.isArray(rows) || rows.some(r => r.error)) throw new Error('Outbox storage unavailable');
    return rows.map(r => r.result);
  };
  let ids;
  if (eventId) {
    ids = [eventId];
  } else {
    // All due jobs share the same recovery path. Never scan delayed retries.
    [ids] = await call([['ZRANGEBYSCORE', DUE, '-inf', String(now()), 'LIMIT', '0', minuteRecovery ? '100' : '10']]);
    if (minuteRecovery) {
      const priority = id => /^(withdrawal-(paid|claim|cancelled|expired|extended|daily):|sender-withdrawal:|club-deal-owner-update:)/.test(id) ? 0 : 1;
      ids.sort((a,b)=>priority(a)-priority(b));
    }
  }
  let delivered = 0;
  for (const id of ids || []) {
    if (now() - started >= budgetMs) break;
    const key = PREFIX + id;
    const lock = PREFIX+id.replace(/^withdrawal-(?:cancelled|expired|extended):/,'withdrawal-claim:')+':lock';
    const lease = randomUUID();
    const [acquired] = await call([['SET', lock, lease, 'NX', 'PX', '120000']]);
    if (acquired !== 'OK') continue;
    let retryAt=0, failure, editVersion;
    function retry(message,code=0,delay=0){
      retryAt=Math.max(retryAt,now()+delay);
      failure={at:now(),code,message};
    }
    try {
      const [raw,cancelled,failed,completed]=await call([['GET',key],['GET',key+':cancelled'],['GET',key+':failed'],['GET',key+':delivered']]);
      // Offer edits reuse their key for subsequent versions. Payment notices do not.
      if(!id.startsWith('offer-status:') && (cancelled || failed || (eventId && completed))){
        if(cancelled || failed)await call([['ZREM',DUE,id]]);
        continue;
      }
      if (!raw) {
        await call([['ZREM',DUE,id],['SET',key+':error',JSON.stringify({at:now(),message:'Missing outbox event'})]]);
        continue;
      }
      if(id.startsWith('offer-status:')){
        editVersion=raw;
        try{await require('./published-offer-status').deliver(id,raw,call,send,keyHolders);}
        catch(error){
          retry('Notification update unavailable');
          console.error('published-offer-status',error.message);
        }
        continue;
      }
      const event = JSON.parse(raw);
      if(event.kind==='withdrawal-confirmed'){
        const [paid,access]=await call([['GET',PREFIX+'withdrawal-paid:'+event.reservationId],['GET','poker21:club-cabinet:access:v1']]);
        if(paid){
          const copies=messages(JSON.parse(paid),JSON.parse(access||'{}').clubs||{});
          const results=await Promise.allSettled(copies.map(copy=>syncConfirmedMessage(event.reservationId,copy.chat_id,call,send)));
          if(results.some(result=>result.status==='rejected')){
            retry('Notification update unavailable');
            continue;
          }
        }
        await call([['ZREM',DUE,id],['SET',key+':delivered',String(now())]]);
        continue;
      }
      if(event.kind==='deal'&&event.item.paidAt)await syncSenderReceipt('sender-receipt:'+event.item.id+':'+event.item.paidAt,call,send);
      if(event.kind==='withdrawal-daily')await syncSenderReceipt('sender-withdrawal:'+id.slice('withdrawal-daily:'.length),call,send);
      // Cancel legacy queued broadcasts without sending or deleting their audit history.
      if ((event.kind==='requisite-request' && (event.cancelledAt||event.expiresAt<=now())) || event.kind === 'summary' || (event.kind==='club-dialog'&&!event.route)) {
        await call([['ZREM', DUE, id], ['SET', key + ':cancelled', String(now())]]);
        continue;
      }
      const receiverReceipt=event.kind==='receiver-receipt';
      const receiptDecision=['without-receipt','receipt-required'].includes(event.kind);
      if(receiverReceipt||receiptDecision){
        const [stored]=await call([['GET','poker21:telegram-report:payment-details:'+event.itemId]]);
        const item=JSON.parse(stored||'null');
        if(receiverReceipt?(item?.status!=='paid'||item.paidAt!==event.paidAt):(item?.status!=='awaiting_receipt'||!item.paymentReportedAt||(event.kind==='without-receipt'&&item.receiptRequiredAt))){
          await call([['ZREM',DUE,id],['SET',key+':cancelled',String(now())]]);
          continue;
        }
      }
      const paymentStatus=['payment-recheck','payment-rejected'].includes(event.kind);
      if(paymentStatus&&!event.clubId&&event.chatId){
        const [binding]=await call([['GET','poker21:telegram-report:club-chat:'+event.chatId]]);
        event.clubId=JSON.parse(binding||'{}')?.clubId;
      }
      const withdrawalNotice=['withdrawal-claim','withdrawal-cancelled','withdrawal-expired','withdrawal-extended','withdrawal-paid','withdrawal-daily'].includes(event.kind);
      const offerNotice = event.kind === "published-offer" || event.kind === "requisite-request" || event.kind === "requisites-list";
      const privateDeal = event.kind==='referral-credit' || event.kind==='withdrawal-group' || event.kind==='club-deal-owner-update' || event.kind==='club-transfer' || event.kind === 'club-balance-merge' || receiptDecision || receiverReceipt || event.kind==='requisite-proposal' || offerNotice || withdrawalNotice || event.kind === 'deal' || !!event.route || paymentStatus;
      const [access] = privateDeal ? await call([['GET','poker21:club-cabinet:access:v1']]) : [];
      const directory=access?JSON.parse(access).clubs||{}:{};
      if(withdrawalNotice&&event.clubId){
        const club=directory[event.clubId];
        event.club=club?.customName||event.club;
        event.contactId=event.contactId||club?.owner;
      }
      if(event.kind==='referral-credit'){
        const groups=await require('./api-handlers/telegram-report-webhook').dealClubGroups([event.clubId],call);
        event.groupChats=groups.get(String(event.clubId))||[];
      }
      let payloads = messages(event,directory);
      if(offerNotice){
        payloads=await require('./offer-preferences').personalize(event,payloads,call);
        await require('./offer-delivery').distribute(id,payloads,call,require('@vercel/queue').send);
        continue;
      }
      if((receiverReceipt||receiptDecision||event.kind==='referral-credit')&&!payloads.length){
        retry('Recipient unavailable',0,60000);
        continue;
      }
      const receiptKey = i => ['referral-credit','club-transfer','deal','withdrawal-group'].includes(event.kind) && /^-\d+$/.test(payloads[i].chat_id)
        ? key+':group:'+payloads[i].chat_id : event.kind === 'club-balance-merge'
        ? key + ':club:' + payloads[i].clubId + ':recipient:' + payloads[i].chat_id
        : event.kind==='withdrawal-daily' ? key+':recipient:'+payloads[i].chat_id+':part:'+payloads.slice(0,i).filter(p=>p.chat_id===payloads[i].chat_id).length : withdrawalNotice || receiverReceipt || receiptDecision || event.kind==='club-deal-owner-update' ? key+':recipient:'+payloads[i].chat_id : privateDeal ? key + ':admin:' + i : key + ':sent:' + i;
      const mergeReceipts = event.kind === 'club-balance-merge' && payloads.length
        ? await call(payloads.map((_, i) => ['GET', receiptKey(i)]))
        : null;
      for (let index = 0; index < payloads.length; index++) {
        if (now() - started >= budgetMs || (event.kind==='requisite-request' && event.expiresAt<=now())) break;
        const receipt = receiptKey(index);
        const sent = mergeReceipts ? mergeReceipts[index] : (await call([['GET', receipt]]))[0];
        const sync=()=>syncConfirmedMessage(id.slice(id.indexOf(':')+1),payloads[index].chat_id,call,send);
        if(event.kind==='withdrawal-daily'||(event.kind==='withdrawal-paid'&&sent))await sync();
        if(event.kind==='sender-receipt'&&sent)await syncSenderReceipt(id,call,send);
        if(['withdrawal-cancelled','withdrawal-expired','withdrawal-extended'].includes(event.kind)){
          if(!sent){
            await syncBookingMessage(event,payloads[index].chat_id,call,send);
            await call([['SET',receipt,'done']]);
          }
          continue;
        }
        if(event.kind==='withdrawal-claim'&&sent)await syncBookingMessage(event,payloads[index].chat_id,call,send);
        const editGroupNotice=event.kind==='withdrawal-group' && event.editExisting && /^\d+$/.test(sent||'');
        const editedReceipt=receipt+':formatted';
        if(sent && (!editGroupNotice || (await call([['GET',editedReceipt]]))[0]))continue;
        let result;
        const { clubId, ...message } = payloads[index];
        // Keep the original receipt key stable across retries of queued notices.
        if (/^-[1-9]\d*$/.test(message.chat_id)) {
          message.chat_id = require('./club-ledger-account').currentChat(message.chat_id);
        }
        try { result = message.chat_id ? await send(editGroupNotice?{...message,message_id:Number(sent),editOnly:true}:message) : {ok:false,description:'Администратор клуба не подключён'}; } catch (_) { result = { ok: false, description: 'Telegram response unavailable' }; }
        if (!result.ok) {
          retry(result.description || 'delivery failed',result.error_code || 0,Number(result.parameters?.retry_after || 0)*1000);
          if (privateDeal) continue;
          break;
        }
        const messageId=result.result?.message_id;
        const saved=[editGroupNotice ? ['SET',editedReceipt,'1'] : ['SET',receipt,String(messageId || 'sent')]];
        if(event.kind==='withdrawal-group' && event.item && !editGroupNotice)saved.push(['SET',editedReceipt,'1']);
        if(event.route && messageId)saved.unshift(['SET','poker21:dialog-reply:'+payloads[index].chat_id+':'+messageId,JSON.stringify(event.route)]);
        await call(saved);
        if(event.kind==='withdrawal-claim')await syncBookingMessage(event,payloads[index].chat_id,call,send);
        if(event.kind==='sender-receipt')await syncSenderReceipt(id,call,send);
        if(event.kind==='withdrawal-paid')await sync();
        delivered++;
      }
      const receipts = !payloads.length ? [] : await call(payloads.map((_, i) => ['GET', receiptKey(i)]));
      if(event.kind==='withdrawal-group' && event.editExisting && receipts.every(Boolean)){
        const edits=await call(receipts.map((_,i)=>['GET',receiptKey(i)+':formatted']));
        if(!edits.every((edited,i)=>edited||!/^\d+$/.test(receipts[i])))continue;
      }
      if (receipts.every(Boolean)) await call([['ZREM', DUE, id], ['SET', key + ':delivered', String(now())]]);
    } catch (error) {
      retry('Notification processing failed');
      console.error('financial-outbox',id.split(':')[0],error.name);
    } finally {
      try {
        if(failure){
          // Count failed rounds, not recipients. Preserve the audit record for manual review.
          const roundKey=editVersion ? key+':v'+editVersion : key;
          const [attempts]=await call([['INCR',roundKey+':attempts']]);
          const next=Math.max(retryAt,now()+Math.min(3600000,30000*2**Math.min(Number(attempts),7)));
          const commands=[['SET',key+':error',JSON.stringify(failure)]];
          if(editVersion){
            // A newer edit may have been queued while Telegram was responding.
            commands.push(['EVAL',`if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end
              if tonumber(ARGV[2])>=8 then
                redis.call('SET',KEYS[3],ARGV[3])
                return redis.call('ZREM',KEYS[2],ARGV[4])
              end
              return redis.call('ZADD',KEYS[2],ARGV[5],ARGV[4])`,3,key,DUE,roundKey+':failed',editVersion,attempts,now(),id,next]);
          } else if(Number(attempts)>=8){
            commands.push(['SET',key+':failed',String(now())],['ZREM',DUE,id]);
            console.error('financial-outbox retries exhausted',id.split(':')[0]);
          } else commands.push(['ZADD',DUE,String(next),id]);
          await call(commands);
        }
      } finally {
        await call([['EVAL', "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0", '1', lock, lease]]);
      }
    }
  }
  return { delivered };
}
module.exports = { sendTelegram, confirmedMessage, drain, messages, keyHolders, PREFIX, DUE };
