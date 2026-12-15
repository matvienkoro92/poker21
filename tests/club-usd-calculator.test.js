const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateUsd, example } = require("../lib/club-usd-calculator");
test("club dollar quotes use the supplied rate and round to cents", () => {
  assert.equal(calculateUsd(example).replace(/\u00a0/g, " "), "40 000 ₽ ÷ 87,5 = 457,14 $");
  assert.equal(calculateUsd("/посчитать@poker21app_bot 40 000 ₽ курс 87.5"), calculateUsd(example));
  assert.match(calculateUsd("/посчитать 1,01 курс 2"), /0,51 \$/);
});
test("invalid quotes get help without consuming bare report commands", () => {
  for (const args of ["40000 курс 0", "-1 курс 87", "40000", "40000 курс 1,2,3"]) {
    assert.ok(calculateUsd("/посчитать " + args).includes(example));
  }
  for (const text of ["/посчитать", "/посчитать@poker21app_bot", "/баланс", "/посчитать@another_bot 100 курс 80"]) {
    assert.equal(calculateUsd(text), null);
  }
});

test("bound club receives one calculator reply without a balance or report action", async t => {
  const https = require("node:https");
  const { EventEmitter } = require("node:events");
  const calls = [];
  process.env.TELEGRAM_BOT_TOKEN = "test-token";
  process.env.TELEGRAM_REPORT_WEBHOOK_SECRET = "test-secret";
  const handler = require("../lib/api-handlers/telegram-report-webhook");
  t.mock.method(https, "request", (options, callback) => {
    const req = new EventEmitter();
    req.end = payload => {
      const method = options.path.split("/").at(-1);
      calls.push({method, ...JSON.parse(payload)});
      const response = new EventEmitter();
      response.statusCode = 200;
      response.setEncoding = () => {};
      callback(response);
      response.emit("data", JSON.stringify({ok:true,result:{status:"administrator"}}));
      response.emit("end");
    };
    return req;
  });
  async function send(text, message_id) {
    const message = {message_id,text,chat:{id:-100999000111,type:"supergroup"},from:{id:42}};
    let result;
    await handler({method:"POST",headers:{"x-telegram-bot-api-secret-token":"test-secret"},body:{message}},
      {status(){return this;},json(data){result=data;}});
    return result;
  }
  assert.equal((await send("/привязать Два Туза",1)).binding,true);
  calls.length=0;
  assert.equal((await send(example,2)).usdCalculator,true);
  assert.equal(calls.length,1);
  assert.equal(calls[0].method,"sendMessage");
  assert.equal(calls[0].reply_to_message_id,2);
  assert.equal(calls[0].text,calculateUsd(example));
});
