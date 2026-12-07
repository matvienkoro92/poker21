/**
 * Единая точка входа для всех API (лимит Vercel Hobby: 12 функций).
 * Маршруты: /api/chat, /api/users, /api/raffles и т.д. → handlers/chat.js, handlers/users.js, ...
 */
const pathSegment = (req) => {
  const pathname = (req.url || "").split("?")[0];
  const segment = pathname.replace(/^\/api\/?/, "").split("/")[0];
  return segment || null;
};

const path = require("path");
const handlersDir = path.join(__dirname, "..", "lib", "api-handlers");
const handlers = {
  "club-team": () => require("../lib/club-team").handler,
  "club-cabinet": () => require(path.join(handlersDir, "telegram-report-webhook.js")).clubCabinet,
  "booking-deadlines": () => require(path.join(handlersDir, "booking-deadlines.js")),
  "financial-notifications": () => require(path.join(handlersDir, "financial-notifications.js")),
  "auth-telegram": () => require(path.join(handlersDir, "auth-telegram.js")),
  avatar: () => require(path.join(handlersDir, "avatar.js")),
  chat: () => require(path.join(handlersDir, "chat.js")),
  visit: () => require(path.join(handlersDir, "visit.js")),
  users: () => require(path.join(handlersDir, "users.js")),
  pikhanina: () => require(path.join(handlersDir, "pikhanina.js")),
  "visitors-list": () => require(path.join(handlersDir, "visitors-list.js")),
  "visitor-telegram-status": () => require(path.join(handlersDir, "visitor-telegram-status.js")),
  "setup-qstash-reminder": () => require(path.join(handlersDir, "setup-qstash-reminder.js")),
  "freeroll-reminder-send": () => require(path.join(handlersDir, "freeroll-reminder-send.js")),
  "send-to-user": () => require(path.join(handlersDir, "send-to-user.js")),
  "telegram-report-webhook": () => require(path.join(handlersDir, "telegram-report-webhook.js")),
  "telegram-report-dispatch": () => require(path.join(handlersDir, "telegram-report-dispatch.js")),
  "telegram-bound-auto-report": () => require(path.join(handlersDir, "telegram-bound-auto-report.js")),
  "send-bulk": () => require(path.join(handlersDir, "send-bulk.js")),
  "cron-reminder-10min": () => require(path.join(handlersDir, "cron-reminder-10min.js")),
  "freeroll-reminder-subscribe": () => require(path.join(handlersDir, "freeroll-reminder-subscribe.js")),
  "gazette-subscribe": () => require(path.join(handlersDir, "gazette-subscribe.js")),
  "rating-subscribe": () => require(path.join(handlersDir, "rating-subscribe.js")),
  "raffle-subscribe": () => require(path.join(handlersDir, "raffle-subscribe.js")),
  "gazette-notify": () => require(path.join(handlersDir, "gazette-notify.js")),
  "gazette-notify-test": () => require(path.join(handlersDir, "gazette-notify-test.js")),
  "gazette-manual-subscribers": () => require(path.join(handlersDir, "gazette-manual-subscribers.js")),
  "rating-notify": () => require(path.join(handlersDir, "rating-notify.js")),
  "deploy-hook": () => require(path.join(handlersDir, "deploy-hook.js")),
  "rating-manual": () => require(path.join(handlersDir, "rating-manual.js")),
  "rating-manual-subscribers": () => require(path.join(handlersDir, "rating-manual-subscribers.js")),
  "raffle-manual-subscribers": () => require(path.join(handlersDir, "raffle-manual-subscribers.js")),
  raffles: () => require(path.join(handlersDir, "raffles.js")),
  "twitch-viewers": () => require(path.join(handlersDir, "twitch-viewers.js")),
  respect: () => require(path.join(handlersDir, "respect.js")),
  friends: () => require(path.join(handlersDir, "friends.js")),
  "share-button-stats": () => require(path.join(handlersDir, "share-button-stats.js")),
  "admin-report-shifts": () => require(path.join(handlersDir, "admin-report-shifts.js")),
  transfers: () => require(path.join(handlersDir, "transfers.js")),
  "yandex-disk-play": () => require(path.join(handlersDir, "yandex-disk-play.js")),
};

const cabinetLedgerRoutes=new Set(['club-team','club-cabinet','booking-deadlines','financial-notifications','telegram-report-webhook']);

module.exports = async function handler(req, res) {
  const segment = pathSegment(req);
  if (!segment || !handlers[segment]) {
    res.status(404).json({ ok: false, error: "Not found" });
    return;
  }
  try {
    const fn = handlers[segment]();
    const handlerFn = typeof fn === "function" ? fn : fn.default || fn;
    if(cabinetLedgerRoutes.has(segment)){
      const {pipeline,isConfigured}=require('../lib/redis');
      if(isConfigured())return await require('../lib/club-ledger-account').withCabinetLinks(pipeline,()=>handlerFn(req,res));
    }
    await handlerFn(req, res);
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: "Server error" });
  }
};
