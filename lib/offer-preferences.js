'use strict';

const options = [
  ['silent', 'Без звука'],
  ['minimum', 'Показывать только от 5 000 ₽'],
  ['maximum', 'Показывать только до 5 000 ₽'],
];
const key = id => 'poker21:offer-preferences:' + id;
const read = id => ['HMGET', key(id), 'silent', 'off', 'minimum', 'maximum'];
const enabled = value => String(value) === '1';

function hasMaximum(values) {
  return values[3] == null ? values[2] === 'max' : enabled(values[3]);
}

function keyboard(values, token, proposalLabel="Предложить реквизиты") {
  const rows=options.map(([field,label]) => {
    const on = field === 'maximum' ? hasMaximum(values) : enabled(values[field === 'silent' ? 0 : 2]);
    return [{text:(on ? '✅ ' : '☐ ') + label, callback_data:'offerpref:'+field+':'+(on?'0':'1')}];
  });
  if(token) rows.unshift([{text:proposalLabel,callback_data:"propose:"+token}]);
  else rows.unshift([{text:'📋 Посмотреть заявки',url:require('./requisite-widget').cabinetUrl('requisites').href}]);
  return {inline_keyboard:rows};
}

function qualifies(event, mode = "1") {
  const matches = cents => mode === "max" ? cents <= 500000 : cents >= 500000;
  if (event.amountCents != null) return event.currency === 'rub' && matches(event.amountCents);
  // Offers already queued before structured amounts were introduced.
  const match = /^([\d\s]+(?:,\d+)?) ₽$/.exec((event.text || '').split('\n')[1] || '');
  return !!match && matches(Math.round(Number(match[1].replace(/\s/g,'').replace(',','.')) * 100));
}

function matchesPreference(event, values) {
  const minimum = enabled(values[2]);
  const maximum = hasMaximum(values);
  return minimum === maximum || qualifies(event, maximum ? "max" : "1");
}

function formatRequisitesList(offers, withdrawalError) {
  const money = new Intl.NumberFormat('ru-RU', {maximumFractionDigits:2});
  const lines = ['Свободные реквизиты · ' + offers.length, ''];
  for (const offer of offers.slice(0,25)) {
    const currency = offer.currency === 'usd' ? ' $' : ' ₽';
    const minimum = offer.minimumCents > 0 && offer.minimumCents < offer.amountCents
      ? ' (от ' + money.format(offer.minimumCents/100) + currency + ')'
      : '';
    lines.push(money.format(offer.amountCents/100) + currency + minimum
      + (offer.bank ? ' · ' + offer.bank : ''));
  }
  if (!offers.length) lines.push('Свободных реквизитов пока нет.');
  if (offers.length > 25) lines.push('Остальные заявки — в кабинете.');
  if (withdrawalError) lines.push('Заявки из Депозитов временно недоступны.');
  return lines.join('\n');
}

async function personalize(event, payloads, call) {
  if (!payloads.length) return [];
  const rows = await call(payloads.map(p => read(p.chat_id)));
  return payloads.flatMap((p,i) => {
    const values = rows[i];
    if (!Array.isArray(values) || values.length < 3) throw Error('Offer preferences unavailable');
    if (enabled(values[1])) return [];
    if (event.kind === "requisites-list") {
      const offers = event.offers.filter(offer => matchesPreference(offer, values));
      if (!offers.length) return [];
      p = {...p,text:formatRequisitesList(offers,event.withdrawalError)};
    } else if (!matchesPreference(event, values)) return [];
    return [{...p, disable_notification:enabled(values[0]), reply_markup:keyboard(values,event.kind==="requisite-request"?event.token:null,event.requestType && event.requestType!=="card"?"Ответить на запрос":undefined)}];
  });
}

async function handle(callback, redis, telegram) {
  const match = /^offerpref:(silent|off|minimum|maximum):([01])$/.exec(callback?.data || '');
  if (!match) return false;
  const chat = callback.message?.chat;
  if (chat?.type !== 'private' || String(chat.id) !== String(callback.from?.id)) {
    await telegram('answerCallbackQuery',{callback_query_id:callback.id,text:'Настройки доступны в личном чате.'});
    return true;
  }
  const [,field,value] = match;
  const rows = await redis([['HSET',key(chat.id),field,value],read(chat.id)],{throwOnError:true,context:'offer-preferences'});
  if (rows?.some(row=>row.error) || !Array.isArray(rows?.[1]?.result)) throw Error('Could not save offer preferences');
  const proposal=callback.message.reply_markup?.inline_keyboard?.flat().find(b=>/^propose:[a-f0-9]{32}$/.test(b.callback_data||''));
  const edit = await telegram('editMessageReplyMarkup',{chat_id:chat.id,message_id:callback.message.message_id,reply_markup:keyboard(rows[1].result,proposal?.callback_data.slice(8),proposal?.text)});
  if (!edit?.ok && !/message is not modified/i.test(edit?.description || '')) throw Error('Could not update offer buttons');
  await telegram('answerCallbackQuery',{callback_query_id:callback.id,text:'Настройки сохранены'});
  return true;
}
module.exports={personalize,handle,keyboard,read,qualifies,matchesPreference,formatRequisitesList};
