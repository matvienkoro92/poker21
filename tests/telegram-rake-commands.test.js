"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

process.env.TELEGRAM_BOT_TOKEN = "test-token";
process.env.TELEGRAM_REPORT_WEBHOOK_SECRET = "test-secret";
process.env.REPORT_NOW_ISO = "2026-08-03T00:00:00.000Z";

const handler = require("../lib/api-handlers/telegram-report-webhook");

function responseRecorder() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function update(text, messageId) {
  return {
    method: "POST",
    headers: { "x-telegram-bot-api-secret-token": "test-secret" },
    body: { message: { message_id: messageId, text, chat: { id: -1004391487736 }, from: { id: 42 } } },
  };
}

function groupUpdate(text, messageId, chatId = -100999000111) {
  return {
    method: "POST",
    headers: { "x-telegram-bot-api-secret-token": "test-secret" },
    body: { message: { message_id: messageId, text, chat: { id: chatId, type: "supergroup" }, from: { id: 42 } } },
  };
}

function callbackUpdate(data, messageId, chatId = -100999000111) {
  return {
    method: "POST",
    headers: { "x-telegram-bot-api-secret-token": "test-secret" },
    body: { callback_query: { id: `callback-${messageId}`, data, from: { id: 42 }, message: { message_id: messageId, chat: { id: chatId, type: "supergroup" } } } },
  };
}


test("Антирег: команды рейка открывают отчёт, недели и страницы обновляют его", async t => {
  const calls = [];
  const {EventEmitter}=require("node:events");
  t.mock.method(global,"fetch",async()=>{throw Error("unexpected fetch")});
  t.mock.method(require("node:https"),"request",(options,callback)=>{
    const req=new EventEmitter();
    req.end=payload=>{
      calls.push({method:options.path.split("/").at(-1),body:JSON.parse(payload)});
      const response=new EventEmitter();
      response.statusCode=200;
      response.setEncoding=()=>{};
      callback(response);
      response.emit("data",JSON.stringify({ok:true,result:{message_id:910}}));
      response.emit("end");
    };
    return req;
  });
  for (const [text, kind, title, prefix] of [
    ["/рейк клубов", "clubs", /Топ клубов по рейку/, "pulse:unionclubs:toggle:1:rake:1"],
    ["/рейк союзов", "unions", /Рейк по союзам/, "pulse:unionrake:toggle:1:1"]
  ]) {
    const res=responseRecorder();
    await handler(update(text,909),res);
    assert.equal(res.body.rake,kind);
    const sent=calls.at(-1);
    assert.equal(sent.method,"sendMessage");
    assert.equal(sent.body.reply_to_message_id,909);
    assert.match(sent.body.text,title);
    assert.ok(sent.body.reply_markup.inline_keyboard.flat().some(b=>b.callback_data===prefix));
    const edit=async data=>{
      await handler(callbackUpdate(data,910,-1004391487736),responseRecorder());
      return calls.filter(c=>c.method==="editMessageText").at(-1).body;
    };
    if(kind==="clubs"){
      assert.match(sent.body.text,/Итого рейк/);
      const next=sent.body.reply_markup.inline_keyboard.flat().find(b=>b.text==="Далее →");
      if(next) assert.match((await edit(next.callback_data)).text,/11\. <b>/);
    }
    assert.match((await edit(prefix)).text,/Выбрано недель: 2/);
  }
});
