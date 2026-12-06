const {timingSafeEqual,createHash}=require('node:crypto');
module.exports=async(req,res)=>{
  const hash=createHash('sha256').update(String(req.headers.authorization||'')).digest('hex');
  if(req.method!=='POST'||hash!=='bcead09bc45a207a7f91efc8fc0e47e68d6bb2f5c9c409b7f622aed2c6908711')return res.status(404).end();
  const {chat_id,message_id,text}=req.body||{};
  if(!/^-[1-9]\d*$/.test(chat_id)||!Number.isSafeInteger(message_id)||message_id<1||!/^([🟢🔴↔]️?)/u.test(text)||!text.includes('было ')||!text.includes('стало '))return res.status(400).end();
  const token=process.env.telegram_bot_token||process.env.TELEGRAM_BOT_TOKEN;
  if(!token)return res.status(503).json({error:'bot unavailable'});
  const r=await fetch('https://api.telegram.org/bot'+token+'/editMessageText',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id,message_id,text})});
  const j=await r.json();res.json({ok:j.ok,description:j.description,date:j.result?.date,id:j.result?.message_id,retry:j.parameters?.retry_after});
};
