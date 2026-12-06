const {createHash}=require('node:crypto');
const allowed={"efd26d52d13e8549b6cc5956c396e8f543d6afdbcb40e35bba3c696888a7ad02": "delete", "f908626409552d4b3722ad1d7e2819cdb365a892a54a9f373b0a5661e973adb9": "delete", "5f8c53f76d4f59e123223f1e5fc3dea10c61485d00bb87575bbddef1b5087cb7": "edit", "9d4c3b08d417109abd21c3660c9b640e5f8c5e57e6eff9758f5af8d47ac59b76": "edit", "a039f6988c497f18aeec2c6eb1c85fccc50afe182174f3312bff43b6daeee776": "delete", "5f8e840fec6b317b3f842161a6a3e5c53b3660e54e97037fbe6623c01eddad9f": "delete", "8a31899161f6267e46380770868fbc543a522d3abe2bea83845a636552d01d38": "delete", "d3b70f9ec5bcf11c9215e4ece63eb197d1ae106bf78907567856a12a0557cc2e": "delete", "cb4fddd975079ad96ff37a5a0653a3b1b998ece8f986fccae9969b4d429f1e7f": "delete", "4022f8ff16f0bfec6cb766e363affeef6e7115a7fa7a474fa211be7539fec53c": "delete", "d021d37113cd8ee12e4281754b042f5e237688ca7e9c516dd40127729a80ca47": "delete", "9d0a249d19d8293fcd8f154582a9ff8aed610072f931672382ac5bf588badc93": "delete", "84d8f4369e81ebd50f104b48f67138b6d6c66f908c5ea669a1b2483793323e08": "delete", "16b2f781d0569ce1c075e481e16aadd5290f682f830bb6ec57dd69ea8fd04aeb": "delete", "3f22acc23e04b1a60c74b11df7886da1c5299c755f969cc7abc5944a7261b670": "edit", "bd45aebde7553f9a06103905a3838f10c1b5dc253cd7e359fe827ce6913f780d": "edit"};
module.exports=async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if(Date.now()>Date.parse('2026-12-07T21:00:00Z'))return res.status(410).end();
  if(req.method==='GET')return res.setHeader('Content-Type','text/html; charset=utf-8').end(`<!doctype html><meta charset=utf-8><title>Исправление сообщений Poker21</title><textarea id="plan" aria-label="Проверенные сообщения" autocomplete="off"></textarea><button id="go">Переоформить 4 сообщения</button><button id="remove">Удалить 12 старых сообщений</button><pre id="status"></pre><script>
  let packet; async function run(action){
    go.disabled=true;
    try{
      if(plan.value){packet=JSON.parse(plan.value);plan.value=''} const data=packet;
      for(const row of data.rows){
        let result;
        for(let attempt=0;attempt<4;attempt++){
          const response=await fetch(location.pathname,{method:'POST',headers:{Authorization:data.key,'Content-Type':'application/json'},body:JSON.stringify({...row,action})});
          result=await response.json();
          if(!result.retry)break;
          await new Promise(resolve=>setTimeout(resolve,(1+result.retry)*1000));
        }
        if(result.skip)continue; statusBox.textContent+=JSON.stringify({chat:row.chat_id,message:row.message_id,ok:result.ok,unchanged:/message is not modified/i.test(result.description||''),date:result.date,error:result.description})+'\\n';
      }
    }catch(e){statusBox.textContent+='Ошибка '+e.message}
    go.disabled=false;
  };go.onclick=()=>run('edit');remove.onclick=()=>run('delete'); const statusBox=document.querySelector('#status');
  </script>`);
  const hash=createHash('sha256').update(String(req.headers.authorization||'')).digest('hex');
  if(req.method!=='POST'||hash!=='bcead09bc45a207a7f91efc8fc0e47e68d6bb2f5c9c409b7f622aed2c6908711')return res.status(404).end();
  const {chat_id,message_id,text}=req.body||{};
  if(!/^-[1-9]\d*$/.test(chat_id)||!Number.isSafeInteger(message_id)||message_id<1||!/^([🟢🔴↔]️?)/u.test(text)||!text.includes('было ')||!text.includes('стало '))return res.status(400).end();
  const action=req.body.action;
  if(!['edit','delete'].includes(action))return res.status(400).end();
  if(allowed[createHash('sha256').update(chat_id+'/'+message_id).digest('hex')]!==action)return res.json({skip:true});
  const escape=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const parts=text.match(/^(🟢 Входящий|🔴 Исходящий) перевод подтверждён · ([^\n]+)\n([^\n]+)\nБаланс реквизитов: было (.+) → стало (.+)$/u);
  if(action==='edit'&&!parts)return res.status(400).json({description:'Unexpected source format'});
  const body=action==='delete'?{chat_id,message_id}:{chat_id,message_id,parse_mode:'HTML',
    text:parts[1]+' перевод подтверждён\n💸 <b>'+escape(parts[2])+'</b>\n🏷️ '+escape(parts[3])+'\n\n⚖️ было <b>'+escape(parts[4])+'</b> → стало <b>'+escape(parts[5])+'</b>'};
  const token=process.env.telegram_bot_token||process.env.TELEGRAM_BOT_TOKEN;
  if(!token)return res.status(503).json({error:'bot unavailable'});
  const r=await fetch('https://api.telegram.org/bot'+token+'/'+(action==='edit'?'editMessageText':'deleteMessage'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const j=await r.json();res.json({ok:j.ok,description:j.description,date:j.result?.date,id:j.result?.message_id,retry:j.parameters?.retry_after});
};
