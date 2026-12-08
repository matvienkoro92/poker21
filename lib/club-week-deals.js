'use strict';
const {dealUrl}=require('./requisite-widget');
const {DAY_MS:day,dealWeekStart}=require('./club-deal-day');
const msk=10800000;
const date=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric'});
const weekday=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',weekday:'long'});
const clock=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});
const money=(cents,currency)=>(cents/100).toLocaleString('ru-RU',{minimumFractionDigits:2})+(currency==='usd'?' $':' ₽');
const byTime=(a,b)=>a.at-b.at||a.id.localeCompare(b.id);
const manualNote=row=>row.manual?' · ручная сделка · комиссия '+money(row.fee,row.currency):'';
const dealLine=(row,index)=>(index+1)+'. '+clock.format(row.at)+' · '+(row.transferDirection||row.payer+' → '+row.owner)+' · '+money(row.amount,row.currency)+manualNote(row);
const formatTotals=totals=>[...totals].map(([currency,cents])=>money(cents,currency)).join(' + ');
function addTotal(totals,row){
  totals.set(row.currency,(totals.get(row.currency)||0)+row.amount);
}
function dailyTotalLine(totals){
  const nonzero=new Map([...totals].filter(([,amount])=>amount!==0));
  return nonzero.size?'Итого за день: '+formatTotals(nonzero):'';
}
function reportText(blocks,separator){
  let text='';
  const entities=[];
  for(const block of blocks){
    if(text)text+=separator;
    text+=block.text;
    if(block.total){
      text+='\n';
      entities.push({type:'bold',offset:text.length,length:block.total.length});
      text+=block.total;
    }
  }
  return {text,...(entities.length?{entities}:{})};
}
function clubKey(party){
  if(party.id)return (party.type||'club')+':'+party.id;
  return String(party.name).normalize('NFKC').trim().toLocaleLowerCase('ru-RU');
}
function confirmedDeals(items,credits,clubs){
  const rows=[];
  const mirrors=new Set();
  const voided=new Set(items.filter(x=>x.status==='voided'&&x.reservationId).map(x=>String(x.reservationId)));
  const reservations=new Set();
  for(const c of credits){
    const at=Number(c.confirmedAt);
    const id=String(c.id||'');
    if(!id||voided.has(id)||reservations.has(id)||!Number.isFinite(at)||!Number.isSafeInteger(c.amountCents)||c.amountCents<=0)continue;
    reservations.add(id);
    const stamp=new Date(at+msk).toISOString().slice(0,10).replace(/-/g,'');
    mirrors.add('deposit-'+c.id);
    if(c.takingFeeBps==null)mirrors.add('deposit-'+stamp+'-758417-'+c.clubId+'-'+String(c.amountCents/100));
    rows.push({at,withdrawal:true,id:'withdrawal:owner-'+c.id,payer:clubs.get(String(c.clubId))||String(c.clubId),owner:'Два туза',payerKey:clubKey({id:c.clubId}),ownerKey:clubKey({id:'758417'}),amount:c.amountCents,currency:'rub'});
  }
  for(const x of items){
    if(x.status==='confirmed'&&!mirrors.has(x.id)&&!reservations.has(String(x.reservationId)))rows.push({at:Date.parse(x.confirmedAt),takenByHouse:x.payer.type!=='union'&&String(x.payer.id)==='758417',id:'history-'+x.id,...(x.manual?{manual:true,transferDirection:x.transferDirection,fee:x.balanceOperation.feeCents}:{}),payer:x.payer.name,owner:x.owner.name,payerKey:clubKey(x.payer),ownerKey:clubKey(x.owner),amount:x.amountCents,currency:x.currency||'rub'});
  }
  return rows;
}
function dealTotals(rows){
  const totals={};
  for(const row of rows){
    const currency=row.currency==='usd'?'usd':'rub';
    const summary=totals[currency] ||= {gross:0,taken:0,net:0};
    summary.gross+=row.amount;
    if(row.takenByHouse)summary.taken+=row.amount;
    else summary.net+=row.amount;
  }
  return totals;
}
function weekStart(now,previous){
  return dealWeekStart(now)-(previous?7*day:0);
}
function clubReport(rows,title,callback,requestedPage){
  const pairs=new Map();
  const collator=new Intl.Collator('ru-RU',{sensitivity:'base',numeric:true});
  for(const row of rows){
    const clubs=[[row.payerKey,row.payer],[row.ownerKey,row.owner]].sort((a,b)=>a[0].localeCompare(b[0]));
    const key=JSON.stringify(clubs.map(([id])=>id));
    if(!pairs.has(key))pairs.set(key,{names:clubs.map(([,name])=>name).sort(collator.compare),rows:[]});
    pairs.get(key).rows.push(row);
  }
  const heading=title+'\nПо клубам · сделок: '+rows.length;
  const pages=[[]];
  let number=0;
  for(const pair of [...pairs.values()].sort((a,b)=>collator.compare(a.names[0],b.names[0])||collator.compare(a.names[1],b.names[1]))){
    const name=pair.names.join(' ↔ ')+' · операций: '+pair.rows.length;
    for(const [index,row] of pair.rows.sort(byTime).entries()){
      let current=pages.at(-1);
      const line=(index+1)+'. '+date.format(row.at).slice(0,5)+' '+clock.format(row.at)+' · '+(row.transferDirection||row.payer+' → '+row.owner)+' · '+money(row.amount,row.currency)+manualNote(row);
      const previous=current.at(-1)?.pair===pair;
      const added=(previous?'':'\n'+name+'\n')+line;
      if(current.length>=12||current.reduce((sum,item)=>sum+item.text.length+1,heading.length)+added.length>3900){
        current=[];pages.push(current);
      }
      current.push({pair,text:(current.at(-1)?.pair===pair?'':'\n'+name+'\n')+line,row,number:++number});
    }
  }
  const page=Math.min(requestedPage??0,pages.length-1);
  const entries=pages[page];
  const buttons=entries.filter(({row})=>!row.manual).map(({row,number})=>[{text:'Открыть сделку №'+number,url:dealUrl(row.id)}]);
  const nav=[];
  if(page>0)nav.push({text:'‹ Назад',callback_data:callback('clubs:'+(page-1))});
  if(page+1<pages.length)nav.push({text:'Дальше ›',callback_data:callback('clubs:'+(page+1))});
  if(nav.length)buttons.push(nav);
  buttons.push([{text:'‹ По дням',callback_data:callback('week')}]);
  const lines=[heading,...entries.map(entry=>entry.text)];
  if(!rows.length)lines.push('Сделок нет');
  if(pages.length>1)lines.push('','Страница '+(page+1)+' из '+pages.length);
  return {text:lines.join('\n'),reply_markup:{inline_keyboard:buttons}};
}
function reportStart(now,previous,selection){
  const selectedStart=selection?.start;
  const legacyStart=selectedStart+6*60*60*1000;
  return weekStart(legacyStart,false)===legacyStart ? legacyStart : selectedStart ?? weekStart(now,previous);
}
function messages(items,credits,clubs,now,previous,selection){
  const start=reportStart(now,previous,selection);
  if(!Number.isSafeInteger(start)||start<0||start>weekStart(now,false)||weekStart(start,false)!==start)return [];
  const days=Array.from({length:7},()=>[]);
  for(const row of confirmedDeals(items,credits,clubs)){
    const index=Math.floor((row.at-start)/day);
    if(days[index]&&row.at<=now)days[index].push(row);
  }
  const title='Сделки · '+date.format(start)+' — '+date.format(start+6*day)+' · 06:00–06:00 МСК';
  const callback=(view)=>'weekdeals:'+start+':'+view;
  if(selection?.view==='clubs')return [clubReport(days.flat(),title,callback,selection.page)];
  if(selection?.day == null){
    const summaries=[];
    const details=[];
    const buttons=days.map((rows,i)=>{
      const at=start+i*day,name=weekday.format(at);
      const heading=date.format(at)+' · '+name;
      const dailyTotals=new Map();
      for(const row of rows){
        addTotal(dailyTotals,row);
      }
      const summary=heading+' · '+(at>now?'ещё не наступил':rows.length?String(rows.length):'сделок нет');
      const total=dailyTotalLine(dailyTotals);
      summaries.push({text:summary,total});
      details.push({text:[summary,...rows.sort(byTime).map(dealLine)].join('\n'),total});
      return [{text:'Сделки '+name,callback_data:callback(i+':0')}];
    });
    buttons.unshift([{text:'По клубам',callback_data:callback('clubs:0')}]);
    const count=days.reduce((sum,rows)=>sum+rows.length,0);
    const totals=Object.entries(dealTotals(days.flat()));
    const formatWeek=key=>formatTotals(totals.map(([currency,summary])=>[currency,summary[key]]));
    const footer={text:'Сделок за неделю: '+count};
    if(count){
      footer.text+='\nОборот: '+formatWeek('gross')+'\nВзял клуб «Два Туза»: −'+formatWeek('taken').replace(/ \+ /g,' −');
      footer.total='Итого: '+formatWeek('net');
    }
    const expanded=reportText([{text:title},...details,footer],'\n\n');
    const compact=reportText([{text:title},...summaries,footer,{text:'Полный список сделок доступен по кнопкам дней.'}],'\n\n');
    return [{...(expanded.text.length<=4096?expanded:compact),reply_markup:{inline_keyboard:buttons}}];
  }
  const i=selection.day,at=start+i*day;
  const rows=days[i].sort(byTime);
  const label=weekday.format(at);
  const heading='Сделки · '+label+' · '+date.format(at)+' · 06:00–06:00 МСК';
  const pages=[{lines:[heading,''],buttons:[]}];
  for(const [index,row] of rows.entries()){
    const n=index+1,time=clock.format(row.at);
    const line=dealLine(row,index);
    let current=pages[pages.length-1];
    if(current.buttons.length>=12||current.lines.join('\n').length+line.length>3650){
      current={lines:[heading,''],buttons:[]};
      pages.push(current);
    }
    current.lines.push(line);
    if(!row.manual)current.buttons.push([{text:'Открыть сделку №'+n+' · '+time,url:dealUrl(row.id)}]);
  }
  const page=Math.min(selection.page,pages.length-1);
  const {lines,buttons}=pages[page];
  if(!rows.length)lines.push(at>now?'День ещё не наступил':'Сделок нет');
  if(pages.length>1){
    const navigation=[];
    if(page>0)navigation.push({text:'‹ Назад',callback_data:callback(i+':'+(page-1))});
    if(page+1<pages.length)navigation.push({text:'Дальше ›',callback_data:callback(i+':'+(page+1))});
    buttons.push(navigation);
    lines.push('','Страница '+(page+1)+' из '+pages.length);
  }
  buttons.push([{text:'‹ К неделе',callback_data:callback('week')}]);
  const totals=new Map();
  for(const row of rows)addTotal(totals,row);
  return [{...reportText([{text:lines.join('\n'),total:dailyTotalLine(totals)}],''),reply_markup:{inline_keyboard:buttons}}];
}
module.exports={reportStart,messages,confirmedDeals,dealTotals};
