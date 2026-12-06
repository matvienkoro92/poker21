const {createHash}=require('node:crypto');
module.exports=async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if(Date.now()>Date.parse('2026-12-07T21:00:00Z'))return res.status(410).end();
  if(req.method==='GET')return res.setHeader('Content-Type','text/html; charset=utf-8').end(`<!doctype html><meta charset=utf-8><title>Исправление сообщений Poker21</title><textarea id="plan" aria-label="Проверенные сообщения" autocomplete="off"></textarea><button id="go">Обновить сообщения</button><pre id="status"></pre><script>
  go.onclick=async()=>{
    go.disabled=true;
    try{
      const data=JSON.parse(plan.value); plan.value='';
      for(const row of data.rows){
        let result;
        for(let attempt=0;attempt<4;attempt++){
          const response=await fetch(location.pathname,{method:'POST',headers:{Authorization:data.key,'Content-Type':'application/json'},body:JSON.stringify(row)});
          result=await response.json();
          if(!result.retry)break;
          await new Promise(resolve=>setTimeout(resolve,(1+result.retry)*1000));
        }
        statusBox.textContent+=JSON.stringify({chat:row.chat_id,message:row.message_id,ok:result.ok,unchanged:/message is not modified/i.test(result.description||''),date:result.date,error:result.description})+'\\n';
      }
    }catch(e){statusBox.textContent+='Ошибка '+e.message}
    go.disabled=false;
  }; const statusBox=document.querySelector('#status');
  </script>`);
  const hash=createHash('sha256').update(String(req.headers.authorization||'')).digest('hex');
  if(req.method!=='POST'||hash!=='bcead09bc45a207a7f91efc8fc0e47e68d6bb2f5c9c409b7f622aed2c6908711')return res.status(404).end();
  const {chat_id,message_id,text}=req.body||{};
  if(!/^-[1-9]\d*$/.test(chat_id)||!Number.isSafeInteger(message_id)||message_id<1||!/^([🟢🔴↔]️?)/u.test(text)||!text.includes('было ')||!text.includes('стало '))return res.status(400).end();
  const token=process.env.telegram_bot_token||process.env.TELEGRAM_BOT_TOKEN;
  if(!token)return res.status(503).json({error:'bot unavailable'});
  const r=await fetch('https://api.telegram.org/bot'+token+'/editMessageText',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id,message_id,text})});
  const j=await r.json();res.json({ok:j.ok,description:j.description,date:j.result?.date,id:j.result?.message_id,retry:j.parameters?.retry_after});
};
