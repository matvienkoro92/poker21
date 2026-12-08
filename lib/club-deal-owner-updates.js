'use strict';

const ownerIds = ['388008256', '5053253480'];

function update(previous, item, notice, amount) {
  let status;
  let attachment = {};
  if (notice?.kind === 'sender-receipt') {
    status = 'Получен чек';
    attachment = notice.cabinetReceipt ? {cabinetReceipt:notice.cabinetReceipt} :
      {from_chat_id:notice.fromChat, message_id:Number(notice.fromMessage), copyReceipt:true};
  } else if (notice?.kind === 'payment-recheck') status = 'Запрошена повторная проверка';
  else if (notice?.kind === 'receipt-required') status = 'Получатель запросил чек';
  else if (notice?.kind === 'without-receipt') status = 'Плательщик сообщил об оплате без чека';
  else if (notice?.kind === 'payment-rejected' || item.paymentDisputedAt !== previous.paymentDisputedAt && item.paymentDisputedAt) status = 'Получатель сообщил о непоступлении';
  else if (item.claimExtendedAt && item.claimExtendedAt !== previous.claimExtendedAt) status = 'Бронь продлена';
  else if (item.status !== previous.status) status = {
    claimed:'🟢 Бронь взята', awaiting_receipt:'Ожидается чек', open:item.expiredBookingAt && item.expiredBookingAt !== previous.expiredBookingAt ? '⏱ Срок брони истёк · снова в пуле' : '↩️ Бронь снята вручную · снова в пуле',
    cancelled:'Заявка отменена', paid:'Оплата отмечена',
  }[item.status];
  if (!status) return null;
  const payer=item.payer||previous.payer;
  const payerName=payer?.name||payer?.id;
  const ownerName=item.owner?.name||item.owner?.id;
  const bookingChange=item.status!==previous.status&&['claimed','open'].includes(item.status)&&!notice;
  const parties=bookingChange
    ? [payerName&&(item.status==='open'?'Бронь была у':'Взял')+' «'+payerName+'»',ownerName&&'Реквизиты «'+ownerName+'»'].filter(Boolean).join('\n')
    : [payerName,ownerName].filter(Boolean).join(' → ');
  return {kind:'club-deal-owner-update',text:[status+' · '+amount,parties,'Заявка '+item.id].filter(Boolean).join('\n'),attachment,
    senderAlreadyNotified:notice?.kind==='sender-receipt' ? String(notice.sender) : ''};
}

// Append inside the same successful compare-and-set as the deal transition.
const enqueueLua = `
  if ARGV[#ARGV] ~= '' then
    local event=cjson.decode(ARGV[#ARGV])
    redis.call('SET','poker21:financial-outbox:'..event.id,ARGV[#ARGV])
    redis.call('ZADD','poker21:financial-outbox:due',0,event.id)
  end`;
function serialize(previous,item,notice,amount){
  const event=update(previous,item,notice,amount);
  return event ? JSON.stringify({...event,id:'club-deal-owner-update:'+require('node:crypto').randomUUID()}) : '';
}
module.exports={ownerIds,serialize,enqueueLua};
