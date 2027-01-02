(() => {
  const panel=document.getElementById('desk-team'), box=panel.querySelector('section'), status=panel.querySelector('[role=status]');
  const networkLine=document.getElementById('network-deal-totals')||document.createElement('small');
  networkLine.id='network-deal-totals';
  networkLine.hidden=true;
  if(networkLine)api({action:'network-deal-totals'}).then(({count,rub,usd})=>{
    const sums=[];
    if(rub||!usd)sums.push((rub/100).toLocaleString('ru-RU')+' ₽');
    if(usd)sums.push((usd/100).toLocaleString('ru-RU')+' $');
    networkLine.textContent='Всего проведено сделок: '+count.toLocaleString('ru-RU')+' · '+sums.join(' + ');
    networkLine.hidden=false;
  }).catch(()=>{});
  let noticeTimer;
  function showNotice(text){
    clearTimeout(noticeTimer);
    status.textContent=text;
    noticeTimer=setTimeout(()=>{if(status.textContent===text)status.textContent='';},5000);
  }
  const selectedGroups=new Map();
  const receiptFeedback=new Map();
  let active='', data, busy=false;
  let refreshVisibleList, tickVisibleBookings,refreshBalances;
  const collapsedRegistries = new Set();
  let bookedCardToShow;
  const selectedOffer=/^deal_(w_)?([a-zA-Z0-9-]{1,80})$/.exec(window.Telegram?.WebApp?.initDataUnsafe?.start_param||'');
  let widgetOffer=selectedOffer?(selectedOffer[1]?'withdrawal:':'')+selectedOffer[2]:'';
  let historyDeal=widgetOffer.startsWith('history-')?widgetOffer.slice(8):'';
  if(historyDeal)widgetOffer='';
  const ownerBooking=widgetOffer.startsWith('withdrawal:owner-')?widgetOffer.slice('withdrawal:owner-'.length):'';
  let openRequisitesOnLaunch=window.Telegram?.WebApp?.initDataUnsafe?.start_param==='requisites';
  if(historyDeal||widgetOffer||openRequisitesOnLaunch)panel.open=true;
  const node=(tag,text)=>{const el=document.createElement(tag);if(text instanceof Node)el.append(text);else el.textContent=text;return el;};
  const clubName=document.querySelector('.desk-brand-club');
  const brandLogo=document.querySelector('.desk-brand > img');
  const balanceTransferButton=button(brandLogo.cloneNode(),openBalanceTransfer);
  balanceTransferButton.className='desk-balance-transfer';
  balanceTransferButton.title='Перенести балансы реквизитов';
  balanceTransferButton.setAttribute('aria-label',balanceTransferButton.title);
  balanceTransferButton.setAttribute('aria-haspopup','dialog');
  function openBalanceTransfer(){
    const requestId=crypto.randomUUID();
    const dialog=node('dialog','');
    dialog.className='placement-editor deal-confirm';
    dialog.setAttribute('aria-label',balanceTransferButton.title);
    const feedback=node('p','');
    feedback.setAttribute('role','status');
    const close=button('Закрыть',()=>dialog.close(),'secondary');
    const submit=button('Перенести балансы',async()=>{
      submit.disabled=close.disabled=true;
      feedback.textContent='Переносим балансы…';
      try{
        const result=await api({action:'merge-club-requisite-balances',requestId});
        feedback.textContent=result.count
          ? 'Перенос выполнен. Клубов: '+result.clubCount+'. Отчёты поставлены в очередь.'
          : 'Ненулевых балансов реквизитов нет.';
        submit.hidden=true;
        void Promise.resolve(refreshBalances?.()).catch(()=>{});
      }catch(error){
        feedback.textContent=error.message;
        submit.disabled=false;
      }finally{
        close.disabled=false;
      }
    });
    dialog.addEventListener('cancel',event=>{if(close.disabled)event.preventDefault();});
    dialog.onclose=()=>dialog.remove();
    dialog.append(node('h3',balanceTransferButton.title),
      node('p','Все текущие балансы реквизитов клубов перейдут в основные с сохранением знака. Бот отправит отчёт владельцу и в привязанные группы каждого клуба, у которого изменился баланс.'),
      feedback,close,submit);
    document.body.append(dialog);
    dialog.showModal();
  }

  const clubsIcon=button('♣',openConnectedClubs);
  clubsIcon.className='connected-clubs-icon';clubsIcon.title='Клубы';
  clubsIcon.setAttribute('aria-label',clubsIcon.title);clubsIcon.setAttribute('aria-haspopup','dialog');
  document.querySelector('.desk-brand-title').after(clubsIcon);
  function clubActivityTable(clubs,activity,{labelId,showTotals=false,completedOnly=false,paymentBalance=null}={}){
    const table=node('table','');table.className='connected-clubs-table';
    if(labelId)table.setAttribute('aria-labelledby',labelId);
    else table.setAttribute('aria-label','Активность клуба');
    const headers=table.createTHead().insertRow();
    for(const label of ['Клуб','Отправил','Размещено']){
      const heading=node('th',completedOnly&&label==='Клуб'?'Ваш клуб':label);heading.scope='col';
      if(label==='Размещено')heading.append(node('small','(получил/должен)'));
      if(label==='Отправил')heading.append(node('small','(мне должны)'));
      headers.append(heading);
    }
    const body=table.createTBody();
    const amountFormat=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
    const netFormat=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2,signDisplay:'exceptZero'});
    function addActivity(row,count,cents,confirmed,confirmedCents,direction){
      const cell=row.insertCell();
      if((completedOnly?confirmed:count)==null){cell.textContent='—';return;}
      function appendAmounts(container,number,amounts){
        container.append(node('small',amountFormat.format(number)+' шт.'));
        const sign=direction==='placed'?-1:1;
        const rub=amounts?.rub||0;
        if(rub||!amounts?.usd)container.append(node('strong',amountFormat.format(rub?sign*rub/100:0)+'\u00a0₽'));
        if(amounts?.usd)container.append(node('strong',amountFormat.format(sign*amounts.usd/100)+'\u00a0$'));
      }
      if(!completedOnly&&row.parentNode===body){
        const total=node('div','');
        if(count===0)total.className='connected-clubs-empty';
        appendAmounts(total,count,cents);
        cell.append(total);
      }
      if(confirmed==null)return;
      const completed=node('div','');
      completed.className='connected-clubs-completed connected-clubs-completed--'+direction;
      completed.setAttribute('aria-label','Проведено: '+confirmed+' шт.');
      appendAmounts(completed,confirmed,confirmedCents);
      cell.append(completed);
    }
    function addClubRow(row,name,stats){
      const club=node('th',name);
      club.scope='row';row.append(club);
      for(const {id,username} of stats?.contacts||[]){
        const link=node('a',username||'ID '+id);
        link.className='connected-club-contact';
        link.href=username?'https://t.me/'+username.slice(1):'tg://user?id='+id;
        link.target='_blank';
        link.rel='noopener noreferrer';
        club.append(link);
      }
      if(stats?.journal){
        const open=button('Журнал операций',()=>{
          const dialog=node('dialog','');
          dialog.className='placement-editor connected-clubs-dialog club-journal-dialog';
          dialog.setAttribute('aria-label','Журнал операций · '+name);
          const title=node('h3',name+' · Журнал операций');
          const close=button('Закрыть',()=>dialog.close());
          const header=node('div','');
          header.append(title,close);
          dialog.append(header,node('small',table.closest('dialog').querySelector('select').selectedOptions[0].text+' · МСК'));
          const date=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'});
          for(const entry of [...stats.journal].sort((a,b)=>b.at-a.at)){
            const time=Number.isFinite(entry.at)?date.format(entry.at):'Дата неизвестна';
            const unit=entry.currency==='usd'?'$':'₽';
            const detail=node('p',time+' · ');
            const label=node('span',entry.label);
            if(entry.sent)label.className='journal-positive';
            const balance=node('small',balanceTransition(entry.before,entry.after,unit));
            if(Number.isSafeInteger(entry.before)&&Number.isSafeInteger(entry.after)){
              if(entry.after>entry.before)balance.className='journal-positive';
              if(entry.after<entry.before)balance.className='journal-negative';
            }
            detail.append(label,' · '+netFormat.format(entry.cents/100)+' '+unit,node('br',''),balance);
            dialog.append(detail);
          }
          if(!stats.journal.length)dialog.append(node('p','За этот период завершённых сделок нет.'));
          table.closest('dialog').append(dialog);
          dialog.onclose=()=>dialog.remove();
          dialog.showModal();
        });
        open.className='connected-club-journal';
        club.append(open);
      }
      if(showTotals&&row.parentNode===body&&stats?.netAfterFeeCents){
        const text=clubBalancesText([name],[stats],true);
        club.append(clubBalanceCopyButton('Скопировать итоговый баланс · '+name,()=>text));
      }
      addActivity(row,stats?.taken,stats?.takenCents,stats?.takenCompleted,stats?.takenCompletedCents,'taken');
      addActivity(row,stats?.placed,stats?.placedCents,stats?.placedCompleted,stats?.placedCompletedCents,'placed');
      if(completedOnly?paymentBalance:stats?.placedCompletedCents&&stats?.takenCompletedCents){
        const {placedCompletedCents:placed,takenCompletedCents:taken}=stats;
        const total=node('div','');
        total.className='connected-clubs-net';
        const afterFee=node('div','');
        afterFee.className='connected-clubs-net';
        for(const [currency,symbol] of [['rub','₽'],['usd','$']]){
          const cents=completedOnly?paymentBalance[currency]:taken[currency]-placed[currency];
          if(currency==='usd'&&!cents&&(completedOnly||!placed.usd&&!taken.usd))continue;
          const amount=cents/100;
          const value=node('strong',netFormat.format(amount)+'\u00a0'+symbol);
          if(amount)value.className=amount<0?'connected-clubs-net--negative':'connected-clubs-net--positive';
          const label=amount<0?'Я должен':amount>0?'Мне должны':'Итого';
          total.append(node('small',label),value);
          if(!completedOnly&&stats.netAfterFeeCents){
            const net=stats.netAfterFeeCents[currency];
            const result=node('strong',netFormat.format(net/100)+'\u00a0'+symbol);
            if(net)result.className=net<0?'connected-clubs-net--negative':'connected-clubs-net--positive';
            afterFee.append(node('small','После комиссии'),result);
          }
        }
        if(afterFee.childElementCount)row.cells[1].append(afterFee);
        row.cells[2].append(total);
      }
    }
    for(const [index,name] of clubs.entries()){
      const stats=activity?.[index];
      addClubRow(body.insertRow(),name,stats);
      for(const member of stats?.members||[]){
        const row=body.insertRow(),heading=node('th',member.label);
        heading.scope='row';row.append(heading);
        for(const [field,direction] of [['takenCompleted','taken'],['placedCompleted','placed']]){
          addActivity(row,null,null,member[field],member[field+'Cents'],direction);
        }
      }
    }
    if(showTotals&&clubs.length&&activity?.length===clubs.length){
      const totals={};
      if(activity.every(stats=>stats.netAfterFeeCents)){
        totals.netAfterFeeCents={rub:0,usd:0};
        for(const stats of activity){
          totals.netAfterFeeCents.rub+=stats.netAfterFeeCents.rub;
          totals.netAfterFeeCents.usd+=stats.netAfterFeeCents.usd;
        }
      }
      for(const field of ['placed','taken','placedCompleted','takenCompleted']){
        totals[field]=0;
        const cents=totals[field+'Cents']={rub:0,usd:0};
        for(const stats of activity){
          totals[field]+=stats[field]||0;
          cents.rub+=stats[field+'Cents']?.rub||0;
          cents.usd+=stats[field+'Cents']?.usd||0;
        }
      }
      const footer=table.createTFoot().insertRow();
      const summary=footer.insertCell();summary.colSpan=3;
      const blocks=node('div','');blocks.className='club-summary-blocks';summary.append(blocks);
      function block(label,kind){
        const el=node('div','');el.className='club-summary-block '+kind;
        el.append(node('small',label));blocks.append(el);return el;
      }
      for(const title of ['Оборотка','Балансы']){
        const heading=node('strong',title);
        heading.className='club-summary-heading';
        blocks.append(heading);
      }
      const received=block('Пришло','received'),sent=block('Ушло','sent');
      const base=block('Без списаний',''),adjusted=block('Со списаниями','personal');
      received.append(node('small',totals.takenCompleted+' шт.'));
      sent.append(node('small',totals.placedCompleted+' шт.'));
      if(activity.every(row=>row.settlement)){
        function metric(cell,label,cents,symbol){
          const box=node('div','');box.className='connected-clubs-net';
          const value=node('strong',cents===null?'—':netFormat.format(cents/100)+' '+symbol);
          if(cents)value.className=cents<0?'connected-clubs-net--negative':'connected-clubs-net--positive';
          box.append(node('small',label),value);cell.append(box);
        }
        for(const [currency,symbol] of [['rub','₽'],['usd','$']]){
          const rows=activity.map(row=>row.settlement[currency]);
          const transfer=activity.reduce((sum,row)=>sum+(row.transferNetCents?.[currency]||0),0);
          const debit=activity.reduce((sum,r)=>sum+(r.personal?.[currency].debit||0),0);
          const credit=activity.reduce((sum,r)=>sum+(r.personal?.[currency].credit||0),0);
          if(currency==='usd'&&!transfer&&!debit&&!credit&&!totals.takenCompletedCents.usd&&!totals.placedCompletedCents.usd)continue;
          const complete=rows.every(r=>!r.incomplete);
          const referral=rows.reduce((sum,r)=>sum+r.referral,0);
          const fee=-rows.reduce((sum,r)=>sum+r.delta,transfer);
          const money=cents=>amountFormat.format(cents/100)+' '+symbol;
          received.append(node('strong',money(totals.takenCompletedCents[currency])));
          sent.append(node('strong',money(-totals.placedCompletedCents[currency]||0)));
          base.append(node('strong',complete?money(-fee||0):'—'));
          const moves=node('span',netFormat.format(debit/100)+' / '+netFormat.format(credit/100)+'\u00a0'+symbol);
          moves.title='Списания / начисления';
          const balance=node('strong',complete?money(-fee+debit+credit):'—');
          adjusted.append(balance,moves);
          const feeRow=table.tFoot.insertRow();
          feeRow.className='club-fee-summary';
          metric(feeRow.insertCell(),'Общая комиссия',complete?fee:null,symbol);
          metric(feeRow.insertCell(),'Моя часть',complete?fee-referral:null,symbol);
          metric(feeRow.insertCell(),'Рефералам',complete?referral:null,symbol);
        }
      }
    }
    const viewport=node('div',table);viewport.className='connected-clubs-viewport';
    return viewport;
  }
  function clubActivityPeriodSelect(){
    const period=node('select','');
    period.className='connected-clubs-period';
    period.setAttribute('aria-label','Период активности');
    for(const [value,label] of [['current-week','Текущая неделя'],['previous-week','Прошлая неделя'],['all','Всё время']]){
      period.append(new Option(label,value));
    }
    return period;
  }
  function showWeekDates(select,weekStart){
    if(!Number.isFinite(weekStart))return;
    const day=86400000;
    const format=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit'});
    for(const [index,name] of ['Текущая неделя','Прошлая неделя'].entries()){
      const start=weekStart-index*7*day;
      select.options[index].text=name+' · '+format.format(start)+'–'+format.format(start+6*day);
    }
  }
  function clubBalanceCopyButton(title,getText){
    const copy=button('⧉',async()=>{
      const text=getText();
      if(!text)return;
      try{
        await copyClubBalanceTable(text);
        if(text===getText()){copy.textContent='✓';copy.setAttribute('aria-label','Скопировано');}
      }catch{
        window.prompt('Скопируйте балансы клубов',text);
      }
    });
    copy.className='connected-clubs-copy';
    copy.title=title;
    copy.setAttribute('aria-label',title);
    return copy;
  }
  function weeklyClubText(name,period,stats){
    const money=new Intl.NumberFormat('ru-RU',{useGrouping:false,maximumFractionDigits:2});
    const currencies=['rub'];
    if(stats.takenCompletedCents.usd||stats.placedCompletedCents.usd)currencies.push('usd');
    const header=['Участник','Сделок'];
    for(const currency of currencies){
      const unit=currency==='rub'?'₽':'$';
      header.push('Отправил, '+unit,'Разместил, '+unit);
    }
    const rows=[[name,period],header];
    function append(label,row){
      const cells=[label,(row?.takenCompleted||0)+(row?.placedCompleted||0)];
      for(const currency of currencies){
        cells.push(money.format((row?.takenCompletedCents[currency]||0)/100),
          money.format(-(row?.placedCompletedCents[currency]||0)/100||0));
      }
      rows.push(cells);
    }
    for(const row of stats.members)if(!row.unattributed)append(row.label,row);
    append('Итого по клубу',stats);
    append('В том числе без установленного автора',stats.members.find(row=>row.unattributed));
    return rows.map(row=>row.map(cell=>String(cell).replace(/[\t\r\n]+/g,' ')).join('\t')).join('\n');
  }
  function clubBalancesText(clubs,activity,includeZero=false){
    const format=new Intl.NumberFormat('ru-RU',{useGrouping:false,maximumFractionDigits:2});
    const lines=[];
    const currencies=['rub'];
    if(activity?.some(row=>row?.netAfterFeeCents?.usd||row?.transferNetCents?.usd||
      row?.personal?.payment?.usd?.debit||row?.personal?.payment?.usd?.credit||row?.settlement?.usd?.referralReceived||row?.settlement?.usd?.referral||row?.settlement?.usd?.fee||row?.settlement?.usd?.debits||row?.settlement?.usd?.credits||row?.settlement?.usd?.incomplete))currencies.push('usd');
    const headers=['Клуб'];
    for(const currency of currencies){
      const unit=currency==='rub'?'₽':'$';
      for(const label of ['Итого','Межклубные переводы','Итого баланс после переводов','Ручные списания','Ручные начисления','Контрольное итого','Оборотка — списания','Оборотка — начисления','Комиссия','Минус рефералы','Начисления'])headers.push(label+' ('+unit+')');
    }
    const totals=Array(headers.length-1).fill(0);
    const formatCell=cents=>Number.isSafeInteger(cents)?format.format(cents/100):'';
    clubs.forEach((name,index)=>{
      const stats=activity?.[index];
      if(!stats?.netAfterFeeCents||!stats.transferNetCents)return;
      const amounts=[];
      let hasActivity=false;
      for(const currency of currencies){
        const transfer=stats.transferNetCents[currency];
        const total=0-stats.netAfterFeeCents[currency];
        const sums=stats.settlement?.[currency];
        const known=Number.isSafeInteger(sums?.debits)&&Number.isSafeInteger(sums?.credits)&&!sums.incomplete;
        const manual=stats.personal?.payment?.[currency];
        hasActivity ||= Boolean(total||transfer||sums?.fee||sums?.referral||sums?.referralReceived||manual?.debit||manual?.credit||sums?.debits||sums?.credits||sums?.incomplete);
        const afterTransfers=total-transfer;
        // Exported balances use the opposite sign to the club ledger.
        const control=manual?afterTransfers-manual.debit-manual.credit:null;
        amounts.push(total,0-transfer,afterTransfers,manual?.debit,manual?.credit,control,
          known?sums.debits:null,known?sums.credits:null,
          known&&!sums.feeIncomplete?sums.fee:null,
          known&&Number.isSafeInteger(sums.referral)?0-sums.referral:null,
          sums?.referralReceived);
      }
      if(!includeZero&&!hasActivity)return;
      lines.push([name.replace(/[\t\r\n]+/g,' '),...amounts.map(formatCell)].join('\t'));
      amounts.forEach((value,column)=>{
        if(totals[column]!==null)totals[column]=Number.isSafeInteger(value)?totals[column]+value:null;
      });
    });
    if(lines.length&&!includeZero){
      lines.push(['Итого',...totals.map(formatCell)].join('\t'));
      const netTotals=headers.map((header,index)=>{
        if(!header.startsWith('Ручные начисления (')&&!header.startsWith('Оборотка — начисления (')&&
          !header.startsWith('Минус рефералы ('))return '';
        const debit=totals[index-2],credit=totals[index-1];
        return debit===null||credit===null?'':formatCell(debit+credit);
      });
      netTotals[0]='Итого по ручным операциям, оборотке и комиссии за вычетом рефералов';
      lines.push(netTotals.join('\t'));
    }
    return lines.length?[headers.join('\t'),...lines].join('\n'):'';
  }
  async function copyClubBalanceTable(text){
    const table=document.createElement('table');
    const lines=text.split('\n');
    const totalColumns=lines[0].split('\t').map(header=>header.startsWith('Итого ')||header.startsWith('Контрольное итого ')||header.startsWith('Комиссия (')||header.startsWith('Минус рефералы (')||header.startsWith('Начисления ('));
    for(const [rowIndex,line] of lines.entries()){
      const isFooter=rowIndex>=lines.length-2&&rowIndex>1&&(line.startsWith('Итого\t')||line.startsWith('Итого по ручным операциям, оборотке и комиссии за вычетом рефералов\t'));
      const row=table.insertRow();
      for(const [index,value] of line.split('\t').entries()){
        const cell=row.insertCell();
        cell.textContent=value;
        if(isFooter){
          cell.style.backgroundColor='#b6d7a8';
          cell.style.fontWeight='bold';
        }else if(totalColumns[index])cell.style.backgroundColor='#d9ead3';
      }
    }
    const html=table.outerHTML;
    if(window.ClipboardItem&&navigator.clipboard?.write){
      try{
        await navigator.clipboard.write([new ClipboardItem({
          'text/plain':new Blob([text],{type:'text/plain'}),
          'text/html':new Blob([html],{type:'text/html'})
        })]);
        return;
      }catch{}
    }
    let copied=false;
    const onCopy=event=>{
      if(!event.clipboardData)return;
      event.clipboardData.setData('text/plain',text);
      event.clipboardData.setData('text/html',html);
      event.preventDefault();
      copied=true;
    };
    document.addEventListener('copy',onCopy);
    try{document.execCommand('copy');}
    finally{document.removeEventListener('copy',onCopy);}
    if(!copied)await navigator.clipboard.writeText(text);
  }
  let ownClubPeriod='current-week';
  async function openConnectedClubs(){
    const dialog=node('dialog','');dialog.className='placement-editor connected-clubs-dialog';
    dialog.classList.add('club-list-page');
    dialog.setAttribute('aria-labelledby','connected-clubs-title');
    const title=node('h3','Клубы');title.id='connected-clubs-title';
    const close=button('×',()=>dialog.close());close.setAttribute('aria-label','Закрыть');
    const head=node('div','');head.append(title,close);
    const period=clubActivityPeriodSelect();
    period.hidden=true;
    const content=node('div','');content.setAttribute('aria-live','polite');
    const search=node('input','');
    search.type='search';
    search.className='connected-clubs-search';
    search.placeholder='Поиск клуба';
    search.setAttribute('aria-label','Поиск клуба');
    let loaded,loadVersion=0,copyText='';
    const copy=clubBalanceCopyButton('Скопировать итоговые балансы',()=>copyText);
    search.hidden=true;
    search.id='connected-clubs-query';
    const toggle=button('',()=>{
      search.hidden=!search.hidden;
      toggle.setAttribute('aria-expanded',String(!search.hidden));
      if(search.hidden){search.value='';render();toggle.focus();}
      else search.focus();
    });
    toggle.className='club-list-search-toggle';
    toggle.title='Поиск клуба';
    toggle.setAttribute('aria-label',toggle.title);
    toggle.setAttribute('aria-controls',search.id);
    toggle.setAttribute('aria-expanded','false');
    head.insertBefore(copy,close);
    head.insertBefore(toggle,close);
    content.className='club-list-content';
    function render(){
      if(!loaded)return;
      const {clubs,activity,withdrawalsUnavailable}=loaded;
      const query=search.value.trim().toLocaleLowerCase('ru');
      const names=[],stats=[];
      clubs.forEach((name,index)=>{
        const row=activity?.[index];
        const fields=[name,...(row?.contacts||[]).map(contact=>contact.username||'')];
        if(!fields.some(text=>text.toLocaleLowerCase('ru').includes(query)))return;
        names.push(name);
        if(activity)stats.push(row);
      });
      title.textContent='Клубы · '+(query?names.length+' из ':'')+clubs.length;
      if(!names.length){
        content.replaceChildren(node('p',clubs.length?'Клубы не найдены.':'Пока нет подключённых клубов.'));
      }else if(activity){
        content.replaceChildren(clubActivityTable(names,stats,{labelId:title.id,showTotals:true}));
      }else{
        const list=node('ul','');list.className='connected-clubs-names';
        for(const name of names)list.append(node('li',name));
        content.replaceChildren(list);
      }
      if(withdrawalsUnavailable)content.prepend(node('p','Выводы из «Депозитов» временно недоступны. Показаны прямые сделки Poker21.'));
    }
    search.addEventListener('input',render);
    period.addEventListener('change',load);
    dialog.append(head,period,search,content);clubsIcon.closest('.club-desk').append(dialog);
    dialog.onclose=()=>dialog.remove();dialog.showModal();
    async function load(){
      const version=++loadVersion;
      loaded=null;
      copyText='';
      copy.disabled=true;
      copy.textContent='⧉';
      copy.setAttribute('aria-label',copy.title);
      content.textContent='Загружаем клубы…';
      try{
        const result=await api({action:'public-club-list',period:period.value});
        if(!dialog.open||version!==loadVersion)return;
        loaded=result;
        copyText=clubBalancesText(result.clubs,result.activity);
        copy.disabled=!copyText;
        showWeekDates(period,result.weekStart);
        period.hidden=!result.activity;
        render();
      }catch{
        if(dialog.open&&version===loadVersion)content.replaceChildren(node('p','Не удалось загрузить клубы.'),button('Повторить',load));
      }
    }
    await load();
  }
  const copyMiniApp=document.getElementById('clubMiniAppCopy');
  const transferButton=button('⇄',openTransfer);
  transferButton.className='club-header-copy';
  transferButton.title='Перевод';transferButton.setAttribute('aria-haspopup','dialog');
  transferButton.setAttribute('aria-label','Перевод');
  transferButton.hidden=true;
  copyMiniApp.after(transferButton);
  const headerActions=button('⋯',()=>{
    const dialog=node('dialog','');
    dialog.className='placement-editor header-actions-dialog';
    dialog.setAttribute('aria-label','Действия клуба');
    for(const [control,label] of [[clubsIcon,'Клубы'],[copyMiniApp,'Скопировать ссылку'],[transferButton,'Перевод']]){
      if(control.hidden)continue;
      dialog.append(button(label,()=>{dialog.close();control.click();}));
    }
    dialog.append(button('Закрыть',()=>dialog.close(),'secondary'));
    dialog.onclose=()=>dialog.remove();
    document.body.append(dialog);dialog.showModal();
  });
  headerActions.className='club-header-actions';
  headerActions.setAttribute('aria-label','Действия клуба');
  headerActions.setAttribute('aria-haspopup','dialog');
  transferButton.after(headerActions);
  let transferBalances=null;
  function transferIdButton(id,prefix){
    const label=prefix+id;
    let timer;
    const control=button(label,async()=>{
      try{await navigator.clipboard.writeText(id);}
      catch{window.prompt('Скопируйте ID для перевода',id);return;}
      clearTimeout(timer);
      control.textContent='Скопировано';
      timer=setTimeout(()=>{control.textContent=label;},1800);
    });
    control.title='Скопировать ID для перевода';
    control.setAttribute('aria-live','polite');
    return control;
  }
  function openTransfer(){
    const clubId=active;
    const dialog=node('dialog','');
    dialog.className='club-transfer-dialog';
    const title=node('h2','Перевод');
    title.id='club-transfer-title';dialog.setAttribute('aria-labelledby',title.id);
    const form=node('form','');
    const own=transferIdButton(clubId,'Ваш ID: ');
    const recipient=node('input',''),amount=node('input',''),account=node('select','');
    recipient.autocapitalize='characters';recipient.pattern='([Kk]\\-[0-9A-Za-z]+|[0-9]+)';recipient.required=true;
    amount.inputMode='decimal';amount.required=true;
    const choices={rub:'Основной · ₽',usd:'Основной · $',paymentRub:'Реквизиты · ₽',paymentUsd:'Реквизиты · $'};
    for(const [key,name] of Object.entries(choices)){
      const opt=node('option',name+(transferBalances?' · '+money(transferBalances[key],key.toLowerCase().endsWith('usd')?'USD':'RUB'):''));
      opt.value=key;account.append(opt);
    }
    function labeled(text,control){const label=node('label',text);label.append(control);return label;}
    const feedback=node('p','');feedback.setAttribute('role','status');
    const submit=node('button','Перевести');submit.type='submit';
    const close=button('Закрыть',()=>dialog.close());
    let pending=false,requestId=crypto.randomUUID();
    form.oninput=()=>{requestId=crypto.randomUUID();feedback.textContent='';};
    form.onsubmit=async e=>{
      e.preventDefault();if(pending)return;
      pending=true;for(const control of form.elements)control.disabled=true;
      try{
        await api({action:'club-transfer',clubId,to:recipient.value.trim(),amount:amount.value.trim(),account:account.value,requestId});
        feedback.textContent='Перевод выполнен.';
        submit.hidden=true;close.disabled=false;
        refreshBalances?.();
      }catch(error){
        feedback.textContent=error.message;
        for(const control of form.elements)control.disabled=false;
      }finally{pending=false;}
    };
    form.append(own,labeled('Счёт и валюта',account),labeled('ID клуба-получателя',recipient),labeled('Сумма',amount),feedback,submit,close);
    dialog.append(title,form);document.body.append(dialog);
    dialog.oncancel=e=>{if(pending)e.preventDefault();};
    dialog.onclose=()=>dialog.remove();dialog.showModal();
  }
  let copyMiniAppTimer;
  if(copyMiniApp)copyMiniApp.addEventListener('click',async()=>{
    const link=data?.miniAppInviteUrl;
    if(!link)return;
    try{
      await navigator.clipboard.writeText(link);
    }catch{
      window.prompt('Скопируйте ссылку на мини-приложение',link);
      return;
    }
    clearTimeout(copyMiniAppTimer);
    copyMiniApp.dataset.copied='true';
    copyMiniApp.setAttribute('aria-label','Ссылка скопирована');
    copyMiniAppTimer=setTimeout(()=>{
      delete copyMiniApp.dataset.copied;
      copyMiniApp.setAttribute('aria-label','Скопировать ссылку на мини-приложение');
    },1800);
  });
  const headerBalance=node('div','');headerBalance.hidden=true;headerBalance.className='club-header-balance';
  document.querySelector('.desk-brand').append(headerBalance);
  const finance=node('section','');
  finance.id='club-finance';finance.hidden=true;
  const journalButton=button('📋 Журнал операций');
  journalButton.className='club-journal-toggle';
  journalButton.setAttribute('aria-controls',finance.id);
  let historyRequest=0;
  journalButton.onclick=async()=>{
    finance.hidden=!finance.hidden;
    const version=++historyRequest,clubId=active;
    journalButton.setAttribute('aria-expanded',String(!finance.hidden));
    if(finance.hidden)return;
    finance.textContent='Загружаем журнал операций…';
    try{
      const {rows,canSeeActors}=await api({action:'transfer-history',clubId});
      if(version!==historyRequest||active!==clubId||finance.hidden)return;
      finance.replaceChildren(node('h3','📋 Журнал операций'));
      const list=node('div','');list.className='deal-journal-list';
      const time=new Intl.DateTimeFormat('ru-RU',{
        timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',
      });
      const renderRows=visible=>{
        list.replaceChildren();
        if(!visible.length)list.append(node('p',rows.length?'По этому фильтру сделок нет.':'Завершённых сделок пока нет.'));
        for(const r of visible){
          const entry=node('article','');entry.className='deal-entry';
          const signed=typeof r.takenByClub==='boolean';
          const prefix=r.referral?(r.amount<0?'−':'+'):signed?(r.takenByClub?'🟢 +':'🔴 −'):'💳 ';
          const amount=node('strong',prefix+money(Math.abs(r.amount),r.currency));
          amount.className='deal-journal-amount';
          const direction=r.referral?((r.amount<0?'Отмена реферального начисления':'Реферальное начисление')+' · '+r.referral):signed?(r.takenByClub?'Оплачено за '+r.owner:'Получено от '+r.payer):r.payer+' → '+r.owner;
          entry.append(amount,node('span',direction),node('small',time.format(new Date(r.at))+' МСК'));
          for(const actor of r.actors||[]){
            const role=actor.role==='owner'?' (владелец)':actor.role==='staff'?' (администратор)':'';
            entry.append(node('small',actor.action+' · '+actor.label+role));
          }
          if(r.canVoid)entry.append(button('Подробнее',()=>openHistoryDeal(r.id),'cancel-action'));
          list.append(entry);
        }
      };
      if(canSeeActors){
        const filter=node('label','Участник сделки');filter.className='deal-journal-filter';
        const select=node('select','');
        select.append(new Option('Все сделки',''),new Option('Владелец','owner'),new Option('Все администраторы','staff'));
        const people=new Map();
        for(const row of rows){
          for(const actor of row.actors||[]){
            if(actor.role!=='owner'&&!people.has(actor.id))people.set(actor.id,actor.label);
          }
        }
        for(const [id,label] of [...people].sort((a,b)=>a[1].localeCompare(b[1],'ru'))){
          select.append(new Option(label,'person:'+id));
        }
        select.onchange=()=>renderRows(rows.filter(row=>!select.value||row.actors?.some(actor=>
          actor.role===select.value||'person:'+actor.id===select.value)));
        filter.append(select);finance.append(filter);
      }
      renderRows(rows);
      finance.append(list);
    }catch{
      if(version===historyRequest&&active===clubId&&!finance.hidden){
        finance.replaceChildren(node('h3','📋 Журнал операций'),node('p','Не удалось загрузить сделки.'));
      }
    }
  };
  async function openHistoryDeal(id){
    const dialog=node('dialog','');dialog.className='placement-editor';
    dialog.setAttribute('aria-label','Сделка');
    const content=node('div','Загрузка…');
    const close=button('Закрыть',()=>dialog.close(),'secondary');
    dialog.append(content,close);document.body.append(dialog);dialog.onclose=()=>dialog.remove();dialog.showModal();
    const date=t=>new Date(t).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК';
    try{
      const d=await api({action:'deal-preview',item:id});
      if(d.voided){content.textContent='Сделка уже отменена.';return;}
      content.replaceChildren(node('h3',money(d.amount,d.currency)+' · '+date(d.at)),node('p',d.sides[0].name+' → '+d.sides[1].name));
      if(!d.revision)return;
      content.append(node('h4','После отмены'));
      for(const side of d.sides){
        content.append(node('strong',side.name+' · '+side.ledger),node('p',money(side.before,d.currency)+' → '+money(side.after,d.currency)),
          node('small','Комиссия в исходной проводке: '+money(side.fee,d.currency)));
        if(side.movedAt)content.append(node('p','Перенос в основной баланс: '+date(side.movedAt)));
        if(side.resetAt)content.append(node('p','Основной баланс установлен в '+money(side.resetValue,d.currency)+' · '+date(side.resetAt)));
      }
      const error=node('p','');error.setAttribute('role','alert');
      const confirm=button('Подтвердить отмену сделки',async()=>{
        confirm.disabled=true;
        try{
          await api({action:'deal-void',item:id,revision:d.revision});
          content.textContent='Сделка отменена. Балансы обновлены.';
          if(!finance.hidden){finance.hidden=true;await journalButton.onclick();}
          await refreshBalances?.();
        }catch(e){error.textContent=e.message;}
      },'danger');
      content.append(confirm,error);
    }catch(e){content.textContent=e.message;}
  }
  const broadcastPanel=node('section','');
  broadcastPanel.id='club-requisites-broadcast';
  broadcastPanel.hidden=true;
  const broadcastStatus=node('small','');
  broadcastStatus.setAttribute('role','status');
  let broadcastStatusVersion=0;
  async function loadBroadcastStatus(){
    if(broadcastPanel.hidden)return;
    const version=++broadcastStatusVersion;
    try{
      const {broadcast}=await api({action:'broadcast-requisites-status'});
      if(version!==broadcastStatusVersion)return;
      if(!broadcast){
        broadcastStatus.textContent='Здесь появится статус следующей рассылки.';
        return;
      }
      const time=new Date(broadcast.createdAt).toLocaleString('ru-RU',{
        timeZone:'Europe/Moscow',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',
      });
      const summary=broadcast.total===null?'В очереди, формируем список получателей.':[
        'Получателей: '+broadcast.total,'Принял Telegram: '+broadcast.sent,
        'В очереди: '+broadcast.pending,'Пропущено: '+broadcast.skipped,'С ошибкой отправки: '+broadcast.retrying,
      ].join(' · ');
      broadcastStatus.textContent='Последняя рассылка · '+time+' МСК\n'+summary;
    }catch{
      if(version===broadcastStatusVersion&&!broadcastStatus.textContent)broadcastStatus.textContent='Не удалось загрузить статус рассылки.';
    }
  }

  const broadcastButton=button('Разослать реквизиты клубам',()=>{
    const requestId=crypto.randomUUID();
    confirmDeal('Отправить список свободных реквизитов пользователям с ключом клуба?','Разослать','primary',async()=>{
      broadcastButton.disabled=true;
      broadcastStatusVersion++;
      broadcastStatus.textContent='Ставим рассылку в очередь…';
      try{
        await api({action:'broadcast-requisites',requestId});
        broadcastStatus.textContent='Рассылка поставлена в очередь.';
        await loadBroadcastStatus();
      }catch(e){
        broadcastStatus.textContent=e.message;
      }finally{
        broadcastButton.disabled=false;
      }
    });
  });
  broadcastPanel.append(broadcastButton,broadcastStatus);
  document.querySelector('.desk-evening').before(broadcastPanel);
  const requestsPanel=node('section','');
  requestsPanel.id='club-requests';
  requestsPanel.hidden=true;
  document.querySelector('.desk-evening').after(requestsPanel);
  const issuer=section('Создать ключ',panel.parentElement);
  issuer.classList.add('club-issuer','club-key-panel');issuer.hidden=true;
  const issuerBody=node('div','');issuer.append(issuerBody);
  let issuedInvite=null;
  const issuerStatus=node('p','');issuerStatus.setAttribute('role','status');issuer.append(issuerStatus);
  function currentBalance(rub,usd){
    const values=document.createDocumentFragment();
    for(const [cents,symbol] of [[rub,'₽'],[usd,'$']]){
      if(symbol==='$'&&!cents)continue;
      if(values.childNodes.length)values.append(' · ');
      const amount=node('span',((cents??0)/100).toLocaleString('ru-RU')+' '+symbol);
      amount.className=cents>0?'balance-positive':cents<0?'balance-negative':'balance-zero';
      values.append(amount);
    }
    return values;
  }
  const pendingConfirmations=section('Ждут подтверждения',issuer.parentElement);
  broadcastPanel.after(pendingConfirmations);
  pendingConfirmations.hidden=true;
  pendingConfirmations.classList.add('club-issuer','owner-hub','pending-confirmations');
  const confirmationSummary=pendingConfirmations.querySelector('summary');
  const confirmationContent=node('div','');
  confirmationContent.setAttribute('aria-live','polite');
  let confirmationAttempted=false;
  let confirmationsLoadedAt=0;
  const confirmationRefresh=button('Обновить',loadPendingConfirmations);
  pendingConfirmations.append(confirmationContent,confirmationRefresh);
  pendingConfirmations.addEventListener('toggle',()=>{if(pendingConfirmations.open && Date.now()-confirmationsLoadedAt>30000)loadPendingConfirmations();});

  async function loadPendingConfirmations(){
    if(pendingConfirmations.hidden||confirmationRefresh.disabled)return;
    confirmationAttempted=true;
    confirmationRefresh.disabled=true;
    confirmationContent.textContent='Загрузка…';
    try{
      const {deals}=await api({action:'pending-club-confirmations'});
      confirmationsLoadedAt=Date.now();
      confirmationSummary.textContent='Ждут подтверждения · '+deals.length;
      confirmationContent.replaceChildren();
      if(!deals.length)confirmationContent.append(node('p','Сделок на подтверждении нет.'));
      const money=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
      const date=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow'});
      for(const deal of deals){
        const row=node('article','');
        const route=node('div','');
        const amount=money.format(deal.amountCents/100)+' '+(deal.currency==='USD'?'$':'₽');
        route.append(node('strong',deal.payer+' → '+deal.recipient),node('strong',amount));
        row.append(route);
        const paid=Date.parse(deal.paidAt);
        if(Number.isFinite(paid)){
          const minutes=Math.max(0,Math.floor((Date.now()-paid)/60000));
          const hours=Math.floor(minutes/60);
          const elapsed=(hours?hours+' ч ':'')+minutes%60+' мин';
          row.append(node('small',date.format(paid)+' МСК · ждёт '+elapsed));
        }
        confirmationContent.append(row);
      }
    }catch(e){
      confirmationsLoadedAt=0;
      confirmationSummary.textContent='Ждут подтверждения';
      confirmationContent.textContent=e.message;
    }finally{
      confirmationRefresh.disabled=false;
    }
  }

  const clubList=section('Список клубов',issuer.parentElement);
  issuer.after(clubList);clubList.classList.add('club-issuer','owner-hub');clubList.hidden=true;
  const contents=node('div','');clubList.append(contents);
  const weekly=weeklyPanel(issuer.parentElement);
  clubList.after(weekly);
  weekly.classList.add('club-issuer','owner-hub');
  weekly.hidden=true;
  const manual=section('Провести сделку вручную',issuer.parentElement);
  weekly.after(manual);manual.hidden=true;manual.classList.add('club-issuer');
  const journal=section('Журнал чеков',issuer.parentElement);
  manual.after(journal);journal.hidden=true;journal.classList.add('club-issuer','owner-hub');
  const journalDay=node('input',''),journalSearch=node('input',''),journalBody=node('div','');
  journalDay.type='date';journalDay.setAttribute('aria-label','Дата по Москве');
  journalDay.value=new Date(Date.now()+10800000).toISOString().slice(0,10);
  journalSearch.type='search';journalSearch.placeholder='Клуб, сумма, ID или причина';
  const eventNames={
    large:'Файл больше 2 МБ',empty:'Пустой файл',format:'Нужен JPG, PNG или PDF',busy:'Другое действие ещё выполняется',
    reading:'Выбран файл',sending:'Начата отправка',readError:'Ошибка чтения файла',timeout:'За 45 секунд нет ответа',
    network:'Нет связи с кабинетом',http:'Ответ HTTP',invalidResponse:'Не удалось разобрать ответ',
    received:'Запрос получен',saved:'Чек сохранён',unavailable:'Бронь недоступна (истекла, отменена или уже обработана)',
    badFile:'Сервер отклонил формат или размер файла',invalid:'Некорректный запрос',denied:'Нет доступа',missing:'Заявка не найдена',
    conflict:'Статус заявки изменился',largeServer:'Запрос слишком большой',limited:'Слишком много запросов',
    service:'Сервис временно недоступен',serverError:'Ошибка сервера, проверьте статус',upstreamTimeout:'Реестр не ответил вовремя'
  };
  let journalRows=[],journalVersion=0;
  function paintJournal(){
    const groups=new Map();
    for(const r of journalRows){
      const id=JSON.stringify([r.clubId,r.actor,r.item,r.attempt]);
      if(!groups.has(id))groups.set(id,[]);
      groups.get(id).push(r);
    }
    const query=journalSearch.value.toLowerCase().trim().replace(/\s/g,'');
    journalBody.replaceChildren();
    for(const group of groups.values()){
      const r=group[0],info=group.find(x=>x.bytes!=null);
      const label=r.club+(info?.amount?' · '+info.amount.toLocaleString('ru-RU')+(info.currency==='usd'?' $':' ₽'):'')+
        (info?' · '+Math.ceil(info.bytes/1024)+' КБ':'');
      const card=node('div','');card.style.cssText='padding:12px 0;border-bottom:1px solid #8885;overflow-wrap:anywhere';
      card.append(node('strong',label),node('div','Бронь '+r.item+' · ID отправителя '+r.actor));
      for(const row of group.slice().reverse()){
        const time=new Date(row.at).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow',hour12:false});
        const delayed=row.when&&Math.abs(row.at-row.when)>5000?' (на устройстве '+new Date(row.when).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+')':'';
        card.append(node('div',time+delayed+' · '+(row.when?'Приложение':'Сервер')+' · '+eventNames[row.code]+(row.status?' '+row.status:'')));
      }
      if(!group.some(x=>x.code==='saved'))card.append(node('small','В этом списке нет подтверждения сохранения.'));
      if((card.textContent+' '+r.clubId).toLowerCase().replace(/\s/g,'').includes(query))journalBody.append(card);
    }
    if(!journalBody.childElementCount)journalBody.textContent='Записей не найдено.';
  }
  async function loadJournal(more=false){
    const version=++journalVersion;
    if(!more){journalRows=[];journalBody.textContent='Загрузка…';}
    journalMore.disabled=true;
    try{
      const {rows}=await api({action:'receipt-journal',date:journalDay.value,offset:journalRows.length});
      if(version!==journalVersion)return;
      journalRows.push(...rows);paintJournal();
      journalMore.hidden=rows.length<100||journalRows.length>=20000;
    }catch(e){if(version===journalVersion)journalBody.textContent=e.message;}
    finally{if(version===journalVersion)journalMore.disabled=false;}
  }
  const journalMore=button('Показать ещё',()=>loadJournal(true));
  journalMore.hidden=true;
  journal.append(node('small','Время МСК · поиск по загруженным записям'),journalDay,journalSearch,
    button('Обновить',()=>loadJournal()),journalBody,journalMore);
  journal.ontoggle=()=>{if(journal.open)loadJournal();else{journalVersion++;journalRows=[];journalBody.replaceChildren();}};
  journalDay.onchange=()=>loadJournal();
  journalSearch.oninput=paintJournal;
  const transferForm=node('form','');
  const fromClub=node('select',''),toClub=node('select',''),ledger=node('select',''),sum=node('input','');
  for(const field of [fromClub,toClub,sum])field.required=true;
  sum.inputMode='decimal';
  for(const [key,name] of Object.entries({rub:'Основной · ₽',usd:'Основной · $',paymentRub:'Реквизиты · ₽',paymentUsd:'Реквизиты · $'}))ledger.add(new Option(name,key));
  function transferField(caption,field){const label=node('label',caption);label.append(field);return label;}
  const transferStatus=node('p','');transferStatus.setAttribute('role','status');
  const rate=node('input',''),quote=node('p','');
  rate.inputMode='decimal';rate.required=true;
  const showQuote=()=>{
    const cents=Math.round(Number(sum.value.replace(',','.'))*100);
    const bps=Math.round(Number(rate.value.replace(',','.'))*100);
    quote.textContent='';
    if(!/^\d+(?:[.,]\d{1,2})?$/.test(sum.value)||!/^\d+(?:[.,]\d{1,2})?$/.test(rate.value)||bps>10000||!Number.isSafeInteger(cents)||cents<=0)return;
    const fee=Math.round(cents*bps/10000),currency=ledger.value.toLowerCase().endsWith('usd')?'USD':'RUB';
    quote.textContent='Списание '+money(cents,currency)+' · комиссия '+money(fee,currency)+' · зачисление '+money(cents-fee,currency);
  };
  toClub.onchange=()=>{rate.value=toClub.selectedOptions[0]?.dataset.fee||'';showQuote();};
  const execute=node('button','Перевести');execute.type='submit';
  transferForm.append(transferField('Списать с клуба',fromClub),transferField('Зачислить клубу',toClub),
    transferField('Счёт и валюта',ledger),transferField('Сумма',sum),transferField('Комиссия, %',rate),quote,execute,transferStatus);
  manual.append(transferForm);
  let moveId=crypto.randomUUID(),moving=false;
  transferForm.oninput=()=>{showQuote();moveId=crypto.randomUUID();transferStatus.textContent='';};
  manual.addEventListener('toggle',async()=>{
    if(!manual.open||fromClub.options.length>1)return;
    try{
      const result=await api({action:'issued-clubs'});
      for(const field of [fromClub,toClub]){
        field.replaceChildren(new Option('Выберите клуб',''));
        for(const club of result.clubs){
          const option=new Option(club.name+' · '+club.clubId,club.clubId);
          option.dataset.fee=String(club.takingFeeBps/100);
          field.add(option);
        }
      }
    }catch(error){transferStatus.textContent=error.message;}
  });
  transferForm.onsubmit=async event=>{
    event.preventDefault();
    if(moving)return;
    if(fromClub.value===toClub.value){transferStatus.textContent='Выберите два разных клуба.';return;}
    moving=true;
    for(const field of transferForm.elements)field.disabled=true;
    try{
      await api({action:'owner-club-transfer',clubId:fromClub.value,to:toClub.value,amount:sum.value.trim(),feePercent:rate.value.trim(),account:ledger.value,requestId:moveId});
      transferStatus.textContent='Перевод выполнен.';
      sum.value='';showQuote();moveId=crypto.randomUUID();refreshBalances?.();
    }catch(error){transferStatus.textContent=error.message;}
    finally{moving=false;for(const field of transferForm.elements)field.disabled=false;}
  };
  const existingBooking=section('Провести подтверждённую бронь',manual);
  const select=node('select',''),preview=node('p',''),feedback=node('p','');
  select.setAttribute('aria-label','Подтверждённая бронь');feedback.setAttribute('role','status');
  let manualCredits=[];
  const post=button('Провести сделку',async()=>{
    const id=select.value;
    if(!id)return;
    post.disabled=true;select.disabled=true;
    try{
      const result=await api({action:'manual-deal-post',reservationId:id});
      feedback.textContent=result.status==='posted'?'Сделка проведена.':result.status==='legacy'?'Есть ручная сделка той же даты, суммы и клубов. Повторная запись заблокирована.':'Эта сделка уже проведена.';
    }catch(e){feedback.textContent=e.message;post.disabled=false;}
    finally{select.disabled=false;}
  });
  select.onchange=()=>{
    const c=manualCredits.find(row=>row.id===select.value);feedback.textContent='';post.disabled=!c;
    const fee=c?Math.round(c.amountCents/100):0;
    preview.textContent=c?'Два туза −'+money(c.amountCents,'RUB')+' · '+c.name+' +'+money(c.amountCents-fee,'RUB')+' · комиссия '+money(fee,'RUB'):'';
  };
  existingBooking.append(select,preview,post,feedback);
  existingBooking.ontoggle=async()=>{
    if(!existingBooking.open)return;
    post.disabled=true;select.replaceChildren(new Option('Выберите подтверждённую бронь',''));preview.textContent='';feedback.textContent='Загрузка…';
    try{
      const {credits}=await api({action:'manual-deal-list'});manualCredits=credits;
      for(const c of credits)select.add(new Option(new Date(c.confirmedAt).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК · '+c.name+' · '+money(c.amountCents,'RUB')+' · '+c.id.slice(-8),c.id));
      feedback.textContent=credits.length?'':'Подтверждённых броней нет.';
    }catch(e){feedback.textContent=e.message;}
  };
  function bookingPauseBadge(){
    const badge=node('strong','⏸ На паузе до 06:00 МСК');
    badge.className='booking-pause-badge';
    return badge;
  }

  function requisitesWarning(){
    const warning=node('details','');
    warning.className='requisites-warning';
    const summary=node('summary','');
    const icon=node('span','i');
    icon.className='requisites-warning-icon';
    icon.setAttribute('aria-hidden','true');
    summary.append(icon,node('span','Передавайте реквизиты только проверенным игрокам'));
    warning.append(summary,node('p','Если проблемы будут повторяться, нам придётся отключить ваш клуб от сервиса.'));
    return warning;
  }
  function money(value,currency){
    return (value/100).toLocaleString('ru-RU',{minimumFractionDigits:2})+(currency==='USD'?' $':' ₽');
  }
  function amountLine(parent,title,value){
    const line=node('div','');line.className='week-line';line.append(node('span',title),node('strong',value));parent.append(line);
  }
  function balanceTransition(before,after,unit){
    const fmt=n=>Number.isSafeInteger(n)?(n/100).toLocaleString('ru-RU')+' '+unit:'—';
    return Number.isSafeInteger(after)?'Баланс: '+fmt(before)+' → '+fmt(after):'Баланс: нет данных';
  }
  function renderClubHistory(parent,account){
    const rows=account.operationRows;
    if(!rows){for(const text of account.operations||[])parent.append(node('p',text));return;}
    const grouped=[],used=new Set();
    for(const row of rows){
      if(used.has(row))continue;
      const transfer=['Перенос из баланса реквизитов','Перенос в основной баланс','Перенос в баланс реквизитов','Перенос из основного баланса'].includes(row.comment);
      const pair=transfer&&row.id&&rows.find(r=>r!==row&&!used.has(r)&&r.id===row.id&&r.label!==row.label&&r.rub?.cents===-row.rub?.cents);
      if(pair)used.add(pair);
      const main=pair&&pair.label==='Баланс'?pair:row;
      const changes=[[main.rub,'₽'],[main.usd,'$']].filter(([v])=>v);
      const title=pair?(main.rub.cents<0?'Перенос в реквизиты':'Перенос в баланс'):changes.some(([v])=>v.action==='set')?'Установка баланса':row.label==='Баланс'?'Основной баланс':row.label;
      const line=section('',parent);line.classList.add('club-op');
      const name=node('span',title);
      const date=new Date(row.at);
      if(Number.isFinite(date.getTime()))name.append(node('small',date.toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow'})+' МСК'));
      for(const actor of row.dealActors||[]){
        const username=String(actor.username||'').replace(/^@/,'');
        const contact=/^[a-z0-9_]+$/i.test(username)?'@'+username:/^[1-9]\d*$/.test(actor.id)?'Telegram ID '+actor.id:'не указан';
        name.append(node('small',actor.role+' · '+contact));
      }
      for(const part of pair?[main,main===row?pair:row]:[row]){
        for(const [currency,unit] of [['rub','₽'],['usd','$']]){
          const change=part[currency];
          if(!change)continue;
          const after=part.after??(currency==='rub'?part.mainRubAfter:part.mainUsdAfter);
          const before=part.before??(Number.isSafeInteger(after)&&change.action==='adjust'?after-change.cents:null);
          name.append(node('small',(pair?part.label+' · ':'')+balanceTransition(before,after,unit)));
        }
      }
      const amounts=changes.map(([v,unit])=>(v.action==='adjust'&&v.cents>0?'+':'')+(v.cents/100).toLocaleString('ru-RU')+' '+unit);
      line.firstChild.append(name,node('strong',amounts.join(' · ')||'—'));
      for(const text of [row.actor,row.comment,row.commission])if(text)line.append(node('p',text));
      if(!row.actor&&!row.comment&&!row.commission)line.append(node('p',row.label));
      if(row.dealId&&data.canInspectClubs)line.append(button('Отменить сделку',()=>openHistoryDeal(row.dealId),'cancel-action'));
      grouped.push(line);
    }
    if(grouped.length>3){
      const more=section('Ещё операции · '+(grouped.length-3),parent);
      more.append(...grouped.slice(3));
    }
  }
  function weeklyPanel(parent){
    const panel=section('Статистика за неделю',parent);
    panel.classList.add('week-panel');
    const nav=node('div',''),label=node('label',''),range=node('strong',''),date=node('input',''),report=node('div','');
    nav.className='week-nav';report.className='week-report';
    const format=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
    const period=w=>format.formatRange(new Date(w.from),new Date(w.to));
    date.type='date';date.setAttribute('aria-label','Выбрать неделю по московскому времени');
    date.value=new Date(Date.now()-3*3600000).toISOString().slice(0,10);
    function shift(days){date.stepUp(days);load();}
    const prev=button('‹',()=>shift(-7)),next=button('›',()=>shift(7));
    prev.setAttribute('aria-label','Предыдущая неделя');next.setAttribute('aria-label','Следующая неделя');
    label.append(range,date);nav.append(prev,label,next);panel.append(nav,report);
    let version=0;
    async function load(){
      if(!panel.open||!date.value)return;
      const stamp=++version;report.textContent='Загрузка…';
      try{
        const {weeks}=await api({action:'issued-weeks',date:date.value});
        if(stamp!==version)return;
        report.replaceChildren();
        const [current,previous]=weeks;
        range.textContent=period(current);
        if(weeks.every(week=>!week.rows.length&&!week.transfers?.length&&!Object.keys(week.dealTotals||{}).length)){
          const empty=node('div','');empty.className='week-empty';
          empty.append(node('strong','Операций пока нет'),node('small','За выбранную и предыдущую недели нет подтверждённых сделок.'));
          report.append(empty);return;
        }
        for(const week of weeks){
          const card=node('article','');card.className='week-card';report.append(card);
          card.append(node('small',week===current?'Выбранная неделя':'Предыдущая неделя'),node('h4',period(week)));
          card.append(node('small','Границы недели: понедельник 06:00 МСК → понедельник 06:00 МСК'));
          for(const [currency,total] of Object.entries(week.dealTotals||{})){
            const unit=currency==='usd'?'USD':'RUB';
            amountLine(card,'Оборот сделок',money(total.gross,unit));
            amountLine(card,'Взял клуб «Два Туза»','−'+money(total.taken,unit));
            amountLine(card,'Итого',money(total.net,unit));
          }
          amountLine(card,'Операций в реестре',String(week.rows.length));
          for(const [currency,t] of Object.entries(week.totals)){
            amountLine(card,'Списано',money(t.debit,currency));
            amountLine(card,'Зачислено',money(t.credit,currency));
            amountLine(card,'Комиссия',money(t.fee,currency));
            const warning=t.unknown||t.mismatch;
            const check=node('p',warning?'Требуют проверки: '+(t.unknown+t.mismatch)+' · разница '+money(t.debit-t.credit-t.fee,currency):'✓ Сверено · списано = зачислено + комиссия');
            check.className=warning?'week-check warn':'week-check';card.append(check);
          }
          if(week.rows.length){
            const operations=section('Посмотреть операции',card);
            for(const r of week.rows){
              const entry=node('article','');entry.className='deal-entry';
              entry.append(node('small',new Date(r.at).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК'),node('strong',r.transferDirection||r.payer+' → '+r.owner));
              amountLine(entry,'Сумма',money(r.amount,r.currency));
              if(r.diff==null)entry.append(node('small','Недостаточно данных для сверки'));
              else{
                amountLine(entry,'Дебет / кредит',money(r.debit,r.currency)+' / '+money(r.credit,r.currency));
                amountLine(entry,'Комиссия',money(r.fee,r.currency));
                if(r.diff)amountLine(entry,'Расхождение',money(r.diff,r.currency));
              }
              operations.append(entry);
            }
          }
          if(week.transfers?.length){
            card.append(node('h4','Переводы между клубами'));
            for(const row of week.transfers){
              const currency=row.account.toLowerCase().endsWith('usd')?'USD':'RUB';
              const account=row.account.startsWith('payment')?'Реквизиты':'Основной';
              card.append(node('p',new Date(row.at).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК · '+row.fromName+' → '+row.toName+' · '+account+' · '+money(row.amount,currency)+(row.feeBps!==undefined?' · комиссия '+money(row.fee,currency)+' · зачислено '+money(row.credited,currency):'')));
            }
          }
        }
        const comparison=section('Изменение к предыдущей неделе',report);
        amountLine(comparison,'Операции',String(current.rows.length-previous.rows.length));
        for(const c of new Set(weeks.flatMap(w=>Object.keys(w.totals)))){
          for(const [k,title] of [['debit','Списано'],['credit','Зачислено'],['fee','Комиссия']])
            amountLine(comparison,title,money((current.totals[c]?.[k]||0)-(previous.totals[c]?.[k]||0),c));
        }
      }catch(e){if(stamp===version)report.textContent=e.message;}
    }
    date.onchange=load;panel.ontoggle=load;
    return panel;
  }
  function referralTabs(container,clubs){
    const tabs=node('div',''),list=node('div',''),settings=node('div','');
    const all=node('button','Клубы'),refs=node('button','Рефералы');
    tabs.className='club-referral-tabs';
    tabs.append(all,refs);container.append(tabs,list,settings);
    const switchTab=active=>{
      list.hidden=active;settings.hidden=!active;
      all.setAttribute('aria-pressed',String(!active));refs.setAttribute('aria-pressed',String(active));
    };
    all.onclick=()=>switchTab(false);refs.onclick=()=>switchTab(true);switchTab(false);
    const select=node('select',''),rows=node('div','');
    select.setAttribute('aria-label','Главный клуб');
    for(const c of clubs)select.add(new Option(c.name,c.clubId));
    settings.append(node('h4','Главный клуб'),select,rows);
    function draw(savedClubId){
      const parent=select.value;
      const form=node('form',''),choices=node('div',''),save=node('button','Сохранить'),status=node('small','');
      const actions=node('div','');actions.append(save,status);
      let lastEdited=savedClubId;
      choices.className='referral-choices';status.setAttribute('role','status');
      const controls=[];
      function changes(){
        return controls.filter(({club,check,rate})=>{
          const linked=club.rule?.parent===parent;
          return check.checked!==linked || (linked && Math.round(Number(rate.value)*100)!==club.rule.bp);
        }).map(({club,check,rate})=>({clubId:club.clubId,parent:check.checked?parent:'',
          percent:rate.value,previous:club.rule?.at||''}));
      }
      function refresh(){
        save.disabled=!changes().length;
        save.textContent='Сохранить · выбрано '+controls.filter(item=>item.check.checked).length;
      }
      for(const club of clubs.filter(c=>c.clubId!==parent&&(!c.rule?.parent||c.rule.parent===parent))){
        const item=node('div',''),label=node('label',''),check=node('input','');
        check.type='checkbox';check.checked=club.rule?.parent===parent;
        const text=node('span','');
        text.append(node('strong',club.name),node('small','Комиссия '+(club.takingFeeBps??100)/100+'%'));
        label.className='referral-choice';label.append(check,text);
        const field=node('label','Главному клубу, %'),rate=node('input','');
        field.className='referral-rate';rate.type='number';rate.min='0';rate.max='100';rate.step='0.01';rate.required=true;
        rate.value=String(check.checked?club.rule.bp/100:0);field.append(rate);
        const toggle=()=>{field.hidden=!check.checked;rate.disabled=!check.checked;};
        function edited(){
          lastEdited=club.clubId;item.append(actions);status.textContent='';refresh();
        }
        toggle();check.onchange=()=>{toggle();edited();};rate.oninput=edited;
        controls.push({club,check,rate});item.append(label,field);choices.append(item);
        if(savedClubId===club.clubId)item.append(actions);
      }
      form.append(choices);if(!actions.parentNode)form.append(actions);rows.replaceChildren(form);refresh();
      form.onsubmit=async event=>{
        event.preventDefault();const edits=changes();if(!edits.length)return;
        form.inert=true;select.disabled=true;
        try{
          const {rules}=await api({action:'edit-referrals',edits});
          for(const {clubId,rule} of rules)clubs.find(c=>c.clubId===clubId).rule=rule;
          draw(lastEdited);rows.querySelector('[role=status]').textContent='Сохранено';
        }catch(error){status.textContent=error.message;}
        finally{select.disabled=false;form.inert=false;}
      };
    }
    select.onchange=draw;draw();return list;
  }
  function referralBalance(parent,d){
    if(!d.referral)return;
    amountLine(parent,'Реферальный баланс',currentBalance(d.referral.rub,d.referral.usd));
    if(d.referral.children?.length){
      parent.append(node('h4','Закреплённые клубы'));
      for(const club of d.referral.children){
        const card=node('div','');card.className='club-metrics';
        card.append(node('strong',club.name),metric('Оборот за время закрепления',currentBalance(club.grossRub,club.grossUsd)),
          metric('Ваша ставка',String(club.bp/100).replace('.',',')+'%'),
          metric('Вам начислено',currentBalance(club.creditRub,club.creditUsd)));
        parent.append(card);
      }
    }
    if(!d.accounts)return;
    const rows=d.referral.rows.map(r=>{
      const amount={action:'adjust',cents:r.credit};
      return {id:r.id,at:r.at,label:r.credit<0?'Отмена реферального начисления':'Реферальное начисление',[r.currency]:amount,
        comment:(r.name||r.child)+' · '+r.bp/100+'% от '+money(r.gross,r.currency.toUpperCase())};
    });
    if(!rows.length)return;
    const account=d.accounts[0];
    if(!account){
      renderClubHistory(section('Последние операции',parent),{operationRows:rows});return;
    }
    account.operationRows=[...(account.operationRows||[]),...rows].sort((a,b)=>b.at.localeCompare(a.at)).slice(0,50);
  }
  clubList.ontoggle=async()=>{
    if(!clubList.open)return;
    contents.textContent='Загрузка…';
    try{
      const result=await api({action:'issued-clubs'});
      contents.replaceChildren();
      if(!result.clubs.length)contents.append(node('p','Ключи пока не выдавались.'));
      const list=referralTabs(contents,result.clubs);
      const search=node('input','');
      search.type='search';search.placeholder='Название или ID клуба';
      search.setAttribute('aria-label','Поиск по названию или ID клуба');
      const empty=node('p','Клубы не найдены.');
      empty.hidden=true;empty.setAttribute('role','status');
      if(result.clubs.length)list.append(search,empty);
      const cards=[];
      search.oninput=()=>{
        const query=search.value.trim().toLocaleLowerCase('ru');
        for(const {row,label} of cards)row.hidden=!label.includes(query);
        empty.hidden=cards.some(({row})=>!row.hidden);
      };
      for(const c of result.clubs){
        const row=section('',list);row.classList.add('owner-club');
        cards.push({row,label:(c.name+' '+c.clubId).toLocaleLowerCase('ru')});
        const emblem=node('span',c.name.split(/\s+/).slice(0,2).map(word=>word[0]).join('').toUpperCase());
        emblem.className='club-emblem';emblem.setAttribute('aria-hidden','true');
        const identity=node('span','');identity.append(node('strong',c.name),node('small','ID '+c.clubId));
        const total=node('span','');total.className='owner-club-total';
        total.append(node('small','Основной баланс'),node('strong',result.balanceError?'Недоступен':c.balance?currentBalance(c.balance.rub,c.balance.usd):'Нет счёта'));
        if(c.balance&&c.balance.paymentRub!=null)total.append(node('small','Реквизиты'),node('strong',currentBalance(c.balance.paymentRub,c.balance.paymentUsd)));
        row.firstChild.append(emblem,identity,total);
        const balances=node('div','');
        row.append(node('p',c.members.length?'Подключены: '+c.members.join(', '):'Сейчас никто не привязан'));
        const adjust=section('Изменить баланс',row),form=node('form','');
        const ledger=node('select',''),currency=node('select',''),amount=node('input','');
        ledger.add(new Option('Основной баланс','main'));ledger.add(new Option('Реквизиты','payment'));
        currency.add(new Option('₽','rub'));currency.add(new Option('$','usd'));
        amount.type='number';amount.min='0.01';amount.step='0.01';amount.required=true;
        const credit=node('button','Начислить'),debit=node('button','Списать'),status=node('p','');
        credit.value='credit';debit.value='debit';status.setAttribute('role','status');
        form.append(transferField('Счёт',ledger),transferField('Валюта',currency),transferField('Сумма',amount),credit,debit,status);
        adjust.append(form);
        let pending=false,attempt;
        form.oninput=()=>{attempt=null;status.textContent='';};
        form.onsubmit=async event=>{
          event.preventDefault();
          if(pending||!event.submitter)return;
          const direction=event.submitter.value;
          if(!attempt||attempt.direction!==direction)attempt={direction,requestId:crypto.randomUUID()};
          pending=true;form.inert=true;
          try{
            await api({action:'owner-balance-adjust',clubId:c.clubId,ledger:ledger.value,currency:currency.value,amount:amount.value,...attempt});
            status.textContent=direction==='credit'?'Начислено.':'Списано.';
            amount.value='';attempt=null;
            await row.ontoggle();
          }catch(error){status.textContent=error.message;}
          finally{pending=false;form.inert=false;}
        };
        const keys=node('div','');row.append(keys);
        if(c.invites.length)keys.append(node('p','Ключ выдан: '+c.invites.join(', ')));
        if(data.directory){
          row.append(button('Добавить ключ',async()=>{
            if(!data.directory.some(entry=>entry.clubId===c.clubId)){
              try{data.directory=(await api({action:'status'})).directory;}
              catch{feedback.textContent='Не удалось загрузить список клубов. Попробуйте ещё раз.';return;}
              if(!data.directory?.some(entry=>entry.clubId===c.clubId)){feedback.textContent='Клуб недоступен для выдачи ключа.';return;}
            }
            issuedInvite=null;
            issuerControls(data.directory,c.clubId);
            issuer.open=true;
            issuer.scrollIntoView({block:'start'});
            issuerBody.querySelector('input[name="target"]')?.focus({preventScroll:true});
          }));
        }
        const creditForm=node('form',''),creditField=field('credit','Кредитный лимит клуба, ₽'),creditInput=creditField.lastChild;
        const feedback=node('small','');feedback.setAttribute('role','status');
        creditInput.value=c.creditCents==null?'':c.creditCents/100;
        if(c.creditCents==null)feedback.textContent='Сейчас действуют лимиты групп. Укажите общий лимит клуба.';
        creditForm.append(creditField,node('button','Сохранить лимит'),feedback);
        creditForm.onsubmit=async event=>{
          event.preventDefault();creditForm.inert=true;
          try{
            const updated=await api({action:'edit-credit',clubId:c.clubId,credit:creditInput.value,previous:c.creditCents});
            c.creditCents=updated.creditCents;
            const entry=data.directory?.find(entry=>entry.clubId===c.clubId);
            if(entry)entry.creditCents=c.creditCents;
            const issue=issuerBody.querySelector('form[data-action=issue]');
            if(issue?.elements.clubId.value===c.clubId)issue.elements.credit.value=c.creditCents/100;
            feedback.textContent='Лимит сохранён.';
          }catch(e){feedback.textContent=e.message;}
          finally{creditForm.inert=false;}
        };
        const removeClub=node('button','Удалить клуб');
        removeClub.type='button';
        removeClub.onclick=async()=>{
          if(!window.confirm('Удалить «'+c.name+'» (ID '+c.clubId+')? Ключи будут отозваны, подключённые пользователи потеряют доступ к кабинету и боту.'))return;
          removeClub.disabled=true;
          try{
            await api({action:'delete-club',clubId:c.clubId});
            await clubList.ontoggle();
          }catch(e){feedback.textContent=e.message;removeClub.disabled=false;}
        };
        row.append(creditForm,balances,removeClub);
        row.ontoggle=async()=>{
          if(!row.open)return;
          balances.textContent='Загрузка…';
          try{
            const d=await api({action:'issued-balances',clubId:c.clubId});
            balances.replaceChildren();
            if(!d.balanceError&&d.accounts.length){
              const sums={rub:0,usd:0,paymentRub:0,paymentUsd:0};
              for(const account of d.accounts)for(const key of Object.keys(sums))sums[key]+=account[key]||0;
              total.replaceChildren(node('small','Основной баланс'),node('strong',''),node('small','Реквизиты'),node('strong',''));
              total.children[1].append(currentBalance(sums.rub,sums.usd));
              total.children[3].append(currentBalance(sums.paymentRub,sums.paymentUsd));
            }
            if(d.inviteKeys){
              keys.replaceChildren();
              for(const invite of d.inviteKeys){
                keys.append(node('p','Ключ выдан: '+invite.target));
                if(invite.key){
                  const input=node('input','');input.readOnly=true;input.value=invite.key;
                  input.setAttribute('aria-label','Ключ для '+invite.target);input.onclick=()=>input.select();
                  keys.append(input);
                }else keys.append(node('small','Этот ключ нельзя посмотреть повторно. Новый можно выдать через «Добавить ключ».'));
              }
            }
            referralBalance(balances,d);
            if(d.balanceError||!d.accounts.length)balances.append(node('p',d.balanceError?'Баланс временно недоступен.':'Нет привязанного счёта.'));
            d.accounts.forEach((a,i)=>{
              if(d.accounts.length>1)balances.append(node('h4','Счёт '+(i+1)));
              amountLine(balances,'Основной баланс',currentBalance(a.rub,a.usd));amountLine(balances,'Реквизиты',currentBalance(a.paymentRub,a.paymentUsd));balances.append(node('h4','Последние операции'));
              if(!a.operations?.length&&!a.operationRows?.length)balances.append(node('p',a.historyError?'История временно недоступна.':'Операций пока нет.'));
              renderClubHistory(balances,a);
              if(a.transferAccount){
                const form=node('form',''),amount=node('input',''),feedback=node('p','');
                amount.type='number';amount.min='0.01';amount.step='0.01';amount.required=true;
                amount.placeholder='Сумма в ₽';amount.setAttribute('aria-label','Сумма переноса в рублях');
                const submit=node('button','Перенести в реквизиты');submit.type='submit';
                feedback.setAttribute('role','status');
                form.append(amount,submit,feedback);balances.append(form);
                let request;
                form.onsubmit=async event=>{
                  event.preventDefault();
                  const cents=Math.round(amount.valueAsNumber*100);
                  if(!request||request.amountCents!==cents){
                    if(!window.confirm('Перенести '+money(cents,'RUB')+' с основного баланса клуба «'+c.name+'» в реквизиты?'))return;
                    request={action:'main-to-requisites',clubId:c.clubId,account:a.transferAccount,amountCents:cents,requestId:crypto.randomUUID()};
                  }
                  form.inert=true;
                  try{
                    await api(request);
                    request=null;
                    await row.ontoggle();
                  }catch(error){feedback.textContent=error.message;}
                  finally{form.inert=false;}
                };
              }
            });
          }catch(e){balances.textContent=e.message;}
        };
      }
    }catch(e){contents.textContent=e.message;}
  };
  function issuerControls(directory,selected){
    directory=[...directory].sort((a,b)=>a.name.localeCompare(b.name,'ru'));
    issuerBody.replaceChildren();
    const club=field('clubId','Клуб',directory),select=club.lastChild;
    select.value=selected||directory[0]?.clubId;
    const picker=node('div',''),search=node('input','');
    search.type='search';search.placeholder='Название или ID клуба';
    search.setAttribute('aria-label','Поиск клуба по названию или ID');
    picker.className='issuer-picker';
    const tools=node('div','');tools.className='issuer-search';
    const editor=node('div','');editor.className='issuer-new';editor.hidden=true;
    const nameField=field('newClubName','Название клуба'),nameInput=nameField.lastChild;
    nameInput.required=false;nameInput.maxLength=80;
    let renameId;
    function openEditor(entry){
      renameId=entry?.clubId;
      editor.hidden=false;
      save.textContent=entry?'Сохранить название':'Создать клуб';
      nameInput.value=entry?.name||search.value.trim();
      nameInput.focus();
      nameInput.select();
    }
    const add=button('＋ Новый клуб',()=>openEditor());
    const rename=button('Переименовать',()=>{
      const entry=directory.find(c=>c.clubId===select.value);
      if(entry)openEditor(entry);
    });
    const save=button('Создать клуб',()=>{
      const name=nameInput.value.trim();
      if(!name){nameInput.focus();return;}
      work(renameId?{action:'rename-club',clubId:renameId,name}:{action:'create-club',name});
    });
    nameInput.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();save.click();}};
    editor.append(nameField,save);
    tools.append(search,add);
    picker.append(tools,club);
    if(data.canRenameClub)picker.append(rename);
    picker.append(editor);
    let preferred=select.value;
    let refresh;
    search.oninput=async()=>{
      const query=search.value.trim().toLocaleLowerCase('ru-RU');
      const matchesQuery=c=>(c.name+' '+c.clubId).toLocaleLowerCase('ru-RU').includes(query);
      let matches=directory.filter(matchesQuery);
      if(!matches.length&&query){
        select.replaceChildren(new Option('Проверяем список клубов…',''));
        draw();
        try{
          refresh??=api({action:'status'}).finally(()=>{refresh=null;});
          const current=await refresh;
          if(!search.isConnected||search.value.trim().toLocaleLowerCase('ru-RU')!==query)return;
          directory=[...(current.directory||[])].sort((a,b)=>a.name.localeCompare(b.name,'ru'));
          data.directory=current.directory;
          matches=directory.filter(matchesQuery);
        }catch{
          if(search.value.trim().toLocaleLowerCase('ru-RU')===query)select.replaceChildren(new Option('Не удалось загрузить клубы',''));
          return;
        }
      }
      select.replaceChildren(...matches.map(c=>new Option(c.name+' · '+c.clubId,c.clubId)));
      if(matches.some(c=>c.clubId===preferred))select.value=preferred;
      else if(matches.length!==1)select.prepend(new Option(matches.length?'Выберите клуб':'Клуб не найден','',false,true));
      draw();
    };
    const roles=[{name:'Менеджер',clubId:'staff'},{name:'Владелец',clubId:'owner'}];
    const kind=field('kind','Роль',roles);
    for(const opt of kind.lastChild.options)opt.textContent=roles.find(r=>r.clubId===opt.value).name;
    const creditField=field('credit','Кредитный лимит клуба, ₽');
    const feeField=field('takingFee','Комиссия за взятие реквизитов, %');
    const fee=feeField.lastChild;
    fee.type='number';fee.min='0';fee.max='100';fee.step='0.01';fee.inputMode='decimal';
    form('','issue',[picker,kind,field('target','Логин в Telegram'),creditField,feeField],'Создать ключ',{},issuerBody);
    const roster=node('div','');issuerBody.append(roster);
    function draw(){
      const entry=directory.find(c=>c.clubId===select.value);
      rename.disabled=!entry;
      if(renameId&&renameId!==entry?.clubId)editor.hidden=true;
      creditField.lastChild.value=entry?.creditCents==null?'':entry.creditCents/100;
      fee.value=(entry?.takingFeeBps??100)/100;
      const members=entry?.members||[];
      roster.replaceChildren(node('h4','Привязанные администраторы · '+members.length));
      for(const m of members){
        const row=node('p',m.label+' · '+(m.role==='owner'?'Владелец':'Менеджер')+' ');
        row.append(button('Отозвать доступ',()=>work({action:'revoke',clubId:select.value,target:m.id})));roster.append(row);
      }
    }
    select.onchange=()=>{preferred=select.value;draw();};draw();
  }
  function field(name,label,choices){
    const wrap=node('label',label),el=document.createElement(choices?'select':['details','comment'].includes(name)?'textarea':'input');
    el.name=name;el.required=true;
    if(choices)for(const c of choices)el.add(new Option(c.name+' · '+c.clubId,c.clubId));
    if(name==='target'){
      el.placeholder='@username';
      el.autocapitalize='none';
      el.spellcheck=false;
    }
    if(name==='credit'){el.type='number';el.min='0';el.step='0.01';el.placeholder='0,00';el.inputMode='decimal';}
    if(name==='amount'){el.type='number';el.min=1;el.step=1;}
    if(name==='details')el.maxLength=500;
    wrap.append(el);return wrap;
  }
  function form(title,action,fields,submit,extra={},container=box){
    const f=document.createElement('form');f.dataset.action=action;if(title)f.append(node('h3',title));f.append(...fields,node('button',submit));container.append(f);
    f.onsubmit=e=>{e.preventDefault();const values=Object.fromEntries(new FormData(f));work({action:action==='issue'?values.kind:action,...extra,...values});};
  }
  function button(label,fn,tone){const b=node('button',label);b.type='button';b.onclick=fn;if(tone)b.className='deal-'+tone;return b;}
  const compactNumber=number=>number.replace(/[^+\d]/g,'');
  const bookingTime=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow'});
  function bookingDeadline(expiresAt){
    return expiresAt?' до '+bookingTime.format(expiresAt)+' МСК':'';
  }
  function bookingInstruction(x){
    if(!x.taker||x.rejected||x.canRecheck)return '';
    const amount=rubles(Math.round(x.amount*100)),deadline=bookingDeadline(x.expiresAt);
    if(x.receiptRequired&&x.paymentStage==='awaiting_receipt')return x.mine?'Вы запросили чек у плательщика.':'Получатель запросил чек. Прикрепите его к этой заявке.';
    if(x.paymentDisputed)return 'Получатель сообщил, что деньги не поступили. Требуется сверка администратора.';
    if(x.paymentReported&&x.paymentStage==='awaiting_receipt')return x.mine?(x.peer||'Плательщик')+' сообщил об оплате. Ждём чек. Проверьте поступление '+amount+'.':'Оплату отметили. Прикрепите чек, когда он будет доступен.';
    if(x.mine){
      const payer=x.peer||'Клуб';
      if(x.canDecide)return payer+' отметил оплату. Проверьте поступление '+amount+'.';
      if(x.paymentStage==='awaiting_receipt')return 'Ждём чек от клуба «'+payer+'»'+deadline+'.';
      if(x.expiresAt)return payer+' забронировал '+amount+'. Ждём оплату'+deadline+'.';
    }else{
      if(x.paymentStage==='awaiting_receipt')return 'Прикрепите чек на '+amount+deadline+'.';
      if(x.canMarkPaid)return 'Переведите '+amount+' и отметьте оплату'+deadline+'.';
      if(x.canSendReceipt)return 'Переведите '+amount+' и прикрепите чек'+deadline+'.';
      if(x.waitSince||x.status==='Ожидает подтверждения'){
        const sent=x.hasReceipt||String(x.id).startsWith('withdrawal:');
        return sent?'Чек отправлен. Ждём подтверждения от получателя.':'Ждём подтверждения оплаты от получателя.';
      }
    }
    return '';
  }
  function copyRequisitesButton(item){
    const amount=item.amount.toLocaleString('ru-RU')+(item.currency==='usd'?' $':' ₽');
    const details=item.details||[item.number,item.bank].filter(Boolean).join('\n');
    const copyDetails=details.replace(/^\+?[\d(][\d() \t\u00a0\u202f\-‐‑‒–—−]*(?=\r?$)/m,compactNumber);
    const text=[(amount+'\n'+copyDetails).trimEnd(),'',
      '❗️Строго эта сумма и банк',
      'Отправляйте, пожалуйста, сразу, позже реквизит будет неактуален',
      'По готовности отправьте чек пдф'
    ].join('\n');
    return clipboardButton(text);
  }
  function clipboardButton(text,numberOnly=false){
    const title=numberOnly?'Скопировать номер':'Скопировать реквизиты';
    const copy=button(numberOnly?'⧉':title,async()=>{
      try{
        await navigator.clipboard.writeText(text);
        copy.textContent=numberOnly?'✓':'✓ Скопировано';
        if(numberOnly)copy.title='Номер скопирован';
      }catch{
        const dialog=node('dialog','');dialog.className='placement-editor';
        const label=node('label',numberOnly?'Выделите и скопируйте номер':'Выделите и скопируйте реквизиты');
        const area=node('textarea','');area.value=text;area.readOnly=true;area.rows=text.split('\n').length;
        label.append(area);dialog.append(title,formats,label,button('Закрыть',()=>dialog.close(),'secondary'));
        dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();
        area.focus();area.select();
      }
    },'secondary');
    if(numberOnly){copy.className='offer-copy-number';copy.title=title;copy.setAttribute('aria-label',title);}
    return copy;
  }
  function confirmDeal(question,label,tone,submit){
    const dialog=node('dialog','');dialog.className='placement-editor deal-confirm';
    dialog.setAttribute('aria-label',question);
    const back=button('Назад',()=>dialog.close(),'secondary');back.autofocus=true;
    dialog.append(node('h3',question),button(label,()=>{dialog.close();submit();},tone),back);
    dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();
  }
  function confirmPayment(amount,body){
    const dialog=node('dialog','');
    dialog.className='placement-editor deal-confirm';
    const question='Подтвердить получение '+amount+'?';
    dialog.setAttribute('aria-label',question);
    const feedback=node('p','');
    feedback.setAttribute('role','status');
    const close=button('Назад',()=>dialog.close(),'secondary');
    const send=button('Подтвердить',async()=>{
      if(send.disabled)return;
      send.disabled=close.disabled=true;
      feedback.textContent='Подтверждаем поступление…';
      try{
        await api(body);
        feedback.textContent='Сделка проведена. Получение '+amount+' подтверждено.';
      }catch(error){
        feedback.textContent=error.status>=400&&error.status<500
          ?'Ответ сервера: '+error.message
          :'Не удалось получить подтверждение от сервера. Проверьте статус сделки.';
        const latest=await refreshVisibleList?.(true,true);
        if(latest?.confirmedIds?.includes(body.item))feedback.textContent='Сделка проведена. Получение '+amount+' подтверждено.';
      }finally{
        send.hidden=true;
        close.disabled=false;
        close.textContent='Закрыть';
        close.focus();
      }
      void refreshVisibleList?.(true,true);
    },'primary');
    dialog.oncancel=event=>{if(close.disabled)event.preventDefault();};
    dialog.onclose=()=>dialog.remove();
    dialog.append(node('h3',question),feedback,send,close);
    document.body.append(dialog);
    dialog.showModal();
  }
  const rubles=cents=>(cents/100).toLocaleString('ru-RU')+' ₽';
  const splitMinimumHint='Оставьте пустым, чтобы клуб взял всю сумму одним платежом. Если указать 5 000 ₽, клуб сможет взять часть заявки от 5 000 ₽.';
  function matchesBookingAmount(item,cents){
    if(item.mine||item.taker||item.historyOnly||item.bookingPaused||item.currency==='usd')return false;
    const available=item.availableCents??Math.round(item.amount*100);
    return cents>0&&cents<=available&&(cents===available||item.minimumCents>0&&cents>=item.minimumCents&&cents%(item.bookingStepCents||1)===0);
  }
  function chooseBookingAmount(item,configure,submit){
    const total=Math.round(item.amount*100),minimum=item.minimumCents||0;
    const dialog=node('dialog',''),form=node('form','');
    dialog.className='placement-editor booking-amount-editor';
    const title=configure?'Настроить разбивку':'Взять часть суммы';
    dialog.setAttribute('aria-label',title);
    const wrap=field('amount',configure?'Минимальная сумма части, ₽ (необязательно)':'Сумма брони, ₽'),input=wrap.lastChild;
    input.step='0.01';input.max=total/100;input.min=configure?'0.01':minimum/100;
    const step=configure?1:item.bookingStepCents||1;
    input.required=!configure;
    if(configure){input.placeholder='Например, 5 000';input.value=minimum?minimum/100:'';}
    form.append(node('h3',title),node('p','Доступно '+rubles(total)),wrap);
    form.append(node('small',configure?splitMinimumHint:'Минимум одной брони — '+rubles(minimum)+(step>1?'. Шаг — '+rubles(step):'')));
    const remainderHint=node('small','');
    remainderHint.setAttribute('aria-live','polite');form.append(remainderHint);
    input.oninput=()=>{
      const cents=Math.round(input.valueAsNumber*100);
      input.setCustomValidity(cents<total&&cents%step?'Введите сумму, кратную '+rubles(step)+'.':'');
      const remaining=total-cents;
      remainderHint.textContent=!configure&&input.validity.valid&&remaining>0&&remaining<minimum
        ?'После брони останется '+rubles(remaining)+'. Другой клуб сможет взять этот остаток целиком.':'';
    };
    form.onsubmit=e=>{
      e.preventDefault();
      if(!form.reportValidity())return;
      dialog.close();submit(Math.round(Number(input.value)*100));
    };
    form.append(node('button',configure?'Сохранить':'Забронировать'),button('Отмена',()=>dialog.close(),'secondary'));
    dialog.append(form);dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();
  }
  function attachPhoneMask(input){
    function format(){
      const raw=window.pokerDepositParser.stripFormattingMarks(input.value);
      if(!/^\+?[\d\s().–—-]*$/.test(raw))return;
      const digits=raw.replace(/\D/g,'');
      if(!digits)return;
      const prefix=/^[78]/.test(digits);
      if(!prefix&&(!digits.startsWith('9')||raw.startsWith('+')))return;
      const local=digits.slice(prefix?1:0);
      if(local.length>10)return;
      const before=input.value.slice(0,input.selectionStart).replace(/\D/g,'').length;
      const value='+7'+(local?' ('+local.slice(0,3):'')+
        (local.length>3?') '+local.slice(3,6):'')+
        (local.length>6?'-'+local.slice(6,8):'')+
        (local.length>8?'-'+local.slice(8):'');
      if(value===input.value)return;
      input.value=value;
      const positions=[...value.matchAll(/\d/g)];
      const count=before+(prefix?0:1);
      const caret=count?positions[Math.min(count,positions.length)-1].index+1:0;
      input.setSelectionRange(caret,caret);
    }
    input.addEventListener('beforeinput',event=>{
      let start=input.selectionStart,end=input.selectionEnd;
      if(start!==end)return;
      if(event.inputType==='deleteContentBackward'){
        while(start>0&&/\D/.test(input.value[start-1]))start--;
        if(start!==end)input.setSelectionRange(Math.max(0,start-1),end);
        if(input.value==='+7')input.select();
      }else if(event.inputType==='deleteContentForward'){
        while(end<input.value.length&&/\D/.test(input.value[end]))end++;
        if(start!==end)input.setSelectionRange(start,Math.min(input.value.length,end+1));
      }
    });
    input.addEventListener('input',format);
    format();
  }
  function placementEditor(container,trigger,clubId,chatId,room){
    const limits=node('div','');
    limits.className='club-metrics';
    function updateLimits(room){
    limits.replaceChildren();
    for(const [label,value] of [
      ['Кредитный лимит',room.limit],
      ['Основной баланс',room.mainBalance??0],
      ['Баланс по реквизитам',room.balance],
      ['Занято заявками',room.reserved],
      ['Доступно к размещению',room.available]
    ])limits.append(metric(label,rubles(value)));
    limits.lastElementChild.style.gridColumn='1 / -1';
    }
    updateLimits(room);


    let requestId,editSession,latestDraft,pendingDraft=Promise.resolve();
    const draftKey=token=>'poker21-edit-draft:'+token;
    function forgetDraft(token){try{localStorage.removeItem(draftKey(token));}catch{}}
    function captureDraft(){
      const session=editSession;
      if(!session||!editor.elements.amount)return;
      const fields={method:editor.querySelector('select').value};
      for(const key of ['phone','card','bank','recipient','amount','splitMinimum','comment'])fields[key]=editor.elements[key].value;
      const json=JSON.stringify(fields);
      try{localStorage.setItem(draftKey(session.editToken),json);}catch{}
      latestDraft=json;
      pendingDraft=pendingDraft.catch(()=>{}).then(async()=>{
        if(latestDraft!==json)return;
        await api({action:'edit-draft',item:session.item,clubId,chatId,editToken:session.editToken,fields});
        if(latestDraft===json)forgetDraft(session.editToken);
      });
      pendingDraft.catch(()=>{});
    }
    updateLimits.edit=async item=>{
      if(editSession||dialog.open)return;
      const session={item:item.id,editToken:crypto.randomUUID(),clubId,chatId};
      editSession=session;
      try{
        const draft=item.token?await api({...session,action:'edit-resume',editToken:item.token,newToken:session.editToken}):await api({...session,action:'edit-start',keepDraft:true});
        let fields=draft.fields;
        if(item.token){try{fields=JSON.parse(localStorage.getItem(draftKey(item.token)))||fields;}catch{}}

        const [number,bank,...recipient]=draft.details.split(/\r?\n/);
        heading.textContent='Редактировать реквизиты';close.textContent='Закрыть черновик';
        review({...draft,[/^\d{16,19}$/.test(number)?'card':'phone']:number,bank,recipient:recipient.join(' ')});
        dialog.showModal();
        if(fields){
          editor.querySelector('select').value=fields.method;
          for(const [key,value] of Object.entries(fields))if(key!=='method')editor.elements[key].value=value;
          editor.dispatchEvent(new Event('input'));
          if(item.token)forgetDraft(item.token);
        }
        refreshVisibleList?.(true);
      }catch(error){editSession=null;showNotice(error.message);}
    };
    const dialog=document.createElement('dialog');
    dialog.className='placement-editor';
    const editor=document.createElement('form');
    const close=button('Закрыть',()=>dialog.close());
    const heading=node('h3','Разместить реквизиты');
    heading.id='placement-title';dialog.setAttribute('aria-labelledby',heading.id);
    const header=node('div','');header.className='placement-heading';
    const dismiss=button('×',close.onclick);
    dismiss.setAttribute('aria-label','Закрыть');
    header.append(heading,dismiss);
    dialog.append(header,editor,limits,node('p','Размещение бесплатно. Комиссия за взятие списывается у плательщика при подтверждении оплаты. Без разбивки сумма заявки — от 1 000 до 30 000 ₽.'),close);
    dialog.addEventListener('close',async()=>{
      await pendingDraft.catch(()=>{});
      const session=editSession;editSession=null;
      if(session)await refreshVisibleList?.(true);
    });
    container.append(dialog);
    trigger.onclick=()=>{if(editSession)return;heading.textContent='Разместить реквизиты';close.textContent='Закрыть';requestId=crypto.randomUUID();start();dialog.showModal();};
    const raw=field('details','Сообщение с реквизитами');
    raw.lastChild.maxLength=5000;raw.lastChild.rows=6;
    function start(){
      editor.oninput=null;
      editor.replaceChildren(raw,node('button','Распознать'),button('Заполнить вручную',()=>review({})));
      editor.onsubmit=e=>{e.preventDefault();review(window.pokerDepositParser.parse(raw.lastChild.value));};
    }
    function review(parsed){
      editor.replaceChildren();
      const methodLabel=node('label','Способ перевода');
      const method=document.createElement('select');
      method.add(new Option('Телефон','phone'));
      method.add(new Option('Номер карты','card'));
      method.value=parsed.card&&!parsed.phone?'card':'phone';
      methodLabel.append(method);
      editor.append(methodLabel);
      for(const [key,label] of [['phone','Телефон'],['card','Номер карты'],['bank','Банк'],['recipient','Имя получателя'],['amount','Сумма, ₽']]){
        const wrap=field(key,label),input=wrap.lastChild;
        if(key==='amount'){input.min='1000';input.step='0.01';input.max='30000';input.value=parsed.amount?parsed.amount/100:'';}
        else input.value=parsed[key]||'';
        if(key==='phone'){
          input.type='tel';
          input.autocomplete='tel';
          input.placeholder='+7 (999) 123-45-67';
          attachPhoneMask(input);
        }
        if(key==='card'){
          input.inputMode='numeric';
          input.placeholder='0000 0000 0000 0000';
          input.autocomplete='off';
        }
        editor.append(wrap);
        if(key==='bank'){
          const choices=node('div','');choices.className='bank-choices';
          choices.setAttribute('role','group');choices.setAttribute('aria-label','Выбрать банк');
          for(const bank of ['Сбербанк','Т-Банк','ВТБ','Альфа-Банк','Озон Банк','Райффайзенбанк']){
            choices.append(button(bank,()=>{
              input.value=bank;
              input.dispatchEvent(new Event('input',{bubbles:true}));
            }));
          }
          const syncBank=()=>{
            for(const choice of choices.children)
              choice.setAttribute('aria-pressed',String(choice.textContent.toLowerCase()===input.value.trim().toLowerCase()));
          };
          input.addEventListener('input',syncBank);syncBank();editor.append(choices);
        }
      }
      const minimumField=field('splitMinimum','Минимальная сумма части, ₽ (необязательно)');
      const minimum=minimumField.lastChild;
      minimum.type='number';minimum.step='0.01';minimum.min='0.01';minimum.required=false;
      minimum.placeholder='Например, 5 000';
      if(parsed.minimumCents)minimum.value=parsed.minimumCents/100;
      const minimumHint=node('small',splitMinimumHint);
      minimumHint.id='placement-minimum-hint';
      minimum.setAttribute('aria-describedby',minimumHint.id);
      const commentField=field('comment','Комментарий (необязательно)');
      const comment=commentField.lastChild;
      comment.value=parsed.comment||'';comment.required=false;comment.maxLength=300;comment.rows=2;
      editor.append(minimumField,minimumHint,commentField);
      const error=node('p',(parsed.warnings||[]).filter(w=>!/игрок|рум|USDT/i.test(w)).join(' '));
      error.setAttribute('role','status');
      const submit=node('button',editSession?'Сохранить и вернуть в пул':'Разместить');
      editor.append(error,submit);
      if(!editSession)editor.append(button('Назад',start));
      const validate=()=>{
        const {amount,phone,bank,recipient}=editor.elements;
        const parser=window.pokerDepositParser;
        const cents=parser.money(amount.value);
        amount.max=minimum.value?'100000000':'30000';
        minimum.max=amount.value||'100000000';
        let amountError='';
        if(amount.value){
          if(!/^\d+(?:[.,]\d{1,2})?$/.test(amount.value))amountError='Введите сумму в рублях, до двух знаков после запятой.';
          else if(cents<100000)amountError='Минимальная сумма заявки — 1 000 ₽.';
          else if(cents>10000000000)amountError='Максимальная сумма заявки — 100 000 000 ₽.';
          else if(!minimum.value&&cents>3000000)amountError='Максимальная сумма одним платежом — 30 000 ₽. Чтобы разместить больше, укажите минимальную сумму части в поле ниже.';
        }
        amount.setCustomValidity(amountError);
        minimum.setCustomValidity(minimum.validity.rangeOverflow?'Минимальная сумма части не может превышать сумму заявки.':'');
        for(const key of ['phone','card']){
          const input=editor.elements[key];
          input.disabled=method.value!==key;
          input.parentElement.hidden=input.disabled;
        }
        const card=editor.elements.card;
        phone.setCustomValidity(phone.disabled?'':parser.phoneError(phone.value));
        card.setCustomValidity(card.disabled||!card.value||/^\d{16,19}$/.test(card.value.replace(/[ -]/g,''))?'':'Введите от 16 до 19 цифр номера карты.');
        for(const input of [bank,recipient]){
          input.setCustomValidity(input.value&&!input.value.trim()?'Заполните поле.':input.value.includes('|')?'Уберите символ |.':'');
        }
        const details=[method.value==='card'?card.value.replace(/[ -]/g,''):parser.normalizePhone(phone.value),bank.value.trim(),recipient.value.trim()].join('\n');
        if(details.length>500)recipient.setCustomValidity('Номер, банк и имя вместе должны занимать не более 500 символов.');
      };
      method.onchange=validate;
      editor.oninput=()=>{validate();captureDraft();};
      validate();
      editor.onsubmit=async e=>{
        e.preventDefault();
        const values=Object.fromEntries(new FormData(editor));
        values.minimumCents=minimum.value?window.pokerDepositParser.money(minimum.value):0;
        delete values.splitMinimum;
        if(method.value==='card')values.card=values.card.replace(/[ -]/g,'');
        else values.phone=window.pokerDepositParser.normalizePhone(values.phone);
        editor.inert=true;close.disabled=dismiss.disabled=true;
        dialog.oncancel=e=>e.preventDefault();
        try{await pendingDraft.catch(()=>{});await api(editSession?{...values,...editSession,action:'edit-save'}:{action:'place',clubId,chatId,requestId,...values});if(editSession)forgetDraft(editSession.editToken);editSession=null;}
        catch(err){error.textContent=err.message;return;}
        finally{editor.inert=false;close.disabled=dismiss.disabled=false;dialog.oncancel=null;}
        dialog.close();await refreshVisibleList?.(true);
      };
    }
    return updateLimits;
  }
  function requestEditor(container,clubId){
    const dialog=document.createElement('dialog'),form=document.createElement('form');
    dialog.className='placement-editor';dialog.setAttribute('aria-label','Создать запрос');
    const amount=field('amount','Сумма, ₽'),bank=field('bank','Банк (необязательно)');
    amount.lastChild.min='0.01';amount.lastChild.step='0.01';amount.lastChild.max='999999999.99';
    bank.lastChild.required=false;bank.lastChild.maxLength=100;
    const submit=node('button','Отправить запрос'),status=node('p','');
    status.setAttribute('role','status');
    const close=button('Закрыть',()=>dialog.close());
    const closeIcon=button('×',()=>dialog.close());
    closeIcon.className='request-close';closeIcon.setAttribute('aria-label','Закрыть окно');
    const heading=node('div','');heading.className='request-heading';
    heading.append(node('h3','Создать запрос'),closeIcon);
    const comment=field('comment','Комментарий (необязательно)');
    comment.lastChild.required=false;comment.lastChild.rows=3;comment.lastChild.maxLength=500;
    const duration=field('durationMinutes','Срок запроса, минут');
    Object.assign(duration.lastChild,{type:'number',min:'1',max:'360',step:'1',placeholder:'От 1 до 360 (6 часов)'});
    const kinds=[['card','Карта на нужную сумму'],['crypto-rub','Обмен крипты на рубли'],['rub-crypto','Обмен рублей на крипту'],['other','Другой запрос']];
    const kind=field('requestType','Что вам нужно?',kinds.map(([clubId,name])=>({clubId,name,custom:true})));
    function updateFields(){
      const type=kind.lastChild.value,card=type==='card';
      for(const el of [amount,bank]){
        el.hidden=!card;el.lastChild.disabled=!card;
        el.style.display=card?'':'none';
      }
      comment.firstChild.textContent=card?'Комментарий (необязательно)':'Описание запроса';
      comment.lastChild.required=!card;
      comment.lastChild.placeholder=card?'':type==='other'?'Что вы хотите запросить у клубов?':
        type==='crypto-rub'?'Например, обменяю 200 USDT на рубли':'Например, обменяю 15 000 ₽ на USDT';
    }
    kind.lastChild.onchange=updateFields;
    form.append(kind,amount,bank,comment,duration,submit);dialog.append(heading,form,close);container.append(dialog,status);
    let requestId;
    const trigger=button('Создать запрос',()=>{requestId=crypto.randomUUID();form.reset();updateFields();status.textContent='';dialog.showModal();});
    trigger.setAttribute('aria-haspopup','dialog');
    const error=node('p','');error.setAttribute('role','alert');form.append(error);
    form.onsubmit=async e=>{
      e.preventDefault();if(submit.disabled)return;
      submit.disabled=true;close.disabled=closeIcon.disabled=true;trigger.disabled=true;error.textContent='';
      try{
        await api({action:'request-requisites',clubId,requestId,...Object.fromEntries(new FormData(form))});
        dialog.close();status.textContent='Запрос создан. Предложения придут в Poker21 Assist.';await refreshVisibleList?.(true);
      }catch(err){error.textContent=err.message;}
      finally{submit.disabled=false;close.disabled=closeIcon.disabled=false;trigger.disabled=false;}
    };
    dialog.addEventListener('close',()=>{error.textContent='';});
    return trigger;
  }
  async function api(body,signal){
    let res;
    try{res=await fetch('/api/club-team',{signal,method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Init-Data':window.Telegram?.WebApp?.initData||''},body:JSON.stringify(body)});}catch{if(signal?.aborted)throw Error('Время ожидания истекло. Проверьте статус брони перед повторной отправкой.');throw Error('Нет связи с кабинетом.');}
    let value;
    try{value=await res.json();}catch{throw Object.assign(Error(res.status===403?'Сервер отклонил запрос (HTTP 403).':'Кабинет вернул некорректный ответ (HTTP '+res.status+').'),{status:res.status});}
    if(!value||typeof value!=='object')throw Error('Некорректный ответ кабинета.');
    if(!res.ok)throw Object.assign(Error(value.error||'Не удалось загрузить кабинет.'),{status:res.status});return value;
  }
  function section(title,container){
    const el=document.createElement('details');
    el.className='club-fold';
    el.append(node('summary',title));
    container.append(el);
    return el;
  }
  function metric(label,value){
    const tile=node('div','');
    tile.append(node('small',label),node('strong',value));
    return tile;
  }
  function playerDirectory(players,members){
    if(members.length) {
      const search=node('input','');
      search.type='search';
      search.placeholder='Ник или ID игрока';
      search.setAttribute('aria-label','Поиск по нику или ID игрока');
      const order=document.createElement('select');
      order.setAttribute('aria-label','Сортировка игроков');
      for(const [value,label] of [['rake','По рейку'],['plus','По результату: от большего'],['minus','По результату: от меньшего']]){
        order.add(new Option(label,value));
      }
      const list=node('div',''),count=node('small','');
      count.setAttribute('role','status');
      const pageSize=15;
      let page=0;
      const prev=button('Назад',()=>{page--;draw();});
      const next=button('Далее',()=>{page++;draw();});
      const paging=node('div','');
      paging.className='desk-player-pages';
      paging.append(prev,next);
      const directory=node('div','');directory.className='player-directory';
      const controls=node('div','');controls.className='player-directory-controls';
      controls.append(search,order);
      directory.append(controls,count,list,paging);players.append(directory);
      const currency=new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB'});
      function draw() {
        const query=search.value.trim().toLocaleLowerCase('ru');
        const rows=members.filter(p=>String(p.nick||'').toLocaleLowerCase('ru').includes(query)||String(p.id).includes(query));
        if(order.value!=='rake') rows.sort((a,b)=>order.value==='plus'?b.winnings-a.winnings:a.winnings-b.winnings);
        page=Math.max(0,Math.min(page,Math.ceil(rows.length/pageSize)-1));
        const start=page*pageSize;
        count.textContent=rows.length ? (start+1)+'–'+Math.min(start+pageSize,rows.length)+' из '+rows.length : 'Игроков по этому запросу нет';
        list.replaceChildren(...rows.slice(start,start+pageSize).map(p=>{
          const row=node('article','');
          row.className='player-directory-row';
          const head=node('header','');head.append(node('strong',p.nick),node('small','ID '+p.id));
          const amounts=node('dl','');
          for(const [label,value] of [['Рейк',p.rake],['Результат',p.winnings]]){
            const cell=node('div',''),amount=node('dd',(label==='Результат'&&value>0?'+':'')+currency.format(value));
            if(label==='Результат')amount.className=value>0?'is-positive':value<0?'is-negative':'';
            cell.append(node('dt',label),amount);amounts.append(cell);
          }
          row.append(head,amounts);
          return row;
        }));
        paging.hidden=rows.length<=pageSize;
        prev.disabled=page===0;
        next.disabled=start+pageSize>=rows.length;
      }
      search.oninput=order.onchange=()=>{page=0;draw();};
      draw();
    } else players.append(node('p','За эту неделю игроков в списке нет.'));
  }
  function showPlayerGroups(parent,groups){
    const panel=node('section','');panel.className='pulse-group-browser';
    const title=node('h3','Группы игроков'),select=node('select','');
    select.setAttribute('aria-label','Группа игроков');
    for(const [label,rows] of Object.entries(groups)){
      const option=node('option',label+' · '+rows.length);option.value=label;select.append(option);
    }
    const search=node('input','');search.type='search';search.placeholder='Ник или ID';search.setAttribute('aria-label','Поиск в группе');
    const metric=node('small',''),list=node('div',''),nav=node('nav','');nav.setAttribute('aria-label','Страницы группы');
    const size=5;let page=0;
    const prev=button('‹',()=>{page--;draw();}),next=button('›',()=>{page++;draw();}),range=node('span','');
    prev.setAttribute('aria-label','Предыдущие игроки');next.setAttribute('aria-label','Следующие игроки');nav.append(prev,range,next);
    const format=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
    function draw(){
      const label=select.value,query=search.value.trim().toLowerCase();
      const rows=(groups[label]||[]).filter(p=>!query||String(p.nick).toLowerCase().includes(query)||String(p.id).includes(query));
      const delta=['Рост рейка','Снижение рейка'].includes(label),inactive=label==='Не играли';
      metric.textContent=inactive?'Конец последней игровой недели':delta?'Изменение рейка за неделю':label==='Ключевые игроки'?'Рейк за последние 4 недели':'Рейк за неделю';
      list.replaceChildren();
      const peak=Math.max(1,...rows.map(p=>Math.abs(p.value||0)));
      for(const p of rows.slice(page*size,(page+1)*size)){
        const row=node('div','');row.className='pulse-member';
        const nick=node('span',p.nick);nick.title='ID '+p.id;
        const value=inactive?(p.lastDate||'').split('-').reverse().join('.'):(delta&&p.value>0?'+':'')+format.format(p.value)+' ₽';
        row.append(nick,node('strong',value));
        if(p.reason)row.append(node('small',p.reason));
        if(!inactive){const bar=node('i','');bar.setAttribute('aria-hidden','true');bar.style.width=(100*Math.abs(p.value)/peak)+'%';if(p.value<0)bar.className='is-down';row.append(bar);}
        list.append(row);
      }
      if(!rows.length)list.append(node('p',query?'Игрок не найден':'В этой группе пока нет игроков.'));
      nav.hidden=rows.length<=size;
      prev.disabled=page===0;next.disabled=(page+1)*size>=rows.length;
      range.textContent=(page*size+1)+'–'+Math.min((page+1)*size,rows.length)+' из '+rows.length;
    }
    select.onchange=()=>{page=0;search.value='';draw();};
    let refresh;
    search.oninput=async()=>{page=0;draw();};
    panel.append(title,select,search,metric,list,nav);parent.append(panel);draw();
  }
  function showDashboard(d,parent,loadWeek) {
    if(d.summaryOnly){
      const summary=node('section','');summary.className='week-pulse';
      summary.append(node('h2','Пульс клуба'),node('small',d.period.join(' — ')));
      if(Number.isFinite(d.rakeRub))amountLine(summary,'Рейк за неделю',d.rakeRub.toLocaleString('ru-RU')+' ₽');
      if(Number.isFinite(d.activePlayers))amountLine(summary,'Активные игроки',String(d.activePlayers));
      parent.append(summary);return;
    }
    const fmt=n=>n==null?'—':Number(n).toLocaleString('ru-RU',{maximumFractionDigits:2});
    const pulse=node('section','');pulse.className='week-pulse';parent.append(pulse);
    const dates=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
    const period=d.period.map(value=>new Date(value+'T00:00:00Z'));
    const header=node('header','');
    header.append(node('h2','Пульс клуба'),node('small',typeof dates.formatRange==='function' && period.every(date=>Number.isFinite(+date))?dates.formatRange(...period):d.period.join(' — ')));
    const weeks=d.weeks||[],index=weeks.indexOf(d.period[1]);
    const nav=node('nav','');nav.className='pulse-week-nav';nav.setAttribute('aria-label','Неделя отчёта');
    for(const [label,arrow,target] of [['Предыдущая неделя','‹',weeks[index+1]],['Следующая неделя','›',weeks[index-1]]]){
      const control=button(arrow,()=>loadWeek(target));control.setAttribute('aria-label',label);control.disabled=!target;
      nav.append(control);
    }
    header.append(nav);pulse.append(header);
    const rake=node('section','');rake.className='pulse-revenue';
    rake.append(node('h3','Рейк за неделю'),node('strong',fmt(d.rake.total)+' ₽'));
    const bar=node('div','');bar.className='pulse-bar';bar.setAttribute('aria-hidden','true');
    const legend=node('dl','');legend.className='pulse-legend';
    for(const [label,value,color] of [['Кеш',d.rake.cash,'#88dba7'],['МТТ',d.rake.mtt,'#e2bc78'],['СНГ',d.rake.sng,'#b5a2dc']]){
      const segment=node('span','');segment.style.flexGrow=String(Math.max(0,value||0));segment.style.background=color;bar.append(segment);
      const pair=node('div','');pair.style.setProperty('--category-color',color);
      pair.append(node('dt',label),node('dd',fmt(value)+' ₽'));legend.append(pair);
    }
    rake.append(bar,legend);pulse.append(rake);
    const counts=d.activePlayers;
    const active=node('section','');active.className='pulse-activity';
    active.append(node('h3','Активные игроки'),node('strong',fmt(counts.total)));pulse.append(active);
    const categories=node('div','');categories.className='pulse-categories';active.append(categories);
    function category(label,count,container){
      const group=section('',container);
      group.firstChild.append(node('span',label),node('b',fmt(count)));
      return group;
    }
    for(const [label,withRake] of [['С рейком',true],['Без рейка',false]]){
      const members=d.players.filter(p=>p.active && (p.rake>0)===withRake);
      playerDirectory(category(label,withRake?counts.withRake:counts.withoutRake,categories),members);
    }
    if(d.conclusion){
      const insight=node('aside',d.conclusion);insight.className='pulse-insight';
      if(d.activityPeriod && d.activityPeriod!==d.period[1])insight.prepend(node('small','Неделя по '+d.activityPeriod));
      pulse.append(insight);
    }
    showPlayerGroups(pulse,d.groups);
    playerDirectory(section('Все игроки клуба · '+fmt(d.players.length),pulse),d.players);
    const reports=section('Отчёты клуба · '+d.reports.length,parent);
    if(!d.reports.length)reports.append(node('p','Сохранённых отчётов пока нет.'));
    for(const r of d.reports){
      const row=node('article',r.start+' — '+r.end);
      for(const [label,url] of [['Отчёт',r.image],['Excel',r.excel]]){
        if(!url || !url.startsWith('/assets/reports/'))continue;
        const a=node('a',label+' ↗');a.href=url;a.target='_blank';a.rel='noopener';row.append(' · ',a);
      }
      reports.append(row);
    }
    if(d.rakeHistory?.length){
      const history=d.rakeHistory;
      const chart=node('section','');chart.className='pulse-rake-history';
      chart.append(node('h3','Рейк по неделям'));
      const current=history.find(w=>w.end===d.period[1]);
      const label=w=>dates.format(new Date(w.end+'T00:00:00Z'));
      const amount=w=>Number.isFinite(w.total)?fmt(w.total)+' ₽':'нет данных';
      if(current)chart.append(node('p','Неделя по '+label(current)+' · '+amount(current)));
      const bars=node('div','');bars.className='pulse-rake-bars';
      const peak=Math.max(1,...history.map(w=>w.total||0));
      for(const w of history){
        const bar=button('',()=>loadWeek(w.end));
        bar.title='Неделя по '+label(w)+' · '+amount(w);
        bar.setAttribute('aria-label',bar.title);
        bar.setAttribute('aria-pressed',String(w.end===d.period[1]));
        const column=node('span','');column.style.height=(100*(w.total||0)/peak)+'%';
        if(!Number.isFinite(w.total))column.hidden=true;
        bar.append(column);bars.append(bar);
      }
      const axis=node('div','');axis.className='pulse-rake-axis';
      axis.append(node('span',label(history[0])));
      if(history.length>1)axis.append(node('span',label(history[history.length-1])));
      chart.append(bars,axis);parent.append(chart);
    }
  }
  async function render(key, request){
    refreshVisibleList = null;refreshBalances=null;
    tickVisibleBookings=null;
    box.replaceChildren();
    requestsPanel.replaceChildren();
    requestsPanel.hidden=true;
    document.querySelector('.club-dashboard')?.remove();
    clubName.textContent='';
    if(copyMiniApp)copyMiniApp.hidden=!data.miniAppInviteUrl;
    if(data.canInspectClubs&&brandLogo.isConnected)brandLogo.replaceWith(balanceTransferButton);
    if(!data.canInspectClubs&&balanceTransferButton.isConnected)balanceTransferButton.replaceWith(brandLogo);
    transferButton.hidden=true;transferBalances=null;
    headerBalance.replaceChildren();
    issuer.hidden=!data.directory;
    clubList.hidden=weekly.hidden=journal.hidden=manual.hidden=pendingConfirmations.hidden=broadcastPanel.hidden=!data.canInspectClubs;
    if(data.canInspectClubs)void loadBroadcastStatus();
    if(data.canInspectClubs&&!confirmationAttempted)loadPendingConfirmations();
    if(!data.directory){
      issuedInvite=null;
      issuerBody.replaceChildren();
    }else if(key){
      const club=data.directory.find(c=>c.clubId===request.clubId);
      issuedInvite={key,clubId:request.clubId,clubName:club?.name||request.clubId,target:request.target};
      issuer.open=true;
    }
    if(data.directory&&!issuedInvite)issuerControls(data.directory,request.clubId);
    if(historyDeal){const item=historyDeal;historyDeal='';void openHistoryDeal(item);}
    const clubs=data.memberships;
    headerBalance.hidden=!clubs.length;
    finance.hidden=true;finance.textContent='Загружаем баланс…';
    journalButton.setAttribute('aria-expanded','false');
    panel.classList.toggle('club-connected',!!clubs.length);
    if(clubs.length)panel.open=true;
    if(!active&&ownerBooking&&clubs.some(c=>c.clubId==='758417'))active='758417';
    if(!clubs.some(c=>c.clubId===active))active=clubs[0]?.clubId||'';
    if(issuedInvite){
      const {key,clubId,clubName,target:issuedTarget}=issuedInvite;
      const card=node('article','');
      card.className='issued-invite';
      const target=String(issuedTarget).trim().replace(/^@/,'');
      const recipient=/^\d+$/.test(target)?target:'@'+target;
      const keyField=node('input','');
      keyField.value=key;
      keyField.readOnly=true;
      keyField.setAttribute('aria-label','Одноразовый ключ');
      keyField.onclick=()=>keyField.select();
      const copy=button('Скопировать ключ',async()=>{
        try{
          await navigator.clipboard.writeText(key);
          copy.textContent='Ключ скопирован';
        }catch{
          keyField.focus();
          keyField.select();
          copy.textContent='Скопируйте выделенный ключ';
        }
      });
      const another=button('Создать другое приглашение',()=>{
        issuedInvite=null;
        issuerControls(data.directory,clubId);
        issuerBody.querySelector('input[type=search]')?.focus();
      },'secondary');
      const keyLabel=node('label','Одноразовый ключ');keyLabel.append(keyField);
      card.append(node('h3','Приглашение готово'),node('p','Клуб: '+clubName),
        node('p','Получатель: '+recipient),keyLabel,copy,
        node('small','Отправьте ключ получателю в личном чате. Он действует 24 часа.'),another);
      issuerBody.replaceChildren(card);
    }
    if(clubs.length){
      const choice=field('active','Кабинет клуба',clubs);choice.lastChild.value=active;
      choice.lastChild.onchange=e=>{active=e.target.value;work({action:'status'});};box.append(choice);
      const c=clubs.find(c=>c.clubId===active);
      transferButton.hidden=c.role!=='owner';
      const role=node('small',c.role==='owner'?'Владелец клуба':'Сотрудник клуба');role.className='club-role';choice.append(role);
      const dashboard=node('div','');
      const requested=active;
      const clubIdLine=transferIdButton(c.clubId,'ID ');
      clubIdLine.className='desk-brand-club-id';
      clubName.replaceChildren(document.createTextNode(c.name),clubIdLine);
      const mainSum=node('strong','…'),paymentSum=node('strong','…');
      headerBalance.append(node('small','Основной'),mainSum,node('small','Реквизиты'),paymentSum);
      dashboard.className='club-dashboard';
      const destination=document.getElementById('players-rake-content');
      if(destination)destination.append(dashboard);
      else panel.after(dashboard);
      if(c.role==='owner')dashboard.textContent='Загружаем статистику…';
      let referralData=null;
      const refSum=node('strong','…'),canInspect=c.role==='owner';
      const refLine=canInspect?button('',()=>{
        if(!referralData)return;
        const dialog=node('dialog','');dialog.className='placement-editor deal-confirm';
        dialog.setAttribute('aria-label','Закреплённые клубы');
        referralBalance(dialog,{referral:referralData});
        if(!referralData.children?.length)dialog.append(node('p','Закреплённых клубов пока нет.'));
        dialog.append(node('p','Чтобы подключить клуб, скиньте мне логин того, кого подключаете, чтобы я создал ключ на его аккаунт и настроил процент и лимит.'));
        dialog.append(button('Закрыть',()=>dialog.close()));
        dialog.onclose=()=>dialog.remove();box.append(dialog);dialog.showModal();
      }):node('div','');
      refLine.className='club-ref-balance';
      refLine.append(node('span','Реф баланс:'),refSum);
      if(canInspect){refLine.setAttribute('aria-haspopup','dialog');refLine.disabled=true;}
      headerBalance.append(refLine);
      let balanceVersion=0,paymentBalance=null;
      let renderActivity=()=>{};
      const updateBalances=()=>{const version=++balanceVersion;return api({action:'balances',clubId:requested}).then(result=>{
        if(version!==balanceVersion||!dashboard.isConnected || active!==requested)return;
        referralData=result.referral;
        refSum.replaceChildren(referralData?currentBalance(referralData.rub,referralData.usd):'Недоступен');
        if(canInspect)refLine.disabled=!referralData;
        const accounts=result.accounts||[];
        const total=k=>accounts.reduce((n,a)=>n+(a[k] ?? 0),0);
        transferBalances=result.balanceError?null:Object.fromEntries(['rub','usd','paymentRub','paymentUsd'].map(k=>[k,total(k)]));
        mainSum.replaceChildren(result.balanceError?'Недоступен':accounts.length ? currentBalance(total('rub'),total('usd')) : '—');
        paymentBalance=!result.balanceError&&accounts.length?{rub:total('paymentRub'),usd:total('paymentUsd')}:null;
        paymentSum.replaceChildren(result.balanceError?'Недоступен':paymentBalance?currentBalance(paymentBalance.rub,paymentBalance.usd):'—');
        renderActivity();

      }).catch(()=>{
        if(version!==balanceVersion||!dashboard.isConnected || active!==requested)return;
        referralData=null;if(canInspect)refLine.disabled=true;
        refSum.textContent=mainSum.textContent=paymentSum.textContent='Недоступен';
        paymentBalance=null;
        renderActivity();

      });};
      refreshBalances=updateBalances;updateBalances();
      if(c.role==='owner'){
        let version=0;
        async function loadWeek(week){
          const stamp=++version;
          try{
            const result=await api({action:'dashboard',clubId:requested,week});
            if(stamp!==version||!dashboard.isConnected||active!==requested)return;
            dashboard.replaceChildren();showDashboard(result,dashboard,loadWeek);
          }catch{
            if(stamp!==version||!dashboard.isConnected||active!==requested)return;
            dashboard.querySelector('[role="alert"]')?.remove();
            const error=node('p','Не удалось загрузить неделю.');error.setAttribute('role','alert');
            error.append(button('Повторить',()=>loadWeek(week)));dashboard.prepend(error);
          }
        }
        loadWeek();
      }
      const clubActivity=node('aside','');
      clubActivity.className='own-club-activity';
      const activityPeriod=clubActivityPeriodSelect();
      activityPeriod.value=ownClubPeriod;
      const activityContent=node('div','Загружаем статистику…');
      const activityActions=node('div','');
      activityActions.className='own-club-activity-actions';
      activityActions.append(journalButton,activityPeriod);
      clubActivity.append(activityContent,activityActions,finance);
      let activityRequestedAt=0,activityVersion=0,activityResult;
      renderActivity=()=>{
        if(!activityResult||!clubActivity.isConnected)return;
        const {activity,withdrawalsUnavailable}=activityResult;
        activityContent.replaceChildren(clubActivityTable([c.name],[activity],{completedOnly:true,paymentBalance}));
        if(Array.isArray(activity.members)&&activityPeriod.value!=='all'&&!withdrawalsUnavailable){
          const text=weeklyClubText(c.name,activityPeriod.selectedOptions[0].text,activity);
          const copy=button('Скопировать итог недели',async()=>{
            try{
              await copyClubBalanceTable(text);
              copy.textContent='Скопировано';
            }catch{window.prompt('Скопируйте итог недели',text);}
          });
          activityContent.append(copy);
        }
        if(withdrawalsUnavailable)activityContent.append(node('small','Данные по выводам временно недоступны.'));
      };
      activityPeriod.addEventListener('change',()=>{
        ownClubPeriod=activityPeriod.value;
        activityResult=null;
        activityContent.textContent='Загружаем статистику…';
        void loadClubActivity();
      });
      async function loadClubActivity(){
        const version=++activityVersion;
        activityRequestedAt=Date.now();
        try{
          const result=await api({action:'own-club-activity',clubId:requested,period:activityPeriod.value});
          if(version!==activityVersion||!clubActivity.isConnected||active!==requested)return;
          showWeekDates(activityPeriod,result.weekStart);
          activityResult=result;
          renderActivity();
        }catch{
          if(version!==activityVersion||!clubActivity.isConnected||active!==requested)return;
          activityResult=null;
          activityContent.replaceChildren(node('small','Не удалось загрузить статистику.'),button('Повторить',loadClubActivity));
        }
      }
      const requisites=node('div','');box.append(requisites);
      if(clubs.length===1)choice.hidden=true;
      const registry=await api({action:'list',clubId:active,bookingId:ownerBooking||undefined,chatId:selectedGroups.get(active)});
      const {groups,chatId}=registry;
      const bookingFeedback=node('p','');
      bookingFeedback.className='requisite-booking-feedback';
      bookingFeedback.setAttribute('role','status');
      bookingFeedback.hidden=true;
      if(groups.length>1){
        const selector=field('group','Группа клуба',groups.map(g=>({clubId:g.id,name:g.name.split(' · ')[0]})));
        const select=selector.lastChild;
        select.prepend(new Option('Выберите группу',''));select.value=chatId||'';
        select.onchange=()=>{selectedGroups.set(active,select.value);work({action:'status'});};
        requisites.append(selector);
      }
      const actions=node('div','');actions.className='requisite-actions requisite-toolbar';
      actions.setAttribute('role','group');actions.setAttribute('aria-label','Реквизиты');
      const registryKey=JSON.stringify([active,chatId]);
      if(widgetOffer||openRequisitesOnLaunch)collapsedRegistries.delete(registryKey);
      const list=node('div','');list.hidden=collapsedRegistries.has(registryKey);list.id='club-requisite-list';
      const take=button('',()=>{
        list.hidden=!list.hidden;
        if(list.hidden)collapsedRegistries.add(registryKey);else collapsedRegistries.delete(registryKey);
        take.setAttribute('aria-expanded',String(!list.hidden));
        if(!list.hidden)refresh();
      });
      const takeLabel=node('span','Реквизиты');
      const takeHint=node('small','');
      takeHint.className='requisite-free-total';
      take.append(node('span',''));
      take.firstChild.append(takeLabel,takeHint);
      take.setAttribute('aria-expanded',String(!list.hidden));take.setAttribute('aria-controls',list.id);
      const place=button('Разместить',null);place.disabled=!chatId;place.setAttribute('aria-haspopup','dialog');
      requisites.append(actions,bookingFeedback,list,clubActivity);actions.append(take,place);
      void loadClubActivity();
      const pool=node('div',''),cards=node('div','');
      pool.className='requisite-actions request-pool-actions';
      cards.id='club-request-list';cards.hidden=true;
      const heading=button('Запросы',()=>{
        cards.hidden=!cards.hidden;
        heading.setAttribute('aria-expanded',String(!cards.hidden));
        if(!cards.hidden)refresh();
      });
      heading.setAttribute('aria-expanded','false');heading.setAttribute('aria-controls',cards.id);
      const description=node('p','Если вам нужна карта на сумму, которой нет в списке реквизитов, оставьте запрос для других клубов. Также можно запросить обмен крипты на рубли или рублей на крипту либо описать другую задачу.');
      description.id='club-request-help';description.hidden=true;
      const help=button('!',()=>{
        description.hidden=!description.hidden;
        help.setAttribute('aria-expanded',String(!description.hidden));
      });
      help.className='request-help';help.setAttribute('aria-label','О запросах для других клубов');
      help.setAttribute('aria-controls',description.id);help.setAttribute('aria-expanded','false');
      pool.append(heading,help,requestEditor(requestsPanel,active));
      requestsPanel.prepend(pool,description,cards);
      requestsPanel.hidden=false;
      let poolSignature;
      function updateRequests(){
        const now=Date.now()+clockOffset;
        for(const card of [...cards.children]){
          const minutes=Math.ceil((Number(card.dataset.end)-now)/60000);
          if(minutes<=0)card.remove();
          else card.lastChild.textContent='Осталось '+minutes+' мин';
        }
        heading.textContent='Запросы · '+cards.childElementCount;
      }
      const updateLimits=chatId?placementEditor(requisites,place,active,chatId,registry.availability):null;
      if(!chatId&&!groups.length)requisites.append(node('p','Для размещения реквизитов привяжите группу клуба в боте.'));
      let clockOffset=0;
      function tickBookings(){
        updateRequests();
        if(list.hidden||document.hidden||!list.isConnected)return;
        for(const clock of list.querySelectorAll('[data-paid-at]')){
          const seconds=Math.max(0,Math.floor((Date.now()+clockOffset-Number(clock.dataset.paidAt))/1000));
          const hours=Math.floor(seconds/3600),minutes=Math.floor(seconds/60)%60;
          const elapsed=(hours?hours+':'+String(minutes).padStart(2,'0'):String(minutes))+':'+String(seconds%60).padStart(2,'0');
          clock.textContent='Ждём подтверждения '+elapsed;
        }
        for(const clock of list.querySelectorAll('[data-booking-end]')){
          const left=Math.max(0,Math.ceil((Number(clock.dataset.bookingEnd)-Date.now()-clockOffset)/1000));
          if(!left&&clock.dataset.expired)continue;
          clock.textContent=left?'Осталось '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0'):'Время брони истекло';
          clock.classList.toggle('ending',left<=60);
          if(!left){
            clock.dataset.expired='1';
            if(!clock.closest('.withdrawal-booking'))clock.closest('article').querySelectorAll('button').forEach(b=>b.disabled=true);
            refresh();
          }
        }
      }
      let wanted=0,latestOffers;
      const filter=field('amount','Подобрать сумму');
      filter.className='offer-amount-filter';
      const amountInput=filter.lastChild;
      filter.prepend(amountInput);
      amountInput.placeholder='Сумма, ₽';
      amountInput.type='text';amountInput.inputMode='decimal';amountInput.required=false;
      const offerSummary=node('div',''),offerResults=node('div','');
      offerSummary.className=offerResults.className='offer-list-section';
      list.append(offerSummary,filter,offerResults);
      amountInput.oninput=()=>{
        const value=amountInput.value.replace(/\s/g,'').replace(',','.');
        wanted=value===''?0:/^\d+(?:\.\d{0,2})?$/.test(value)&&Number(value)>0?Math.round(Number(value)*100):-1;
        if(latestOffers)drawItems(latestOffers);
      };
      let twoColumns=true;
      try{twoColumns=localStorage.getItem('poker21-offer-columns')!=='1';}catch{}
      let lastContents;
      let previousBookings=new Set();
      const reminders=new Map();
      function reminderButton(x){
        const key=JSON.stringify([x.id,x.waitSince]);
        const label='Напомнить клубу';
        function update(text,pending=false){
          reminders.set(key,{text,pending});
          const current=Array.from(list.querySelectorAll('[data-reminder]')).find(el=>el.dataset.reminder===key);
          if(current){current.textContent=text;current.disabled=pending;}
        }
        const control=button(reminders.get(key)?.text||label,async()=>{
          if(reminders.get(key)?.pending)return;
          update('Отправляем напоминание…',true);
          try{
            await api({action:'remind',item:x.id,clubId:requested,chatId});
            update('✓ Напоминание отправлено клубу',true);
            setTimeout(()=>update(label),30000);
          }catch(error){
            update(error.message+' · Повторить');
          }
        },'secondary');
        control.dataset.reminder=key;
        control.disabled=!!reminders.get(key)?.pending;
        return control;
      }
      const toggle=button('',()=>{
        twoColumns=!twoColumns;
        try{localStorage.setItem('poker21-offer-columns',twoColumns?'2':'1');}catch{}
        drawItems(latestOffers);
      });
      toggle.className='offer-layout-toggle';actions.append(toggle,networkLine);
      function drawItems(registry){
        latestOffers=registry;
        if(wanted&&bookedCardToShow?.clubId===requested&&bookedCardToShow.chatId===chatId){wanted=0;amountInput.value='';}
        if(registry.confirmedIds?.some(id=>previousBookings.has(id)))showNotice('Сделка проведена');
        previousBookings=new Set(registry.items.filter(x=>x.taker).map(x=>x.id));
        clockOffset=registry.serverNow?registry.serverNow-Date.now():0;
        const requests=registry.requests||[],signatureRequests=JSON.stringify(requests);
        if(signatureRequests!==poolSignature){
          poolSignature=signatureRequests;cards.replaceChildren();
          for(const request of requests){
            const card=node('article','');card.className='requisite-preview';card.dataset.end=request.expiresAt;
            for(const line of request.text.split('\n'))card.append(node('span',line));
            if(request.deleteToken){
              const remove=button('Удалить запрос',async()=>{
                if(remove.disabled||!window.confirm('Удалить этот запрос?'))return;
                remove.disabled=true;
                try{
                  await api({action:'remove-requisite-request',clubId:requested,token:request.deleteToken});
                  card.remove();
                  updateRequests();
                  await refresh(true);
                }catch(error){
                  showNotice(error.message);
                  remove.disabled=false;
                }
              },'secondary');
              card.append(remove);
            }
            card.append(node('small',''));cards.append(card);
          }
        }
        updateRequests();
        const items=registry.items;

        const signature=JSON.stringify([wanted,registry.drafts,twoColumns,items,registry.selectedBooking,registry.withdrawalError,registry.canResumeHousePause]);
        if(signature===lastContents&&!list.querySelector('.requisite-refresh-error'))return;
        lastContents=signature;
        const next=document.createDocumentFragment();
        let scroller=list.parentElement;
        while(scroller&&!(scroller.scrollHeight>scroller.clientHeight&&/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)))scroller=scroller.parentElement;
        scroller ||= document.scrollingElement;
        const top=scroller===document.scrollingElement?0:scroller.getBoundingClientRect().top;
        const anchors=Array.from(list.querySelectorAll('article[data-id]')).filter(el=>el.getBoundingClientRect().bottom>top).map(el=>[el.dataset.id,el.getBoundingClientRect().top]);

        const free=items.filter(item=>!item.historyOnly&&!item.taker);
        takeLabel.textContent='Реквизиты · '+free.length;
        takeHint.textContent=free.reduce((sum,item)=>sum+item.amount,0).toLocaleString('ru-RU')+' ₽';
        toggle.replaceChildren();
        toggle.title=twoColumns?'Показать по одной в ряд':'Показать по две в ряд';
        toggle.setAttribute('aria-label',toggle.title);
        toggle.dataset.columns=twoColumns?'1':'2';
        for(let i=0;i<(twoColumns?2:4);i++)toggle.append(node('i',''));
        next.append(requisitesWarning());
        for(const draft of registry.drafts||[]){
          const row=node('article','');row.className='requisite-preview';
          row.append(node('strong','Вы редактируете'),node('span',[rubles(draft.amount),draft.bank].filter(Boolean).join(' · ')),
            button('Продолжить',()=>updateLimits.edit(draft),'secondary'),
            button('Вернуть в пул',async()=>{
              try{await api({action:'edit-cancel',item:draft.id,clubId:requested,chatId,editToken:draft.token});
                try{localStorage.removeItem('poker21-edit-draft:'+draft.token);}catch{}
                await refresh(true);
              }catch(error){showNotice(error.message);}
            },'secondary'));
          next.append(row);
        }
        offerSummary.replaceChildren(next);
        const cancelPaidButton=(item,amount,cancelPaidAt)=>button('Отменить бронь',()=>{
          confirmDeal('Отменить бронь на '+amount+'? Сначала проверьте, что деньги не поступили. Сумма снова станет доступна другим клубам.','Отменить бронь','danger',
            ()=>work({action:'cancel',item,clubId:requested,chatId,cancelPaidAt}));
        },'danger');
        const appendWithdrawalActions=(section,booking)=>{
          const item='withdrawal:'+booking.id;
          if(booking.hasReceipt)section.append(button('Посмотреть чек',()=>showReceipt(item,requested,chatId),'secondary'));
          if(registry.canDeleteRequisites&&booking.canConfirm&&booking.paidAt)
            section.append(cancelPaidButton(item,rubles(booking.amountCents),booking.paidAt));
          if(booking.canConfirm)section.append(button('Подтвердить поступление',()=>confirmPayment(rubles(booking.amountCents),{action:'confirm',item,clubId:requested,chatId}),'primary'));
        };
        const selected=registry.selectedBooking;
        if(selected&&!items.some(x=>x.bookings?.some(b=>b.id===selected.id))){
          const history=node('article','');history.className='requisite-preview';history.dataset.booking=selected.id;
          history.append(node('strong',(selected.clubName||selected.clubId)+' · '+rubles(selected.amountCents)),node('span',selected.stage));appendWithdrawalActions(history,selected);next.append(history);
        }
        if(!wanted&&!selected&&!items.length&&!registry.drafts?.length&&!registry.withdrawalError)next.append(node('p','Заявок пока нет.'));
        if(registry.withdrawalError)next.append(node('p','Не удалось загрузить выводы из Депозитов.'),button('Обновить',()=>work({action:'status'})));
        const activeBooking=b=>['Забронировано','Плательщик отметил оплату'].includes(b.stage);
        const inWork=item=>Boolean(item.taker||item.bookings?.some(activeBooking));
        const myBookings=items.filter(x=>x.taker&&!x.mine);
        const remaining=items.filter(x=>!x.taker||x.mine).sort((a,b)=>Number(inWork(b))-Number(inWork(a)));
        const active=remaining.filter(x=>inWork(x)||x.historyOnly);
        const available=(wanted?items.filter(x=>matchesBookingAmount(x,wanted)):remaining.filter(x=>!inWork(x)&&!x.historyOnly)).sort((a,b)=>b.amount-a.amount);
        const grid=node('div','');grid.className='offer-layout-grid';
        grid.dataset.columns=twoColumns?'2':'1';
        const sorted=[];
        for(let left=0,right=available.length-1;left<=right;left++,right--){
          sorted.push(available[left]);
          if(left<right)sorted.push(available[right]);
        }
        const orderedItems=wanted?(twoColumns?sorted:available):[...myBookings,...active,...(twoColumns?sorted:available)];
        if(wanted&&!orderedItems.length)next.append(node('p',wanted<0?'Введите сумму в рублях, до двух знаков после запятой.':'На '+rubles(wanted)+' подходящих реквизитов нет.'));
        const firstRemaining=orderedItems[myBookings.length];
        for(const x of orderedItems){
          if(!wanted&&myBookings.length){
            if(x===myBookings[0])next.append(node('h3','Мои брони'));
            if(x===firstRemaining)next.append(node('h3','Остальные реквизиты'));
          }
          const row=node('article','');row.className='requisite-preview';row.dataset.id=x.id;
          const head=node('header','');head.className='offer-head';
          const bookedCents=x.bookings?.filter(activeBooking).reduce((sum,b)=>sum+b.amountCents,0);
          head.append(node('strong',x.mine&&bookedCents?'Забронировано '+rubles(bookedCents):rubles(Math.round(x.amount*100))));
          if(x.bank)head.append(node('small',x.bank));
          row.append(head);
          if(x.publisherClub)row.append(node('small','«'+x.publisherClub+'»'));
          if(x.comment){
            const comment=node('p','Комментарий: '+x.comment);
            comment.className='offer-comment';
            row.append(comment);
          }
          if(inWork(x)){
            row.classList.add('is-in-work');
            const badge=node('span','В работе');
            badge.className='booking-active-badge';
            row.append(badge);
          }
          if(Array.isArray(x.bookings)){
            for(const booking of x.bookings){
              const section=node('div','');section.className='withdrawal-booking';if(booking.id)section.dataset.booking=booking.id;
              section.append(node('strong',(booking.clubName||'Клуб')+' · ID '+booking.clubId+' · '+rubles(booking.amountCents)),node('small',booking.stage==='Забронировано'?'Ждём оплату'+bookingDeadline(booking.expiresAt)+'.':
                booking.stage==='Плательщик отметил оплату'?'Клуб отметил оплату. Проверьте поступление '+rubles(booking.amountCents)+'.':booking.stage));
              if(booking.paidAt||booking.expiresAt){
                const timer=node('time','');timer.className='booking-clock';
                if(booking.paidAt)timer.dataset.paidAt=booking.paidAt;
                else timer.dataset.bookingEnd=booking.expiresAt;
                section.append(timer);
              }
              appendWithdrawalActions(section,booking);
              row.append(section);
            }
          }
          const canSplit=x.minimumCents>0&&Math.round(x.amount*100)>x.minimumCents;
          if(canSplit){
            const hint=node('small','Можно разбить. Минимум — ');
            const minimum=node('span',rubles(x.minimumCents));
            minimum.className='offer-minimum-amount';hint.append(minimum);
            hint.className='offer-split-payment';
            row.append(hint);
          }else if(!x.historyOnly&&!x.taker&&!x.bookingPaused){
            const hint=node('small','Одним платежом');
            hint.className='offer-single-payment';row.append(hint);
          }
          if(x.number){
            const phone=node('span',String(x.number).replace(/^\+7(\d{3})(\d{3})(\d{2})(\d{2})$/,'+7 $1 $2-$3-$4'));
            phone.className='offer-number';
            const number=String(x.number).trim();
            if(/^\+?[\d()\s‐‑‒–—−-]+$/.test(number) && (number.match(/\d/g)||[]).length===11){
              phone.classList.add('offer-phone-number');
              phone.style.setProperty('--phone-length',String(phone.textContent.length));
            }
            if(/^\d{16,19}$/.test(number)){
              phone.classList.add('offer-card-number');
              phone.style.setProperty('--digit-count',String(number.length));
            }
            if(inWork(x)&&/^\+?[\d(][\d()\s‐‑‒–—−-]*$/.test(number)){
              const line=node('div','');line.className='offer-number-line';
              line.append(phone,clipboardButton(compactNumber(number),true));row.append(line);
            }else row.append(phone);
          }
          if(x.bookingPaused){
            row.append(bookingPauseBadge());
            if(registry.canResumeHousePause)row.append(button('Убрать с паузы',()=>work({action:'resume',item:x.id,clubId:requested,chatId})));
          }
          if(x.canEdit&&updateLimits)row.append(button('Редактировать',()=>updateLimits.edit(x),'secondary'));
          if(x.mine||x.taker){
            const extra=x.number?String(x.details||'').split(/\r?\n/).slice(2).join(' '):x.details;
            if(extra)row.append(node('span',extra));
            if(x.taker&&(x.details||x.number))row.append(copyRequisitesButton(x));
            row.append(node('small',bookingInstruction(x)||x.status||(x.taker?'Взята':'Ваша заявка')));
            if(x.waitSince){
              const timer=node('span','');timer.className='booking-clock';timer.dataset.paidAt=x.waitSince;row.append(timer);
            }
            if(x.mine&&!x.taker&&!x.historyOnly&&String(requested)==='758417'&&x.id.startsWith('withdrawal:'))
              row.append(button('Настроить разбивку',()=>chooseBookingAmount(x,true,minimum=>work({action:'split',item:x.id,clubId:requested,chatId,minimum})),'secondary'));
            if(x.canRemind)row.append(reminderButton(x));
            if(x.expiresAt){
              const timer=node('time','');timer.className='booking-clock';timer.dataset.bookingEnd=x.expiresAt;
              row.append(timer);
            }
            if(x.mine&&!x.taker&&!x.historyOnly&&!registry.canDeleteRequisites)row.append(button('Снять заявку',()=>{
              confirmDeal('Снять заявку на '+x.amount.toLocaleString('ru-RU')+' ₽?','Снять заявку','danger',()=>work({action:'remove',item:x.id,clubId:requested,chatId}));
            },'danger'));
            const feedback=node('small','');
            feedback.dataset.receiptFeedback='';
            feedback.setAttribute('role','status');
            feedback.hidden=true;
            row.append(feedback);
            if(x.canSendReceipt||x.canMarkPaid){
              const actions=node('div','');actions.className='booking-actions';
              if(x.canRecheck)actions.append(button('Попросить проверить ещё раз',()=>work({action:'recheck',item:x.id,clubId:requested,chatId}),'primary'));
              actions.append(receiptControl(x.id,requested,chatId,x.canRecheck?'Отправить новый чек':'Отправить чек',x.amount,x.currency));
              if(x.canMarkPaid)actions.append(button('Отметить оплату без чека',()=>work({action:'paid',item:x.id,clubId:requested,chatId})));
              if(x.canExtend)actions.append(button('Продлить'+bookingDeadline(Number(x.expiresAt)+3600000),()=>work({action:'extend',item:x.id,clubId:requested,chatId})));
              const cancel=button('Отменить бронь',()=>work({action:'cancel',item:x.id,clubId:requested,chatId}));
              cancel.className='booking-cancel';if(!x.paymentReported)actions.append(cancel);row.append(actions);
            }
            if(registry.canDeleteRequisites&&x.cancelPaidAt&&x.taker&&!x.mine)
              row.append(cancelPaidButton(x.id,rubles(Math.round(x.amount*100)),x.cancelPaidAt));
            if(x.hasReceipt)row.append(button('Посмотреть чек',()=>showReceipt(x.id,requested,chatId),'secondary'));
            if(x.canDecide){
              row.append(button('Подтвердить поступление',()=>{
                confirmPayment(x.amount.toLocaleString('ru-RU')+' ₽',{action:'confirm',item:x.id,clubId:requested,chatId});
              },'primary'),button('Не поступило',()=>work({action:'reject',item:x.id,clubId:requested,chatId}),'danger'));
            }
          }else if(!x.bookingPaused){
            const take=takeCents=>work({action:'take',item:x.id,clubId:requested,chatId,takeCents},x,bookingFeedback,claim);
            const claim=button(wanted?'Взять на '+rubles(wanted):canSplit?'Выбрать сумму':'Взять на '+rubles(Math.round(x.amount*100)),()=>wanted?take(wanted):canSplit?chooseBookingAmount(x,false,take):take(x.minimumCents?Math.round(x.amount*100):undefined));
            claim.className='offer-claim';
            if(!chatId){
              claim.disabled=true;
              row.append(node('small',groups.length?'Выберите группу клуба для бронирования.':'У клуба нет привязанного счёта для бронирования.'));
            }
            row.append(claim);
          }
          if(registry.canDeleteRequisites&&!x.historyOnly)row.append(button('Удалить реквизиты',()=>{
            confirmDeal('Удалить реквизиты на '+x.amount.toLocaleString('ru-RU')+' ₽ из списка Poker21?'+(x.taker?' Заявка уже в работе. Удаление не подтверждает оплату.':''),'Удалить','danger',()=>work({action:'remove',item:x.id,clubId:requested,chatId}));
          },'remove'));
          if(x.peer){
            const contact=button('Связаться с клубом',()=>openDealDialog(x,requested,chatId),'secondary');
            if(x.unread>0){
              const badge=node('span',String(x.unread));badge.className='club-unread-count';
              contact.setAttribute('aria-label','Связаться с клубом. Непрочитанных сообщений: '+x.unread);
              contact.append(badge);
            }
            row.append(contact);
          }
          if(x.canReportPaid)row.append(button('Я оплатил, не могу прикрепить чек (экстренный случай)',()=>work({action:'report-paid',item:x.id,clubId:requested,chatId}),'secondary'));
          if((x.waitSince||x.status==='Ожидает подтверждения')&&receiptFeedback.get(x.id)?.sent)
            receiptFeedback.delete(x.id);
          renderReceiptFeedback(row,receiptFeedback.get(x.id));
          if(!x.taker&&!inWork(x)&&!x.historyOnly){
            if(!grid.parentNode)next.append(grid);
            grid.append(row);
          }else next.append(row);
        }
        list.querySelector('.requisite-refresh-error')?.remove();
        offerResults.replaceChildren(next);
        if(!list.hidden&&document.activeElement!==amountInput){
          for(const [id,y] of anchors){
            const row=list.querySelector('article[data-id="'+CSS.escape(id)+'"]');
            if(row){scroller.scrollTop+=row.getBoundingClientRect().top-y;break;}
          }
        }
        tickBookings();
      }
      let loading=false;
      let version=0;
      async function refresh(force=false,balances=false){
        if(force!==true&&(loading || busy || document.hidden || !take.getClientRects().length))return;
        const stamp=++version;
        loading=true;
        try{
          const latest=await api({action:'list',clubId:requested,chatId,bookingId:ownerBooking||undefined});
          if(list.isConnected&&stamp===version){
            if(updateLimits&&latest.availability)updateLimits(latest.availability);
            const previous=lastContents;drawItems(latest);
            if(bookedCardToShow?.clubId===requested&&bookedCardToShow.chatId===chatId){
              const card=list.querySelector('article.is-in-work[data-id="'+CSS.escape(bookedCardToShow.id)+'"]');
              if(card){
                bookedCardToShow=null;
                card.tabIndex=-1;card.focus({preventScroll:true});card.scrollIntoView({block:'start'});
              }
            }
            if(balances||Date.now()-activityRequestedAt>=60000)void loadClubActivity();
            if(balances||(finance.hidden&&previous!==lastContents))await updateBalances();
            return latest;
          }
        }catch{
          if(stamp===version&&list.isConnected){
            list.querySelector('.requisite-refresh-error')?.remove();
            const error=node('p','Не удалось обновить список реквизитов.');
            error.className='requisite-refresh-error';
            error.append(button('Обновить',refresh));
            list.prepend(error);
          }
        }finally{if(stamp===version)loading=false;}
      }
      drawItems(registry);
      if(openRequisitesOnLaunch){
        openRequisitesOnLaunch=false;
        requestAnimationFrame(()=>requisites.scrollIntoView({block:'start'}));
      }
      if(widgetOffer && (chatId||ownerBooking)){
        const row=ownerBooking?list.querySelector('[data-booking="'+CSS.escape(ownerBooking)+'"]'):Array.from(list.querySelectorAll('article[data-id]')).find(el=>el.dataset.id===widgetOffer);
        if(row){
          widgetOffer='';
          if(!ownerBooking)list.prepend(row);
          row.prepend(node('small','Выбрано в Telegram'));
          requestAnimationFrame(()=>row.scrollIntoView({block:'center'}));
        }else list.prepend(node('p','Выбранная в Telegram заявка недоступна для этого клуба. Выберите другую заявку или смените клуб.'));
      }
      refreshVisibleList=refresh;
      tickVisibleBookings=tickBookings;
    }
    if(clubs.length)return;
    const guest=section('Свободные реквизиты',box);guest.open=true;guest.append(requisitesWarning());
    const hint=node('p','Без ключа видны банк и сумма. Чтобы увидеть номер и взять заявку, запросите ключ в Telegram у ');
    const contact=node('a','@Roman1787443');contact.href='https://t.me/Roman1787443';contact.target='_blank';contact.rel='noopener';hint.append(contact);guest.append(hint);
    const list=node('div','');guest.append(list);
    async function loadOffers(){
      list.textContent='Загружаем реквизиты…';
      try{
        const result=await api({action:'open-requisites'});
        list.replaceChildren();
        for(const item of result.items){
          const row=node('article','');row.className='requisite-preview';
          const head=node('header','');head.className='offer-head';
          head.append(node('strong',item.amount.toLocaleString('ru-RU')+(item.currency==='usd'?' $':' ₽')),node('small',item.bank||''));
          row.append(head);if(item.bookingPaused)row.append(bookingPauseBadge());list.append(row);
        }
        if(result.withdrawalError)list.append(node('p','Выводы из Депозитов временно недоступны.'));
        else if(!result.items.length)list.append(node('p','Свободных заявок пока нет.'));
      }catch{list.textContent='Не удалось загрузить реквизиты.';}
      list.append(button('Обновить',loadOffers,'secondary'));
    }
    await loadOffers();
    const entry=node('div','');entry.className='club-invite-entry';box.append(entry);
    const inviteKey=field('key','Одноразовый ключ');
    inviteKey.lastChild.placeholder='Вставьте ключ приглашения';
    inviteKey.lastChild.spellcheck=false;inviteKey.lastChild.autocapitalize='none';
    form('Вход по приглашению','activate',[inviteKey],'Активировать ключ',{},entry);
    const inviteError=node('p','');
    inviteError.dataset.inviteError='';
    inviteError.setAttribute('role','alert');
    inviteError.hidden=true;
    entry.append(inviteError);
    const ownId=window.Telegram?.WebApp?.initDataUnsafe?.user?.id;
    if(ownId){
      const account=node('small','Ваш Telegram ID');
      account.append(node('strong',String(ownId)));entry.append(account);
    }
  }
  function openDealDialog(item,clubId,chatId){
    const dialog=node('dialog','');dialog.className='placement-editor';
    dialog.setAttribute('aria-label','Диалог с клубом '+item.peer);
    const history=node('div',''),input=node('textarea',''),status=node('small','');
    input.placeholder='Сообщение клубу';input.setAttribute('aria-label',input.placeholder);input.maxLength=2000;
    history.style.cssText='max-height:44vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere';
    const params={item:item.id,clubId,chatId};
    let pending,version=0,signature;
    async function refresh(payload){
      const seq=++version;
      const result=await api({...params,...payload});
      if(seq!==version||!dialog.open)return;
      const next=JSON.stringify(result.messages);
      if(signature!==next){
        const follow=signature===undefined||history.scrollHeight-history.clientHeight-history.scrollTop<20;
        history.replaceChildren(...result.messages.map(m=>{
          const line=node('p','');line.append(node('strong',m.club+' · '+m.author),node('br',''),document.createTextNode(m.text));return line;
        }));
        if(!result.messages.length)history.textContent='Сообщений пока нет.';
        signature=next;if(follow)history.scrollTop=history.scrollHeight;
      }
      status.textContent='';
    }
    const send=button('Отправить',async()=>{
      const text=input.value.trim();if(!text)return;
      if(pending?.text!==text)pending={action:'message',text,requestId:crypto.randomUUID()};
      input.disabled=send.disabled=true;
      try{await refresh(pending);input.value='';pending=null;}
      catch(error){status.textContent=error.message;}
      finally{input.disabled=send.disabled=false;}
    },'primary');
    dialog.append(node('h3',item.peer),history,input,send,status,button('Закрыть',()=>dialog.close(),'secondary'));
    document.body.append(dialog);dialog.showModal();
    const read=()=>refresh({action:'dialog'}).catch(error=>{status.textContent=error.message;});
    read();const timer=setInterval(()=>{if(!send.disabled&&!document.hidden&&dialog.open)read();},5000);
    dialog.onclose=()=>{clearInterval(timer);dialog.remove();refreshList();};
  }
  async function showReceipt(item,clubId,chatId){
    const dialog=node('dialog','');dialog.className='placement-editor receipt-view';
    dialog.setAttribute('aria-label','Чек оплаты');
    const content=node('div','Загружаем чек…'),actions=node('div','');
    dialog.append(button('← Назад к заявке',()=>dialog.close(),'secondary'),actions,content);
    let url;
    dialog.onclose=()=>{if(url)URL.revokeObjectURL(url);dialog.remove();};
    document.body.append(dialog);dialog.showModal();
    try{
      const {receipt}=await api({action:'receipt',item,clubId,chatId});
      if(!dialog.open)return;
      const match=/^data:(image\/jpeg|image\/png|application\/pdf);base64,(.+)$/.exec(receipt);
      if(!match)throw Error('Формат чека не поддерживается.');
      const type=match[1],photo=type.startsWith('image/');
      const ext=photo?(type==='image/png'?'png':'jpg'):'pdf';
      const file=new File([Uint8Array.from(atob(match[2]),c=>c.charCodeAt(0))],'receipt.'+ext,{type});
      url=URL.createObjectURL(file);
      content.replaceChildren();
      if(photo){
        const image=node('img','');image.alt='Чек оплаты';image.src=url;content.append(image);
      }else{
        const pdf=node('object','');pdf.type=type;pdf.data=url;pdf.setAttribute('aria-label','Чек PDF');
        pdf.textContent='Просмотр PDF недоступен в этом браузере. Нажмите «Сохранить PDF…» выше.';content.append(pdf);
      }
      if(!photo){
        const hint=node('small','');hint.setAttribute('role','status');
        const savePicker=typeof window.showSaveFilePicker==='function';
        const share=navigator.canShare?.({files:[file]});
        if(share)hint.textContent='В меню устройства выберите «Сохранить в Файлы» или папку для загрузки.';
        actions.append(button('Сохранить PDF…',async()=>{
          try{
            if(savePicker){
              const handle=await window.showSaveFilePicker({suggestedName:file.name,types:[{description:'PDF',accept:{'application/pdf':['.pdf']}}]});
              const writer=await handle.createWritable();await writer.write(file);await writer.close();
              hint.textContent='PDF сохранён.';
            }else if(share){
              await navigator.share({files:[file]});
            }else{
              const link=node('a','');link.href=url;link.download=file.name;link.target='_blank';link.rel='noopener';
              actions.append(link);link.click();link.remove();
              hint.textContent='Проверьте загрузки устройства. Если открылся отдельный просмотр, закройте его, чтобы вернуться к заявке.';
            }
          }catch(error){if(error.name!=='AbortError')hint.textContent='Устройство не разрешило сохранение PDF.';}
        },'primary'),hint);
        return;
      }
      const download=node('a',photo?'Скачать фото':'Скачать PDF');download.href=url;download.download=file.name;
      if(photo&&navigator.canShare?.({files:[file]})){
        const hint=node('small','В системном меню выберите сохранение изображения, если оно доступно.');
        actions.append(button('Сохранить фото…',async()=>{
          try{await navigator.share({files:[file]});}
          catch(e){if(e.name!=='AbortError')hint.textContent='Системное меню недоступно. Нажмите «Скачать фото».';}
        },'primary'),hint);
      }
      actions.append(download);
    }catch(e){if(dialog.open)content.textContent=e.message||'Не удалось открыть чек.';}
  }
  const pendingReceiptEvents=[];
  function reportReceiptEvent(event){
    api(event).catch(e=>{
      if(e.status&&e.status<500)return;
      if(pendingReceiptEvents.length>=40)pendingReceiptEvents.shift();
      pendingReceiptEvents.push(event);
    });
  }
  window.addEventListener('online',()=>pendingReceiptEvents.splice(0).forEach(reportReceiptEvent));
  function renderReceiptFeedback(row,state){
    const hint=row.querySelector('[data-receipt-feedback]');
    if(!hint)return;
    hint.textContent=state?.text||'';
    hint.hidden=!state;
    hint.toggleAttribute('data-file-too-large',!!state?.fileTooLarge);
    const actions=row.querySelector('.booking-actions');
    if(actions)actions.inert=!!state?.pending;
    const send=row.querySelector('[data-receipt-send]');
    if(send&&state?.pending)send.textContent='Отправка чека…';
    else if(send&&send.dataset.originalLabel)send.textContent=send.dataset.originalLabel;
  }
  function receiptControl(item,clubId,chatId,caption,amount,currency){
    const control=button(caption,()=>{
      const dialog=document.createElement('dialog');
      dialog.className='club-transfer-dialog';
      dialog.setAttribute('aria-label',caption);
      dialog.append(node('h3',caption),node('p','Выберите JPG, PNG или PDF до 2 МБ.'),picker,
        button('Закрыть',()=>dialog.close()),
        node('p','❗ Если чек не прикрепляется, попробуйте перезапустить приложение'));
      dialog.onclose=()=>dialog.remove();
      document.body.append(dialog);
      dialog.showModal();
    });
    control.className='booking-send';
    control.dataset.receiptSend='';
    control.dataset.originalLabel=caption;
    const picker=document.createElement('input');
    picker.type='file';
    picker.accept='image/jpeg,image/png,application/pdf';
    const update=(text,pending=false,fileTooLarge=false,sent=false)=>{
      const state={text,pending,fileTooLarge,sent};
      receiptFeedback.set(item,state);
      const row=document.querySelector('#club-requisite-list article[data-id="'+CSS.escape(item)+'"]');
      if(row)renderReceiptFeedback(row,state);
    };
    picker.setAttribute('aria-label',caption);

    picker.onchange=async()=>{
      const file=picker.files[0];
      picker.value='';
      if(!file||receiptFeedback.get(item)?.pending)return;
      picker.closest('dialog')?.close();
      const attempt=globalThis.crypto?.randomUUID?.()||Date.now()+'-'+Math.random().toString(36).slice(2);
      const log=(code,status)=>reportReceiptEvent({action:'receipt-attempt',item,clubId,attempt,code,status,when:Date.now(),bytes:file.size,amount,currency});
      if(file.size>2097152){
        log('large');
        const size=(Math.ceil(file.size*100/1048576)/100).toLocaleString('ru-RU');
        update('Чек не отправлен: файл слишком большой ('+size+' МБ). Максимум — 2 МБ. Сожмите файл или нажмите «Отправить чек» и выберите файл меньшего размера.',false,true);
        return;
      }
      if(!file.size){log('empty');update('Выбран пустой файл. Выберите другой чек.');return;}
      const mime=file.type.toLowerCase();
      const extension=file.name.split('.').pop().toLowerCase();
      const receiptType=(!mime||mime==='application/octet-stream')
        ? ({jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',pdf:'application/pdf'})[extension] : mime;
      if(!['image/jpeg','image/png','application/pdf'].includes(receiptType)){
        log('format');update('Выберите чек в формате JPG, PNG или PDF.');return;
      }
      if(busy){log('busy');update('Дождитесь завершения текущего действия и выберите чек ещё раз.');return;}
      busy=true;
      let sending=false;
      try{
        log('reading');update('Подготавливаем файл…',true);
        const receipt=await new Promise((resolve,reject)=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(reader.result);
          reader.onerror=reader.onabort=()=>reject(Error('Не удалось прочитать файл. Выберите чек ещё раз.'));
          reader.readAsDataURL(file.slice(0,file.size,receiptType));
        });
        sending=true;log('sending');update('Загружаем чек…',true);
        const controller=new AbortController();
        const timeout=setTimeout(()=>controller.abort(),45000);
        try{await api({action:'paid',item,clubId,chatId,receipt,attempt},controller.signal);}
        finally{clearTimeout(timeout);}
        update('Чек отправлен. Ждём подтверждения от получателя.',false,false,true);
      }catch(e){
        log(!sending?'readError':e.status?'http':e.message?.startsWith('Время ожидания')?'timeout':e.message==='Нет связи с кабинетом.'?'network':'invalidResponse',e.status);
        update(e.message||'Не удалось подтвердить отправку. Обновите карточку.');
      }finally{
        busy=false;
        await refreshVisibleList?.(true);
      }
    };
    return control;
  }
  let checkedWriteAccessOnEntry=false;
  async function inviteNotificationAccess(app){
    if(app?.initDataUnsafe?.user?.allows_write_to_pm)return true;
    if(!app?.requestWriteAccess||!app.isVersionAtLeast?.('6.9'))return false;
    try{return await new Promise(resolve=>app.requestWriteAccess(resolve));}
    catch{return false;}
  }
  async function work(body,originalOffer,bookingFeedback,claimButton){
    if(busy)return;
    let bookingSaved=false;
    const claimLabel=claimButton?.textContent;
    const claimWasDisabled=claimButton?.disabled;
    if(body.action==='take'){
      if(claimButton){
        claimButton.disabled=true;
        claimButton.textContent='Бронируем…';
        claimButton.setAttribute('aria-busy','true');
      }
      if(bookingFeedback){
        bookingFeedback.hidden=false;
        bookingFeedback.textContent='Бронируем…';
      }
    }
    const registryAction=['resume','split','take','remove','cancel','paid','remind','recheck','reject','confirm','report-paid'].includes(body.action);
    busy=true;if(!registryAction)box.inert=true;
    box.querySelector('[data-status-retry]')?.remove();
    const inviteError=body.action==='activate'?box.querySelector('[data-invite-error]'):null;
    if(inviteError)inviteError.hidden=true;
    status.textContent=body.action==='status'?'Загружаем кабинет…':'Выполняем…';
    const issuing=['owner','staff','revoke','create-club','rename-club'].includes(body.action);
    if(issuing){issuerBody.inert=true;issuerStatus.textContent='Выполняем…';}
    try{
      const creatingInvite=body.action==='staff'||body.action==='owner';
      let result;
      if(creatingInvite){
        const requestId=crypto.randomUUID();
        try{result=await api({...body,requestId});}
        catch(error){
          if(error.status>=400&&error.status<500)throw error;
          result=await api({action:'issued-key-result',requestId}).catch(()=>null);
          if(!result?.key)throw Error('Не удалось подтвердить создание ключа. Проверьте приглашения в списке клубов.');
        }
      }else result=body.action==='status'&&!window.Telegram?.WebApp?.initData?{memberships:[]}:await api(body);
      if(body.action==='activate')checkedWriteAccessOnEntry=true;
      const writeAccess=body.action==='activate'?await inviteNotificationAccess(window.Telegram?.WebApp):null;
      if(registryAction){
        if(body.action==='take'){
          bookingSaved=true;
          bookedCardToShow={id:result.bookingId||body.item,clubId:body.clubId,chatId:body.chatId};
          if(claimButton){
            claimButton.textContent='Забронировано';
            claimButton.removeAttribute('aria-busy');
          }
          if(bookingFeedback)bookingFeedback.textContent='Бронь сохранена. Обновляем список…';
        }
        const latest=await refreshVisibleList?.(true,body.action==='confirm');
        if(bookingFeedback)bookingFeedback.textContent=latest?.items.some(x=>x.id===(result.bookingId||body.item)&&x.taker)
          ?'Реквизиты забронированы.':'Бронь сохранена. Реквизиты появятся в «Моих бронях» после обновления списка.';
        showNotice(body.action==='confirm'?'Сделка проведена':body.action==='recheck'?'Запрошена повторная проверка с прежним чеком.':body.action==='remind'?'Напоминание отправлено клубу.':'Готово.');
        return;
      }
      if(result.memberships)data=result;
      else if(!creatingInvite)data=await api({action:'status'});
      else {
        const club=data.directory.find(c=>c.clubId===body.clubId);
        if(club)Object.assign(club,{creditCents:result.creditCents,takingFeeBps:result.takingFeeBps});
      }
      await render(result.key,result.selectedClubId?{...body,clubId:result.selectedClubId}:body);
      if(issuing&&clubList.open)await clubList.ontoggle();
      if(body.action==='status'||result.key)status.textContent='';else showNotice(body.action==='remind'?'Напоминание отправлено клубу.':'Готово.');
      if(body.action==='status'&&data.memberships?.length&&!checkedWriteAccessOnEntry){
        checkedWriteAccessOnEntry=true;
        void inviteNotificationAccess(window.Telegram?.WebApp).then(granted=>{
          if(!granted)showNotice('Чтобы получать оповещения, откройте Poker21 Assist и нажмите «Старт».');
        });
      }
      if(body.action==='activate')showNotice(writeAccess?'Ключ активирован. Бот может писать вам в личку.':'Ключ активирован. Чтобы получать оповещения, откройте Poker21 Assist и нажмите «Старт».');
      if(issuing)issuerStatus.textContent=body.action==='rename-club'?'Название клуба сохранено.':result.selectedClubId?(result.existing?'Клуб уже есть в списке и выбран.':'Клуб создан и выбран.') :body.action==='revoke'?'Доступ отозван.':'';
    }catch(e){if(issuing)issuerStatus.textContent=e.message;status.textContent=e.message;if(registryAction){
      if(bookingFeedback)bookingFeedback.textContent=e.message;
      const latest=await refreshVisibleList?.(true);
      if(originalOffer&&e.status===409&&latest&&active===body.clubId){
        const group=originalOffer.offerGroup||originalOffer.id;
        const matches=latest.items.filter(x=>!x.mine&&!x.taker&&!x.bookingPaused&&(x.offerGroup||x.id)===group);
        if(matches.length===1&&matches[0].amount!==originalOffer.amount){
          const current=matches[0],total=Math.round(current.amount*100);
          const dialog=node('dialog','');dialog.className='placement-editor';
          dialog.setAttribute('aria-label','Сумма заявки изменилась');
          const take=cents=>work({...body,item:current.id,takeCents:cents},current,bookingFeedback);
          const all=button('Взять '+(current.amount<originalOffer.amount?'оставшиеся ':'')+rubles(total),()=>{dialog.close();take(total);},'primary');
          dialog.append(node('h3','Сумма заявки изменилась'),node('p','Сейчас доступно '+rubles(total)+'.'),all);
          if(current.minimumCents&&current.minimumCents<total)dialog.append(button('Выбрать сумму',()=>{dialog.close();chooseBookingAmount(current,false,take);},'secondary'));
          dialog.append(button('Закрыть',()=>dialog.close()));document.body.append(dialog);
          dialog.onclose=()=>dialog.remove();dialog.showModal();
        }else if(!matches.length&&!latest.withdrawalError)showNotice('Свободного остатка по этой заявке сейчас нет.');
      }
      return;
    }
      if(inviteError){
        inviteError.textContent=e.message;
        inviteError.hidden=false;
        status.textContent='';
      }else{
        const retry=button('Обновить',()=>work({action:'status'}));
        retry.dataset.statusRetry='';
        box.append(retry);
      }
    }
    finally{
      if(claimButton&&!bookingSaved){
        claimButton.textContent=claimLabel;
        claimButton.disabled=claimWasDisabled;
        claimButton.removeAttribute('aria-busy');
      }
      busy=false;box.inert=false;issuerBody.inert=false;
    }
  }
  function openPanel(){if(panel.open && !data)work({action:'status'});}
  const refreshList=()=>{
    if(document.hidden)return;
    if(!finance.hidden)refreshBalances?.();
    if(!broadcastButton.disabled)void loadBroadcastStatus();
    refreshVisibleList?.();
  };
  window.setInterval(()=>tickVisibleBookings?.(),1000);
  window.setInterval(refreshList,15000);
  window.addEventListener('focus',refreshList);
  document.addEventListener('visibilitychange',refreshList);
  document.getElementById('app').addEventListener('cabinet-view',()=>requestAnimationFrame(refreshList));
  panel.addEventListener('toggle',()=>{openPanel();refreshList();});
  if(window.Telegram?.WebApp?.initData || panel.open)work({action:'status'});
})();
