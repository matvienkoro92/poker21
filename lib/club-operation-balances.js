'use strict';

async function fillDealBalances(rows,read){
  const pending=rows.filter(row=>row.balanceDealId&&!Number.isSafeInteger(row.after));
  const ids=[...new Set(pending.map(row=>row.balanceDealId))],events=new Map();
  for(let i=0;i<ids.length;i+=100){
    const batch=ids.slice(i,i+100);
    const [values]=await read([['MGET',...batch.map(id=>'poker21:financial-outbox:deal:'+id)]]);
    values.forEach((value,index)=>{if(value)events.set(batch[index],JSON.parse(value));});
  }
  for(const row of pending){
    const event=events.get(row.balanceDealId);
    row.after=event?.[row.side+'After'];
  }
  for(const row of rows){
    if(Number.isSafeInteger(row.after)&&Number.isSafeInteger(row.balanceDelta))row.before=row.after-row.balanceDelta;
    delete row.balanceDealId;
    delete row.side;
    delete row.balanceDelta;
  }
}
module.exports={fillDealBalances};
