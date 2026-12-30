const usdCalculator = require("../club-usd-calculator");
const sharp = require("sharp");
const { reportRebateLines } = require("../report-rebate");
const interaction = require("../bot-interaction");
const { createClassifier } = require("../live-table-classification");
const { tournamentDetails } = require("../live-tournament-details");
const { compareTournamentStarts, groupTournamentTables, reportStart } = require("../live-tournament-order");
const liveTableReportTypes = require("../../data/live-table-report-types.json");
const clubCredit=require("../club-credit");
const requisiteOverview = require("../requisite-overview");
const { fingerprint: reconciliationFingerprint } = require("../reconciliation-review");
const { drain: drainFinancialOutbox } = require("../financial-outbox");
const { balanceButtonText, requisiteButtonText, trackMenu, refreshMenu, markRequisitesChanged, withRequisiteUpdates } = require("../pulse-balance-menu");
const opentype = require("opentype.js");
const fs = require("fs");
const https = require("https");
const { isConfigured: isRedisConfigured, pipeline: rawRedisPipeline } = require("../redis");
const { countBroPokerReports, flushBroPokerBatch, imageFileId, isBroPokerSource, listBroPokerClubs, photoFromReply, routeBroPokerImage } = require("../bro-poker-image-router");
async function redisPipeline(commands, options) {
  const rows = await rawRedisPipeline(commands, options);
  if (isRedisConfigured() && (!Array.isArray(rows) || rows.some(row => row?.error))) {
    throw new Error(`Storage unavailable: ${options?.context || "request"}`);
  }
  return rows;
}
const reportIndex = require("../../data/prepared-reports.json");
const unionMemberRakeSummary = require("../../data/union-member-rake-summary.json");
const unionOverlaySummary = require("../../data/union-overlay-summary.json");
const unionGameRakeSummary = require("../../data/union-game-rake-summary.json");
const unionJackpotSummary = require("../../data/union-jackpot-summary.json");
const unionPlayerTops = require("../../data/union-player-tops.json");
const unionLeaguePlayerTops = require("../../data/union-league-player-tops.json");
const unionDirectory = require("../../data/union-directory.json");
const unionActivitySummary = require("../../data/union-activity-summary.json");
const unionLeaderboardRewards = require("../../data/union-leaderboard-rewards.json");
// Интерактивные команды показывают последний подготовленный период. Файлы
// автоотчётов переключаются отдельно, чтобы деплой статистики не дублировал
// уже выполненную рассылку и изменение балансов.
const unionLeagueReports = require("../../data/prepared-union-reports.json");
const unionClubReports = require("../../data/prepared-union-club-reports.json");
const unionPeriods = require("../../data/union-periods.json");

const latestUnionData = {
  directory: unionDirectory,
  memberRake: unionMemberRakeSummary,
  games: unionGameRakeSummary,
  overlays: unionOverlaySummary,
  jackpot: unionJackpotSummary,
  playerTops: unionPlayerTops,
  leaguePlayerTops: unionLeaguePlayerTops,
  activity: unionActivitySummary,
  leaderboardRewards: unionLeaderboardRewards,
  leagueReports: unionLeagueReports,
  clubReports: unionClubReports,
};

const BOT_TOKEN =
  process.env.TELEGRAM_BOT_TOKEN ||
  process.env.telegram_bot_token ||
  process.env.TELEGRAM_TOKEN ||
  process.env.BOT_TOKEN ||
  "";
const WEBHOOK_SECRET = process.env.TELEGRAM_REPORT_WEBHOOK_SECRET || "";
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || "";
const APP_ORIGIN = "https://poker21-app.vercel.app";
const POKER21_TABLES_ENDPOINT = "https://poker-app-ebon.vercel.app/api/pokerplus-tables";
const CLUB_ANALYSIS_START_DATE = "2026-08-01";
const REPORT_FILES_ORIGIN = "https://raw.githubusercontent.com/matvienkoro92/poker21/main";
const SCHEDULE_POSTER_VERSION = "2026-09-13-poster";
// Меняется вручную в коде и применяется ко всем отчётам.
const DEFAULT_SERVICE_PERCENT = 8;
const MAIN_REPORT_CHAT_IDS = new Set(["-1004391487736", "-1004472155269"]);
const excludedCreditChats=JSON.stringify(Object.fromEntries([...MAIN_REPORT_CHAT_IDS].map(id=>[id,true])));
const ANTIREG_REPORT_CHAT_ID = "-1004391487736";
const PUBLIC_SCHEDULE_CHAT_TITLE = "poker21plus общий чат";
const processedClubBroadcasts = new Map();
const clubChatBindings = new Map();
const chatBalances = new Map();
const chatStopGenerations = new Map();
const activeChatCommands = new Set();
const PLAYING_TABLES_CACHE_MS = 15 * 1000;
let playingTablesCache = { expiresAt: 0, tables: null };

function allowEphemeralClubBindings() {
  return !process.env.VERCEL && process.env.NODE_ENV !== "production";
}

function isMainReportChat(chatId) {
  return MAIN_REPORT_CHAT_IDS.has(String(chatId));
}

function canViewRequisiteBalances(chatId) {
  return isMainReportChat(chatId) || String(chatId) === "-4271456764"; // «цифры», Два Туза
}

function isAntiregReportChat(chatId) {
  return String(chatId) === ANTIREG_REPORT_CHAT_ID;
}

function isPublicScheduleChat(chat) {
  return String(chat?.title || "").trim().toLocaleLowerCase("ru-RU") === PUBLIC_SCHEDULE_CHAT_TITLE;
}

function isBannerChat(chat) {
  return chat?.type === "group" || chat?.type === "supergroup" || isPublicScheduleChat(chat);
}

function clubBindingKey(chatId) {
  return `poker21:telegram-report:club-chat:${chatId}`;
}

const { cabinetAccount,ledgerAccount,mainLedgerAccount,ledgerPeer,mergeSharedLedger}=require('../club-ledger-account');

function paymentMergeHistoryKey(chatId) {
  return `poker21:telegram-report:payment-merge-history:${ledgerAccount(chatId)}`;
}

function chatBalanceKey(chatId) {
  return `poker21:telegram-report:chat-balance:${mainLedgerAccount(chatId)}`;
}

function chatBalanceUsdKey(chatId) {
  return `poker21:telegram-report:chat-balance-usd:${mainLedgerAccount(chatId)}`;
}

function chatBalanceHistoryKey(chatId) {
  return `poker21:telegram-report:chat-balance-history:${mainLedgerAccount(chatId)}`;
}

function paymentBalanceKey(chatId) {
  return `poker21:telegram-report:payment-balance:${ledgerAccount(chatId)}`;
}

function paymentBalanceUsdKey(chatId) {
  return `poker21:telegram-report:payment-balance-usd:${ledgerAccount(chatId)}`;
}

function chatStopKey(chatId) {
  return `poker21:telegram-report:stop-generation:${chatId}`;
}

function chatActiveCommandKey(chatId) {
  return `poker21:telegram-report:active-command:${chatId}`;
}

function unionClubSearchKey(chatId, userId) {
  return `poker21:telegram-report:union-club-search:${chatId}:${userId}`;
}

const PAYMENT_DETAILS_INDEX_KEY = "poker21:telegram-report:payment-details:index";
const UNRECORDED_BALANCE_OPERATIONS_KEY = "poker21:telegram-report:balance-operations:unrecorded";
const PAYMENT_CLAIM_TTL_SECONDS = 15 * 60;
const PAYMENT_CLAIM_TTL_MS = PAYMENT_CLAIM_TTL_SECONDS * 1000;

function paymentDetailsKey(id) {
  return `poker21:telegram-report:payment-details:${id}`;
}

function paymentDetailsClaimKey(id) {
  return `poker21:telegram-report:payment-details-claim:${id}`;
}

function paymentDetailsConfirmedKey(id) {
  return `poker21:telegram-report:payment-details-confirmed:${id}`;
}

function paymentPlacementMessageKey(chatId, userId) {
  return `poker21:telegram-report:payment-placement-message:${chatId}:${userId}`;
}

function playerSearchPendingKey(chatId, userId) {
  return `poker21:telegram-report:player-search:pending:${chatId}:${userId}`;
}

async function acceptsPlayerSearchMessage(message) {
  const text = String(message.text || "").trim();
  const explicitReply = /^🔎\s*Поиск игрока/iu.test(String(message.reply_to_message?.text || ""));
  if (text.startsWith("/")) {
    if (isRedisConfigured() && message.from?.id) {
      await redisPipeline([["DEL", playerSearchPendingKey(message.chat.id, message.from.id)]], {
        context: "telegram-report.player-search.exit", timeoutMs: 2000,
      });
    }
    return false;
  }
  if (!text || (!explicitReply && message.reply_to_message)) return false;
  if (!isRedisConfigured() || !message.from?.id) return explicitReply;
  const rows = await redisPipeline([["GET", playerSearchPendingKey(message.chat.id, message.from.id)]], {
    context: "telegram-report.player-search.get", timeoutMs: 2000,
  });
  const state = rows?.[0]?.result;
  message.playerSearchMessageId = Number(state) > 1 ? Number(state) : Number(message.reply_to_message?.message_id || 0);
  return explicitReply || Boolean(state);
}

function playerSearchSender(message) {
  return async (method, body) => {
    const sent = await telegram(method, {
      ...body,
      reply_markup: { inline_keyboard: [
        ...(body.reply_markup?.inline_keyboard || []),
        [{ text: "✅ Завершить", callback_data: `pulse:search:finish:${message.from.id}` }],
        [{ text: "⬅️ Назад", callback_data: "pulse:players" }],
        [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
      ] },
    });
    // Upgrade sessions opened before message IDs were stored, without extending their TTL.
    if (sent.ok && sent.result?.message_id && isRedisConfigured() && message.from?.id) {
      await redisPipeline([["SET", playerSearchPendingKey(message.chat.id, message.from.id), String(sent.result.message_id), "XX", "KEEPTTL"]], {
        context: "telegram-report.player-search.message", timeoutMs: 2000,
      });
    }
    return sent;
  };
}

function paymentDetailsPlacementKey(chatId) {
  return `poker21:telegram-report:payment-details-placement:${chatId}`;
}

function paymentDetailsNotificationsKey(chatId) {
  return `poker21:telegram-report:payment-details-notifications:${chatId}`;
}

function romanTotalPendingKey(chatId, userId) {
  return `poker21:telegram-report:roman-total:pending:${chatId}:${userId}`;
}

function romanTotalSentKey(recipient, data = latestUnionData) {
  const startDate = data.clubReports?.startDate || data.leagueReports?.startDate || "current";
  const endDate = data.clubReports?.endDate || data.leagueReports?.endDate || "current";
  return `poker21:telegram-report:roman-total:sent:${startDate}:${endDate}:${recipient}`;
}

function romanTotalApplyKey(chatId, data = latestUnionData) {
  return romanTotalSentKey(`applied:${chatId}`, data);
}

function romanTotalPreviewKey(chatId) {
  return `poker21:telegram-report:roman-total:preview:${chatId}`;
}

async function applyRomanTotal(callback, token, chatId) {
  if (!isAntiregReportChat(chatId) || !await isTelegramChatAdmin(chatId, callback.from?.id)) {
    return "Применить расчёт может администратор группы «Антирег отчеты».";
  }
  const appliedKey = romanTotalApplyKey(chatId);
  const actor = callback.from.username ? `@${callback.from.username}` : String(callback.from.id);
  const script = `
    local raw = redis.call("GET", KEYS[1])
    if not raw then return "stale" end
    local preview = cjson.decode(raw)
    if preview.token ~= ARGV[1] or preview.period ~= KEYS[3] then return "stale" end
    if redis.call("EXISTS", KEYS[3]) == 1 and preview.replace ~= true then return "applied" end
    local current = tonumber(redis.call("GET", KEYS[2]) or "0")
    if current ~= preview.baseCents then return "stale" end
    local usd = tonumber(redis.call("GET", KEYS[5]) or "0")
    for _, key in ipairs({KEYS[4], KEYS[6]}) do
      local kind = redis.call("TYPE", key).ok
      if kind ~= "none" and kind ~= "list" then return "error" end
    end
    local row = {
      rub = {action = "set", cents = preview.totalCents}, cents = preview.totalCents,
      usdCents = usd, baseCents = preview.calculationBaseCents or preview.baseCents,
      actor = ARGV[2], timestamp = ARGV[3], comment = "Итого Роман"
    }
    local entry = cjson.encode(row)
    row.chatId = ARGV[4]
    row.type = "club"
    local operation = cjson.encode(row)
    redis.call("MSET", KEYS[2], tostring(preview.totalCents), KEYS[3], entry)
    redis.call("LPUSH", KEYS[4], entry)
    redis.call("LPUSH", KEYS[6], operation)
    redis.call("DEL", KEYS[1])
    return "saved"
  `;
  const rows = await redisPipeline([["EVAL", script, "6", romanTotalPreviewKey(chatId),
    chatBalanceKey(chatId), appliedKey, chatBalanceHistoryKey(chatId), chatBalanceUsdKey(chatId),
    UNRECORDED_BALANCE_OPERATIONS_KEY, token, actor, new Date().toISOString(), chatId,
  ]], { context: "telegram-report.roman-total.apply", timeoutMs: 3000 });
  const result = rows?.[0]?.result;
  if (result === "saved" || result === "applied") {
    await telegram("editMessageReplyMarkup", {
      chat_id: chatId, message_id: callback.message.message_id, reply_markup: { inline_keyboard: [] },
    });
    return result === "saved" ? "Итог записан в рублёвый баланс." : "Итог за этот период уже записан.";
  }
  if (result === "stale") return "Расчёт устарел. Выполните /итого Роман заново.";
  return "Не удалось подтвердить запись баланса. Проверьте баланс и повторите.";
}

function diamondSalesKey(data = latestUnionData) {
  const startDate = data.clubReports?.startDate || data.leagueReports?.startDate || "current";
  const endDate = data.clubReports?.endDate || data.leagueReports?.endDate || "current";
  return `poker21:telegram-report:diamond-sales:${startDate}:${endDate}`;
}

function diamondSalesPendingKey(chatId, userId) {
  return `poker21:telegram-report:diamond-sales:pending:${chatId}:${userId}`;
}

function tournamentScheduleKey(chatId) {
  // New shared schedule; retain the previous Redis key as an archive.
  const version = String(chatId) === ANTIREG_REPORT_CHAT_ID ? `:${SCHEDULE_POSTER_VERSION}` : "";
  return `poker21:telegram-report:tournament-schedule:${chatId}${version}`;
}

function tournamentSchedulePendingKey(chatId, userId) {
  return `poker21:telegram-report:tournament-schedule:pending:${chatId}:${userId}`;
}

function imageGenerationLockKey(chatId) {
  return `poker21:telegram-report:image-generation:${chatId}`;
}

function isStopCommand(text) {
  return /^\/(?:стоп|stop)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isCancelCommand(text) {
  return /^\/(?:отмена|cancel)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isScheduleCommand(text) {
  return scheduleViewMode(text) !== null;
}

function isBannersCommand(text) {
  return /^\/(?:банеры|баннеры|banners)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function scheduleViewMode(text) {
  const match = String(text || "").trim().match(/^\/(?:расписание|раписание|schedule)(?:@[A-Za-z0-9_]+)?(?:\s+(общее|сегодня|all|today))?\s*$/iu);
  if (!match) return null;
  if (/^(?:сегодня|today)$/iu.test(match[1] || "")) return "today";
  return "all";
}

function isEditScheduleCommand(text) {
  return /^\/(?:поменять(?:\s+|_)расписание|edit_schedule)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isScheduleDoneCommand(text) {
  return /^\/(?:готово|done)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

const { days: SCHEDULE_BANNER_DAYS, banners: SCHEDULE_BANNERS, evening: eveningTournaments } = require('../../club-banner-catalog');

function defaultEveningRow(day) {
  const { title, time, format, buyIn, guarantee } = eveningTournaments[day];
  const label = SCHEDULE_BANNER_DAYS.find(([key]) => key === day)[1];
  const money = value => value.toLocaleString('ru-RU') + ' ₽';
  const facts = [format, 'Бай-ин: ' + money(buyIn), 'Гарантия: ' + money(guarantee)].filter(Boolean);
  return { id: 'default-day-' + day, category: 'day', text: label + '\n' + time + ' · ' + title + '\n' + facts.join(' · ') };
}

const DEFAULT_TOURNAMENT_SCHEDULE = [
  {
    "id": "default-month-middle",
    "category": "month",
    "text": "Середина месяца\nMAIN EVENT PKO\nБай-ин: 10 000 ₽\nГарантия: 800 000 ₽"
  },
  {
    "id": "default-month-end",
    "category": "month",
    "text": "Конец месяца\nMAIN EVENT NLH\nБай-ин: 3 000 ₽\nГарантия: 1 000 000 ₽"
  },
  defaultEveningRow("mon"),
  defaultEveningRow("tue"),
  defaultEveningRow("wed"),
  {
    "id": "default-day-wed21",
    "category": "day",
    "text": "Среда (21 очко)\n18:00 МСК · Rebuy\nБай-ин: 500 ₽ · Гарантия: 30 000 ₽"
  },
  defaultEveningRow("thu"),
  defaultEveningRow("fri"),
  defaultEveningRow("sat"),
  {
    "id": "default-day-sat21",
    "category": "day",
    "text": "Суббота (21 очко)\n18:00 МСК · Rebuy\nБай-ин: 500 ₽ · Гарантия: 30 000 ₽"
  },
  defaultEveningRow("sun"),
  {
    "id": "default-day-supersat",
    "category": "day",
    "text": "Суббота\n18:00 МСК · Сателлит SUPER SAT\nГарантия: 5 билетов по 10 000 ₽ на турнир с GTD 800 000 ₽"
  },
  {
    "id": "default-daily-1200",
    "category": "daily",
    "text": "12:00 МСК · Rebuy · 800 ₽ · Гарантия 30 000 ₽"
  },
  {
    "id": "default-daily-1400",
    "category": "daily",
    "text": "14:00 МСК · Rebuy · 100 ₽ · Гарантия 5 000 ₽"
  },
  {
    "id": "default-daily-1600",
    "category": "daily",
    "text": "16:00 МСК · MKO · 50 ₽ · Гарантия 3 000 ₽"
  },
  {
    "id": "default-daily-1700",
    "category": "daily",
    "text": "17:00 МСК · MKO · 300 ₽ · Гарантия 25 000 ₽"
  },
  {
    "id": "default-daily-2000",
    "category": "daily",
    "text": "20:00 МСК · PLO 6 · 100 ₽ · Гарантия 7 000 ₽"
  },
  {
    "id": "default-daily-2100",
    "category": "daily",
    "text": "21:00 МСК · PKO · 200 ₽ · Гарантия 10 000 ₽"
  },
  {
    "id": "default-daily-2200",
    "category": "daily",
    "text": "22:00 МСК · Rebuy · 200 ₽ · Гарантия 10 000 ₽"
  },
  {
    "id": "default-daily-2300",
    "category": "daily",
    "text": "23:00 МСК · MKO · 50 ₽ · Гарантия 3 000 ₽"
  },
  {
    "id": "default-satellite-0",
    "category": "daily",
    "text": "09:00 МСК · Сателлит · 80 ₽ · 5 билетов на турнир по 800 ₽"
  },
  {
    "id": "default-satellite-1",
    "category": "daily",
    "text": "15:00 МСК · Сателлит · 30 ₽ · 2 билета на SUPER SAT по 1 000 ₽"
  },
  {
    "id": "default-satellite-2",
    "category": "daily",
    "text": "15:00 МСК · Сателлит 21 очко · 30 ₽ · 2 билета на турнир по 500 ₽"
  },
  {
    "id": "default-satellite-3",
    "category": "daily",
    "text": "17:00 МСК · Сателлит · 200 ₽ · 1 билет на Big Boss по 5 000 ₽ в субботу"
  },
  {
    "id": "default-satellite-4",
    "category": "daily",
    "text": "19:00 МСК · Сателлит · 30 ₽ · 2 билета на SUPER SAT по 1 000 ₽"
  }
];

async function getTournamentSchedule(chatId) {
  if (!isRedisConfigured()) return [];
  const result = await redisPipeline([["GET", tournamentScheduleKey(chatId)]], { context: "telegram-report.schedule.get", timeoutMs: 2000 });
  try {
    const rows = JSON.parse(String(result?.[0]?.result || "[]"));
    const validRows = Array.isArray(rows) ? rows.filter((row) => row && row.id && row.text) : [];
    return validRows.length || String(chatId) !== ANTIREG_REPORT_CHAT_ID
      ? validRows.map(row => {
          if (String(chatId) !== ANTIREG_REPORT_CHAT_ID || row.category !== "day") return row;
          const sunday = row.id === "default-day-sun" || /^воскресенье\s*\n18:00/iu.test(row.text);
          const oldTerms = /Волшебный пятак/iu.test(row.text) ||
            (/KO Progressive|PKO/iu.test(row.text) && /(?:300|500)\s*000\s*₽/u.test(row.text));
          if (sunday && oldTerms) {
            return { ...row, text: defaultEveningRow("sun").text };
          }
          return row;
        })
      : DEFAULT_TOURNAMENT_SCHEDULE;
  } catch (_) {
    return String(chatId) === ANTIREG_REPORT_CHAT_ID ? DEFAULT_TOURNAMENT_SCHEDULE : [];
  }
}

async function saveTournamentSchedule(chatId, rows) {
  await redisPipeline(
    [["SET", tournamentScheduleKey(chatId), JSON.stringify(rows)]],
    { context: "telegram-report.schedule.save", timeoutMs: 2000 },
  );
}

function scheduleMenuKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "➕ Добавить турнир", callback_data: "schedule:add" }],
      [{ text: "✏️ Изменить", callback_data: "schedule:edit" }],
      [{ text: "🗑 Удалить", callback_data: "schedule:delete" }],
    ],
  };
}

const SCHEDULE_CATEGORY_LABELS = {
  month: "🏆 Турниры месяца",
  day: "🌆 Вечерние в 18 МСК",
  daily: "🔁 Ежедневные",
};

function scheduleCategoryKeyboard(action, rows) {
  return {
    inline_keyboard: Object.entries(SCHEDULE_CATEGORY_LABELS)
      .filter(([category]) => rows.some((row) => row.category === category))
      .map(([category, label]) => [{
        text: label,
        callback_data: `schedule:${action}:group:${category}`,
      }]),
  };
}

function scheduleCategory(text) {
  const value = String(text || "").toLocaleLowerCase("ru-RU");
  if (/турнир(?:ы|ов)?\s+месяца|турнир\s+месяц|monthly/iu.test(value)) return "month";
  if (/ежеднев|каждый\s+день|daily/iu.test(value)) return "daily";
  if (/турнир(?:ы|ов)?\s+дня|day\s+tournament/iu.test(value)) return "day";
  return "day";
}

function expandScheduleRows(rows) {
  const result = [];
  const dayPattern = /^(?:понедельник|вторник|среда|четверг|пятница|суббота|воскресенье|пн|вт|ср|чт|пт|сб|вс)[!,:.\s]*$/iu;
  const monthPeriodPattern = /^(?:начало|середина|конец)\s+месяца[!,:.\s]*$/iu;
  const tournamentStartPattern = /^(?:[01]?\d|2[0-3])[.:]\d{2}(?:\s|$)/u;
  for (const row of rows) {
    const lines = String(row.text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    let category = row.category || scheduleCategory(row.text);
    let buffer = [];
    let groupHeading = "";
    const flush = () => {
      if (!buffer.length) return;
      result.push({ ...row, id: `${row.id}:${result.length}`, text: buffer.join("\n"), category });
      buffer = [];
    };
    for (const line of lines) {
      if (/^расписание[!,:.\s]*$/iu.test(line)) continue;
      if (/^(?:расписание\s+)?турниры?\s+месяца[!,:.\s]*$/iu.test(line)) {
        flush();
        category = "month";
        groupHeading = "";
        continue;
      }
      if (/^(?:расписание\s+)?турниры?\s+дня[!,:.\s]*$/iu.test(line)) {
        flush();
        category = "day";
        groupHeading = "";
        continue;
      }
      if (/^(?:расписание\s+)?(?:ежедневные\s+(?:турниры|игры)|ежедневно)[!,:.\s]*$/iu.test(line)) {
        flush();
        category = "daily";
        groupHeading = "";
        continue;
      }
      if ((category === "day" && dayPattern.test(line)) || (category === "month" && monthPeriodPattern.test(line))) {
        flush();
        groupHeading = line;
        continue;
      }
      if ((category === "day" || category === "month") && tournamentStartPattern.test(line)) {
        flush();
        buffer = groupHeading ? [groupHeading, line] : [line];
        continue;
      }
      if (category === "daily" && buffer.length) flush();
      buffer.push(line);
    }
    flush();
  }
  return result;
}

function normalizedScheduleRows(rows) {
  const expanded = expandScheduleRows(rows);
  const changed = expanded.length !== rows.length || expanded.some((row, index) => (
    row.text !== rows[index]?.text || row.category !== rows[index]?.category
  ));
  if (!changed) return { rows, changed: false };
  const stamp = Date.now().toString(36);
  return {
    changed: true,
    rows: expanded.map((row, index) => ({
      id: `${stamp}${index.toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      text: row.text,
      category: row.category,
      createdAt: row.createdAt || new Date().toISOString(),
    })),
  };
}

function moscowDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "long",
  }).formatToParts(date);
  return Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
}

function scheduleIsToday(row, dateParts) {
  const text = String(row.text || "").toLocaleLowerCase("ru-RU");
  const category = row.category || scheduleCategory(text);
  if (category === "daily" || /сегодня/iu.test(text)) return true;
  const day = String(Number(dateParts.day));
  const dayPadded = String(dateParts.day);
  const month = String(Number(dateParts.month));
  const monthPadded = String(dateParts.month);
  const year = String(dateParts.year);
  const numericDate = new RegExp(`(?:^|\\D)0?${day}[./-]0?${month}(?:[./-]${year})?(?:\\D|$)`, "u");
  const isoDate = new RegExp(`${year}-${monthPadded}-${dayPadded}`, "u");
  if (numericDate.test(text) || isoDate.test(text)) return true;
  const weekday = String(dateParts.weekday || "").replace(/ё/g, "е");
  const weekdayAliases = {
    понедельник: ["понедельник", "пн"],
    вторник: ["вторник", "вт"],
    среда: ["среда", "ср"],
    четверг: ["четверг", "чт"],
    пятница: ["пятница", "пт"],
    суббота: ["суббота", "сб"],
    воскресенье: ["воскресенье", "вс"],
  };
  const normalized = text.replace(/ё/g, "е");
  return (weekdayAliases[weekday] || [weekday]).some((alias) => new RegExp(`(?:^|\\s|[,.;—-])${alias}(?:$|\\s|[,.;—-])`, "iu").test(normalized));
}

function scheduleEntryText(row, index, main = false) {
  const text = escapeTelegramHtml(String(row.text || "").trim());
  return main
    ? `<blockquote><b>⭐ ${index + 1}. ${text}</b></blockquote>`
    : `<b>${index + 1}.</b> ${text}`;
}

function isScheduleSatellite(row) {
  return /(?:^|\s)сат(?:еллит[а-яё]*)?(?=\s|$)/iu.test(String(row?.text || ""));
}

function isFeaturedDailyTournament(row) {
  const text = String(row?.text || "").toLocaleLowerCase("ru-RU");
  return /ребайник[^\n]*800\s*[₽р]/iu.test(text)
    || /меджик[^\n]*300\s*[₽р]/iu.test(text)
    || /нокаут[^\n]*1000\s*[₽р]/iu.test(text);
}

function groupedDailyScheduleLines(rows) {
  const satellites = rows.filter(isScheduleSatellite);
  const otherTournaments = rows.filter((row) => !isScheduleSatellite(row));
  const lines = [];
  if (satellites.length) {
    lines.push("🎟 <b>САТЕЛЛИТЫ</b>", "", ...satellites.map((row, index) => scheduleEntryText(row, index)));
  }
  if (otherTournaments.length) {
    if (lines.length) lines.push("");
    lines.push("🎲 <b>ОСТАЛЬНЫЕ ТУРНИРЫ</b>", "", ...otherTournaments.map((row, index) => (
      isFeaturedDailyTournament(row)
        ? `<b>⭐ ${index + 1}. ${escapeTelegramHtml(String(row.text || "").trim())}</b>`
        : scheduleEntryText(row, index)
    )));
  }
  return lines;
}

function groupedDayScheduleLines(rows) {
  const weekdayOrder = ["понедельник", "вторник", "среда", "четверг", "пятница", "суббота", "воскресенье"];
  const groups = new Map();
  const undated = [];
  for (const row of rows) {
    const parts = String(row.text || "").split(/\r?\n/).map((part) => part.trim()).filter(Boolean);
    const weekday = weekdayOrder.find((day) => day === String(parts[0] || "").toLocaleLowerCase("ru-RU"));
    if (!weekday) {
      undated.push(String(row.text || "").trim());
      continue;
    }
    if (!groups.has(weekday)) groups.set(weekday, []);
    groups.get(weekday).push(parts.slice(1).join("\n"));
  }
  const lines = [];
  for (const weekday of weekdayOrder) {
    const tournaments = (groups.get(weekday) || []).filter(Boolean);
    if (!tournaments.length) continue;
    const title = weekday.charAt(0).toLocaleUpperCase("ru-RU") + weekday.slice(1);
    lines.push(`<b>${escapeTelegramHtml(title)}</b>`);
    lines.push(...tournaments.map((text) => `• ${escapeTelegramHtml(text)}`));
  }
  if (undated.length) {
    if (lines.length) lines.push("");
    lines.push(...undated.map((text) => `• ${escapeTelegramHtml(text)}`));
  }
  return lines;
}

function scheduleViewKeyboard(viewMode) {
  return {
    inline_keyboard: [[viewMode === "today"
      ? { text: "📋 Общее расписание", callback_data: "schedule:view:all" }
      : { text: "📅 Сегодня", callback_data: "schedule:view:today" }],
      [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }]],
  };
}

function pulseScheduleKeyboard(viewMode = "") {
  return { inline_keyboard: [
    [{
      text: `${viewMode === "today" ? "✓ " : ""}📅 Сегодня`,
      callback_data: "pulse:schedule:today",
      ...(viewMode === "today" ? { style: "success" } : {}),
    }],
    [{
      text: `${viewMode === "all" ? "✓ " : ""}📋 Общее расписание`,
      callback_data: "pulse:schedule:all",
      ...(viewMode === "all" ? { style: "success" } : {}),
    }],
    [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
  ] };
}

function schedulePosterUrl() {
  return `${REPORT_FILES_ORIGIN}/assets/schedule/schedule-2026-09-13.jpg?v=${SCHEDULE_POSTER_VERSION}`;
}

function scheduleTodayPosterUrls() {
  return [schedulePosterUrl()];
}

const SCHEDULE_BANNER_VERSION = "2026-11-08-weekend-v1";

const SCHEDULE_BANNER_FORMATS = { square: ["Квадрат", "Квадрат"], story: ["Для сторис", "Сторис"] };
const SCHEDULE_BANNER_DAY_SHORT_LABELS = { mon: "ПН", tue: "ВТ", wed: "СР", thu: "ЧТ", fri: "ПТ", sat: "СБ", sun: "ВСКР" };

function scheduleBannerDayTitle(day, label) {
  return day === "sun" ? "Нокаут Прогрессив за 2 000 ₽" : label;
}

function scheduleBannerView(page = 1, format = "square") {
  const selectedFormat = Object.hasOwn(SCHEDULE_BANNERS, format) ? format : "square";
  const banners = SCHEDULE_BANNER_DAYS.flatMap(([day, dayLabel]) => {
    return (SCHEDULE_BANNERS[selectedFormat][day] || []).map((file) => ({ day, dayLabel, file }));
  });
  if (!banners.length) return null;
  const position = Math.max(1, Math.min(Number(page) || 1, banners.length));
  const banner = banners[position - 1];
  const url = (file) => `${APP_ORIGIN}/assets/schedule/banners/${file}?v=${SCHEDULE_BANNER_VERSION}`;
  const selectedDay = banner.day;
  const dayStart = banners.findIndex(row => row.day === selectedDay) + 1;
  const dayPosition = position - dayStart + 1;
  const dayCount = (SCHEDULE_BANNERS[selectedFormat][selectedDay] || []).length;
  const inlineKeyboard = [
    [{ text: "📅 Расписание", callback_data: "schedule:view:all" }],
    [
      ...(dayPosition > 1 || selectedDay === "sun" ? [{ text: "⬅️ Предыдущий", callback_data: `schedule:banners:${selectedFormat}:${dayPosition > 1 ? position - 1 : dayStart + dayCount - 1}` }] : []),
      ...(dayPosition < dayCount ? [{ text: "Следующий ➡️", callback_data: `schedule:banners:${selectedFormat}:${position + 1}`, style: "success" }] : []),
    ],
    [{
      text: `${selectedDay === "leaderboard" ? "✅ " : ""}Лидерборд`,
      ...(selectedDay === "leaderboard" ? { style: "success" } : {}),
      callback_data: `schedule:banners:${selectedFormat}:${banners.findIndex(row => row.day === "leaderboard") + 1}`,
    }],
    [{
      text: `${selectedDay === "highhand" ? "✅ " : ""}Хайхенд джекпот`,
      ...(selectedDay === "highhand" ? { style: "success" } : {}),
      callback_data: `schedule:banners:${selectedFormat}:${banners.findIndex(row => row.day === "highhand") + 1}`,
    }],
    SCHEDULE_BANNER_DAYS.filter(([day]) => day !== "highhand" && day !== "leaderboard" && SCHEDULE_BANNERS[selectedFormat][day]?.length).map(([day, label]) => ({
      text: `${selectedDay === day ? "✅ " : ""}${SCHEDULE_BANNER_DAY_SHORT_LABELS[day] || label}`,
      ...(selectedDay === day ? { style: "success" } : {}),
      callback_data: `schedule:banners:${selectedFormat}:${banners.findIndex(row => row.day === day) + 1}`,
    })),
    Object.entries(SCHEDULE_BANNER_FORMATS)
      .filter(([key]) => SCHEDULE_BANNERS[key][selectedDay]?.length)
      .map(([key, [label]]) => ({
        text: `${selectedFormat === key ? "✅ " : ""}Формат ${label}`,
        ...(selectedFormat === key ? { style: "success" } : {}),
        callback_data: `schedule:banners:format:${key}:${selectedDay}`,
      })),
    [{ text: "Закрыть", callback_data: "schedule:banners:close", style: "danger" }],
    [{ text: "Показать все баннеры сразу", callback_data: `schedule:banners:all:${selectedFormat}:${selectedDay}` }],
  ].filter((row) => row.length);
  return {
    text: `🖼 <b>${escapeTelegramHtml(scheduleBannerDayTitle(selectedDay, banner.dayLabel))}</b> · ${dayPosition} из ${dayCount} · ${SCHEDULE_BANNER_FORMATS[selectedFormat][1]}`,
    inlineKeyboard,
    previewUrl: url(banner.file),
  };
}

function scheduleBannerTodayPage(format = "square", date = new Date()) {
  const weekday = moscowDateParts(date).weekday.toLocaleLowerCase("ru-RU");
  const day = SCHEDULE_BANNER_DAYS.find(([, label]) => label.toLocaleLowerCase("ru-RU") === weekday)?.[0];
  if (!SCHEDULE_BANNERS[format]?.[day]?.length) return 1;
  return SCHEDULE_BANNER_DAYS.slice(0, SCHEDULE_BANNER_DAYS.findIndex(([key]) => key === day))
    .reduce((total, [key]) => total + (SCHEDULE_BANNERS[format][key] || []).length, 1);
}

function scheduleBannerCallbackSelection(browseMatch, formatMatch, caption = "") {
  const requestedFormat = formatMatch?.[1] || browseMatch?.[1] || "square";
  // Old messages may still contain the removed landscape buttons.
  if (requestedFormat === "landscape") {
    const saturdayStart = SCHEDULE_BANNER_DAYS.slice(0, SCHEDULE_BANNER_DAYS.findIndex(([day]) => day === "sat"))
      .reduce((total, [day]) => total + (SCHEDULE_BANNERS.square[day] || []).length, 1);
    return { format: "square", page: saturdayStart + Math.max(0, Math.min(2, (Number(browseMatch?.[2]) || 1) - 1)), isPhoto: true };
  }
  const format = requestedFormat;
  const currentCaption = String(caption || "");
  const legacyFormatSwitch = browseMatch?.[2] === "1" && currentCaption.includes("Четверг") &&
    ((format === "square" && currentCaption.includes("Сторис")) ||
     (format === "story" && currentCaption.includes("Квадрат")));
  const day = formatMatch?.[2] === "month3000" ? "sun" : formatMatch?.[2] || (legacyFormatSwitch ? "thu" : "wed");
  const page = formatMatch || legacyFormatSwitch
    ? SCHEDULE_BANNER_DAYS.slice(0, SCHEDULE_BANNER_DAYS.findIndex(([key]) => key === day)).reduce((total, [key]) => total + (SCHEDULE_BANNERS[format][key] || []).length, 1)
    : browseMatch?.[2] || scheduleBannerTodayPage(format);
  return { format, page, isPhoto: Boolean(formatMatch || browseMatch?.[1]) };
}

async function showScheduleBanners(chatId, editMessageId, page = scheduleBannerTodayPage(), isPhoto = false, format = "square") {
  const view = scheduleBannerView(page, format);
  if (!view) return false;
  const replyMarkup = { inline_keyboard: view.inlineKeyboard };
  const sent = await telegram(isPhoto ? "editMessageMedia" : "sendPhoto", isPhoto ? {
    chat_id: chatId,
    message_id: editMessageId,
    media: { type: "photo", media: view.previewUrl, caption: view.text, parse_mode: "HTML" },
    reply_markup: replyMarkup,
  } : {
    chat_id: chatId,
    photo: view.previewUrl,
    caption: view.text,
    parse_mode: "HTML",
    reply_markup: replyMarkup,
  });
  const messageId = isPhoto ? editMessageId : sent.result?.message_id;
  if (sent.ok && messageId) await scheduleBannerIdle(chatId, messageId);
  return Boolean(sent.ok);
}

async function sendScheduleBannerDay(chatId, format, day, send = telegram) {
  if (day === "month3000") day = "sun"; // Existing Telegram messages may still use this key.
  const files = SCHEDULE_BANNERS[format]?.[day] || [];
  if (!files.length) return false;
  const label = scheduleBannerDayTitle(day, SCHEDULE_BANNER_DAYS.find(([key]) => key === day)?.[1] || day);
  for (let offset = 0; offset < files.length; offset += 10) {
    const batch = files.slice(offset, offset + 10);
    const caption = `🖼 ${label} · ${SCHEDULE_BANNER_FORMATS[format][1]} · ${offset + 1}–${offset + batch.length} из ${files.length}`;
    const urls = batch.map(file => `${APP_ORIGIN}/assets/schedule/banners/${file}?v=${SCHEDULE_BANNER_VERSION}`);
    const result = batch.length === 1
      ? await send("sendPhoto", { chat_id: chatId, photo: urls[0], caption })
      : await send("sendMediaGroup", { chat_id: chatId, media: urls.map((media, index) => ({ type: "photo", media, ...(index === 0 ? { caption } : {}) })) });
    if (!result.ok) return false;
  }
  return true;
}

function bannerIdleKey(chatId, messageId) {
  return `poker21:telegram:banner-idle:${chatId}:${messageId}`;
}

async function scheduleBannerIdle(chatId, messageId) {
  const token = process.env.QSTASH_TOKEN;
  if (!token || !WEBHOOK_SECRET || !isRedisConfigured()) {
    console.warn("telegram-report-webhook: banner idle timer is not configured");
    return;
  }
  const nonce = require("crypto").randomUUID();
  await redisPipeline([["SET", bannerIdleKey(chatId, messageId), nonce, "EX", "300"]], { context: "banner-idle.schedule" });
  const destination = `${APP_ORIGIN}/api/telegram-report-webhook`;
  try {
    const response = await fetch(`${process.env.QSTASH_URL || "https://qstash.upstash.io"}/v2/publish/${encodeURIComponent(destination)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Upstash-Delay": "2m",
        "Upstash-Retries": "2",
        "Upstash-Forward-X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET,
      },
      body: JSON.stringify({ bannerIdle: { chatId, messageId, nonce } }),
    });
    if (!response.ok) console.error("telegram-report-webhook: banner idle scheduling failed", response.status);
  } catch (error) {
    console.error("telegram-report-webhook: banner idle scheduling failed", error?.message || error);
  }
}

async function closeIdleBanner({ chatId, messageId, nonce }) {
  if (!/^-[1-9]\d*$/.test(String(chatId)) || !/^[1-9]\d*$/.test(String(messageId)) || !/^[0-9a-f-]{36}$/.test(String(nonce))) return false;
  const key = bannerIdleKey(chatId, messageId);
  const rows = await redisPipeline([["GET", key]], { context: "banner-idle.check" });
  if (rows?.[0]?.result !== nonce) return false;
  const deleted = await telegram("deleteMessage", { chat_id: chatId, message_id: messageId });
  if (deleted.ok) await redisPipeline([["DEL", key]], { context: "banner-idle.clear" });
  return Boolean(deleted.ok);
}

async function sendTournamentSchedule(chatId, messageId, scheduleChatId = chatId, viewMode = "all", editMessageId = null, fromPulse = false, publicSchedule = false) {
  if (viewMode === "all") {
    const posters = [
      require.resolve("../../assets/schedule/schedule-overview-v2-3.jpg"),
      require.resolve("../../assets/schedule/schedule-overview-v2-2.jpg"),
    ];
    const album = await telegramMediaGroupUpload(chatId, posters.map(file => ({
      blob: new Blob([fs.readFileSync(file)], { type: "image/jpeg" }),
    })), messageId);
    if (!album.ok) return false;
    const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
      chat_id: chatId,
      ...(editMessageId ? {message_id: editMessageId} : {}),
      text: "Расписание турниров по покеру",
      reply_markup: fromPulse ? pulseScheduleKeyboard(viewMode) : scheduleViewKeyboard(viewMode),
    });
    return Boolean(sent.ok);
  }

  const storedRows = await getTournamentSchedule(scheduleChatId);
  const rows = expandScheduleRows(storedRows);
  const dateParts = moscowDateParts();
  const todayRows = rows.filter((row) => scheduleIsToday(row, dateParts)).map((row) => {
    // One-date replacement; the recurring Sunday schedule remains unchanged.
    if (`${dateParts.year}-${dateParts.month}-${dateParts.day}` === "2026-09-13"
      && row.category === "day" && /воскресенье/iu.test(row.text)) {
      return { ...row, text: "13 сентября\n18:00 МСК · MAIN EVENT PKO — Нокаут\nБай-ин: 10 000 ₽ · Гарантия: 800 000 ₽" };
    }
    return row;
  });
  const todayMain = todayRows.filter((row) => ["month", "day"].includes(row.category));
  const todayRegular = todayRows.filter((row) => row.category === "daily");
  const categories = [
    { key: "month", title: "🏆 <b>ТУРНИРЫ МЕСЯЦА</b>" },
    { key: "day", title: "🔥 <b>ТУРНИРЫ ДНЯ</b>" },
    { key: "daily", title: "🔁 <b>ЕЖЕДНЕВНЫЕ ТУРНИРЫ</b>" },
  ];
  const formattedToday = new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Europe/Moscow",
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date());
  const todayPosterUrls = scheduleTodayPosterUrls(dateParts);
  const todayPosterUrl = todayPosterUrls[0];
  const hasTodayPosterAlbum = todayPosterUrls.length > 1;
  const todayLines = [
    `📅 <b>СЕГОДНЯ · ${escapeTelegramHtml(formattedToday.toLocaleUpperCase("ru-RU"))}</b>`,
    "",
    ...(todayMain.length
      ? ["<b>ГЛАВНЫЕ ТУРНИРЫ</b>", "", ...todayMain.map((row, index) => scheduleEntryText(row, index, true))]
      : []),
    ...(todayRegular.length
      ? [todayMain.length ? "" : "<b>СЕГОДНЯШНИЕ ТУРНИРЫ</b>", "", ...groupedDailyScheduleLines(todayRegular)]
      : []),
    ...(!todayRows.length ? ["На сегодня турниры не указаны."] : []),
  ];
  if (viewMode === "today") {
    const albumSent = !hasTodayPosterAlbum || await telegram("sendMediaGroup", {
      chat_id: chatId,
      media: todayPosterUrls.map((media) => ({ type: "photo", media })),
      ...(!editMessageId && messageId ? { reply_to_message_id: messageId } : {}),
    });
    const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
      chat_id: chatId,
      ...(editMessageId ? { message_id: editMessageId } : {}),
      text: todayLines.join("\n"),
      parse_mode: "HTML",
      ...(!editMessageId && messageId ? { reply_to_message_id: messageId } : {}),
      reply_markup: fromPulse ? pulseScheduleKeyboard(viewMode) : scheduleViewKeyboard(viewMode),
      ...(hasTodayPosterAlbum ? {} : {
        link_preview_options: { url: todayPosterUrl, prefer_large_media: true, show_above_text: true },
      }),
    });
    return Boolean(sent.ok && (albumSent === true || albumSent?.ok));
  }
  const allPosterUrl = schedulePosterUrl("all", dateParts);
  const lines = [
    `🖼 <a href="${allPosterUrl}"><b>ОБЩАЯ АФИША</b></a>`,
    "",
    "📋 <b>ОБЩЕЕ РАСПИСАНИЕ</b>",
  ];
  for (const category of categories) {
    const categoryRows = rows.filter((row) => row.category === category.key);
    if (!categoryRows.length) continue;
    lines.push(
      "",
      category.title,
      "",
      ...(category.key === "daily"
        ? groupedDailyScheduleLines(categoryRows)
        : category.key === "day"
          ? groupedDayScheduleLines(categoryRows)
        : categoryRows.map((row, index) => scheduleEntryText(row, index, category.key === "month"))),
    );
  }
  if (!storedRows.length) lines.push("", "Расписание пока не заполнено.");
  const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    ...(editMessageId ? { message_id: editMessageId } : {}),
    text: lines.join("\n"),
    parse_mode: "HTML",
    ...(!editMessageId && messageId ? { reply_to_message_id: messageId } : {}),
    reply_markup: fromPulse ? pulseScheduleKeyboard(viewMode) : scheduleViewKeyboard(viewMode),
    link_preview_options: { url: allPosterUrl, prefer_large_media: true, show_above_text: true },
  });
  return Boolean(sent.ok);
}

async function getChatStopGeneration(chatId) {
  if (isRedisConfigured()) {
    const result = await redisPipeline([["GET", chatStopKey(chatId)]], { context: "telegram-report.stop.get", timeoutMs: 2000 });
    return Number(result?.[0]?.result || 0);
  }
  return Number(chatStopGenerations.get(String(chatId)) || 0);
}

async function stopChatCommands(chatId) {
  if (isRedisConfigured()) {
    const active = await redisPipeline([["EXISTS", chatActiveCommandKey(chatId)]], { context: "telegram-report.stop.active", timeoutMs: 2000 });
    if (!Number(active?.[0]?.result || 0)) return false;
    const result = await redisPipeline([["INCR", chatStopKey(chatId)]], { context: "telegram-report.stop.increment", timeoutMs: 2000 });
    return result?.[0]?.result != null;
  }
  if (!activeChatCommands.has(String(chatId))) return false;
  chatStopGenerations.set(String(chatId), Number(chatStopGenerations.get(String(chatId)) || 0) + 1);
  return true;
}

async function chatCommandWasStopped(chatId, generation) {
  return Number(await getChatStopGeneration(chatId)) !== Number(generation);
}

async function markChatCommandActive(chatId) {
  if (isRedisConfigured()) {
    await redisPipeline([["SET", chatActiveCommandKey(chatId), "1", "EX", "600"]], { context: "telegram-report.command.active", timeoutMs: 2000 });
  } else {
    activeChatCommands.add(String(chatId));
  }
}

async function clearChatCommandActive(chatId) {
  if (isRedisConfigured()) {
    await redisPipeline([["DEL", chatActiveCommandKey(chatId)]], { context: "telegram-report.command.clear", timeoutMs: 2000 });
  } else {
    activeChatCommands.delete(String(chatId));
  }
}

async function scanRedisKeys(pattern, context, { strict = false } = {}) {
  let cursor = "0";
  const keys = [];
  for (let page = 0; ; page += 1) {
    const result = await redisPipeline(
      [["SCAN", cursor, "MATCH", pattern, "COUNT", "100"]],
      { context, timeoutMs: 4000 },
    );
    const raw = result?.[0]?.result;
    if (!Array.isArray(raw) || raw.length < 2 || (strict && !Array.isArray(raw[1]))) {
      if (strict) throw Error("Requisites index unavailable");
      return [];
    }
    cursor = String(raw[0] ?? "0");
    if (Array.isArray(raw[1])) keys.push(...raw[1].map(String));
    if (cursor === "0") break;
  }
  return keys;
}

async function listUnrecordedBalanceOperations() {
  const rows = [];
  const pageSize = 500;
  for (let page = 0; page < 20; page += 1) {
    const start = page * pageSize;
    const result = await redisPipeline(
      [["LRANGE", UNRECORDED_BALANCE_OPERATIONS_KEY, String(start), String(start + pageSize - 1)]],
      { context: "telegram-report.balances.unrecorded", timeoutMs: 4000 },
    );
    const batch = Array.isArray(result?.[0]?.result) ? result[0].result : [];
    rows.push(...batch);
    if (batch.length < pageSize) break;
  }
  return rows.map((raw) => { try { return JSON.parse(String(raw)); } catch (_) { return null; } }).filter(Boolean);
}

function parseBalanceCommand(text) {
  const input = String(text || "").trim().replace(
    /^\/перевести(?:@[A-Za-z0-9_]+)?(?=\s+(?:доллары|рубли)\s+в\s+)/iu,
    "/баланс перевести"
  );
  const match = input.match(/^\/баланс(?:@[A-Za-z0-9_]+)?(?:\s+(.+?))?\s*$/iu);
  if (!match) return null;
  if (!match[1]) return { action: "show" };
  const payload = match[1].trim();
  if (/^(?:перевести|пересчитать)/iu.test(payload)) {
    const conversion = /^(?:пересчитать|перевести\s+(?:(рубли)\s+в\s+доллары|доллары\s+в\s+рубли))\s+курс\s+(\d{1,8}(?:[.,]\d{1,4})?)$/iu.exec(payload);
    const rate = conversion?.[2].replace(",", ".");
    return rate && Number(rate) > 0 ? { action: "convert", rate, toUsd: !!conversion[1] } : { action: "invalid" };
  }
  const reduceMatch = payload.replace(/[\s\u00a0\u202f]/g, "").match(/^сократитькурс(\d+(?:[.,]\d{1,4})?)$/iu);
  if (reduceMatch) {
    const rate = Number(reduceMatch[1].replace(",", "."));
    return Number.isFinite(rate) && rate > 0 ? { action: "reduce", rate } : { action: "invalid" };
  }
  const numberOnly = payload.replace(/[\s\u00a0\u202f]/g, "");
  if (/^\d+(?:[.,]\d{1,2})?$/.test(numberOnly)) {
    return { action: "ambiguous", cents: Math.round(Number(numberOnly.replace(",", ".")) * 100) };
  }
  const valuePattern = /([=]?\s*[+-]?\s*\d[\d\s\u00a0\u202f]*(?:[.,]\d{1,2})?)\s*(р|руб(?:лей|ля|ль)?|₽|\$|usd|дол(?:лар(?:ов|а)?)?)/giu;
  const valueMatches = Array.from(payload.matchAll(valuePattern));
  let rub = null;
  let usd = null;
  const mergeChange = (current, next) => current ? {
    action: current.action === "set" || next.action === "set" ? "set" : "adjust",
    cents: current.cents + next.cents,
  } : next;
  for (const valueMatch of valueMatches) {
    const raw = valueMatch[1].replace(/[\s\u00a0\u202f]/g, "");
    const explicitSet = raw.startsWith("=");
    const numeric = Number((explicitSet ? raw.slice(1) : raw).replace(",", "."));
    if (!Number.isFinite(numeric)) return { action: "invalid" };
    const change = {
      action: !explicitSet && (raw.startsWith("+") || raw.startsWith("-")) ? "adjust" : "set",
      cents: Math.round(numeric * 100),
    };
    const currency = String(valueMatch[2]).toLowerCase();
    if (currency === "$" || currency === "usd" || currency.startsWith("дол")) {
      usd = mergeChange(usd, change);
    } else {
      rub = mergeChange(rub, change);
    }
  }
  if (!rub && !usd) return { action: "invalid" };
  const comment = payload
    .replace(valuePattern, " ")
    .replace(/^[,;:\s\u00a0\u202f]+|[,;:\s\u00a0\u202f]+$/gu, "")
    .trim();
  if (comment.length > 300) return { action: "invalid" };
  return { action: "change", rub, usd, comment };
}

function parsePaymentDetailsCommand(text, split=false, card=false) {
  const match = String(text || "").trim().match(/^\/(реквизиты|реквизты|платежи|разместить)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]+?))?\s*$/iu);
  if (!match) return null;
  const command = match[1].toLowerCase();
  if (!match[2]) return { action: command === "разместить" ? "prompt" : "list" };
  const payload = match[2].trim();
  if (/^(?:удалить|закрыть)$/iu.test(payload)) return { action: "remove" };
  const parts = payload.includes("|")
    ? payload.split(/\s*\|\s*/u)
    : payload.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  if (parts.length < 4) return { action: "invalid", reason: "missing_fields" };
  if (parts.length > 4) return { action: "invalid", reason: "extra_fields" };
  const amountMatch = parts.shift().replace(/[\s\u00a0\u202f]/g, "").match(/^(\d+(?:[.,]\d{1,2})?)(р|₽|руб|\$|usd)?$/iu);
  if (!amountMatch) return { action: "invalid", reason: "amount_format" };
  const amountCents = Math.round(Number(amountMatch[1].replace(",", ".")) * 100);
  const currency = /^(?:\$|usd)$/iu.test(amountMatch[2] || "") ? "usd" : "rub";
  if (currency === "usd") return { action: "invalid", reason: "currency" };
  const phone = parts[0];
  const phoneDigits = phone.replace(/\D/g, "");
  if (card && !/^\d{16,19}$/.test(phone)) return { action: "invalid", reason: "card" };
  if (!card && (!/^\+?[\d\s()-]+$/u.test(phone) || !/^[78]\d{10}$/u.test(phoneDigits))) return { action: "invalid", reason: "phone" };
  const details = parts.join("\n").trim();
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return { action: "invalid", reason: "amount_value" };
  if (!parts[1].trim()) return { action: "invalid", reason: "bank" };
  if (!parts[2].trim()) return { action: "invalid", reason: "recipient" };
  if (details.length > 500) return { action: "invalid", reason: "details_length" };
  if (currency === "rub" && (amountCents < 100000 || amountCents > (split?10000000000:3000000))) return { action: "invalid", reason: "amount_limit" };
  return { action: "publish", amountCents, currency, details };
}

function parsePaymentDetailsMessage(text, awaitingInput = false) {
  if (String(text || "").trim().startsWith("/")) return null;
  const command = parsePaymentDetailsCommand(`/разместить\n${text || ""}`);
  return command?.action === "publish" || command?.reason === "amount_limit" || command?.reason === "currency" || awaitingInput ? command : null;
}

function isNonTextPlacementInput(message) {
  if (!message?.chat?.id || !message.from?.id || String(message.text || "").trim()) return false;
  // Accept only user-sent content, never service events such as pinned_message.
  return ["photo", "document", "video", "animation", "audio", "voice", "video_note", "sticker", "contact", "location", "venue", "poll", "dice"]
    .some((field) => Boolean(message[field]));
}

function paymentDetailsFormText(error = false, reason = "") {
  const errors = {
    currency: "Реквизиты доступны только в рублях. Укажите сумму в ₽.",
    missing_fields: "Недостаточно данных: нужны 4 строки — сумма, номер телефона, банк и имя получателя. Проверьте, что все поля заполнены.",
    extra_fields: "Слишком много строк: нужны ровно 4 — сумма, номер телефона, банк и имя получателя.",
    amount_format: "Неверный формат суммы в первой строке. Введите число, например 5000 или 5000,50, без лишних слов.",
    amount_value: "Недопустимая сумма: введите положительное число больше нуля.",
    card: "Введите от 16 до 19 цифр номера карты.",
    phone: "Неверный номер телефона во второй строке. Нужно 11 цифр, начиная с 7 или 8. Например: +7 999 999-99-99.",
    bank: "Не указан банк в третьей строке.",
    recipient: "Не указано имя получателя в четвёртой строке.",
    details_length: "Реквизиты слишком длинные: телефон, банк и имя получателя вместе должны занимать не больше 500 символов.",
  };
  return [
    reason === "amount_limit" ? "❗ <b>Сумма одной заявки — от 1 000 до 30 000 ₽.</b> Для большей суммы укажите минимальную сумму части в кабинете." : error
      ? `❗ ${errors[reason] || "Нужны 4 строки: сумма, номер телефона, банк и имя получателя. Проверьте порядок и заполнение полей."}`
      : "Введите реквизиты — каждое значение с новой строки:",
    "",
    "• <b>Сумма</b>",
    "<b>Сумма заявки: от 1 000 до 30 000 ₽ включительно.</b>",
    "• Номер телефона",
    "• Банк",
    "• Имя получателя",
    "",
    "Отправьте обычным сообщением. Цитировать это сообщение не обязательно.",
    "",
    "Например:",
    "5000",
    "+7 999 999-99-99",
    "Сбер",
    "Андрей Андреич",
  ].join("\n");
}

function isPaymentConfirmCommand(text) {
  return /^\/(?:подтвердить|confirm)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isPaymentNotificationsCommand(text) {
  return /^\/уведомлени(?:е|я)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isPaymentDetailsRemoveCommand(text) {
  return /^\/убрать(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function parseImageGenerationCommand(text) {
  const match = String(text || "").trim().match(/^\/сделать(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]+))?$/iu);
  if (!match) return null;
  const description = String(match[1] || "").trim();
  return { description, valid: description.length >= 3 && description.length <= 700 };
}

function paymentEntity(binding) {
  return {
    type: binding?.type === "union" ? "union" : "club",
    name: binding?.type === "union" ? binding.league : binding?.club,
    id: binding?.type === "union" ? binding.leagueId : binding?.clubId,
  };
}

function paymentBalanceDeltas(amountCents, feeBps = requisiteOverview.defaultTakingFeeBps) {
  const feeCents = requisiteOverview.takingFeeCents(amountCents, feeBps);
  return { feePercent: feeBps / 100, feeCents, ownerFeeCents: 0, ownerDeltaCents: -amountCents, payerDeltaCents: amountCents - feeCents };
}

async function settlementFeeBps(clubId, bookedFeeBps) {
  if (bookedFeeBps != null) return bookedFeeBps;
  return clubId ? require('../club-team').clubTakingFeeBps(clubId) : requisiteOverview.defaultTakingFeeBps;
}

function requisiteLimitKey(chatId, currency = "rub") {
  return `poker21:telegram-report:requisite-limit:${currency}:${chatId}`;
}

function parseRequisiteLimit(text) {
  const match = String(text || "").trim().match(/^\/лимит(?:@\w+)?\s+реквизиты(?:\s+([\s\S]+))?$/iu);
  if (!match) return null;
  if (!match[1]) return { action: "view", currency: "rub" };
  const amount = match[1].replace(/\s/g, "").match(/^(\d+(?:[.,]\d{1,2})?)(₽|р|руб|\$|usd)?$/iu);
  if (!amount) return { action: "invalid" };
  if (/^(\$|usd)$/iu.test(amount[2] || "")) return { action: "invalid" };
  const cents = Math.round(Number(amount[1].replace(",", ".")) * 100);
  if (!Number.isSafeInteger(cents)) return { action: "invalid" };
  return { action: "set", cents, currency: /^(\$|usd)$/iu.test(amount[2] || "") ? "usd" : "rub" };
}

function placementMainKey(clubId,chatId) {
  return chatBalanceKey(clubCredit.cabinetMainLedgers.get(String(clubId)) || chatId);
}

async function savePaymentWithinLimit(item,previous,draftIndex) {
  const offers=require('../published-offer'),outbox=require('../financial-outbox');
  const event=offers.notice(item.id,item.amountCents,String(item.details||'').split(/\r?\n/)[1],item.currency,item.owner.name||'Poker21',item.minimumCents||0);
  // Check and create atomically: concurrent publications cannot spend the same headroom.
  const script = `
    local existing=redis.call('GET',KEYS[3])
    if ARGV[12]~='' then
      if existing~=ARGV[12] then return {-1} end
    elseif existing then
      local old=cjson.decode(existing)
      local draft=cjson.decode(ARGV[5])
      if old.amountCents==draft.amountCents and old.details==draft.details and old.createdBy==draft.createdBy and old.minimumCents==draft.minimumCents then return {2} end
      return {-1}
    end
    local balance = tonumber(redis.call('GET', KEYS[1]) or '0')
    local limit = tonumber(redis.call('GET', KEYS[2]) or '0')
    local reserved = 0
    local managed=ARGV[7]~='' and redis.call('GET',ARGV[7])
    if managed then
      ${clubCredit.roomLua}
      local room=clubRoom(ARGV[8],managed,cjson.decode(ARGV[15]))
      balance,limit,reserved=room[1]+room[4],room[2],room[3]
    else
    if ARGV[14]~='' then balance=balance+tonumber(redis.call('GET',ARGV[14]) or '0') end
    local cursor = '0'
    local seen = {}
    repeat
      local page = redis.call('SCAN', cursor, 'MATCH', ARGV[4], 'COUNT', 500)
      cursor = page[1]
      for _, key in ipairs(page[2]) do
        if not seen[key] and redis.call('TYPE', key).ok == 'string' then
          seen[key] = true
          local ok, row = pcall(cjson.decode, redis.call('GET', key))
          if ok and type(row) == 'table' and row.owner and (tostring(row.owner.chatId) == ARGV[1] or tostring(row.owner.chatId) == ARGV[11])
            and (row.currency or 'rub') == ARGV[2]
            and (row.status == 'open' or row.status == 'claimed' or row.status == 'awaiting_receipt' or row.status == 'paid') then
            local amount = tonumber(row.amountCents) or 0
            reserved = reserved + amount
          end
        end
      end
    until cursor == '0'
    end
    local amount = tonumber(ARGV[3])
    local needed = amount
    if ARGV[12]~='' then needed=amount-cjson.decode(existing).amountCents end
    if needed>0 and balance + limit - reserved < needed then return {0, balance, limit, reserved, needed} end
    if ARGV[12]~='' then
      if ARGV[13]~='' then
        redis.call('SREM',ARGV[13],ARGV[6])
        redis.call('LREM',KEYS[4],0,ARGV[6])
        redis.call('LPUSH',KEYS[4],ARGV[6])
        redis.call('LTRIM',KEYS[4],0,199)
      end
      redis.call('SET',KEYS[3],ARGV[5])
      return {1}
    end
    ${offers.enqueueLua}
    redis.call('SET', KEYS[3], ARGV[5])
    redis.call('LPUSH', KEYS[4], ARGV[6])
    redis.call('LTRIM', KEYS[4], 0, 199)
    return {1, balance, limit, reserved, needed}
  `;
  const rows = await redisPipeline([["EVAL", script, "6",
    item.currency === "usd" ? paymentBalanceUsdKey(item.owner.chatId) : paymentBalanceKey(item.owner.chatId),
    requisiteLimitKey(item.owner.chatId, item.currency), paymentDetailsKey(item.id), PAYMENT_DETAILS_INDEX_KEY,outbox.PREFIX+event.id,outbox.DUE,
    String(item.owner.chatId), item.currency, String(item.amountCents), `${paymentDetailsKey("")}*`, JSON.stringify(item), item.id,
    ...(item.owner.type==="club"&&item.currency==="rub"?[clubCredit.key(item.owner.id),String(item.owner.id)]:["",""]),JSON.stringify(event),event.id,
    ledgerPeer(item.owner.chatId) || "", previous || "",draftIndex || "",
    item.owner.type==="club" && item.currency==="rub" ? placementMainKey(item.owner.id,item.owner.chatId) : "",
    item.owner.type==="club" ? excludedCreditChats : "{}",

  ]], { context: "telegram-report.payment-details.credit-check", timeoutMs: 5000 });
  const result = rows?.[0]?.result;
  if (!Array.isArray(result)) return { saved: false, unavailable: true };
  if(!previous&&Number(result[0])===1)await offers.dispatch(event.id);
  return { saved: [1,2].includes(Number(result[0])), duplicate:Number(result[0])===2, conflict:Number(result[0])===-1, shortfall: Math.max(0, Number(result[4]) - Number(result[1]) - Number(result[2]) + Number(result[3])) };
}

function completedRequisiteDealText(item, ownerAfter, payerAfter) {
  const fee = Number(item.balanceOperation?.feeCents || 0);
  const symbol = item.currency === "usd" ? "$" : "₽";
  return [
    "✅ <b>Сделка по реквизитам завершена</b>",
    `Сделка: ${escapeTelegramHtml(item.id)}`,
    `Дата: ${formatBalanceTimestamp(item.confirmedAt)}`,
    "",
    `Плательщик: <b>${escapeTelegramHtml(item.payer.name)}</b>`,
    `Владелец реквизитов: <b>${escapeTelegramHtml(item.owner.name)}</b>`,
    `Сумма: <b>${formatPaymentAmount(item)}</b>`,
    `Комиссия плательщика: <b>${formatPaymentAmount({ ...item, amountCents: fee })}</b>`,
    `Всего списано комиссии: <b>${formatPaymentAmount({ ...item, amountCents: fee + (item.balanceOperation?.ownerFeeCents ?? fee) })}</b>`,
    "",
    "<b>Итоговые балансы реквизитов:</b>",
    `${escapeTelegramHtml(item.payer.name)}: <b>${formatBalanceAmount(payerAfter, symbol)}</b>`,
    `${escapeTelegramHtml(item.owner.name)}: <b>${formatBalanceAmount(ownerAfter, symbol)}</b>`,
  ].join("\n");
}

function formatPaymentAmount(item) {
  return `${formatRake(Number(item.amountCents || 0) / 100)} ${item.currency === "usd" ? "$" : "₽"}`;
}

const originalPayment=new WeakMap();
function readPayment(raw){
  const item=JSON.parse(raw);
  if(item)originalPayment.set(item,raw);
  return item;
}
async function getPaymentDetails(id) {
  const result = await redisPipeline([["GET", paymentDetailsKey(id)]], { context: "telegram-report.payment-details.get", timeoutMs: 2000 });
  try {
    const item = readPayment(String(result?.[0]?.result || ""));
    return await reopenExpiredPaymentDetails(item);
  } catch (_) { return null; }
}

async function savePaymentDetails(item,original=item,receipt='',notice=null){
  if(item.status==='paid'&&!notice&&(receipt||item.telegramReceiptFile)&&item.paymentActor?.id){
    notice={kind:'sender-receipt',id:'sender-receipt:'+item.id+':'+item.paidAt,
      sender:String(item.paymentActor.id),owner:item.owner.name,amount:formatPaymentAmount(item),
      confirmation:'deal:'+item.id,
      ...(receipt?{cabinetReceipt:item.id+':sender:'+item.paidAt}:{fromChat:item.payer.chatId,fromMessage:item.receiptMessageId})};
  }
  const receiver=receipt&&notice?.kind==='sender-receipt'&&item.owner.type==='club' ? {
    kind:'receiver-receipt',id:'receiver-receipt:'+item.id+':'+item.paidAt,
    itemId:item.id,paidAt:item.paidAt,clubId:item.owner.id,payer:item.payer.name,
    amount:notice.amount,cabinetReceipt:notice.cabinetReceipt
  } : null;
  const before=originalPayment.get(original);
  if(!before)throw Error('Нет исходной версии заявки');
  if(!notice&&item.owner?.type==='club'&&item.paymentReportedAt&&!JSON.parse(before).paymentReportedAt){
    notice={kind:'without-receipt',id:'without-receipt:'+item.id+':'+item.paymentReportedAt,
      itemId:item.id,clubId:item.owner.id,payer:item.payer.name,amount:formatPaymentAmount(item)};
  }
  if(!item.paymentReportedAt&&['claimed','awaiting_receipt'].includes(item.status)&&!item.claimExpiresAt&&item.claimedAt)item.claimExpiresAt=Date.parse(item.claimedAt)+PAYMENT_CLAIM_TTL_MS;
  const ownerEvent=require('../club-deal-owner-updates').serialize(JSON.parse(before),item,notice,formatPaymentAmount(item));
  const after=JSON.stringify(item);
  const result=await redisPipeline([['EVAL',`
    if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end
    if ARGV[7]~='' then
      local due='poker21:financial-outbox:due'
      local kind=redis.call('TYPE',due).ok
      if kind~='none' and kind~='zset' then return redis.error_reply('Invalid outbox') end
      redis.call('SET','poker21:financial-outbox:'..ARGV[7],ARGV[8])
      redis.call('ZADD',due,0,ARGV[7])
      if ARGV[9]~='' then
        redis.call('SET','poker21:financial-outbox:'..ARGV[9],ARGV[10])
        redis.call('ZADD',due,0,ARGV[9])
      end
    end
    if ARGV[3]=='open' then redis.call('DEL',KEYS[2]) end
    if ARGV[3]=='claimed' or ARGV[3]=='awaiting_receipt' then redis.call('SET',KEYS[2],ARGV[4],'EX',ARGV[5]) end
    if ARGV[6]~='' then
      redis.call('SET',KEYS[3],ARGV[6])
      if ARGV[7]~='' then
        local notice=cjson.decode(ARGV[8])
        if notice.cabinetReceipt then redis.call('SET','poker21:cabinet-receipt:'..notice.cabinetReceipt,ARGV[6],'EX',604800) end
      end
    end
    ${require('../club-deal-owner-updates').enqueueLua}
    redis.call('SET',KEYS[1],ARGV[2])
    ${require('../published-offer-status').enqueueLua("cjson.decode(ARGV[2])")}
    return 1
  `,3,paymentDetailsKey(item.id),paymentDetailsClaimKey(item.id),cabinetReceiptKey(item.id),before,after,item.status,String(item.payer?.chatId||''),Math.max(1,Math.ceil(((item.claimExpiresAt||Date.parse(item.claimedAt)+PAYMENT_CLAIM_TTL_MS)-Date.now())/1000))||PAYMENT_CLAIM_TTL_SECONDS,receipt,notice?.id||'',notice?JSON.stringify(notice):'',receiver?.id||'',receiver?JSON.stringify(receiver):'',ownerEvent]],{context:'payment-details.transition'});
  if(Number(result?.[0]?.result)!==1)throw Object.assign(Error('Статус заявки изменился. Обновите список.'),{status:409});
  originalPayment.set(item,after);markRequisitesChanged();
  if(item.status==='open' && ownerEvent){
    await drainFinancialOutbox({eventId:JSON.parse(ownerEvent).id}).catch(error=>console.error('booking-release notification failed',error.message));
  }
  if(['without-receipt','receipt-required'].includes(notice?.kind))await drainFinancialOutbox({eventId:notice.id}).catch(error=>console.error('receipt-decision',error.message));
  if(receiver)await Promise.all([receiver.id,notice.id].map(eventId=>drainFinancialOutbox({eventId}).catch(error=>console.error('receipt-delivery',error.message))));
  await dispatchOfferStatus(item.publicationId||item.id);return true;
}
function cabinetReceiptKey(id){return 'poker21:cabinet-receipt:'+id;}
async function reopenExpiredPaymentDetails(item) {
  if (!item || item.paymentReportedAt || !["claimed", "awaiting_receipt"].includes(item.status) || !item.claimedAt) return item;
  const claimedAt = new Date(item.claimedAt).getTime();
  if (!Number.isFinite(claimedAt) || Date.now() < (item.claimExpiresAt||claimedAt+PAYMENT_CLAIM_TTL_MS)) return item;
  const reopened = { ...item, status: "open", expiredBookingAt:item.claimExpiresAt||claimedAt+PAYMENT_CLAIM_TTL_MS, reopenedAt: new Date().toISOString() };
  delete reopened.payer;
  delete reopened.bookingActor;
  delete reopened.claimedAt;
  await savePaymentDetails(reopened,item);
  return reopened;
}

async function refreshDueBookings(){
  const key='poker21:booking-deadlines';
  const [due]=await redisPipeline([['ZRANGEBYSCORE',key,'-inf',Date.now(),'WITHSCORES','LIMIT',0,50]],{context:'booking.deadlines'});
  const values=due.result||[];
  for(let i=0;i<values.length;i+=2){
    const id=values[i],score=values[i+1];
    const [row]=await redisPipeline([['GET',paymentDetailsKey(id)]],{context:'booking.expiry'});
    if(row.result)await reopenExpiredPaymentDetails(readPayment(row.result));
    await redisPipeline([['EVAL',"if redis.call('ZSCORE',KEYS[1],ARGV[1])==ARGV[2] then return redis.call('ZREM',KEYS[1],ARGV[1]) end return 0",1,key,id,String(score)]],{context:'booking.expiry.ack'});
  }
};

async function listPaymentDetails() {
  const index = await redisPipeline([["LRANGE", PAYMENT_DETAILS_INDEX_KEY, "0", "99"]], { context: "telegram-report.payment-details.index", timeoutMs: 2000 });
  const ids = Array.isArray(index?.[0]?.result) ? [...new Set(index[0].result.map(String))] : [];
  if (!ids.length) return [];
  const result = await redisPipeline(ids.map((id) => ["GET", paymentDetailsKey(id)]), { context: "telegram-report.payment-details.list", timeoutMs: 3000 });
  const items = result.map((row) => { try { return readPayment(String(row?.result || "")); } catch (_) { return null; } }).filter(Boolean);
  return Promise.all(items.map(reopenExpiredPaymentDetails));
}

function isBalanceHistoryCommand(text) {
  return /^\/(?:история(?:@[A-Za-z0-9_]+)?\s+переводов|история_переводов(?:@[A-Za-z0-9_]+)?)\s*$/iu.test(String(text || "").trim());
}

async function getChatBalance(chatId, historyLimit = 3) {
  if (isRedisConfigured()) {
    await mergeSharedLedger(chatId,redisPipeline);
    const historyEnd = historyLimit === 0 ? 499 : Math.min(499, Math.max(1, Number(historyLimit) || 3) - 1);
    const result = await redisPipeline([
      ["GET", chatBalanceKey(chatId)],
      ["GET", chatBalanceUsdKey(chatId)],
      ["GET", paymentBalanceKey(chatId)],
      ["GET", paymentBalanceUsdKey(chatId)],
      ...(historyLimit < 0 ? [] : [["LRANGE", chatBalanceHistoryKey(chatId), "0", String(historyEnd)]]),
    ], { context: "telegram-report.chat-balance.get", timeoutMs: 2000 });
    const raw = result?.[0]?.result;
    const usdRaw = result?.[1]?.result;
    const paymentRaw = result?.[2]?.result;
    const paymentUsdRaw = result?.[3]?.result;
    const historyRows = Array.isArray(result?.[4]?.result) ? [...result[4].result] : [];
    if (historyLimit === 0 && historyRows.length === 500) {
      for (let offset = 500; ; offset += 500) {
        const page = await redisPipeline([["LRANGE", chatBalanceHistoryKey(chatId), String(offset), String(offset + 499)]], { context: "chat-balance.history.page", timeoutMs: 2000 });
        const entries = Array.isArray(page?.[0]?.result) ? page[0].result : [];
        historyRows.push(...entries);
        if (entries.length < 500) break;
      }
    }
    const history = historyRows.map(item => { try { return JSON.parse(String(item)); } catch (_) { return null; } }).filter(Boolean);
    return {
      cents: raw == null ? null : Number(raw),
      usdCents: usdRaw == null ? null : Number(usdRaw),
      paymentCents: Number(paymentRaw || 0),
      paymentUsdCents: Number(paymentUsdRaw || 0),
      history,
    };
  }
  const balance = chatBalances.get(String(chatId)) || { cents: null, usdCents: null, history: [] };
  return { paymentCents: 0, paymentUsdCents: 0, ...balance, history: historyLimit === 0 ? balance.history : balance.history.slice(0, Math.max(0, Number(historyLimit) || 0)) };
}

async function changeChatBalance(chatId, command, user, binding) {
    await mergeSharedLedger(chatId,redisPipeline);
  const timestamp = new Date().toISOString();
  const actor = user?.username ? `@${user.username}` : [user?.first_name, user?.last_name].filter(Boolean).join(" ") || String(user?.id || "администратор");
  if (isRedisConfigured()) {
    const operations = [];
    for (const [currency, change, key] of [["rub", command.rub, chatBalanceKey(chatId)], ["usd", command.usd, chatBalanceUsdKey(chatId)]]) {
      if (!change) continue;
      operations.push({ currency, change, command: [change.action === "adjust" ? "INCRBY" : "SET", key, String(change.cents)] });
    }
    const result = await redisPipeline(operations.map((item) => item.command), { context: "telegram-report.chat-balance.change", timeoutMs: 2000 });
    const values = {};
    operations.forEach((item, index) => { values[item.currency] = item.change.action === "adjust" ? Number(result?.[index]?.result) : item.change.cents; });
    if (operations.some((item, index) => item.change.action === "set" && result?.[index]?.result !== "OK")) return null;
    const current = await getChatBalance(chatId);
    const cents = values.rub ?? current.cents;
    const usdCents = values.usd ?? current.usdCents;
    const balanceEntry = { rub: command.rub, usd: command.usd, cents, usdCents, actor, timestamp, comment: command.comment || "" };
    const entry = JSON.stringify(balanceEntry);
    const operation = JSON.stringify({
      ...balanceEntry,
      chatId: String(chatId),
      type: binding?.type === "union" ? "union" : "club",
      name: binding?.type === "union" ? binding.league : binding?.club,
    });
    await redisPipeline([
      ["LPUSH", chatBalanceHistoryKey(chatId), entry],
      ["LPUSH", UNRECORDED_BALANCE_OPERATIONS_KEY, operation],
    ], { context: "telegram-report.chat-balance.history", timeoutMs: 2000 });
    await refreshMenu(chatId, telegram);
    return { cents, usdCents, paymentCents: current.paymentCents, actor, timestamp, comment: command.comment || "" };
  }
  if (!allowEphemeralClubBindings()) return null;
  const current = chatBalances.get(String(chatId)) || { cents: null, usdCents: null, history: [] };
  const apply = (oldValue, change) => !change ? oldValue : change.action === "adjust" ? Number(oldValue || 0) + change.cents : change.cents;
  const cents = apply(current.cents, command.rub);
  const usdCents = apply(current.usdCents, command.usd);
  const entry = { rub: command.rub, usd: command.usd, cents, usdCents, actor, timestamp, comment: command.comment || "" };
  chatBalances.set(String(chatId), { cents, usdCents, history: [entry, ...current.history] });
  return { cents, usdCents, actor, timestamp, comment: command.comment || "" };
}

async function convertChatBalance(chatId, message, binding, { rate, toUsd }) {
  if (!isRedisConfigured()) throw new Error("Хранилище балансов недоступно.");
  await mergeSharedLedger(chatId, redisPipeline);
  const [whole, fraction = ""] = rate.split(".");
  const scaledRate = BigInt(whole + fraction.padEnd(4, "0"));
  const keys = [chatBalanceKey(chatId), chatBalanceUsdKey(chatId), chatBalanceHistoryKey(chatId),
    UNRECORDED_BALANCE_OPERATIONS_KEY, `poker21:usd-conversion:${chatId}:${message.message_id}`];
  const [rub, usd] = (await redisPipeline(keys.slice(0, 2).map(key => ["GET", key]))).map(row => Number(row.result || 0));
  if (![rub, usd].every(Number.isSafeInteger)) throw new Error("Некорректный остаток.");
  const source = toUsd ? rub : usd;
  const numerator = toUsd ? 10000n : scaledRate;
  const denominator = toUsd ? scaledRate : 10000n;
  const delta = Math.sign(source) * Number((BigInt(Math.abs(source)) * numerator + denominator / 2n) / denominator);
  const cents = toUsd ? 0 : rub + delta;
  const usdCents = toUsd ? usd + delta : 0;
  if (![delta, cents, usdCents].every(Number.isSafeInteger)) throw new Error("Сумма слишком велика.");
  if (source && !delta) return "Сумма слишком мала для перевода по этому курсу. Баланс не изменён.";
  const entry = { rub: { action: "adjust", cents: toUsd ? -rub : delta }, usd: { action: "adjust", cents: toUsd ? delta : -usd },
    cents, usdCents, actor: message.from.username ? "@" + message.from.username : String(message.from.id),
    timestamp: new Date().toISOString(), comment: "Пересчёт " + (toUsd ? "RUB в USD" : "USD в RUB") + " по курсу " + rate };
  const operation = { ...entry, chatId: String(chatId), type: binding.type, name: binding.league || binding.club };
  const script = `
    if redis.call('EXISTS',KEYS[5]) == 1 then return 'duplicate' end
    if tonumber(redis.call('GET',KEYS[1]) or '0') ~= tonumber(ARGV[1]) or
       tonumber(redis.call('GET',KEYS[2]) or '0') ~= tonumber(ARGV[2]) then return 'changed' end
    if ARGV[7] == '0' then return 'empty' end
    for i=3,4 do
      local t=redis.call('TYPE',KEYS[i]).ok
      if t ~= 'none' and t ~= 'list' then return 'storage' end
    end
    redis.call('SET',KEYS[1],ARGV[3])
    redis.call('SET',KEYS[2],ARGV[6])
    redis.call('LPUSH',KEYS[3],ARGV[4])
    redis.call('LPUSH',KEYS[4],ARGV[5])
    redis.call('SET',KEYS[5],'1')
    return 'ok'`;
  const result = await redisPipeline([["EVAL", script, keys.length, ...keys, String(rub), String(usd),
    String(cents), JSON.stringify(entry), JSON.stringify(operation), String(usdCents), String(source)]]);
  const status = result?.[0]?.result;
  if (status === "duplicate") return "Этот пересчёт уже выполнен.";
  if (status === "empty") return toUsd ? "Рублёвый баланс уже равен нулю." : "Долларовый баланс уже равен нулю.";
  if (status === "changed") return "Баланс изменился во время пересчёта. Повторите команду.";
  if (status !== "ok") throw new Error("Не удалось сохранить пересчёт.");
  await refreshMenu(chatId, telegram);
  return `Пересчёт по курсу ${rate} ₽/$: ${formatBalanceAmount(source, toUsd ? "₽" : "$")} → ${formatBalanceAmount(delta, toUsd ? "$" : "₽")}.\nОсновной баланс: ${formatBalanceAmount(cents, "₽")}\nОсновной баланс: ${formatBalanceAmount(usdCents, "$")}`;
}

function reducedBalanceValues(balance, rate) {
  const zeroSmallRemainder = (values) => ({
    cents: Math.abs(values.cents) <= 5000 ? 0 : values.cents,
    usdCents: Math.abs(values.usdCents) * rate <= 5000 ? 0 : values.usdCents,
  });
  const rub = Number(balance?.cents || 0);
  const usd = Number(balance?.usdCents || 0);
  if (!rub || !usd || Math.sign(rub) === Math.sign(usd)) return null;
  const rubAbs = Math.abs(rub);
  const usdAbs = Math.abs(usd);
  const usdInRubCents = Math.round(usdAbs * rate);
  if (rubAbs >= usdInRubCents) {
    return zeroSmallRemainder({ cents: Math.sign(rub) * (rubAbs - usdInRubCents), usdCents: 0 });
  }
  const rubInUsdCents = Math.min(usdAbs, Math.round(rubAbs / rate));
  return zeroSmallRemainder({ cents: 0, usdCents: Math.sign(usd) * (usdAbs - rubInUsdCents) });
}

async function getClubBinding(chatId) {
  if (isRedisConfigured()) {
    const result = await redisPipeline([["GET", clubBindingKey(chatId)]], { context: "telegram-report.club-binding.get", timeoutMs: 2000 });
    const raw = result?.[0]?.result;
    if (raw) {
      try {
        const binding = JSON.parse(String(raw));
        clubChatBindings.set(String(chatId), binding);
        return binding;
      } catch (_) {}
    }
  }
  return allowEphemeralClubBindings() ? clubChatBindings.get(String(chatId)) || null : null;
}

async function getPulseBinding(chatId) {
  if (isAntiregReportChat(chatId)) {
    return { type: "union", leagueId: "184691", league: "Anti-Reg", system: true };
  }
  return getClubBinding(chatId);
}

async function setClubBinding(chatId, binding) {
  // Главные отчётные группы являются общей бухгалтерией и никогда не должны
  // переходить в режим отдельного клуба или союза.
  if (isMainReportChat(chatId)) return false;
  if (!isRedisConfigured()) {
    if (!allowEphemeralClubBindings()) return false;
    clubChatBindings.set(String(chatId), binding);
    return true;
  }
  const result = await redisPipeline([["SET", clubBindingKey(chatId), JSON.stringify(binding)]], { context: "telegram-report.club-binding.set", timeoutMs: 2000 });
  const saved = Boolean(result?.[0]?.result === "OK");
  if (saved) clubChatBindings.set(String(chatId), binding);
  return saved;
}

async function deleteClubBinding(chatId) {
  if (!isRedisConfigured()) {
    if (!allowEphemeralClubBindings()) return false;
    clubChatBindings.delete(String(chatId));
    return true;
  }
  const result = await redisPipeline([["DEL", clubBindingKey(chatId)]], { context: "telegram-report.club-binding.delete", timeoutMs: 2000 });
  const deleted = Boolean(result?.[0]?.result);
  if (deleted) clubChatBindings.delete(String(chatId));
  return deleted;
}

function parseClubBindingCommand(text) {
  const match = String(text || "").trim().match(/^\/(?:привязать|bind)(?:@[A-Za-z0-9_]+)?\s+(?:(клуб|союз)\s+)?(.+?)\s*$/iu);
  return match ? {
    type: match[1] ? (match[1].toLowerCase() === "союз" ? "union" : "club") : null,
    query: match[2].trim(),
  } : null;
}

function parseManualClubCommand(text) {
  const match = String(text || "").trim().match(/^\/(?:создать(?:_|\s+)клуб|create(?:_|\s+)club)(?:@[A-Za-z0-9_]+)?\s+(.+?)\s*$/iu);
  if (!match) return null;
  const name = match[1].trim();
  return name.length >= 2 && name.length <= 80 ? name : "";
}

function isClubUnbindCommand(text) {
  return /^\/(?:отвязать|unbind)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isBindingStatusCommand(text) {
  return /^\/(?:привязка|binding)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isCurrentClubCommand(text) {
  return /^\/(?:мой\s+клуб|клуб|союз|club|union|отчет|отчёт|report)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isReportsMenuCommand(text) {
  return /^\/(?:отчеты|отчёты|reports)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

async function claimClubBroadcast(update, message) {
  const key = update.update_id != null
    ? `update:${update.update_id}`
    : `message:${message.chat.id}:${message.message_id}`;
  if (isRedisConfigured()) {
    const result = await redisPipeline(
      [["SET", `poker21:telegram-report:clubs:${key}`, "1", "NX", "EX", "3600"]],
      { context: "telegram-report.club-broadcast-lock", timeoutMs: 2000 },
    );
    if (result && result[0]) return result[0].result === "OK";
  }
  const now = Date.now();
  for (const [storedKey, timestamp] of processedClubBroadcasts) {
    if (now - timestamp > 60 * 60 * 1000) processedClubBroadcasts.delete(storedKey);
  }
  if (processedClubBroadcasts.has(key)) return false;
  processedClubBroadcasts.set(key, now);
  return true;
}

function formatPercent(value) {
  return Number(value).toLocaleString("ru-RU", { maximumFractionDigits: 2 });
}

function reportWithServicePercent(report, servicePercent) {
  const metrics = { ...(report.metrics || {}) };
  const oldService = Number(metrics.service || 0);
  const newService = Math.round((-Number(metrics.commission || 0) * servicePercent / 100) * 100) / 100;
  metrics.service = newService;
  return {
    ...report,
    metrics,
    total: Math.round((Number(report.total || 0) - oldService + newService) * 100) / 100,
  };
}

function parseShortPeriod(text) {
  const match = String(text || "").trim().match(
    /^\/(?:отчет|отчёт|report)(?:@[A-Za-z0-9_]+)?\s+(\d{1,2})\.(\d{1,2})\s*[-–—]\s*(\d{1,2})\.(\d{1,2})$/iu
  );
  if (!match) return null;
  return {
    startDay: Number(match[1]),
    startMonth: Number(match[2]),
    endDay: Number(match[3]),
    endMonth: Number(match[4]),
  };
}

function isoDateFromUtc(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function localTodayUtc() {
  const now = process.env.REPORT_NOW_ISO ? new Date(process.env.REPORT_NOW_ISO) : new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Novosibirsk",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return Date.UTC(Number(byType.year), Number(byType.month) - 1, Number(byType.day));
}

function calendarWeekPeriod(weeksBack) {
  const today = localTodayUtc();
  const dayFromMonday = (new Date(today).getUTCDay() + 6) % 7;
  const start = today - (dayFromMonday + weeksBack * 7) * 86400000;
  return { startDate: isoDateFromUtc(start), endDate: isoDateFromUtc(start + 6 * 86400000) };
}

function previousMonthPeriod() {
  const today = new Date(localTodayUtc());
  const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1);
  const end = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0);
  return { startDate: isoDateFromUtc(start), endDate: isoDateFromUtc(end), title: "прошлый календарный месяц" };
}

function latestSeasonPeriod(seasonName) {
  const configs = {
    весну: { month: 2, endMonth: 4, label: "весна" },
    лето: { month: 5, endMonth: 7, label: "лето" },
    осень: { month: 8, endMonth: 10, label: "осень" },
    зиму: { month: 11, endMonth: 1, label: "зима", crossesYear: true },
  };
  const config = configs[seasonName];
  const today = new Date(localTodayUtc());
  let year = today.getUTCFullYear();
  let start = Date.UTC(year, config.month, 1);
  if (start > today.getTime()) {
    year -= 1;
    start = Date.UTC(year, config.month, 1);
  }
  const endYear = config.crossesYear ? year + 1 : year;
  const end = Date.UTC(endYear, config.endMonth + 1, 0);
  return { startDate: isoDateFromUtc(start), endDate: isoDateFromUtc(end), title: `${config.label} ${year}${config.crossesYear ? `–${year + 1}` : ""}` };
}

function previousWeeksPeriod(count) {
  const oldest = calendarWeekPeriod(count);
  const newest = calendarWeekPeriod(1);
  const title = count === 1
    ? "1 предыдущую календарную неделю"
    : `${count} предыдущих календарных ${[2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? "недели" : "недель"}`;
  return { startDate: oldest.startDate, endDate: newest.endDate, title };
}

function displayIso(isoDate, withYear = true) {
  const { year, month, day } = dateParts(isoDate);
  return `${String(day).padStart(2, "0")}.${String(month).padStart(2, "0")}${withYear ? `.${year}` : ""}`;
}

function reportPeriodLine(data = latestUnionData) {
  const source = data?.jackpot || data?.directory || data?.leagueReports || data?.clubReports || {};
  return `<b>Период: ${displayIso(source.startDate)}–${displayIso(source.endDate)}</b>`;
}

function formatRub(value) {
  return `${Number(value || 0).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₽`;
}

function isRakeSummaryCommand(text) {
  return /^\/клубы(?:@[A-Za-z0-9_]+)?\s+рейк\s*$/iu.test(String(text || "").trim());
}

function parseUnionPeriodSuffix(text) {
  const match = String(text || "").trim().match(/\s+(\d{1,2})\.(\d{1,2})\s*[-–—]\s*(\d{1,2})\.(\d{1,2})\s*$/u);
  if (!match) return { text: String(text || "").trim(), data: latestUnionData, requested: false };
  const [, startDay, startMonth, endDay, endMonth] = match;
  const periods = Array.isArray(unionPeriods.periods) ? unionPeriods.periods : [];
  const data = periods.find((row) => {
    const start = dateParts(row.startDate);
    const end = dateParts(row.endDate);
    return start.day === Number(startDay) && start.month === Number(startMonth) && end.day === Number(endDay) && end.month === Number(endMonth);
  });
  return { text: String(text || "").slice(0, match.index).trim(), data: data || null, requested: true, label: `${startDay}.${startMonth}-${endDay}.${endMonth}` };
}

function isPeriodCommand(text) {
  return /^\/(?:период|period)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

async function sendPeriod(chatId, messageId, selection) {
  const periods = Array.isArray(unionPeriods.periods) ? unionPeriods.periods : [];
  const lines = selection.requested && selection.data
    ? [
        "<b>Период найден</b>",
        `<b>${displayIso(selection.data.startDate)}–${displayIso(selection.data.endDate)}</b>`,
        "",
        `Например: <code>/игры ${selection.label}</code>`,
        `<code>/клуб Два Туза ${selection.label}</code>`,
        `<code>/игрок Waaar ${selection.label}</code>`,
      ]
    : [
        "<b>Доступные периоды</b>",
        "",
        ...periods.map((row) => `${displayIso(row.startDate)}–${displayIso(row.endDate)}`),
        "",
        "Без периода показывается последняя загруженная неделя.",
      ];
  const sent = await telegram("sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML", reply_to_message_id: messageId });
  return Boolean(sent.ok);
}

function isCommandsCommand(text) {
  return /^\/(?:команды|commands|help)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isOverlaysCommand(text) {
  return /^\/(?:оверлеи|overlays)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isGamesCommand(text) {
  return /^\/(?:игры|games)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isJackpotCommand(text) {
  return /^\/(?:джекпот|jackpot)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isCalculationsCommand(text) {
  return /^\/(?:расчеты|расчёты|calculations)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isUnionsCommand(text) {
  return /^\/(?:союзы|unions)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isUnionTotalsCommand(text) {
  return /^\/(?:союзы|unions)(?:@[A-Za-z0-9_]+)?\s+(?:итого|total)\s*$/iu.test(String(text || "").trim());
}

function isClubsCommand(text) {
  return /^\/(?:клубы|clubs)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isBoundUnionClubsCommand(text) {
  return /^\/(?:клубы_союза|union_clubs)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function parseLiveTablesCommand(text) {
  if (/^\/?столы(?:@[A-Za-z0-9_]+)?\s+сейчас\s*$/iu.test(String(text || "").trim())) return "tables";
  const match = String(text || "").trim().match(/^\/(онлайн|online|столы|tables)(?:@[A-Za-z0-9_]+)?\s*$/iu);
  if (!match) return null;
  return /^(?:столы|tables)$/iu.test(match[1]) ? "tables" : "online";
}

function isClubTotalsCommand(text) {
  return /^\/(?:клубы|clubs)(?:@[A-Za-z0-9_]+)?\s+(?:итого|total)\s*$/iu.test(String(text || "").trim());
}

function isChineseCommand(text) {
  return /^\/(?:китайцы|chinese)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isShareCommand(text) {
  return /^\/(?:доля|share)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isDiamondSalesCommand(text) {
  return /^\/(?:алмазы|diamonds)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isRomanTotalCommand(text) {
  return /^\/итого(?:@[A-Za-z0-9_]+)?\s+роман\s*$/iu.test(String(text || "").trim());
}

function parseRomanAmountInput(text) {
  const match = String(text || "").trim().match(/^\+?([\d\s\u00a0\u202f]+(?:[.,]\d{1,2})?)\s*(?:р|руб(?:лей|ля|ль)?|₽)?\s*$/iu);
  if (!match) return null;
  const value = Number(match[1].replace(/[\s\u00a0\u202f]/g, "").replace(",", "."));
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100);
}

function isOverviewCommand(text) {
  return /^\/(?:сводка|summary)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isLeaderboardsCommand(text) {
  return /^\/лидерборды(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

async function sendLeaderboardRewards(chatId, messageId, data = latestUnionData) {
  const rewards = data.leaderboardRewards;
  const header = `<b>Выплаты за лидерборды</b>\n${reportPeriodLine(data)}`;
  if (!rewards?.available) {
    const sent = await telegram("sendMessage", { chat_id: chatId, text: `${header}\n\nДанные о выплатах за эту неделю не загружены.`, parse_mode: "HTML", reply_to_message_id: messageId });
    return Boolean(sent.ok);
  }
  const clubsByPlayer = new Map();
  for (const league of data.leaguePlayerTops?.leagues || []) {
    for (const club of league.clubs || []) {
      for (const player of club.playerRows || []) {
        const id = String(player.playerId);
        if (!clubsByPlayer.has(id)) clubsByPlayer.set(id, new Map());
        const label = String(league.leagueId) === "184691" ? club.club : `${club.club} — союз ${league.league || league.leagueId}`;
        clubsByPlayer.get(id).set(`${league.leagueId}:${club.clubId || club.club}`, label);
      }
    }
  }
  const groups = new Map();
  for (const board of rewards.leaderboards || []) {
    for (const row of board.payouts) {
      const candidates = clubsByPlayer.get(String(row.playerId));
      const resolved = candidates?.size === 1 ? [...candidates.entries()][0] : null;
      const clubId = resolved?.[0] || "unresolved";
      const clubName = resolved?.[1] || "Клуб не определён";
      if (!groups.has(clubId)) groups.set(clubId, { club: clubName, totalCents: 0, players: new Map() });
      const group = groups.get(clubId);
      const id = String(row.playerId);
      if (!group.players.has(id)) group.players.set(id, { id, nick: row.nick, totalCents: 0, payouts: [], candidates });
      const player = group.players.get(id);
      const cents = Math.round(row.reward * 100);
      group.totalCents += cents;
      player.totalCents += cents;
      player.payouts.push({ date: board.endsAt.slice(0, 10), rank: row.rank, reward: row.reward });
    }
  }
  const sections = [];
  for (const group of [...groups.values()].sort((a, b) => a.club.localeCompare(b.club, "ru"))) {
    sections.push(`<b>${escapeTelegramHtml(group.club)} — ${formatRake(group.totalCents / 100)} ₽</b>`);
    for (const player of [...group.players.values()].sort((a, b) => a.nick.localeCompare(b.nick, "ru") || a.id.localeCompare(b.id))) {
      sections.push([
        `<b>${escapeTelegramHtml(player.nick)}</b> (${player.id}) — ${formatRake(player.totalCents / 100)} ₽`,
        `Клуб: ${escapeTelegramHtml(group.club)}`,
        ...(group.club === "Клуб не определён" && player.candidates?.size
          ? [`В статистике: ${[...player.candidates.values()].map(escapeTelegramHtml).join(", ")}`] : []),
        ...player.payouts.sort((a, b) => a.date.localeCompare(b.date) || a.rank - b.rank)
          .map((payout) => `${displayIso(payout.date, false)}, ${payout.rank}-е место — ${formatRake(payout.reward)} ₽`),
      ].join("\n"));
    }
  }
  sections.push(`<b>Всего: ${formatRake(rewards.total)} ₽</b>\nВыплат: ${rewards.payoutCount} · лидербордов: ${rewards.leaderboards.length}\nВыплаты: Club Rankings, Reward. Клубы: статистика суперюниона за эту неделю. Даты — по завершению лидербордов.`);
  let chunk = header;
  let sent = true;
  for (const section of sections) {
    if (chunk.length + section.length > 3500) {
      const result = await telegram("sendMessage", { chat_id: chatId, text: chunk, parse_mode: "HTML", reply_to_message_id: messageId });
      sent = sent && Boolean(result.ok);
      chunk = header;
    }
    chunk += `\n\n${section}`;
  }
  const result = await telegram("sendMessage", { chat_id: chatId, text: chunk, parse_mode: "HTML", reply_to_message_id: messageId });
  return sent && Boolean(result.ok);
}

function isKickbacksCommand(text) {
  return /^\/(?:откаты|kickbacks)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isBalancesCommand(text) {
  return /^\/балансы(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isTransferBalancesCommand(text) {
  return /^\/переводы(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isRequisiteBalancesCommand(text) {
  return /^\/балансы?(?:@[A-Za-z0-9_]+)?\s+реквизит(?:ы|ов)\s*$/iu.test(String(text || "").trim());
}

function isRecordBalancesCommand(text) {
  return /^\/записать(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isActivityCommand(text) {
  return /^\/(?:активность|activity)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isPulseCommand(text) {
  return /^\/(?:пульс|pulse)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isClubPlayersMenuCommand(text) {
  return /^\/(?:игроки(?:\s+|_)клуба|club_players)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isClubRaceCommand(text) {
  return /^\/(?:гонка(?:\s+|_)клубов|club_race)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function isClubAnalysisCommand(text) {
  return /^\/(?:разбор(?:\s+|_)(?:клуба|союза)|club_analysis|union_analysis)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function formatInteger(value) {
  return Number(value || 0).toLocaleString("ru-RU", { maximumFractionDigits: 0 });
}

function formatActivityTop(title, rows, field, formatter, nameField = "club") {
  return [
    "",
    `<b>${title}</b>`,
    ...(Array.isArray(rows) ? rows : []).map((row, index) => `${index + 1}. ${escapeTelegramHtml(row[nameField])} — ${formatter(row[field])}`),
  ];
}

function getActivityClubs(data) {
  if (Array.isArray(data.activity?.clubs)) return data.activity.clubs;
  const memberIds = new Set((data.memberRake?.clubs || []).map((row) => String(row.clubId)));
  const knownActivity = new Map();
  for (const key of ["topPlayers", "topHands", "topRakePerPlayer"]) {
    for (const row of data.activity?.[key] || []) knownActivity.set(String(row.clubId), { ...knownActivity.get(String(row.clubId)), ...row });
  }
  return (data.directory?.clubs || []).filter((club) => memberIds.has(String(club.id))).map((club) => {
    const known = knownActivity.get(String(club.id)) || {};
    const activePlayers = known.activePlayers ?? (club.playerRows || []).filter((player) =>
      Number(player.winnings || 0) || Number(player.rake || 0) || Number(player.insurance || 0)
    ).length;
    const rake = Number(club.rake || 0);
    return { club: club.name, clubId: club.id, activePlayers, hands: Number(club.hands || 0), rake,
      rakePerPlayer: activePlayers ? rake / activePlayers : 0 };
  });
}

function getActivityLeagues(data) {
  if (Array.isArray(data.activity?.leagues)) return data.activity.leagues;
  const rows = (data.leaguePlayerTops?.leagues || []).map((league) => {
    const activePlayers = (league.players || []).filter((player) =>
      Number(player.rake || 0) || Number(player.winnings || 0) || Number(player.insurance || 0) ||
      Number(player.jackpotFee || 0) || Number(player.jackpotPayout || 0)
    ).length;
    const rake = (league.players || []).reduce((sum, player) => sum + Number(player.rake || 0), 0);
    return { league: league.league, leagueId: league.leagueId, activePlayers, rake,
      rakePerPlayer: activePlayers ? rake / activePlayers : 0 };
  });
  const known = new Set(rows.map((row) => String(row.leagueId || row.league).toLocaleLowerCase("ru")));
  for (const report of data.leagueReports?.reports || []) {
    const key = String(report.leagueId || report.league).toLocaleLowerCase("ru");
    if (!known.has(key)) rows.push({ league: report.league, leagueId: report.leagueId, activePlayers: 0, rake: 0, rakePerPlayer: 0 });
  }
  return rows;
}

async function sendActivity(chatId, messageId, data = latestUnionData) {
  const unionActivitySummary = data.activity;
  const clubs = getActivityClubs(data);
  const leagues = getActivityLeagues(data);
  const sortedLeaguesByPlayers = [...leagues].sort((a, b) => b.activePlayers - a.activePlayers || a.league.localeCompare(b.league, "ru"));
  const sortedLeaguesByRake = [...leagues].sort((a, b) => b.rakePerPlayer - a.rakePerPlayer || a.league.localeCompare(b.league, "ru"));
  const sortedClubsByPlayers = [...clubs].sort((a, b) => b.activePlayers - a.activePlayers || a.club.localeCompare(b.club, "ru"));
  const sortedClubsByHands = [...clubs].sort((a, b) => b.hands - a.hands || a.club.localeCompare(b.club, "ru"));
  const sortedClubsByRake = [...clubs].sort((a, b) => b.rakePerPlayer - a.rakePerPlayer || a.club.localeCompare(b.club, "ru"));
  const lines = [
    "Активность союзов и клубов",
    `<b>Период: ${displayIso(unionActivitySummary.startDate)}–${displayIso(unionActivitySummary.endDate)}</b>`,
    "",
    "<b>Общая статистика по союзам</b>",
    `Всего союзов: ${formatInteger(leagues.length)}`,
    `Активных союзов: ${formatInteger(leagues.filter((row) => row.activePlayers || row.rake).length)}`,
    `Активных игроков: ${formatInteger(leagues.reduce((sum, row) => sum + Number(row.activePlayers || 0), 0))}`,
    ...formatActivityTop("Союзы по активным игрокам", sortedLeaguesByPlayers, "activePlayers", formatInteger, "league"),
    ...formatActivityTop("Союзы по рейку на игрока", sortedLeaguesByRake, "rakePerPlayer", formatRake, "league"),
    "",
    "<b>Клубы союза Anti-Reg</b>",
    `Всего клубов: ${formatInteger(clubs.length)}`,
    `Активных клубов: ${formatInteger(unionActivitySummary.activeClubs)}`,
    `Активных игроков: ${formatInteger(unionActivitySummary.activePlayers)}`,
    `Раздач: ${formatInteger(unionActivitySummary.hands)}`,
    ...formatActivityTop("Клубы по активным игрокам", sortedClubsByPlayers, "activePlayers", formatInteger),
    ...formatActivityTop("Клубы по раздачам", sortedClubsByHands, "hands", formatInteger),
    ...formatActivityTop("Клубы по рейку на игрока", sortedClubsByRake, "rakePerPlayer", formatRake),
  ];
  const chunks = [];
  let chunk = "";
  for (const line of lines) {
    const candidate = chunk ? `${chunk}\n${line}` : line;
    if (candidate.length > 3900 && chunk) {
      chunks.push(chunk);
      chunk = line;
    } else {
      chunk = candidate;
    }
  }
  if (chunk) chunks.push(chunk);
  let allSent = chunks.length > 0;
  for (const [index, text] of chunks.entries()) {
    const sent = await telegram("sendMessage", {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      ...(index === 0 ? { reply_to_message_id: messageId } : {}),
    });
    allSent = allSent && Boolean(sent.ok);
  }
  return allSent;
}

async function sendBoundActivity(chatId, binding, messageId = null, editMessageId = null) {
  const target = editMessageId ? { message_id: editMessageId, reply_markup: { inline_keyboard: [[{ text: "⬅️ Игроки", callback_data: "pulse:players" }], [{ text: "↩️ Главное меню", callback_data: "pulse:menu" }]] } } : messageId ? { reply_to_message_id: messageId } : {};
  const period = insightPeriods()[0];
  const owner = binding.type === "union" ? binding.league : binding.club;
  if (!period) {
    const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", { chat_id: chatId, text: `Для «${escapeTelegramHtml(owner)}» пока нет данных активности.`, parse_mode: "HTML", ...target });
    return Boolean(sent.ok);
  }
  const rows = insightRowsForBinding(period, binding);
  const activeRows = rows.filter((row) => row.active);
  const lines = [
    `<b>Активность ${binding.type === "union" ? "союза" : "клуба"} — ${escapeTelegramHtml(owner)}</b>`,
    `<b>Период: ${displayIso(period.startDate)}–${displayIso(period.endDate)}</b>`,
    "",
    `Игроков в статистике: ${formatInteger(rows.length)}`,
    `Активных игроков: ${formatInteger(activeRows.length)}`,
    `Рейк: ${formatRake(activeRows.reduce((sum, row) => sum + Number(row.rake || 0), 0))}`,
    `Раздач: ${formatInteger(activeRows.reduce((sum, row) => sum + Number(row.hands || 0), 0))}`,
  ];
  if (binding.type === "union") {
    const metrics = insightPulseMetrics(period, binding);
    lines.push(`Активных клубов: ${formatInteger(metrics.activeClubs)}`);
  }
  const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    ...target,
  });
  return Boolean(sent.ok);
}

async function readPlayingTablesCached() {
  const now = Date.now();
  if (Array.isArray(playingTablesCache.tables) && playingTablesCache.expiresAt > now) return playingTablesCache.tables;
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 7000) : null;
  let response;
  try {
    response = await fetch(POKER21_TABLES_ENDPOINT, { signal: controller?.signal });
  } finally {
    if (timer) clearTimeout(timer);
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.ok || !Array.isArray(payload.tables)) {
    throw new Error(payload.error || `Poker21 tables HTTP ${response.status}`);
  }
  const tables = payload.tables;
  playingTablesCache = { tables, expiresAt: now + PLAYING_TABLES_CACHE_MS };
  return tables;
}

function formatCountWithNoun(value, one, few, many) {
  const count = Math.max(0, Math.round(Number(value || 0)));
  const mod100 = count % 100;
  const mod10 = count % 10;
  const noun = mod100 >= 11 && mod100 <= 14 ? many : mod10 === 1 ? one : mod10 >= 2 && mod10 <= 4 ? few : many;
  return `${formatInteger(count)} ${noun}`;
}

const liveTableOverlayNames = (unionPeriods.periods || []).flatMap(period => period.overlays?.tournaments || []);
let liveTableClassifierCache = null;
async function getLiveTableClassifier() {
  if (liveTableClassifierCache?.expiresAt > Date.now()) return liveTableClassifierCache.classify;
  const schedule = await getTournamentSchedule(ANTIREG_REPORT_CHAT_ID).catch(() => []);
  const classify = createClassifier({ report: liveTableReportTypes, overlays: [...liveTableOverlayNames, ...(unionOverlaySummary.tournaments || [])], schedule: [...DEFAULT_TOURNAMENT_SCHEDULE, ...schedule] });
  liveTableClassifierCache = { classify, expiresAt: Date.now() + 60000 };
  return classify;
}

// Resolve by Poker21 ID; the newest prepared report supplies the display nick.
let liveTableNicknames;
function liveTableNickname(id) {
  if (!liveTableNicknames) {
    liveTableNicknames = new Map();
    const sources = [latestUnionData, ...(unionPeriods.periods || [])]
      .filter(data => data?.directory)
      .sort((a, b) => String(b.directory.endDate || b.endDate || "").localeCompare(String(a.directory.endDate || a.endDate || "")));
    for (const data of sources) {
      for (const player of data.directory.players || []) {
        const key = String(player.id || player.playerId || "");
        const nick = String(player.nick || "").trim();
        if (key && nick && !liveTableNicknames.has(key)) liveTableNicknames.set(key, nick);
      }
    }
  }
  return liveTableNicknames.get(id) || "ник неизвестен";
}

function liveTableLabel(table, classify, allTables = []) {
  const value = (key) => escapeTelegramHtml(table[key] == null || table[key] === "" ? "—" : String(table[key]));
  if (classify(table).category === "tournaments") {
    const { normalizeName } = require("../live-table-classification");
    const baseName = row => normalizeName(row.deskName).replace(/\s+(?:table|стол)\s*\d+$/, "");
    const remainingPlayers = allTables.filter(row => String(row.leagueId) === String(table.leagueId)
      && String(row.unionId) === String(table.unionId) && baseName(row) === baseName(table)
      && row.playType === table.playType).reduce((sum, row) => sum + Number(row.playerCount || 0), 0);
    if (remainingPlayers === 0) return [
      `<b>${value("deskName")}</b>`,
      "👨 Игроков по API: 0 · статус запуска не указан.",
      "",
    ].join("\n");
    const details = tournamentDetails({...table, remainingPlayers});
    // Exact report aliases matched to the existing default schedule. Ambiguous aliases are omitted.
    const terms = String(table.leagueId) === "184691" ? {
      "dv rebuy": "Вход 800 ₽ · Гарантия 30 000 ₽",
      "мок": "Вход 300 ₽ · Гарантия 25 000 ₽",
      "magic chest": "Вход 50 ₽ · Гарантия 3 000 ₽",
      "free sat 2 ticke м": "Вход 1 ₽ · Гарантия 2 билета",
      "satellite 5 ticke": "Вход 80 ₽ · Гарантия 5 билетов по 800 ₽",
      "sat big boss": "Вход 250 ₽ · Гарантия 1 билет на 5 000 ₽",
      "нок": "Вход 1 000 ₽ · Гарантия 50 000 ₽",
      "tournament plo6": "Вход 100 ₽ · Гарантия 7 000 ₽",
      "rebuy evening": "Вход 800 ₽ · Гарантия 30 000 ₽",
      "energetiktournament": "Вход 200 ₽ · Гарантия 10 000 ₽",
      "турнир понедельника": "Вход 500 ₽ · Гарантия 170 000 ₽",
      "турнир вторника": "Вход 300 ₽ · Гарантия 150 000 ₽",
      "четверг мко": "Вход 300 ₽ · Гарантия 100 000 ₽",
      "пятница прогрессив": "Вход 500 ₽ · Гарантия 170 000 ₽",
    }[baseName(table)] : null;
    return [
      `<b>${value("deskName")}</b>${String(table.leagueId) === "184691" && ["dv rebuy", "мок"].includes(baseName(table)) ? " · 7-max" : ""}`,
      ...(terms ? [`✅ ${terms}`] : []),
      ...(details.length ? details : [`👨 Игроков в турнире ${remainingPlayers}.`]),
      `Блайнды сейчас: ${value("blindAnnotation")}`,
      "",
    ].join("\n");
  }
  const shortType = table.playType;
  const seated = [];
  for (let seat = 1; seat <= 9; seat += 1) {
    const rawId = table.pos && table.pos["pos" + seat];
    const id = rawId == null ? "" : String(rawId).trim();
    if (/^\d+$/.test(id) && !/^0+$/.test(id)) seated.push(`${seat}. <code>${escapeTelegramHtml(id)}</code> — ${escapeTelegramHtml(liveTableNickname(id))}`);
  }
  return [
    `<b>${value("deskName")}${table.blindAnnotation ? ` ${value("blindAnnotation")}р` : ""}</b>`,
    `<b>${escapeTelegramHtml(shortType)} · Игроков: ${value("playerCount")}</b>`,
    ...(seated.length ? ["Игроки · место / ID / ник:", ...seated] : []),
    "",
  ].join("\n");
}

function cashTableScope(table) {
  const league = String(table.leagueId || "0");
  const union = String(table.unionId || "0");
  if (/^[1-9]\d*$/.test(league)) return `l${league}`;
  if (/^[1-9]\d*$/.test(union)) return `u${union}`;
  return "none";
}

function canViewTableScope(chatId, scope) {
  return isAntiregReportChat(chatId) || !["l152595", "l111", "none"].includes(scope);
}

function cashScopeTitle(scope) {
  if (scope === "none") return "Без указанного союза";
  if (scope.startsWith("l")) {
    const id = scope.slice(1);
    const leagues = [unionJackpotSummary, ...(unionPeriods.periods || []).map(p => p.jackpot)].flatMap(p => p?.leagues || []);
    const league = leagues.find(row => String(row.leagueId) === id);
    return league?.league || `Союз ${id}`;
  }
  return `Объединение ${scope.slice(1)}`;
}

function tournamentScopeKey(table) {
  return `${String(table.leagueId || "0")}:${String(table.unionId || "0")}`;
}

function tournamentScopeTitle(table) {
  const leagueId = String(table.leagueId || "0");
  const unionId = String(table.unionId || "0");
  const league = leagueId === "0" ? "Союз не указан" : cashScopeTitle(`l${leagueId}`);
  return `${league} · ${unionId === "0" ? "без ID объединения" : `объединение ${unionId}`}`;
}

function appendTournamentSection(lines, rows, title, emptyText, classify) {
  lines.push("", `<b>${title}</b>`);
  if (!rows.length) {
    lines.push(emptyText);
    return;
  }
  const groups = new Map();
  for (const table of rows) {
    const key = tournamentScopeKey(table);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(table);
  }
  const earliestStart = (key) => groups.get(key).map(reportStart).filter(Boolean).sort()[0] || "99:99";
  const keys = [...groups.keys()].sort((a, b) => earliestStart(a).localeCompare(earliestStart(b))
    || a.localeCompare(b, "ru", { numeric: true }));
  keys.forEach((key, groupIndex) => {
    if (groupIndex) lines.push("──────");
    const group = groups.get(key).sort(compareTournamentStarts);
    lines.push(`<i>${escapeTelegramHtml(tournamentScopeTitle(group[0]))}</i>`);
    group.forEach((table, index) => {
      const [name, ...details] = liveTableLabel(table, classify, group).trimEnd().replace(/\n{2,}/g, "\n").split("\n");
      const start = classify(table).name === "МТТ" ? reportStart(table) : null;
      lines.push(`${index + 1}. ${name}${start ? ` · ≈${start} МСК` : ""}${details.length ? `\n${details.join("\n")}` : ""}`);
    });
  });
}

function cashGameOrder(name) {
  return ({"Холдем":0,"Омаха":1,"Дурак":2,"Двадцать одно":3,"Китайский покер":4,"Сека":5})[name] ?? 5;
}

function cashBlindValues(table) {
  const parts = String(table.blindAnnotation || "").replace(/\s/g, "").match(/^(\d+(?:[.,]\d+)?)\/(\d+(?:[.,]\d+)?)/);
  if (parts) return [Number(parts[2].replace(",", ".")), Number(parts[1].replace(",", "."))];
  const single = String(table.blindAnnotation || "").trim().match(/^\d+(?:[.,]\d+)?$/);
  return single ? [Number(single[0].replace(",", ".")), 0] : [-1, -1];
}

function compareCashTables(a, b, classify) {
  const aBlinds = cashBlindValues(a);
  const bBlinds = cashBlindValues(b);
  return cashGameOrder(classify(a).name) - cashGameOrder(classify(b).name)
    || (classify(a).name === "Омаха" && classify(b).name === "Омаха" ? (Number(String(b.playType).match(/PLO\s*([456])/i)?.[1]) || 0) - (Number(String(a.playType).match(/PLO\s*([456])/i)?.[1]) || 0) : 0)
    || bBlinds[0] - aBlinds[0] || bBlinds[1] - aBlinds[1]
    || Number(b.playerCount || 0) - Number(a.playerCount || 0)
    || String(a.deskName || "").localeCompare(String(b.deskName || ""), "ru");
}

async function sendLiveTables(chatId, messageId, mode, editMessageId = null, requestedPage = 0, scope = null) {
  try {
    const [rawTables, classify] = await Promise.all([readPlayingTablesCached(), getLiveTableClassifier()]);
    if (mode === "cash" && scope !== null && !canViewTableScope(chatId, scope)) scope = null;
    const categoryTables = rawTables
      .filter((table) => canViewTableScope(chatId, cashTableScope(table)))
      .filter((table) => Number(table.playerCount || 0) > 0
        || (mode === "tournaments" && classify(table).name === "МТТ"))
      .filter((table) => mode !== "other" || !["Дурак", "Двадцать одно", "Китайский покер", "Сека"].includes(classify(table).name))
      .filter((table) => !["cash", "tournaments", "other"].includes(mode) || classify(table).category === mode || (mode === "cash" && ["Дурак", "Двадцать одно", "Китайский покер", "Сека"].includes(classify(table).name)))
      .sort(mode === "tournaments" ? compareTournamentStarts : mode === "cash" ? (a, b) => compareCashTables(a, b, classify) : (a, b) => Number(b.playerCount || 0) - Number(a.playerCount || 0) || String(a.deskName || "").localeCompare(String(b.deskName || ""), "ru"));
    if (mode === "cash" && scope === null) {
      const availableScopes = [...new Set(categoryTables.map(cashTableScope))];
      if (availableScopes.length === 1) scope = availableScopes[0];
    }
    if (mode === "cash" && scope === null) {
      const counts = new Map();
      for (const table of categoryTables) {
        const key = cashTableScope(table);
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      const groups = [...counts].sort((a, b) => (a[0] === "none") - (b[0] === "none") || b[1] - a[1]);
      const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
        chat_id: chatId,
        text: "♠️ <b>Холдем, Омаха, Дурак, 21, OFC, Сека</b>\n\n" + (groups.length ? "Выберите союз. Число на кнопке — столы с игроками." : "Сейчас кеш-столов с игроками нет."),
        parse_mode: "HTML",
        ...(editMessageId ? { message_id: editMessageId } : { reply_to_message_id: messageId }),
        reply_markup: { inline_keyboard: [
          ...groups.map(([key, count]) => [{ text: `${cashScopeTitle(key)} · ${count}`, callback_data: `tables:cash:${key}:0` }]),
          [{ text: "🔄 Обновить", callback_data: "tables:cash" }],
          [{ text: "⬅️ Столы сейчас", callback_data: "tables:now" }],
        ] },
      });
      return Boolean(sent.ok || /message is not modified/i.test(sent.description || ""));
    }
    const tables = mode === "cash" ? categoryTables.filter(table => cashTableScope(table) === scope) : mode === "tournaments" ? groupTournamentTables(categoryTables) : categoryTables;
    const occupiedSeats = tables.reduce((sum, table) => sum + Number(table.playerCount || 0), 0);
    const byGame = new Map();
    for (const table of tables) {
      const game = classify(table).name;
      const row = byGame.get(game) || { tables: 0, seats: 0 };
      row.tables += 1;
      row.seats += Number(table.playerCount || 0);
      byGame.set(game, row);
    }
    const summary = [...byGame.entries()]
      .sort((a, b) => (mode === "cash" ? cashGameOrder(a[0]) - cashGameOrder(b[0]) : 0) || b[1].seats - a[1].seats || a[0].localeCompare(b[0], "ru"))
      .map(([game, row]) => `${escapeTelegramHtml(game)} — ${formatCountWithNoun(row.tables, "стол", "стола", "столов")} / ${formatCountWithNoun(row.seats, "место", "места", "мест")}`);
    const lines = [
      mode === "cash" ? `♠️ <b>Холдем, Омаха, Дурак, 21, OFC, Сека · ${escapeTelegramHtml(cashScopeTitle(scope))}</b>` : mode === "tournaments" ? "🏆 <b>Турниры МТТ и СНГ — данные API</b>" : mode === "other" ? "🎲 <b>Дурак, 21, остальное</b>" : "🟢 <b>Столы сейчас — Poker21</b>",
      "",
      ...(mode === "tournaments" ? [
        `Турниров в API: <b>${formatInteger(tables.length)}</b> · с игроками: <b>${formatInteger(tables.filter((table) => Number(table.playerCount || 0) > 0).length)}</b>`,
        "Для пустых столов API не сообщает, начался ли турнир.",
      ] : []),
      ...(mode !== "tournaments" ? [
      `Столов с игроками: <b>${formatInteger(tables.length)}</b>`,
      `Занято мест: <b>${formatInteger(occupiedSeats)}</b>`,
      ...(summary.length ? ["", ...summary] : []),
      ] : []),
      ...(mode !== "online" && mode !== "tournaments" && tables.length ? ["", "<b>Столы</b>", ...tables.map((table, index) => {
        const separateGame = mode === "cash" && (index === 0 || classify(table).name !== classify(tables[index - 1]).name);
        const game = classify(table).name;
        const heading = ({"Двадцать одно":"21","Китайский покер":"OFC"})[game] || game.toUpperCase();
        return `${separateGame ? `\n<b>${escapeTelegramHtml(heading)}</b>\n` : ""}${index + 1}. ${liveTableLabel(table, classify, tables)}`;
      })] : []),
      ...(!tables.length ? ["", "Сейчас активных столов не найдено."] : []),
    ];
    if (mode === "cash") {
      lines.length = 0;
      lines.push(`<b>Столы · ${escapeTelegramHtml(cashScopeTitle(scope))}</b>`);
      let previousGame = "";
      tables.forEach((table, index) => {
        const baseGame = classify(table).name;
        const game = baseGame === "Омаха" ? `Омаха ${String(table.playType).toUpperCase()}` : baseGame;
        const heading = ({ "Двадцать одно": "21", "Китайский покер": "OFC" })[game] || game.toUpperCase();
        const number = "✅";
        lines.push((previousGame !== game ? `\n<b>${escapeTelegramHtml(heading)}</b>\n` : "")
          + `${number} ${liveTableLabel(table, classify, tables).trimEnd()}`);
        previousGame = game;
      });
      if (!tables.length) lines.push("Сейчас активных столов не найдено.");
    }
    if (mode === "tournaments") {
      const mtt = tables.filter((table) => classify(table).name === "МТТ");
      const sng = tables.filter((table) => classify(table).name === "СНГ");
      lines.length = 0;
      lines.push("🏆 <b>Турниры из API</b>",
        `МТТ: ${formatInteger(mtt.length)} · СНГ с игроками: ${formatInteger(sng.length)}`,
        "Время МТТ — ориентир из предыдущих отчётов, если известно.");
      appendTournamentSection(lines, mtt, "МТТ", "МТТ в API нет.", classify);
      lines.push("━━━━━━━━━━━━");
      appendTournamentSection(lines, sng, "СНГ", "СНГ с игроками нет.", classify);
    }
    const chunks = [];
    let current = [];
    for (const line of lines) {
      if ([...current, line].join("\n").length > 3800 && current.length) {
        chunks.push(current.join("\n"));
        current = ["<b>Столы сейчас — продолжение</b>", ""];
      }
      current.push(line);
    }
    if (current.length) chunks.push(current.join("\n"));
    const page = Math.max(0, Math.min(chunks.length - 1, Number(requestedPage) || 0));
    const category = mode === "cash" ? `cash:${scope}` : mode === "tables" ? "list" : mode;
    const navigation = [];
    if (page > 0) navigation.push({ text: "◀️ Назад", callback_data: `tables:${category}:${page - 1}` });
    if (page + 1 < chunks.length) navigation.push({ text: "Далее ▶️", callback_data: `tables:${category}:${page + 1}` });
    const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
      chat_id: chatId,
      text: `${chunks[page]}\n\nСтраница ${page + 1} из ${chunks.length}`,
      parse_mode: "HTML",
      ...(editMessageId ? { message_id: editMessageId } : { reply_to_message_id: messageId }),
      reply_markup: { inline_keyboard: [
        ...(navigation.length ? [navigation] : []),
        [{ text: "🔄 Обновить", callback_data: `tables:${category}:${page}` }],
        [{ text: "⬅️ Столы сейчас", callback_data: "tables:now" }],
      ] },
    });
    return Boolean(sent.ok || /message is not modified/i.test(sent.description || ""));
  } catch (error) {
    console.error("telegram-report-webhook: playing tables failed", error?.message || error);
    const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
      chat_id: chatId,
      text: "Не удалось получить текущие столы Poker21. Попробуйте ещё раз немного позже.",
      ...(editMessageId ? { message_id: editMessageId } : { reply_to_message_id: messageId }),
      reply_markup: liveTablesKeyboard(),
    });
    return Boolean(sent.ok || /message is not modified/i.test(sent.description || ""));
  }
}

function parsePlayersCommand(text) {
  const match = String(text || "").trim().match(
    /^\/игроки(?:@[A-Za-z0-9_]+)?\s+(рейк|минус|плюс)\s*$/iu
  );
  return match ? match[1].toLowerCase() : null;
}

function parseClubTopCommand(text) {
  const match = String(text || "").trim().match(/^\/(?:топ_клубов|club_top)(?:@[A-Za-z0-9_]+)?\s+(рейк|плюс|минус)\s*$/iu);
  return match ? match[1].toLowerCase() : null;
}

function parseUnionClubInfoCommand(text) {
  const match = String(text || "").trim().match(/^\/клуб(?:@[A-Za-z0-9_]+)?\s+инфо\s+(.+?)\s*$/iu);
  return match ? match[1].trim() : null;
}

function parseAutoReportCommand(text) {
  const match = String(text || "").trim().match(/^\/(?:автоотчет|автоотчёт|auto_report)(?:@[A-Za-z0-9_]+)?(?:\s+(вкл|выкл|статус))?\s*$/iu);
  return match ? (match[1] || "статус").toLowerCase() : null;
}

function isBoundUnionTotalCommand(text) {
  return /^\/(?:итого_союза|union_total)(?:@[A-Za-z0-9_]+)?\s*$/iu.test(String(text || "").trim());
}

function parseEntityCommand(text, command) {
  const pattern = new RegExp(`^/${command}(?:@[A-Za-z0-9_]+)?\\s+(.+?)\\s*$`, "iu");
  const match = String(text || "").trim().match(pattern);
  return match ? match[1].trim() : null;
}

function normalizeLookup(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
}

function transliterateLatinToRussian(value) {
  let text = normalizeLookup(value);
  const pairs = [
    ["shch", "щ"], ["yo", "е"], ["zh", "ж"], ["kh", "х"], ["ts", "ц"],
    ["ch", "ч"], ["sh", "ш"], ["yu", "ю"], ["ya", "я"], ["ye", "е"],
  ];
  for (const [latin, russian] of pairs) text = text.replaceAll(latin, russian);
  const letters = { a: "а", b: "б", c: "к", d: "д", e: "е", f: "ф", g: "г", h: "х", i: "и", j: "дж", k: "к", l: "л", m: "м", n: "н", o: "о", p: "п", q: "к", r: "р", s: "с", t: "т", u: "у", v: "в", w: "в", x: "кс", y: "и", z: "з" };
  return text.replace(/[a-z]/g, (letter) => letters[letter] || letter);
}

function levenshteinDistance(left, right) {
  const a = normalizeLookup(left);
  const b = normalizeLookup(right);
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0];
    previous[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = previous[j];
      previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return previous[b.length];
}

function lookupScore(candidate, query) {
  const values = Array.from(new Set([normalizeLookup(candidate), transliterateLatinToRussian(candidate)]));
  const needles = Array.from(new Set([normalizeLookup(query), transliterateLatinToRussian(query)]));
  const scores = [];
  for (const value of values) for (const needle of needles) {
    if (!value || !needle) continue;
    if (value === needle) scores.push(0);
    else if (value.startsWith(needle)) scores.push(1);
    else if (value.includes(needle)) scores.push(2);
    else {
      const maxDistance = needle.length <= 4 ? 1 : needle.length <= 8 ? 2 : 3;
      const distance = levenshteinDistance(value, needle);
      const prefixDistance = value.length >= needle.length ? levenshteinDistance(value.slice(0, needle.length), needle) : Infinity;
      const bestDistance = Math.min(distance, prefixDistance);
      if (bestDistance <= maxDistance) scores.push(3 + bestDistance / 10);
    }
  }
  return scores.length ? Math.min(...scores) : null;
}

function playerNicknameScore(candidate, query) {
  const direct = lookupScore(candidate, query);
  // Keep literal matches ahead of phonetic/leet alternatives; never rewrite IDs.
  if (direct === 0 || /^\d+$/.test(String(query).trim())) return direct;
  const variants = value => {
    const text = normalizeLookup(value);
    if (!/[a-zа-я]/i.test(text)) return [text];
    const leet = { '0': 'o', '1': 'l', '3': 'e', '4': 'a', '5': 's', '7': 't' };
    return [text, text.replace(/[013457]/g, digit => leet[digit])]
      .map(item => transliterateLatinToRussian(item.replace(/oo/g, 'u')));
  };
  const scores = direct === null ? [] : [direct];
  for (const name of variants(candidate)) for (const needle of variants(query)) {
    if (name === needle) scores.push(0.5);
    else if (needle.length >= 3 && name.startsWith(needle)) scores.push(1.5);
  }
  return scores.length ? Math.min(...scores) : null;
}

function findClubMatches(query, data = latestUnionData) {
  const unionDirectory = data.directory;
  const clubs = Array.isArray(unionDirectory.clubs) ? unionDirectory.clubs : [];
  const exactId = clubs.find((club) => String(club.id) === String(query).trim());
  if (exactId) return [exactId];
  return clubs
    .map((club) => ({ club, score: lookupScore(club.name, query) }))
    .filter((row) => row.score !== null)
    .sort((a, b) => a.score - b.score || Number(b.club.rake || 0) - Number(a.club.rake || 0))
    .slice(0, 10)
    .map((row) => row.club);
}

function findGlobalClubMatches(query) {
  const entries = [];
  const seen = new Set();
  const sources = [latestUnionData, ...(unionPeriods.periods || [])]
    .filter((data) => data?.directory)
    .sort((a, b) => String(b.endDate || b.directory?.endDate || "").localeCompare(String(a.endDate || a.directory?.endDate || "")));
  for (const data of sources) {
    const leagueByClubId = new Map();
    const leagueClubRows = [];
    for (const league of data.leaguePlayerTops?.leagues || []) {
      for (const leagueClub of league.clubs || []) {
        const clubId = String(leagueClub.clubId || leagueClub.id || "");
        const leagueMeta = {
          league: league.league,
          leagueId: league.leagueId,
        };
        leagueByClubId.set(clubId, leagueMeta);
        leagueClubRows.push({ leagueClub, clubId, leagueMeta });
      }
    }
    for (const club of data.directory?.clubs || []) {
      const id = String(club.id || "");
      if (!id || seen.has(id)) continue;
      seen.add(id);
      entries.push({ club: { ...club, ...(leagueByClubId.get(id) || {}) }, data });
    }
    for (const { leagueClub, clubId, leagueMeta } of leagueClubRows) {
      if (!clubId || seen.has(clubId)) continue;
      seen.add(clubId);
      const playerRows = Array.isArray(leagueClub.playerRows) ? leagueClub.playerRows : [];
      const club = {
        id: clubId,
        name: String(leagueClub.club || leagueClub.name || clubId),
        ...leagueMeta,
        rake: Number(leagueClub.rake || 0),
        winnings: Number(leagueClub.winLose || playerRows.reduce((sum, row) => sum + Number(row.winnings || 0), 0)),
        cashRake: playerRows.reduce((sum, row) => sum + Number(row.cashRake || 0), 0),
        mttRake: playerRows.reduce((sum, row) => sum + Number(row.mttRake || 0), 0),
        sngRake: playerRows.reduce((sum, row) => sum + Number(row.sngRake || 0), 0),
        insurance: playerRows.reduce((sum, row) => sum + Number(row.insurance || 0), 0),
        players: Number(leagueClub.players || playerRows.length),
        topRake: playerRows.slice().sort((a, b) => Number(b.rake || 0) - Number(a.rake || 0)).slice(0, 5).map((row) => ({ ...row, id: row.playerId || row.id })),
        topPlus: playerRows.filter((row) => Number(row.winnings || 0) > 0).sort((a, b) => Number(b.winnings || 0) - Number(a.winnings || 0)).slice(0, 5).map((row) => ({ ...row, id: row.playerId || row.id })),
        topMinus: playerRows.filter((row) => Number(row.winnings || 0) < 0).sort((a, b) => Number(a.winnings || 0) - Number(b.winnings || 0)).slice(0, 5).map((row) => ({ ...row, id: row.playerId || row.id })),
      };
      const syntheticData = { ...data, directory: { ...(data.directory || {}), clubs: [club] } };
      entries.push({ club, data: syntheticData });
    }
  }
  const exactId = entries.find((entry) => String(entry.club.id) === String(query).trim());
  if (exactId) return [exactId];
  return entries
    .map((entry) => ({ ...entry, score: lookupScore(entry.club.name, query) }))
    .filter((entry) => entry.score !== null)
    .sort((a, b) => a.score - b.score || Number(b.club.rake || 0) - Number(a.club.rake || 0))
    .slice(0, 10);
}

async function sendGlobalClubProfile(chatId, messageId, query) {
  const matches = findGlobalClubMatches(query);
  if (!matches.length) {
    const sent = await telegram("sendMessage", { chat_id: chatId, text: `Клуб «${escapeTelegramHtml(query)}» не найден ни в одном союзе доступных отчётов.`, parse_mode: "HTML", reply_to_message_id: messageId });
    return Boolean(sent.ok);
  }
  const topScore = lookupScore(matches[0].club.name, query);
  const secondScore = matches.length > 1 ? lookupScore(matches[1].club.name, query) : null;
  if (matches.length > 1 && topScore !== 0 && topScore === secondScore) {
    const lines = [
      "Найдено несколько клубов во всех союзах. Уточните название или используйте ID:",
      "",
      ...matches.map(({ club }) => `${escapeTelegramHtml(club.name)} (${club.id}) · ${escapeTelegramHtml(club.league || "союз не указан")} — <code>/клуб ${club.id}</code>`),
    ];
    const sent = await telegram("sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML", reply_to_message_id: messageId });
    return Boolean(sent.ok);
  }
  return sendClubProfile(chatId, messageId, String(matches[0].club.id), matches[0].data);
}

function findPlayerMatches(query, data = latestUnionData) {
  const unionDirectory = data.directory;
  const players = Array.isArray(unionDirectory.players) ? unionDirectory.players : [];
  const exactId = players.find((player) => String(player.id) === String(query).trim());
  if (exactId) return [exactId];
  return players
    .map((player) => {
      const names = [player.nick].concat(Array.isArray(player.aliases) ? player.aliases : []);
      const scores = names.map((name) => lookupScore(name, query)).filter((score) => score !== null);
      return { player, score: scores.length ? Math.min(...scores) : null };
    })
    .filter((row) => row.score !== null)
    .sort((a, b) => a.score - b.score || Math.abs(Number(b.winnings || 0)) - Math.abs(Number(a.winnings || 0)))
    .slice(0, 10)
    .map((row) => row.player);
}

function playerLookupScore(player, query) {
  const names = [player && player.nick].concat(Array.isArray(player && player.aliases) ? player.aliases : []);
  const scores = names.map((name) => lookupScore(name, query)).filter((score) => score !== null);
  return scores.length ? Math.min(...scores) : null;
}

function clubNameById(clubId, data = latestUnionData) {
  const unionDirectory = data.directory;
  const club = (unionDirectory.clubs || []).find((row) => String(row.id) === String(clubId));
  return club ? club.name : String(clubId);
}

function formatPlayerRanking(title, rows, field) {
  const items = Array.isArray(rows) ? rows : [];
  if (!items.length) return [];
  return [
    "",
    `<b>${title}</b>`,
    ...items.map((row, index) => `${index + 1}. ${escapeTelegramHtml(row.nick)} (${row.id}) — ${formatRake(row[field])}`),
  ];
}

async function sendClubProfile(chatId, messageId, query, data = latestUnionData) {
  const unionDirectory = data.directory;
  const matches = findClubMatches(query, data);
  if (!matches.length) {
    const sent = await telegram("sendMessage", { chat_id: chatId, text: `Клуб «${query}» не найден.`, reply_to_message_id: messageId });
    return Boolean(sent.ok);
  }
  const topScore = lookupScore(matches[0].name, query);
  const secondScore = matches.length > 1 ? lookupScore(matches[1].name, query) : null;
  if (matches.length > 1 && topScore !== 0 && topScore === secondScore) {
    const lines = ["Найдено несколько клубов. Уточните название или используйте ID:", "", ...matches.map((club) => `${club.name} — <code>/клуб ${club.id}</code>`)];
    const sent = await telegram("sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML", reply_to_message_id: messageId });
    return Boolean(sent.ok);
  }
  const club = matches[0];
  const clubLeague = (data.leaguePlayerTops?.leagues || []).find((league) =>
    (league.clubs || []).some((row) => String(row.clubId || row.id || "") === String(club.id)));
  const lines = [
    `<b>${escapeTelegramHtml(club.name)} (${club.id})</b>`,
    ...(clubLeague ? [`Союз: <b>${escapeTelegramHtml(clubLeague.league || clubLeague.leagueId || "—")}</b>`] : []),
    `<b>Период: ${displayIso(unionDirectory.startDate)}–${displayIso(unionDirectory.endDate)}</b>`,
    "",
    `Выигрыш игроков: ${formatRake(club.winnings)}`,
    `<b>Весь рейк: ${formatRake(club.rake)}</b>`,
    `Cash: ${formatRake(club.cashRake)}`,
    `MTT: ${formatRake(club.mttRake)}`,
    `SNG: ${formatRake(club.sngRake)}`,
    `Страховка: ${formatRake(club.insurance)}`,
    `Сбор джекпота: ${formatRake(club.jackpotFee)}`,
    `Выплаты джекпота: ${formatRake(club.jackpotPayout)}`,
    `Profits: ${formatRake(club.profits)}`,
    `Игроков в статистике: ${Number(club.players || 0).toLocaleString("ru-RU")}`,
    ...formatPlayerRanking("Топ-5 по рейку", club.topRake, "rake"),
    ...formatPlayerRanking("Топ-5 по выигрышу", club.topPlus, "winnings"),
    ...formatPlayerRanking("Топ-5 по проигрышу", club.topMinus, "winnings"),
  ];
  const sent = await telegram("sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML", reply_to_message_id: messageId });
  return Boolean(sent.ok);
}

function playerPeriodKeyboard(binding, playerId, mask) {
  const periods = availableBoundReportPeriods(binding);
  const hex = mask.toString(16);
  return {inline_keyboard: [
    ...periods.map((p,i) => [{text: `${mask & (1n << BigInt(i)) ? '✅' : '⬜'} ${displayIso(p.startDate)}–${displayIso(p.endDate)}`, callback_data: `pp:toggle:${playerId}:${hex}:${i}`}]),
    [{text: 'Все недели', callback_data: `pp:all:${playerId}:${hex}`}],

  ]};
}
function playerPeriodPreferenceKey(chatId, userId) {
  return `poker21:player-period:${chatId}:${userId}`;
}
function playerPeriodMask(periods, preference) {
  if (preference?.all) return (1n << BigInt(periods.length)) - 1n;
  const dates = new Set(preference?.dates || []);
  const mask = periods.reduce((m,p,i) => dates.has(`${p.startDate}:${p.endDate}`) ? m | (1n << BigInt(i)) : m, 0n);
  return mask || (periods.length ? 1n : 0n);
}

function grandUnionPlayerRows(period) {
  const players = new Map();
  for (const league of period.leaguePlayerTops?.leagues || []) {
    for (const row of league.players || []) {
      const id = String(row.playerId || row.id || "");
      if (!id) continue;
      const player = players.get(id) || {id, nick: row.nick || "Без ника", clubs: [], rake: 0, winnings: 0, insurance: 0, jackpotFee: 0, jackpotPayout: 0};
      player.rake += Number(row.rake || 0);
      player.winnings += Number(row.winnings || 0);
      player.insurance += Number(row.insurance || 0);
      player.jackpotFee += Number(row.jackpotFee || 0);
      player.jackpotPayout += Number(row.jackpotPayout || 0);
      player.clubs.push(...(row.clubs || []).map(club => `${club} (${league.league || league.leagueId})`));
      players.set(id, player);
    }
  }
  return [...players.values()].map(player => ({...player, clubs: [...new Set(player.clubs)]}));
}

async function sendAllTimePlayer(chatId, binding, query, sendResult = telegram, editMessageId = null, since = null, footer = "", selectedMask = null) {
  const grandUnionSearch = String(chatId) === ANTIREG_REPORT_CHAT_ID;
  let periods = [...new Map([latestUnionData, ...(unionPeriods.periods || [])].map(p => {
    const start = p.startDate || p.directory?.startDate;
    const end = p.endDate || p.directory?.endDate;
    return [`${start}:${end}`, {...p, startDate: start, endDate: end}];
  })).values()].filter(p => p.startDate && p.endDate && (!since || p.startDate >= since)).sort((a,b) => b.startDate.localeCompare(a.startDate));
  if (selectedMask !== null) periods = availableBoundReportPeriods(binding).filter((_, i) => (selectedMask & (1n << BigInt(i))) !== 0n);
  const rows = periods.flatMap(p => (grandUnionSearch ? grandUnionPlayerRows(p) : binding ? insightRowsForBinding(p, binding) : (p.directory?.players || []))
    .map(row => {
      const detail = binding?.type === 'union' && !grandUnionSearch
        ? (p.directory?.players || []).find(player => String(player.id) === String(row.id || row.playerId))
        : grandUnionSearch ? (p.directory?.players || []).find(player => String(player.id) === String(row.id || row.playerId))
        : binding ? (boundClubData(binding, p)?.playerRows || []).find(player => String(player.id) === String(row.id || row.playerId)) : row;
      return {...row, winGames: detail?.winGames || [], rakeGames: detail?.rakeGames || [], id: String(row.id || row.playerId), start: p.startDate, end: p.endDate};
    }));
  const candidates = new Map();
  for (const row of rows) {
    const score = row.id === query ? -1 : playerNicknameScore(row.nick, query);
    if (score !== null && (!candidates.has(row.id) || score < candidates.get(row.id).score)) candidates.set(row.id, {row, score});
  }
  const matches = [...candidates.values()].sort((a,b) => a.score-b.score);
  const needsChoice = matches.length && (matches[0].score >= 3 || (matches.length > 1 && matches[0].score === matches[1].score));
  let lines;
  if (!matches.length) lines = ['Игрок не найден в загруженной истории этой группы.'];
  else if (needsChoice) {
    lines = ['Есть похожие ники. Проверьте имя и укажите ID нужного игрока:', ...matches.slice(0,10).map(({row}) => `${escapeTelegramHtml(row.nick)} — <code>/игрок ${escapeTelegramHtml(row.id)} все</code>`)];
  } else {
    const player = matches[0].row;
    const weeks = rows.filter(row => row.id === player.id);
    const sum = field => weeks.reduce((total,row) => total + Number(row[field] || 0),0);
    lines = [`<b>${escapeTelegramHtml(player.nick)} (${escapeTelegramHtml(player.id)}) — ${selectedMask !== null ? "выбранный период" : since ? "с августа 2026" : "вся загруженная история"}</b>`,
      ...(grandUnionSearch ? ["Весь Grand Union"] : binding ? [escapeTelegramHtml(binding.league || binding.club || '')] : []),
      `<b>Период: ${displayIso(periods[periods.length - 1].startDate)}–${displayIso(periods[0].endDate)}</b>`,
      `Найден в ${weeks.length} из ${periods.length} загруженных периодов.`,
      `<b>Выигрыш: ${formatRake(sum('winnings'))}</b>`, `<b>Рейк: ${formatRake(sum('rake'))}</b>`,
      `Страховка: ${formatRake(sum('insurance'))}`, '', '<b>По неделям</b>',
      ...weeks.map(row => `${displayIso(row.start)}–${displayIso(row.end)}\nВыигрыш: ${formatRake(row.winnings)} · Рейк: ${formatRake(row.rake)}`),
      '', 'Учтены только имеющиеся записи; отсутствие игрока в периоде не означает нулевую активность.'];
  }
  if ((since || selectedMask !== null) && matches.length && !needsChoice) {
    const weeks = rows.filter(row => row.id === matches[0].row.id);
    const weeklyIndex = lines.indexOf('<b>По неделям</b>');
    if (weeklyIndex >= 0) lines.splice(weeklyIndex - 1);
    const clubs = [...new Set(weeks.flatMap(row => row.clubs || []))];
    if (clubs.length) lines.push(`Клубы: ${clubs.map(escapeTelegramHtml).join(', ')}`);
    for (const [field, title] of [['winGames', 'Выигрыш по играм'], ['rakeGames', 'Рейк по играм']]) {
      const totals = new Map();
      for (const row of weeks) for (const [game, value] of row[field]) totals.set(game, (totals.get(game) || 0) + Number(value || 0));
      if (totals.size) lines.push('', `<b>${title}</b>`, ...[...totals].sort((a,b) => Math.abs(b[1])-Math.abs(a[1])).map(([game,value]) => `${escapeTelegramHtml(game)} — ${formatRake(value)}`));
    }
  }
  if (selectedMask !== null) lines.push('', 'Выбраны недели: ' + periods.map(p => `${displayIso(p.startDate)}–${displayIso(p.endDate)}`).join(', '));
  const playerId = matches.length && !needsChoice ? matches[0].row.id : /^\d+$/.test(query) ? query : null;
  if (playerId) {
    const clubHistory = new Map();
    for (const period of periods) {
      const clubs = grandUnionSearch
        ? (period.leaguePlayerTops?.leagues || []).flatMap(league => (league.clubs || []).map(club => ({...club, league: league.league || league.leagueId})))
        : binding?.type === 'union'
        ? ((period.leaguePlayerTops?.leagues || []).find(league => String(league.leagueId) === String(binding.leagueId))?.clubs || [])
        : (period.directory?.clubs || []).filter(club => !binding || String(club.id) === String(binding.clubId));
      for (const club of clubs) {
        const entries = (club.playerRows || []).filter(row => String(row.playerId || row.id) === playerId);
        if (!entries.length) continue;
        const id = String(club.clubId || club.id);
        const item = clubHistory.get(id) || {name: club.club || club.name || id, league: club.league || "", weeks: []};
        item.weeks.push({start: period.startDate, end: period.endDate,
          winnings: entries.reduce((sum,row) => sum + Number(row.winnings || 0), 0),
          rake: entries.reduce((sum,row) => sum + Number(row.rake || 0), 0)});
        clubHistory.set(id, item);
      }
    }
    if (clubHistory.size) {
      lines.push('', '<b>Клубы и периоды — выбранные недели</b>');
      for (const club of clubHistory.values()) {
        lines.push('', `<b>${escapeTelegramHtml(club.name)}</b>${club.league ? ` — союз ${escapeTelegramHtml(club.league)}` : ""}`,
          `Итого выигрыш: ${formatRake(club.weeks.reduce((sum,w) => sum+w.winnings,0))} · Рейк: ${formatRake(club.weeks.reduce((sum,w) => sum+w.rake,0))}`,
          ...club.weeks.map(w => `${displayIso(w.start)}–${displayIso(w.end)}\nВыигрыш: ${formatRake(w.winnings)} · Рейк: ${formatRake(w.rake)}`));
      }
    }
  }
  const periodKeyboard = binding && playerId ? playerPeriodKeyboard(binding, playerId, selectedMask ?? ((1n << BigInt(availableBoundReportPeriods(binding).length)) - 1n)) : undefined;
  if (footer) lines.push(footer);
  const chunks = []; let chunk = '';
  for (const line of lines) { if (chunk.length + line.length > 3700) { chunks.push(chunk); chunk = ''; } chunk += line + '\n'; }
  if (chunk) chunks.push(chunk);
  let ok = true;
  for (let i=0;i<chunks.length;i++) {
    const result = await sendResult(editMessageId && i===0 ? 'editMessageText' : 'sendMessage', {chat_id:chatId, ...(editMessageId && i===0 ? {message_id:editMessageId} : {}), text:chunks[i], parse_mode:'HTML', ...(periodKeyboard ? {reply_markup:periodKeyboard} : {})});
    ok = ok && Boolean(result.ok);
  }
  return ok;
}

async function sendPlayerProfile(chatId, messageId, query, data = latestUnionData) {
  const all = String(query).match(/^(.+?)\s+(?:все|всё|за всё время|за все время|all)$/iu);
  if (all) return sendAllTimePlayer(chatId, null, all[1].trim());
  const unionDirectory = data.directory;
  const matches = findPlayerMatches(query, data);
  if (!matches.length) {
    const sent = await telegram("sendMessage", { chat_id: chatId, text: `Игрок «${query}» не найден.`, reply_to_message_id: messageId });
    return Boolean(sent.ok);
  }
  const topScore = playerLookupScore(matches[0], query);
  const secondScore = matches.length > 1 ? playerLookupScore(matches[1], query) : null;
  if (matches.length > 1 && topScore !== 0 && topScore === secondScore && String(matches[0].id) !== String(query).trim()) {
    const lines = [
      "Найдено несколько похожих игроков. Выберите ID:",
      "",
      ...matches.map((player) => `${escapeTelegramHtml(player.nick)} (${player.id}) — ${player.clubs.map((id) => clubNameById(id, data)).map(escapeTelegramHtml).join(", ")} — <code>/игрок ${player.id}</code>`),
    ];
    const sent = await telegram("sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML", reply_to_message_id: messageId });
    return Boolean(sent.ok);
  }
  const player = matches[0];
  const lines = [
    `<b>${escapeTelegramHtml(player.nick)} (${player.id})</b>`,
    `<b>Период: ${displayIso(unionDirectory.startDate)}–${displayIso(unionDirectory.endDate)}</b>`,
    "",
    `Клубы: ${player.clubs.map((id) => clubNameById(id, data)).map(escapeTelegramHtml).join(", ") || "—"}`,
    `Агенты: ${(player.agents || []).map(escapeTelegramHtml).join(", ") || "—"}`,
    `<b>Выигрыш: ${formatRake(player.winnings)}</b>`,
    `<b>Рейк: ${formatRake(player.rake)}</b>`,
    `Cash: ${formatRake(player.cashRake)}`,
    `MTT: ${formatRake(player.mttRake)}`,
    `SNG: ${formatRake(player.sngRake)}`,
    `Страховка: ${formatRake(player.insurance)}`,
    `Сбор джекпота: ${formatRake(player.jackpotFee)}`,
    `Выплаты джекпота: ${formatRake(player.jackpotPayout)}`,
  ];
  if (Array.isArray(player.winGames) && player.winGames.length) {
    lines.push("", "<b>Выигрыш по играм</b>", ...player.winGames.map(([name, value]) => `${escapeTelegramHtml(name)} — ${formatRake(value)}`));
  }
  if (Array.isArray(player.rakeGames) && player.rakeGames.length) {
    lines.push("", "<b>Рейк по играм</b>", ...player.rakeGames.map(([name, value]) => `${escapeTelegramHtml(name)} — ${formatRake(value)}`));
  }
  const sent = await telegram("sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML", reply_to_message_id: messageId });
  return Boolean(sent.ok);
}

function escapeTelegramHtml(value) {
  return String(value || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function sendPlayerTops(chatId, messageId, type, data = latestUnionData) {
  const unionPlayerTops = data.playerTops;
  const configs = {
    рейк: { key: "rake", title: "Топ-10 игроков по рейку" },
    минус: { key: "minus", title: "Топ-10 игроков по проигрышу" },
    плюс: { key: "plus", title: "Топ-10 игроков по выигрышу" },
  };
  const config = configs[type];
  const rows = config && Array.isArray(unionPlayerTops[config.key]) ? unionPlayerTops[config.key] : [];
  const lines = [
    config.title,
    `<b>Период: ${displayIso(unionPlayerTops.startDate)}–${displayIso(unionPlayerTops.endDate)}</b>`,
    "",
    ...rows.map((row, index) => {
      const clubs = Array.isArray(row.clubs) ? row.clubs.join(", ") : "";
      return `${index + 1}. <b>${escapeTelegramHtml(row.nick)}</b> (${row.playerId}) — ${formatRake(row.value)} — ${escapeTelegramHtml(clubs)}`;
    }),
  ];
  const sent = await telegram("sendMessage", {
    chat_id: chatId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_to_message_id: messageId,
  });
  return Boolean(sent.ok);
}

async function sendBoundUnionPlayerTops(chatId, binding, type, data = latestUnionData, editMessageId = null, periodIndex = 0) {
  const leagueRows = Array.isArray(data.leaguePlayerTops?.leagues) ? data.leaguePlayerTops.leagues : [];
  const league = leagueRows.find((row) => String(row.leagueId) === String(binding.leagueId));
  const configs = {
    рейк: { key: "rake", title: "Топ-10 игроков по рейку" },
    минус: { key: "minus", title: "Топ-10 игроков по проигрышу" },
    плюс: { key: "plus", title: "Топ-10 игроков по выигрышу" },
  };
  const config = configs[type];
  const rows = league && config && Array.isArray(league[config.key]) ? league[config.key] : [];
  const lines = [
    `<b>${config.title} — ${escapeTelegramHtml(binding.league)}</b>`,
    `<b>Период: ${displayIso(data.leaguePlayerTops?.startDate)}–${displayIso(data.leaguePlayerTops?.endDate)}</b>`,
    "",
    ...(rows.length ? rows.map((row, index) => {
      const clubs = Array.isArray(row.clubs) ? row.clubs.join(", ") : "";
      return `${index + 1}. <b>${escapeTelegramHtml(row.nick)}</b> (${row.playerId}) — ${formatRake(row.value)}${clubs ? `\n${escapeTelegramHtml(clubs)}` : ""}`;
    }) : ["Нет игроков с ненулевым показателем."]),
  ];
  const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    ...(editMessageId ? { message_id: editMessageId, reply_markup: pulsePlayersKeyboard(binding, { "рейк": "rake", "плюс": "plus", "минус": "minus" }[type], 1n << BigInt(periodIndex)) } : {}),
    text: lines.join("\n"),
    parse_mode: "HTML",
  });
  return Boolean(sent.ok);
}

async function sendBoundUnionPlayerProfile(chatId, binding, query, data = latestUnionData, footer = "", editMessageId = null, sendResult = telegram) {
  const all = String(query).match(/^(.+?)\s+(?:все|всё|за всё время|за все время|all)$/iu);
  if (all) return sendAllTimePlayer(chatId, binding, all[1].trim(), sendResult, editMessageId);
  const leagues = Array.isArray(data.leaguePlayerTops?.leagues) ? data.leaguePlayerTops.leagues : [];
  const league = leagues.find((row) => String(row.leagueId) === String(binding.leagueId));
  const fallback = new Map();
  for (const type of ["rake", "minus", "plus"]) {
    for (const row of Array.isArray(league?.[type]) ? league[type] : []) {
      const player = fallback.get(String(row.playerId)) || { playerId: String(row.playerId), nick: row.nick, clubs: row.clubs || [], rake: 0, winnings: 0 };
      if (type === "rake") player.rake = Number(row.value || 0);
      else player.winnings = Number(row.value || 0);
      fallback.set(String(row.playerId), player);
    }
  }
  const players = Array.isArray(league?.players) && league.players.length ? league.players : Array.from(fallback.values());
  const exact = players.find((row) => String(row.playerId) === String(query).trim());
  const matches = exact ? [exact] : players
    .map((row) => ({ row, score: lookupScore(row.nick, query) }))
    .filter(({ score }) => score !== null)
    .sort((a, b) => a.score - b.score || Number(b.row.rake || 0) - Number(a.row.rake || 0))
    .slice(0, 10)
    .map(({ row }) => row);
  if (!matches.length) {
    const sent = await sendResult(editMessageId ? "editMessageText" : "sendMessage", { ...(editMessageId ? { message_id: editMessageId } : {}), chat_id: chatId, text: `Игрок «${escapeTelegramHtml(query)}» в союзе «${escapeTelegramHtml(binding.league)}» не найден.${footer}`, parse_mode: "HTML" });
    return Boolean(sent.ok);
  }
  if (matches.length > 1 && lookupScore(matches[0].nick, query) === lookupScore(matches[1].nick, query)) {
    const sent = await sendResult(editMessageId ? "editMessageText" : "sendMessage", { ...(editMessageId ? { message_id: editMessageId } : {}),
      chat_id: chatId,
      text: ["Найдено несколько игроков в этом союзе. Выберите ID:", "", ...matches.map((row) => `${escapeTelegramHtml(row.nick)} (${row.playerId}) — <code>/игрок ${row.playerId}</code>`)].join("\n") + footer,
      parse_mode: "HTML",
    });
    return Boolean(sent.ok);
  }
  const player = matches[0];
  const generalPlayer = Array.isArray(data.directory?.players)
    ? data.directory.players.find((row) => String(row.id) === String(player.playerId))
    : null;
  const lines = [
    `<b>${escapeTelegramHtml(player.nick)} (${player.playerId}) — ${escapeTelegramHtml(binding.league)}</b>`,
    `<b>Период: ${displayIso(data.leaguePlayerTops?.startDate)}–${displayIso(data.leaguePlayerTops?.endDate)}</b>`,
    "",
    `Клубы: ${(player.clubs || []).map(escapeTelegramHtml).join(", ") || "—"}`,
    `<b>Выигрыш: ${formatRake(player.winnings)}</b>`,
    `<b>Рейк: ${formatRake(player.rake)}</b>`,
    `Страховка: ${formatRake(player.insurance)}`,
  ];
  const winGames = Array.isArray(generalPlayer?.winGames) ? generalPlayer.winGames : [];
  const rakeGames = Array.isArray(generalPlayer?.rakeGames) ? generalPlayer.rakeGames : [];
  if (winGames.length) {
    lines.push("", "<b>Выигрыш по играм</b>", ...winGames.map(([name, value]) => `${escapeTelegramHtml(name)} — ${formatRake(value)}`));
  }
  if (rakeGames.length) {
    lines.push("", "<b>Рейк по играм</b>", ...rakeGames.map(([name, value]) => `${escapeTelegramHtml(name)} — ${formatRake(value)}`));
  }
  if (!winGames.length && !rakeGames.length) {
    lines.push("Детализация по видам игр для этого игрока в файле отсутствует.");
  }
  if (footer) lines.push(footer);
  const sent = await sendResult(editMessageId ? "editMessageText" : "sendMessage", { ...(editMessageId ? { message_id: editMessageId } : {}), chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML" });
  return Boolean(sent.ok);
}

function boundClubData(binding, data = latestUnionData) {
  return (Array.isArray(data.directory?.clubs) ? data.directory.clubs : []).find((row) => String(row.id) === String(binding.clubId));
}

function insightPeriods() {
  return (Array.isArray(unionPeriods.periods) ? unionPeriods.periods : [])
    .filter((period) => period?.directory)
    .sort((a, b) => String(b.endDate).localeCompare(String(a.endDate)));
}

function insightPlayerActive(row) {
  return ["rake", "winnings", "insurance", "jackpotFee", "jackpotPayout", "hands"]
    .some((field) => Number(row?.[field] || 0) !== 0);
}

function insightRowsForBinding(period, binding) {
  if (!period || !binding) return [];
  if (binding.type === "union") {
    const league = (period.leaguePlayerTops?.leagues || []).find((row) => String(row.leagueId) === String(binding.leagueId));
    return (league?.players || []).map((row) => ({
      id: String(row.playerId || row.id || ""),
      nick: String(row.nick || "Без ника"),
      clubs: Array.isArray(row.clubs) ? row.clubs : [],
      rake: Number(row.rake || 0),
      winnings: Number(row.winnings || 0),
      insurance: Number(row.insurance || 0),
      jackpotFee: Number(row.jackpotFee || 0),
      jackpotPayout: Number(row.jackpotPayout || 0),
      hands: row.hands == null ? null : Number(row.hands),
      active: insightPlayerActive(row),
    })).filter((row) => row.id);
  }
  const club = (period.directory?.clubs || []).find((row) => String(row.id) === String(binding.clubId));
  return (club?.playerRows || []).map((row) => ({
    id: String(row.id || row.playerId || ""),
    nick: String(row.nick || "Без ника"),
    clubs: [club?.name || binding.club],
    rake: Number(row.rake || 0),
    winnings: Number(row.winnings || 0),
    insurance: Number(row.insurance || 0),
    jackpotFee: Number(row.jackpotFee || 0),
    jackpotPayout: Number(row.jackpotPayout || 0),
    hands: row.hands == null ? null : Number(row.hands),
    active: insightPlayerActive(row),
  })).filter((row) => row.id);
}

function insightActiveMap(period, binding) {
  return new Map(insightRowsForBinding(period, binding).filter((row) => row.active).map((row) => [row.id, row]));
}

function insightPlayers(binding, kind) {
  const periods = insightPeriods();
  const latest = periods[0];
  const previous = periods[1];
  if (!latest || !previous) return { periods, rows: [] };
  const current = insightActiveMap(latest, binding);
  const prior = insightActiveMap(previous, binding);
  const olderMaps = periods.slice(2).map((period) => insightActiveMap(period, binding));
  let rows = [];
  if (kind === "new") {
    rows = [...current.values()].filter((row) => !prior.has(row.id) && !olderMaps.some((map) => map.has(row.id)));
  } else if (kind === "sleeping") {
    rows = [...prior.values()].filter((row) => !current.has(row.id));
  } else if (kind === "sleeping2") {
    const twoWeeksAgo = olderMaps[0] || new Map();
    rows = [...twoWeeksAgo.values()].filter((row) => !prior.has(row.id) && !current.has(row.id));
  } else if (kind === "returned") {
    rows = [...current.values()].filter((row) => !prior.has(row.id) && olderMaps.some((map) => map.has(row.id)));
  } else if (kind === "stable") {
    const streakMaps = periods.slice(1, 4).map((period) => insightActiveMap(period, binding));
    rows = [...current.values()].filter((row) => streakMaps.length === 3 && streakMaps.every((map) => map.has(row.id))).map((row) => ({
      ...row,
      rake: row.rake + streakMaps.reduce((sum, map) => sum + Number(map.get(row.id)?.rake || 0), 0),
    }));
  }
  return { periods, rows: rows.sort((a, b) => b.rake - a.rake || a.nick.localeCompare(b.nick, "ru")) };
}

function clubHistoryAnalysis(binding) {
  const eligiblePeriods = insightPeriods()
    .filter((period) => String(period.startDate || "") >= CLUB_ANALYSIS_START_DATE);
  const periods = eligiblePeriods
    .filter((period) => binding.type === "union"
      ? (period.leaguePlayerTops?.leagues || []).some((league) => String(league.leagueId) === String(binding.leagueId))
      : (period.directory?.clubs || []).some((club) => String(club.id) === String(binding.clubId)))
    .slice()
    .reverse();
  const profiles = new Map();
  const activeMaps = periods.map((period, periodIndex) => {
    const active = insightActiveMap(period, binding);
    for (const row of active.values()) {
      const profile = profiles.get(row.id) || {
        id: row.id,
        nick: row.nick,
        clubs: new Set(),
        weeks: [],
        totalRake: 0,
        totalWinnings: 0,
      };
      profile.nick = row.nick || profile.nick;
      for (const club of row.clubs || []) profile.clubs.add(String(club));
      profile.weeks.push({
        periodIndex,
        startDate: period.startDate,
        endDate: period.endDate,
        rake: Number(row.rake || 0),
        winnings: Number(row.winnings || 0),
      });
      profile.totalRake += Number(row.rake || 0);
      profile.totalWinnings += Number(row.winnings || 0);
      profiles.set(row.id, profile);
    }
    return active;
  });
  const latestIndex = periods.length - 1;
  const previousIndex = periods.length - 2;
  const players = [...profiles.values()].map((profile) => {
    const activeIndexes = profile.weeks.map((week) => week.periodIndex);
    const firstIndex = activeIndexes[0];
    const lastIndex = activeIndexes.at(-1);
    const currentActive = lastIndex === latestIndex;
    const gapsBeforeReturn = activeIndexes.some((index, position) => position > 0 && index - activeIndexes[position - 1] > 1);
    return {
      ...profile,
      activeWeeks: profile.weeks.length,
      firstIndex,
      lastIndex,
      firstWeek: profile.weeks[0],
      lastWeek: profile.weeks.at(-1),
      currentActive,
      oneWeekOnly: profile.weeks.length === 1 && !currentActive,
      returnedEver: gapsBeforeReturn,
      averageRake: profile.weeks.length ? profile.totalRake / profile.weeks.length : 0,
    };
  });
  const latest = periods[latestIndex];
  const previous = periods[previousIndex];
  const currentMap = activeMaps[latestIndex] || new Map();
  const previousMap = activeMaps[previousIndex] || new Map();
  const olderIds = new Set(activeMaps.slice(0, latestIndex).flatMap((map) => [...map.keys()]));
  const newcomers = players.filter((player) => player.firstIndex === latestIndex);
  const lost = players.filter((player) => !player.currentActive);
  const leftAfterPrevious = [...previousMap.values()].filter((row) => !currentMap.has(row.id));
  const returnedNow = [...currentMap.values()].filter((row) => !previousMap.has(row.id) && olderIds.has(row.id));
  const continuing = [...currentMap.values()].filter((row) => previousMap.has(row.id));
  const latestRake = [...currentMap.values()].reduce((sum, row) => sum + Number(row.rake || 0), 0);
  const previousRake = [...previousMap.values()].reduce((sum, row) => sum + Number(row.rake || 0), 0);
  const periodStats = periods.map((period, index) => ({
    period,
    activePlayers: activeMaps[index]?.size || 0,
    rake: [...(activeMaps[index]?.values() || [])].reduce((sum, row) => sum + Number(row.rake || 0), 0),
  }));
  const lostRake = leftAfterPrevious.reduce((sum, row) => sum + Number(row.rake || 0), 0);
  const newcomerRake = newcomers.reduce((sum, player) => sum + Number(currentMap.get(player.id)?.rake || 0), 0);
  const returnedRake = returnedNow.reduce((sum, row) => sum + Number(row.rake || 0), 0);
  const continuingDelta = continuing.reduce((sum, row) => sum
    + Number(row.rake || 0) - Number(previousMap.get(row.id)?.rake || 0), 0);
  const cohorts = periods.map((period, index) => {
    const cohort = players.filter((player) => player.firstIndex === index);
    const activeNext = index < latestIndex
      ? cohort.filter((player) => player.weeks.some((week) => week.periodIndex === index + 1)).length
      : null;
    const neverReturned = cohort.filter((player) => player.lastIndex === index && index < latestIndex).length;
    return { period, total: cohort.length, activeNext, neverReturned };
  });
  const weekly = playerHistoryForBinding(binding);
  const profilesById = new Map(players.map(p => [p.id,p]));
  const adapt = rows => rows.map(p => ({ lastWeek: { endDate: p.lastDate }, ...(profilesById.get(p.id) || {}), ...p,
    currentActive: p.active, activeWeeks: p.windowActiveWeeks,
    averageRake: p.windowActiveWeeks ? p.totalRake / p.windowActiveWeeks : 0 }));
  const core = adapt(weekly.key);
  const stableCore = adapt(weekly.stablekey);
  const stars = adapt(weekly.newkey);
  const support = adapt(weekly.support);
  const coreAtRisk = adapt(weekly.key.filter(p => !p.active));
  const stableWeeks = 2, supportWeeks = 3;
  const totalRake = weekly.fourWeekTotal;
  const accumulated = weekly.key.reduce((sum,p) => sum+p.totalRake,0);
  return {
    periods, players, cohorts, core, stableCore, stars, coreAtRisk, support,
    stableWeeks, supportWeeks, totalRake, coreRake: accumulated, periodStats,
    eligiblePeriods: eligiblePeriods.length,
    skippedPeriods: eligiblePeriods.length - periods.length,
    latest, previous, latestRake, previousRake, lostRake, newcomerRake, returnedRake, continuingDelta,
    current: players.filter((player) => player.currentActive),
    newcomers,
    lost: lost.sort((a, b) => b.totalRake - a.totalRake),
    recentlyInactive: lost.filter((player) => player.lastIndex === latestIndex - 1).sort((a, b) => b.totalRake - a.totalRake),
    dormant: lost.filter((player) => player.lastIndex <= latestIndex - 2).sort((a, b) => b.totalRake - a.totalRake),
    oneWeekOnly: players.filter((player) => player.oneWeekOnly).sort((a, b) => b.totalRake - a.totalRake),
    returned: players.filter((player) => player.returnedEver).sort((a, b) => b.totalRake - a.totalRake),
  };
}

function analysisOwner(binding) {
  return binding.type === "union" ? binding.league : binding.club;
}

function analysisEntity(binding) {
  return binding.type === "union" ? "союза" : "клуба";
}

function analysisPlayerClubs(player, binding) {
  if (binding.type !== "union" || !player?.clubs?.size) return "";
  const clubs = [...player.clubs];
  const shown = clubs.slice(0, 4).join(", ");
  return ` · клубы: ${escapeTelegramHtml(shown)}${clubs.length > 4 ? ` +${clubs.length - 4}` : ""}`;
}

function analysisCallback(binding, value) {
  return `${value}${binding.analysisFromUnion ? `:c:${binding.clubId}` : ""}`;
}

function clubAnalysisKeyboard(binding) {
  return { inline_keyboard: [
    [{ text: "💎 Ядро", callback_data: analysisCallback(binding, "pulse:analysis:core") }],
    [{ text: "😴 Пропустили 1 отчёт", callback_data: analysisCallback(binding, "pulse:analysis:list:recent:0") }, { text: "💤 Нет 2+ отчёта", callback_data: analysisCallback(binding, "pulse:analysis:list:dormant:0") }],
    [{ text: "🔄 Вернувшиеся", callback_data: analysisCallback(binding, "pulse:analysis:list:returned:0") }],
    [{ text: "🆕 Новички по неделям", callback_data: analysisCallback(binding, "pulse:analysis:cohorts") }],
    ...(binding.analysisFromUnion ? [[{ text: "↩️ Выбор союза или клуба", callback_data: "pulse:analysis" }]] : []),
    [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
  ] };
}

async function sendClubAnalysisMenu(chatId, binding, messageId) {
  const analysis = clubHistoryAnalysis(binding);
  const first = analysis.periods[0];
  const latest = analysis.latest;
  const lines = [
    `🧠 <b>Разбор ${analysisEntity(binding)} — ${escapeTelegramHtml(analysisOwner(binding))}</b>`,
    analysis.periods.length
      ? `<b>Доступная история: ${displayIso(first.startDate)}–${displayIso(latest.endDate)}</b> · отчётов: ${analysis.periods.length}`
      : "Доступных недельных отчётов пока нет.",
    ...(analysis.skippedPeriods ? [`⚠️ Не учтено отчётов без данных ${analysisEntity(binding)}: <b>${analysis.skippedPeriods}</b>`] : []),
    "",
    `Игроков за историю: <b>${formatInteger(analysis.players.length)}</b>`,
    `Активны в стартовом отчёте: <b>${formatInteger(analysis.cohorts[0]?.total || 0)}</b>`,
    `Активны в последнем отчёте: <b>${formatInteger(analysis.current.length)}</b>`,
    `Неактивны в последнем отчёте: <b>${formatInteger(analysis.lost.length)}</b>`,
    `Из них пропустили 1 отчёт: <b>${formatInteger(analysis.recentlyInactive.length)}</b>`,
    `Неактивны 2+ отчёта подряд: <b>${formatInteger(analysis.dormant.length)}</b>`,
    `Один активный отчёт и сейчас неактивны: <b>${formatInteger(analysis.oneWeekOnly.length)}</b>`,
    `Вернулись хотя бы после одного пропуска: <b>${formatInteger(analysis.returned.length)}</b>`,
    "",
    "Новичок — игрок, впервые активный в доступной истории отчётов.",
  ];
  const sent = await telegram("editMessageText", {
    chat_id: chatId, message_id: messageId, text: lines.join("\n"), parse_mode: "HTML", reply_markup: clubAnalysisKeyboard(binding),
  });
  return Boolean(sent.ok);
}

function clubAnalysisBackKeyboard(binding) {
  return { inline_keyboard: [[{ text: "↩️ К разбору", callback_data: analysisCallback(binding, "pulse:analysis") }], [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }]] };
}

async function sendClubAnalysisOverview(chatId, binding, messageId) {
  const analysis = clubHistoryAnalysis(binding);
  if (!analysis.latest || !analysis.previous) {
    const sent = await telegram("editMessageText", { chat_id: chatId, message_id: messageId, text: "Для разбора нужны минимум два недельных отчёта.", reply_markup: clubAnalysisBackKeyboard(binding) });
    return Boolean(sent.ok);
  }
  const delta = analysis.latestRake - analysis.previousRake;
  const historicalAverageRake = analysis.periodStats.length
    ? analysis.periodStats.reduce((sum, row) => sum + row.rake, 0) / analysis.periodStats.length
    : 0;
  const historicalAverageActive = analysis.periodStats.length
    ? analysis.periodStats.reduce((sum, row) => sum + row.activePlayers, 0) / analysis.periodStats.length
    : 0;
  const bestPeriod = analysis.periodStats.slice().sort((a, b) => b.rake - a.rake)[0];
  const measuredCohorts = analysis.cohorts.slice(1, -1).filter((cohort) => cohort.total > 0 && cohort.activeNext != null);
  const cohortPlayers = measuredCohorts.reduce((sum, cohort) => sum + cohort.total, 0);
  const cohortRetained = measuredCohorts.reduce((sum, cohort) => sum + cohort.activeNext, 0);
  const factors = [
    { label: "ушедшие после прошлой недели", value: -analysis.lostRake },
    { label: "новички", value: analysis.newcomerRake },
    { label: "вернувшиеся", value: analysis.returnedRake },
    { label: "изменение действующих игроков", value: analysis.continuingDelta },
  ].sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  const cohortLines = analysis.cohorts.slice(-8).map(({ period, total, activeNext, neverReturned }, visibleIndex) => {
    const retention = activeNext == null || !total ? "—" : `${Math.round(activeNext / total * 100)}%`;
    const isBaseline = analysis.cohorts.length <= 8 && visibleIndex === 0;
    return `${displayIso(period.startDate, false)}–${displayIso(period.endDate, false)}: ${isBaseline ? "стартовая база" : "новых"} <b>${total}</b> · остались на следующий отчёт ${retention} · не вернулись ${neverReturned}`;
  });
  const lines = [
    `🧠 <b>Разбор ${analysisEntity(binding)} — ${escapeTelegramHtml(analysisOwner(binding))}</b>`,
    `<b>${displayIso(analysis.latest.startDate)}–${displayIso(analysis.latest.endDate)}</b> к предыдущему отчёту`,
    "",
    `Рейк: <b>${formatRake(analysis.latestRake)}</b>`,
    `Изменение: <b>${delta >= 0 ? "+" : "−"}${formatRake(Math.abs(delta))}</b>`,
    `Средний рейк за доступную историю: <b>${formatRake(historicalAverageRake)}</b>`,
    `Среднее число активных игроков: <b>${formatInteger(Math.round(historicalAverageActive))}</b>`,
    ...(bestPeriod ? [`Лучшая неделя: <b>${displayIso(bestPeriod.period.startDate, false)}–${displayIso(bestPeriod.period.endDate, false)}</b> · ${formatRake(bestPeriod.rake)}`] : []),
    ...(cohortPlayers ? [`Переход новичков в следующий отчёт: <b>${Math.round(cohortRetained / cohortPlayers * 100)}%</b> (${cohortRetained} из ${cohortPlayers})`] : []),
    "",
    "<b>Из чего сложилось изменение</b>",
    ...factors.map((factor) => `${factor.value >= 0 ? "+" : "−"}${formatRake(Math.abs(factor.value))} — ${factor.label}`),
    "",
    `<b>Главный фактор:</b> ${factors[0]?.label || "недостаточно данных"} (${factors[0]?.value >= 0 ? "+" : "−"}${formatRake(Math.abs(factors[0]?.value || 0))})`,
    "",
    "<b>Новички по неделям</b>",
    ...(cohortLines.length ? cohortLines : ["Нет данных."]),
  ];
  const sent = await telegram("editMessageText", { chat_id: chatId, message_id: messageId, text: lines.join("\n"), parse_mode: "HTML", reply_markup: clubAnalysisBackKeyboard(binding) });
  return Boolean(sent.ok);
}

async function sendClubCore(chatId, binding, messageId) {
  const analysis = clubHistoryAnalysis(binding);
  const lines = [
    `💎 <b>Ядро ${analysisEntity(binding)} — ${escapeTelegramHtml(analysisOwner(binding))}</b>`,
    "Экономическое ядро — минимальная группа игроков, которая создала не менее 70% рейка за 4 календарные недели.",
    "",
    `Игроков в ядре: <b>${analysis.core.length}</b> из ${analysis.players.length}`,
    `Доля рейка ядра: <b>${analysis.totalRake ? Math.round(analysis.coreRake / analysis.totalRake * 100) : 0}%</b>`,
    "",
    `🟢 Стабильное ядро: <b>${analysis.stableCore.length}</b>`,
    `⭐ Новые ключевые: <b>${analysis.stars.length}</b>`,
    `🔴 Ядро под угрозой: <b>${analysis.coreAtRisk.length}</b>`,
    `🛡 Регулярные вне ядра: <b>${analysis.support.length}</b>`,
    "",
    `Стабильное ядро активно сейчас и минимум в ${analysis.stableWeeks} из 4 недель.`,
    "Новые ключевые входят в 70% рейка и активны сейчас, но пока имеют короткую историю.",
    "Под угрозой — участники экономического ядра без активности в последнем отчёте.",
    `Опора — регулярные активные игроки следующего слоя, доводящего вклад ядра с 70% до 90% рейка; минимум ${analysis.supportWeeks} из 4 недель.`,
    ...(analysis.skippedPeriods ? ["", `⚠️ Пропущено отчётов без данных ${analysisEntity(binding)}: ${analysis.skippedPeriods}.`] : []),
  ];
  const sent = await telegram("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [
      [{ text: "🟢 Стабильное ядро", callback_data: analysisCallback(binding, "pulse:analysis:list:stable:0") }],
      [{ text: "⭐ Новые ключевые", callback_data: analysisCallback(binding, "pulse:analysis:list:stars:0") }, { text: "🔴 Под угрозой", callback_data: analysisCallback(binding, "pulse:analysis:list:risk:0") }],
      [{ text: "🛡 Регулярные вне ядра", callback_data: analysisCallback(binding, "pulse:analysis:list:support:0") }],
      [{ text: "📋 Всё экономическое ядро", callback_data: analysisCallback(binding, "pulse:analysis:list:core:0") }],
      ...clubAnalysisBackKeyboard(binding).inline_keyboard,
    ] },
  });
  return Boolean(sent.ok);
}

async function sendClubAnalysisList(chatId, binding, kind, page, messageId) {
  const analysis = clubHistoryAnalysis(binding);
  const configs = {
    inactive: { title: "⏸ Неактивны сейчас", rows: analysis.lost },
    recent: { title: "😴 Пропустили последний отчёт", rows: analysis.recentlyInactive },
    dormant: { title: "💤 Неактивны 2+ отчёта подряд", rows: analysis.dormant },
    oneweek: { title: "1️⃣ Один активный отчёт и сейчас неактивны", rows: analysis.oneWeekOnly },
    returned: { title: "🔄 Вернулись после пропуска", rows: analysis.returned },
    new: { title: "🆕 Новички последней недели", rows: analysis.newcomers },
    core: { title: `💎 Всё ядро ${analysisEntity(binding)}`, rows: analysis.core },
    stable: { title: "🟢 Стабильное ядро", rows: analysis.stableCore },
    stars: { title: `⭐ Новые ключевые ${analysisEntity(binding)}`, rows: analysis.stars },
    risk: { title: "🔴 Ядро под угрозой", rows: analysis.coreAtRisk },
    support: { title: "🛡 Регулярные вне ядра", rows: analysis.support },
  };
  const config = configs[kind];
  const pageSize = 15;
  const safePage = Math.max(0, Math.min(Number(page) || 0, Math.max(0, Math.ceil(config.rows.length / pageSize) - 1)));
  const rows = config.rows.slice(safePage * pageSize, (safePage + 1) * pageSize);
  const navigation = [];
  if (safePage > 0) navigation.push({ text: "⬅️", callback_data: analysisCallback(binding, `pulse:analysis:list:${kind}:${safePage - 1}`) });
  if ((safePage + 1) * pageSize < config.rows.length) navigation.push({ text: "➡️", callback_data: analysisCallback(binding, `pulse:analysis:list:${kind}:${safePage + 1}`) });
  const lines = [
    `<b>${config.title} — ${escapeTelegramHtml(analysisOwner(binding))}</b>`,
    `Всего: <b>${config.rows.length}</b>`,
    "",
    ...(rows.length ? rows.map((player, index) => `${safePage * pageSize + index + 1}. <b>${escapeTelegramHtml(player.nick)}</b> (${player.id})\nВсего рейка: ${formatRake(player.totalRake)} · активных отчётов: ${player.activeWeeks} · последний: ${displayIso(player.lastWeek.endDate)}${analysisPlayerClubs(player, binding)}`) : ["Игроков в этой категории нет."]),
  ];
  const keyboard = { inline_keyboard: [
    ...(navigation.length ? [navigation] : []),
    [{ text: "↩️ К разбору", callback_data: analysisCallback(binding, "pulse:analysis") }],
    [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
  ] };
  const sent = await telegram("editMessageText", { chat_id: chatId, message_id: messageId, text: lines.join("\n"), parse_mode: "HTML", reply_markup: keyboard });
  return Boolean(sent.ok);
}

async function sendClubCohortsMenu(chatId, binding, messageId) {
  const analysis = clubHistoryAnalysis(binding);
  const rows = analysis.cohorts.map(({ period, total }, index) => [{
    text: `${index === 0 ? "📚 Стартовая база" : "🆕 Новички"} ${displayIso(period.startDate, false)}–${displayIso(period.endDate, false)} · ${total}`,
    callback_data: analysisCallback(binding, `pulse:analysis:cohort:${index}:0`),
  }]);
  rows.push([{ text: "↩️ К разбору", callback_data: analysisCallback(binding, "pulse:analysis") }]);
  rows.push([{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }]);
  const sent = await telegram("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: `🆕 <b>Когорты игроков — ${escapeTelegramHtml(analysisOwner(binding))}</b>\n\nПервая доступная неделя — стартовая база. В следующих неделях показаны только игроки, которых раньше не было ни в одном загруженном отчёте ${analysisEntity(binding)}.`,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: rows },
  });
  return Boolean(sent.ok);
}

async function sendClubCohortList(chatId, binding, cohortIndex, page, messageId) {
  const analysis = clubHistoryAnalysis(binding);
  const cohort = analysis.cohorts[cohortIndex];
  if (!cohort) return sendClubCohortsMenu(chatId, binding, messageId);
  const cohortRows = analysis.players
    .filter((player) => player.firstIndex === cohortIndex)
    .sort((a, b) => b.totalRake - a.totalRake);
  const pageSize = 15;
  const safePage = Math.max(0, Math.min(Number(page) || 0, Math.max(0, Math.ceil(cohortRows.length / pageSize) - 1)));
  const shown = cohortRows.slice(safePage * pageSize, (safePage + 1) * pageSize);
  const navigation = [];
  if (safePage > 0) navigation.push({ text: "⬅️", callback_data: analysisCallback(binding, `pulse:analysis:cohort:${cohortIndex}:${safePage - 1}`) });
  if ((safePage + 1) * pageSize < cohortRows.length) navigation.push({ text: "➡️", callback_data: analysisCallback(binding, `pulse:analysis:cohort:${cohortIndex}:${safePage + 1}`) });
  const lines = [
    `<b>${cohortIndex === 0 ? "📚 Стартовая база" : "🆕 Новички"} — ${displayIso(cohort.period.startDate)}–${displayIso(cohort.period.endDate)}</b>`,
    `Всего: <b>${cohortRows.length}</b> · остались на следующий отчёт: <b>${cohort.activeNext == null ? "—" : cohort.activeNext}</b> · не вернулись после этой недели: <b>${cohort.neverReturned}</b>`,
    "",
    ...(shown.length ? shown.map((player, index) => `${safePage * pageSize + index + 1}. ${player.currentActive ? "🟢" : "🔴"} <b>${escapeTelegramHtml(player.nick)}</b> (${player.id})\nВсего рейка: ${formatRake(player.totalRake)} · активных отчётов: ${player.activeWeeks} · последний: ${displayIso(player.lastWeek.endDate)}${analysisPlayerClubs(player, binding)}`) : ["Игроков нет."]),
  ];
  const keyboard = { inline_keyboard: [
    ...(navigation.length ? [navigation] : []),
    [{ text: "↩️ К неделям", callback_data: analysisCallback(binding, "pulse:analysis:cohorts") }],
    [{ text: "↩️ К разбору", callback_data: analysisCallback(binding, "pulse:analysis") }],
  ] };
  const sent = await telegram("editMessageText", { chat_id: chatId, message_id: messageId, text: lines.join("\n"), parse_mode: "HTML", reply_markup: keyboard });
  return Boolean(sent.ok);
}

function unionAnalysisClubs(binding) {
  for (const period of insightPeriods()) {
    if (String(period.startDate || "") < CLUB_ANALYSIS_START_DATE) continue;
    const league = (period.leaguePlayerTops?.leagues || [])
      .find((row) => String(row.leagueId) === String(binding.leagueId));
    if (!league) continue;
    return (league.clubs || [])
      .map((club) => ({ clubId: String(club.clubId || club.id || ""), club: String(club.club || club.name || "Без названия") }))
      .filter((club) => club.clubId)
      .sort((a, b) => a.club.localeCompare(b.club, "ru"));
  }
  return [];
}

function unionAnalysisClubBinding(binding, clubId) {
  const club = unionAnalysisClubs(binding).find((row) => row.clubId === String(clubId));
  return club ? {
    type: "club",
    clubId: club.clubId,
    club: club.club,
    leagueId: binding.leagueId,
    league: binding.league,
    analysisFromUnion: true,
  } : null;
}

async function sendUnionAnalysisScopeMenu(chatId, binding, messageId) {
  const sent = await telegram("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: `🧠 <b>Разбор союза — ${escapeTelegramHtml(binding.league)}</b>\n\nЧто проанализировать?`,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [
      [{ text: "🌐 Весь союз", callback_data: "pulse:analysis:scope:union" }],
      [{ text: "🏢 Выбрать конкретный клуб", callback_data: "pulse:analysis:clubs" }],
      [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
    ] },
  });
  return Boolean(sent.ok);
}

async function sendUnionAnalysisClubsMenu(chatId, binding, messageId) {
  const clubs = unionAnalysisClubs(binding);
  const sent = await telegram("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: `🏢 <b>Разбор клуба внутри союза — ${escapeTelegramHtml(binding.league)}</b>\n\nВыберите клуб:`,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [
      ...clubs.slice(0, 80).map((club) => [{ text: club.club, callback_data: `pulse:analysis:scope:club:${club.clubId}` }]),
      [{ text: "↩️ Выбор союза или клуба", callback_data: "pulse:analysis" }],
      [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
    ] },
  });
  return Boolean(sent.ok);
}

function insightMenuKeyboard(includePulseBack = false) {
  return { inline_keyboard: [
    [
      { text: "🆕 Новички", callback_data: "clubinsight:new" },
      { text: "😴 Уснули", callback_data: "clubinsight:sleeping" },
    ],
    [{ text: "💤 Уснули 2 недели", callback_data: "clubinsight:sleeping2" }],
    [
      { text: "🔄 Вернулись", callback_data: "clubinsight:returned" },
      { text: "💪 Стабильные", callback_data: "clubinsight:stable" },
    ],
    ...(includePulseBack ? [[{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }]] : []),
  ] };
}

async function sendInsightPlayersMenu(chatId, binding, messageId) {
  const owner = binding.type === "union" ? `союза «${binding.league}»` : `клуба «${binding.club}»`;
  const sent = await telegram("sendMessage", {
    chat_id: chatId,
    text: `Игроки ${owner}. Что показать?`,
    reply_to_message_id: messageId,
    reply_markup: insightMenuKeyboard(true),
  });
  return Boolean(sent.ok);
}

async function sendInsightPlayers(chatId, binding, kind, editMessageId, returnToPulse = false) {
  const configs = {
    new: { title: "🆕 Новички", note: "Впервые активны в доступной истории отчётов" },
    sleeping: { title: "😴 Уснули", note: "Были активны неделю назад, но не в последней неделе" },
    sleeping2: { title: "💤 Уснули на 2 недели", note: "Играли две недели назад, но не играют две недели подряд" },
    returned: { title: "🔄 Вернулись", note: "Пропустили прошлую неделю и снова играют" },
    stable: { title: "💪 Стабильные", note: "Активны четыре недели подряд" },
  };
  const config = configs[kind];
  const result = insightPlayers(binding, kind);
  const latest = result.periods[0];
  const owner = binding.type === "union" ? binding.league : binding.club;
  const rows = result.rows.slice(0, 20);
  const lines = [
    `<b>${config.title} — ${escapeTelegramHtml(owner)}</b>`,
    `<b>Период: ${displayIso(latest?.startDate)}–${displayIso(latest?.endDate)}</b>`,
    config.note,
    "",
    ...(rows.length ? rows.map((row, index) => {
      const clubs = binding.type === "union" && row.clubs.length ? ` · ${escapeTelegramHtml(row.clubs.join(", "))}` : "";
      return `${index + 1}. <b>${escapeTelegramHtml(row.nick)}</b> (${row.id}) — ${formatRake(row.rake)} рейка${clubs}`;
    }) : ["Игроков в этой категории нет."]),
    ...(result.rows.length > rows.length ? ["", `Показаны первые ${rows.length} из ${result.rows.length}.`] : []),
  ];
  const sent = await telegram("editMessageText", {
    chat_id: chatId,
    message_id: editMessageId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: returnToPulse
      ? { inline_keyboard: [
        [{ text: "⬅️ Назад", callback_data: "pulse:dynamics" }],
        [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
      ] }
      : insightMenuKeyboard(true),
  });
  return Boolean(sent.ok);
}

function insightPulseMetrics(period, binding) {
  const activeRows = insightRowsForBinding(period, binding).filter((row) => row.active);
  if (binding.type === "union") {
    const league = (period.leaguePlayerTops?.leagues || []).find((row) => String(row.leagueId) === String(binding.leagueId));
    const leagueReport = (period.leagueReports?.reports || []).find((row) => String(row.leagueId) === String(binding.leagueId));
    const financialRows = leagueReport ? [leagueReport] : (period.clubReports?.reports || [])
      .filter((row) => String(row.leagueId) === String(binding.leagueId));
    return {
      activePlayers: activeRows.length,
      rake: activeRows.reduce((sum, row) => sum + row.rake, 0),
      winningsAndRake: financialRows.reduce((sum, row) => sum
        + Number(row.metrics?.winnings || 0)
        + Number(row.metrics?.commission || 0), 0),
      activeClubs: (league?.clubs || []).filter((club) => Number(club.rake || 0) !== 0 || (club.playerRows || []).some(insightPlayerActive)).length,
    };
  }
  const club = (period.directory?.clubs || []).find((row) => String(row.id) === String(binding.clubId));
  const clubReport = (period.clubReports?.reports || []).find((row) => String(row.clubId) === String(binding.clubId));
  return {
    activePlayers: activeRows.length,
    rake: Number(club?.rake || 0),
    winningsAndRake: Number(clubReport?.metrics?.winnings || 0) + Number(clubReport?.metrics?.commission || 0),
  };
}

function consecutiveWeeklyPeriods(periods) {
  return periods.every((period, index) => {
    if (!index) return true;
    const newerStart = Date.parse(`${periods[index - 1].startDate}T00:00:00Z`);
    const olderStart = Date.parse(`${period.startDate}T00:00:00Z`);
    return Number.isFinite(newerStart) && Number.isFinite(olderStart) && newerStart - olderStart === 7 * 86400000;
  });
}

function aggregatePulseMetrics(periods, binding) {
  const activePlayerIds = new Set();
  const activeClubIds = new Set();
  let rake = 0;
  let winningsAndRake = 0;
  for (const period of periods) {
    const periodMetrics = insightPulseMetrics(period, binding);
    const rows = insightRowsForBinding(period, binding).filter((row) => row.active);
    rows.forEach((row) => activePlayerIds.add(row.id));
    rake += rows.reduce((sum, row) => sum + Number(row.rake || 0), 0);
    winningsAndRake += Number(periodMetrics.winningsAndRake || 0);
    if (binding.type === "union") {
      const league = (period.leaguePlayerTops?.leagues || []).find((row) => String(row.leagueId) === String(binding.leagueId));
      for (const club of league?.clubs || []) {
        if (Number(club.rake || 0) !== 0 || (club.playerRows || []).some(insightPlayerActive)) {
          activeClubIds.add(String(club.clubId || club.id || club.club || ""));
        }
      }
    }
  }
  return {
    activePlayers: activePlayerIds.size,
    rake,
    winningsAndRake,
    ...(binding.type === "union" ? { activeClubs: activeClubIds.size } : {}),
  };
}

function pulseChange(current, previous, formatter = formatInteger) {
  const delta = Number(current || 0) - Number(previous || 0);
  const percent = Number(previous || 0) ? delta / Math.abs(Number(previous)) * 100 : null;
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "";
  const percentText = percent == null ? "" : ` (${percent > 0 ? "+" : percent < 0 ? "−" : ""}${Math.abs(percent).toLocaleString("ru-RU", { maximumFractionDigits: 0 })}%)`;
  return {
    current: formatter(current),
    previous: formatter(previous),
    change: `${sign}${formatter(Math.abs(delta))}${percentText}`,
  };
}

function pulseMetricLines(label, current, previous, formatter = formatInteger) {
  const value = pulseChange(current, previous, formatter);
  return [
    `<b>${label}</b>`,
    `Сейчас: ${value.current}`,
    `Было: ${value.previous}`,
    `Изменение: <b>${value.change}</b>`,
  ];
}

function pulseKeyboard(mode) {
  return { inline_keyboard: [
    [
      { text: "🆕 Новички", callback_data: "pulse:insight:new" },
      { text: "😴 Уснули", callback_data: "pulse:insight:sleeping" },
    ],
    [{ text: "💤 Уснули 2 недели", callback_data: "pulse:insight:sleeping2" }],
    [
      { text: "🔄 Вернулись", callback_data: "pulse:insight:returned" },
      { text: "💪 Стабильные", callback_data: "pulse:insight:stable" },
    ],
    [{ text: `${mode === "week" ? "✓ " : ""}📈 Динамика за неделю`, callback_data: "pulse:week" }],
    [{ text: `${mode === "month" ? "✓ " : ""}📊 Динамика за месяц`, callback_data: "pulse:month" }],
    ...(mode ? [[{ text: "⬅️ Назад", callback_data: "pulse:dynamics" }]] : []),
    [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
  ] };
}

function liveTablesCategoriesKeyboard() {
  return { inline_keyboard: [
    [{ text: "🏆 Турниры", callback_data: "tables:tournaments" }],
    [{ text: "♠️ Холдем, Омаха, Дурак, 21, OFC, Сека", callback_data: "tables:cash" }],
    [{ text: "⬅️ Главное меню", callback_data: "pulse:menu" }],
  ] };
}

async function sendPublicPulseMenu(chatId, messageId = null, editMessageId = null) {
  const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    text: "Выберите раздел:\n\n/банеры — баннеры на сегодня\n/расписание — расписание турниров\n/столы — столы сейчас",
    reply_markup: { inline_keyboard: [
      [{ text: "🖼 Банеры на сегодня", callback_data: "schedule:banners", style: "success" }],
      [{ text: "📅 Расписание на сегодня", callback_data: "schedule:view:today" }],
      [{ text: "📋 Полное расписание", callback_data: "schedule:view:all" }],
      [{ text: "🟢 Столы сейчас", callback_data: "tables:now" }],
    ] },
    ...(editMessageId ? { message_id: editMessageId } : messageId ? { reply_to_message_id: messageId } : {}),
  });
  return Boolean(sent.ok);
}

async function sendLiveTablesMenu(chatId, messageId = null, editMessageId = null) {
  const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    text: "🟢 <b>Столы сейчас</b>\n\nВыберите раздел:",
    parse_mode: "HTML",
    reply_markup: liveTablesCategoriesKeyboard(),
    ...(editMessageId ? { message_id: editMessageId } : messageId ? { reply_to_message_id: messageId } : {}),
  });
  return Boolean(sent.ok);
}

function liveTablesKeyboard() {
  return { inline_keyboard: [[{ text: "🟢 Столы сейчас", callback_data: "tables:now" }]] };
}

function pulseMainKeyboard(binding, balance, requisitesCount = null) {
  const rows = [
    [{ text: "🗓 Рекомендации", callback_data: "pulse:weekly" }],
    [{ text: "👥 Данные игроков", callback_data: "pulse:players" }],
    ...(binding?.type === "union" ? [[{ text: `🏢 Клубы союза ${String(binding.leagueId) === "184691" ? "Анти-рег" : binding.league}`, callback_data: "pulse:clubs" }]] : []),
    ...(binding?.system && String(binding.leagueId) === "184691" ? [[{ text: "💰 Рейк по союзам", callback_data: "pulse:unionrake:open" }]] : []),
    [{ text: `📊 Итого выигрыш/рейк ${binding?.type === "union" ? "союза" : "клуба"}`, callback_data: "pulse:totals" }],
  ];
  if (binding?.system && String(binding.leagueId) === "184691") {
    rows.push([{ text: "📑 Отчёты", callback_data: "pulse:reports" }]);
  }
  rows.push(...liveTablesKeyboard().inline_keyboard);
  rows.push([{ text: "📅 Расписание турниров", callback_data: "pulse:schedule" }]);
  rows.push([{ text: balanceButtonText(balance), callback_data: "pulse:balance" }]);
  rows.push([{ text: requisiteButtonText(requisitesCount, balance), callback_data: "paymenu:list", style: "success" }]);
  return { inline_keyboard: rows };
}

function pulseCalculationsKeyboard() {
  return { inline_keyboard: [
    [{ text: "📋 Сводка", callback_data: "calc:summary" }],
    [{ text: "🧮 Расчёты", callback_data: "calc:calculations" }],
    [{ text: "🇨🇳 Китайцы", callback_data: "calc:chinese" }, { text: "📊 Доля", callback_data: "calc:share" }],
    [{ text: "🎰 Джекпот", callback_data: "calc:jackpot" }, { text: "↩️ Откаты", callback_data: "calc:kickbacks" }],
    [{ text: "🏆 Оверлеи", callback_data: "calc:overlays" }],
    [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
  ] };
}

async function sendPulseCalculationsMenu(chatId, messageId) {
  const sent = await telegram("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: "🧮 <b>Расчёты Anti-Reg</b>\n\nЧто показать?",
    parse_mode: "HTML",
    reply_markup: pulseCalculationsKeyboard(),
  });
  return Boolean(sent.ok);
}

function unionRakePeriods() {
  return (unionPeriods.periods || []).filter((period) => period.jackpot?.leagues?.length)
    .slice().sort((a, b) => String(b.endDate).localeCompare(String(a.endDate)));
}

async function sendPulseUnionRake(chatId, messageId, selectedMask = 1n, selectedPage = 0, replyId = null) {
  const periods = unionRakePeriods();
  const allowedMask = periods.length ? (1n << BigInt(periods.length)) - 1n : 0n;
  let mask = selectedMask & allowedMask;
  if (!mask && periods.length) mask = 1n;
  const selected = periods.filter((_, index) => (mask & (1n << BigInt(index))) !== 0n);
  const header = [
    "<b>Рейк по союзам — гранд-союз</b>",
    `<b>Выбрано недель: ${selected.length}</b>`,
    `Периоды: ${selected.map((period) => `${displayIso(period.startDate, false)}–${displayIso(period.endDate, false)}`).join(", ")}`,
  ].join("\n");
  const pages = require("../union-rake-breakdown").pages(selected, header);
  const page = Math.max(0, Math.min(pages.length - 1, Math.floor(Number(selectedPage) || 0)));
  const navigation = pages.length > 1 ? [[
    ...(page > 0 ? [{ text: "← Назад", callback_data: `pulse:unionrake:page:${page - 1}:${mask.toString(16)}` }] : []),
    { text: `${page + 1}/${pages.length}`, callback_data: `pulse:unionrake:page:${page}:${mask.toString(16)}` },
    ...(page < pages.length - 1 ? [{ text: "Далее →", callback_data: `pulse:unionrake:page:${page + 1}:${mask.toString(16)}` }] : []),
  ]] : [];
  const sent = await telegram(messageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId, ...(messageId ? {message_id: messageId} : {reply_to_message_id: replyId}),
    text: pages[page], parse_mode: "HTML",
    reply_markup: { inline_keyboard: [
      ...navigation,
      ...periods.map((period, index) => [{
        text: `${(mask & (1n << BigInt(index))) !== 0n ? "✅ " : "▫️ "}${displayIso(period.startDate, false)}–${displayIso(period.endDate, false)}`,
        callback_data: `pulse:unionrake:toggle:${index}:${mask.toString(16)}`,
      }]),
      [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
    ] },
  });
  return Boolean(sent.ok);
}

function pulseUnionClubsKeyboard(binding, selectedMetric = "", selectedMask = 1n) {
  const periods = availableBoundReportPeriods(binding).filter((period) => period.leaguePlayerTops);
  const sectionButton = (metric, icon, label) => ({
    text: `${selectedMetric === metric ? "✓ " : ""}${icon} ${label}`,
    callback_data: `pulse:unionclubs:select:${metric}:${selectedMask.toString(16)}`,
    ...(selectedMetric === metric ? { style: "success" } : {}),
  });
  return { inline_keyboard: [
    [sectionButton("list", "🏢", "Вся информация")],
    [
      sectionButton("rake", "💰", "Рейк"),
      sectionButton("plus", "📈", "Плюс"),
      sectionButton("minus", "📉", "Минус"),
    ],
    ...periods.map((period, index) => [{
      text: `${(selectedMask & (1n << BigInt(index))) !== 0n ? "✅ " : "▫️ "}${displayIso(period.startDate, false)}–${displayIso(period.endDate, false)}`,
      callback_data: `pulse:unionclubs:toggle:${index}:${selectedMetric || "none"}:${selectedMask.toString(16)}`,
    }]),
    [{ text: "🔎 Клубы подробно", callback_data: "pulse:unionclubs:info" }],
    [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
  ] };
}

function pulsePlayersKeyboard(binding, selectedMetric = "rake", selectedMask = 1n) {
  const periods = availableBoundReportPeriods(binding);
  const metricButton = (metric, icon, label) => ({
    text: `${selectedMetric === metric ? "✓ " : ""}${icon} ${label}`,
    callback_data: `pulse:player:select:${metric}:${selectedMask.toString(16)}`,
    ...(selectedMetric === metric ? { style: "success" } : {}),
  });
  return { inline_keyboard: [
    ...(binding?.type === "union" ? [[{ text: `🏢 Клубы союза ${String(binding.leagueId) === "184691" ? "Анти-рег" : binding.league}`, callback_data: "pulse:clubs" }]] : []),
    ...(binding?.system && String(binding.leagueId) === "184691" ? [[{ text: "💰 Рейк по союзам", callback_data: "pulse:unionrake:open" }]] : []),
    [{ text: "📥 Скачать Excel", callback_data: `clubexport:players:${selectedMask.toString(16)}` }],
    [
      { text: "🔎 Найти игрока", callback_data: "pulse:player:search" },
      metricButton("activity", "📊", "Активность"),
    ],
    [
      metricButton("rake", "💰", "Рейк"),
      metricButton("plus", "📈", "Плюс"),
      metricButton("minus", "📉", "Минус"),
      ...(binding?.system && String(binding.leagueId) === "184691"
        ? [{ text: "🎮 Игры", callback_data: "pulse:player:games" }]
        : []),
    ],
    ...periods.map((period, index) => [{
      text: `${(selectedMask & (1n << BigInt(index))) !== 0n ? "✅ " : "▫️ "}${displayIso(period.startDate, false)}–${displayIso(period.endDate, false)}`,
      callback_data: `pulse:players:toggle:${index}:${selectedMetric || "none"}:${selectedMask.toString(16)}`,
    }]),
    [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
  ] };
}

function pulseTotalsKeyboard(binding, reportShown = false) {
  const reports = availableConsecutiveClubReports(binding);
  return { inline_keyboard: [
    ...reports.map((report, index) => [{
      text: `${displayIso(report.startDate, false)}–${displayIso(report.endDate, false)}`,
      callback_data: `pulse:total:toggle:${index}:0`,
    }]),
    [{
      text: `${reportShown ? "✓ " : ""}Всё время`,
      callback_data: "pulse:total:all",
      ...(reportShown ? { style: "success" } : {}),
    }],
    [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
  ] };
}

function historicalClubReports(clubId) {
  const reports = (unionPeriods.periods || []).flatMap((period) =>
    (period.clubReports?.reports || [])
      .filter((report) => String(report.clubId) === String(clubId))
      .map((report) => ({
        ...report,
        metrics: {
          ...(report.metrics || {}),
          balanceApp: Number(report.metrics?.balanceApp ?? report.metrics?.balance ?? 0),
          jackpot: Number(report.metrics?.jackpot ?? report.metrics?.jackpotRefund ?? 0),
        },
        total: Number(report.total ?? report.metrics?.total ?? 0),
      })),
  );
  const unique = new Map();
  for (const report of reports) unique.set(`${report.startDate}/${report.endDate}`, report);
  return [...unique.values()].sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
}

function historicalUnionReports(binding) {
  return (unionPeriods.periods || []).flatMap((period) => {
    const leagueReport = (period.leagueReports?.reports || []).find((report) => String(report.leagueId) === String(binding.leagueId));
    if (leagueReport) return [{
      ...leagueReport,
      metrics: {
        ...(leagueReport.metrics || {}),
        balanceApp: Number(leagueReport.metrics?.balanceApp ?? leagueReport.metrics?.balance ?? 0),
        jackpot: Number(leagueReport.metrics?.jackpot ?? leagueReport.metrics?.jackpotRefund ?? 0),
      },
      total: Number(leagueReport.total ?? leagueReport.metrics?.total ?? 0),
    }];
    const clubReports = (period.clubReports?.reports || []).filter((report) => String(report.leagueId) === String(binding.leagueId));
    if (!clubReports.length) return [];
    const metricKeys = new Set(clubReports.flatMap((report) => Object.keys(report.metrics || {})));
    metricKeys.delete("servicePercent");
    metricKeys.delete("rebatePercent");
    const metrics = Object.fromEntries([...metricKeys].map((key) => [key, clubReports.reduce((sum, report) => sum + Number(report.metrics?.[key] || 0), 0)]));
    const servicePercents = [...new Set(clubReports
      .map((report) => Number(report.metrics?.servicePercent))
      .filter(Number.isFinite))];
    if (servicePercents.length === 1) metrics.servicePercent = servicePercents[0];
    else metrics.serviceIsReportSpecific = true;
    metrics.balanceApp = Number(metrics.balanceApp ?? metrics.balance ?? 0);
    metrics.jackpot = Number(metrics.jackpot ?? metrics.jackpotRefund ?? 0);
    return [{
      league: binding.league,
      leagueId: binding.leagueId,
      startDate: period.startDate,
      endDate: period.endDate,
      metrics,
      total: Number(metrics.total || 0),
    }];
  }).sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
}

function historicalBindingReports(binding) {
  return binding?.type === "union" ? historicalUnionReports(binding) : historicalClubReports(binding?.clubId);
}

function availableConsecutiveClubReports(binding) {
  const reports = historicalBindingReports(binding).sort((a, b) => String(b.endDate).localeCompare(String(a.endDate)));
  if (!reports.length) return [];
  let count = 1;
  for (let index = 1; index < reports.length; index += 1) {
    const newer = Date.parse(`${reports[index - 1].endDate}T00:00:00Z`);
    const older = Date.parse(`${reports[index].endDate}T00:00:00Z`);
    if (newer - older !== 7 * 86400000) break;
    count += 1;
  }
  return reports.slice(0, count);
}

function availableConsecutiveReportWeeks(binding) {
  return availableConsecutiveClubReports(binding).length;
}

function pulseWeeksKeyboard(binding, selectedMask = 0n) {
  const reports = availableConsecutiveClubReports(binding);
  const rows = reports.map((report, index) => {
    const selected = (selectedMask & (1n << BigInt(index))) !== 0n;
    return [{
      text: `${selected ? "✓ " : ""}${displayIso(report.startDate, false)}–${displayIso(report.endDate, false)}`,
      callback_data: `pulse:total:toggle:${index}:${selectedMask.toString(16)}`,
      ...(selected ? { style: "success" } : {}),
    }];
  });
  rows.push([{ text: "Всё время", callback_data: "pulse:total:all" }]);
  rows.push([{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }]);
  return { inline_keyboard: rows };
}

async function sendPulseWeeksMenu(chatId, binding, messageId, selectedMask = 0n, mediaMessage = false) {
  const count = availableConsecutiveReportWeeks(binding);
  const text = count
    ? `Выберите одну или несколько недель.\n\nДоступно последовательных отчётов: ${count}.`
    : "Для этого клуба пока нет последовательных недельных отчётов.";
  const sent = await telegram(mediaMessage ? "editMessageCaption" : messageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    ...(messageId ? { message_id: messageId } : {}),
    ...(mediaMessage ? { caption: text } : { text }),
    reply_markup: pulseWeeksKeyboard(binding, selectedMask),
  });
  return Boolean(sent.ok);
}

async function sendPulseSubmenu(chatId, binding, type, messageId, selectedMetric = "", selectedMask = 1n, mediaMessage = false) {
  const isPlayers = type === "players";
  if (isPlayers && !mediaMessage) {
    const periods = availableBoundReportPeriods(binding);
    const selected = periods.filter((_, index) => (selectedMask & (1n << BigInt(index))) !== 0n);
    return sendPulsePlayerTops(chatId, binding, selectedMetric || "rake", selected, selectedMask, messageId);
  }
  const text = isPlayers
    ? `👥 <b>Игроки — ${escapeTelegramHtml(binding.type === "union" ? binding.league : binding.club)}</b>\n\nЧто показать?`
    : `📊 <b>Отчёты — ${escapeTelegramHtml(binding.type === "union" ? binding.league : binding.club)}</b>\n\nКакой период показать?`;
  const sent = await telegram(mediaMessage ? "editMessageCaption" : "editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    ...(mediaMessage ? { caption: text } : { text }),
    parse_mode: "HTML",
    reply_markup: isPlayers ? pulsePlayersKeyboard(binding, selectedMetric || "rake", selectedMask) : pulseTotalsKeyboard(binding),
  });
  return Boolean(sent.ok);
}

async function routePulseRootCallback(callback) {
  // Navigation edits the original message, preserving its Telegram pin.
  return callback;
}

function recommendationActionButtons(result = {}) {
  return [
    [{ text: `⚠️ На кого обратить внимание · ${(result.attention || []).length}`, callback_data: "weeklyhistory:attention:0" }],
    [{ text: "💤 Перестали играть", callback_data: "weeklyhistory:inactive:0" }],
    [{ text: "📊 Разбор игроков", callback_data: "weeklyhistory:analysis:0" }],
    [{ text: "🔀 Перебежчики", callback_data: "playermoves:0" }],
  ];
}

function inactivityActionButtons(result = {}) {
  const button = (kind, label) => ({ text: `${label} · ${(result[kind] || []).length}`, callback_data: `weeklyhistory:${kind}:0` });
  return [
    [button("first", "Пропущена последняя неделя")],
    [button("middle", "Пропущены 2 недели подряд")],
    ...(result.third?.length ? [[button("third", "Пропущены 3 недели подряд")]] : []),
    [button("long", "Пропущены 4 недели подряд")],
    ...(result.older?.length ? [[button("older", "Пропущено больше 4 недель подряд")]] : []),
    [button("single", "Играли одну неделю")],
    ...(result.unknown?.length ? [[button("unknown", "Срок неизвестен")]] : []),
  ];
}

function movementPlaceText(place) {
  const label = place.clubId ? `клуб ${place.club}${place.league ? ` (союз ${place.league})` : ""}` : `союз ${place.league}; клуб неизвестен`;
  return escapeTelegramHtml(label.slice(0, 110));
}

async function sendPlayerMovements(chatId, binding, page, messageId) {
  const result = require("../player-movements").analyze(unionPeriods.periods || [], binding);
  const size = 3;
  page = Math.min(Math.max(0, Number(page) || 0), Math.max(0, Math.ceil(result.players.length / size) - 1));
  const lines = [`<b>🔀 Перебежчики — ${escapeTelegramHtml(binding.club || binding.league)}</b>`,
    result.latest ? `Последняя неделя: ${displayIso(result.latest.startDate)}–${displayIso(result.latest.endDate)}` : "Нет завершённых отчётов.",
    `Найдены в других местах: ${result.players.length}; в последнюю неделю: ${result.currentCount}.`];
  const locationList = places => {
    const labels = [...new Set(places.map(movementPlaceText))];
    return labels.slice(0,3).join(", ") + (labels.length > 3 ? `; ещё ${labels.length-3}` : "");
  };
  if (!result.sourceCovered && result.latest) lines.push("По вашему клубу/союзу за последнюю неделю недостаточно данных.");
  for (const p of result.players.slice(page*size,page*size+size)) {
    lines.push("", `<b>${escapeTelegramHtml(p.nick.slice(0,40))} (${escapeTelegramHtml(p.id)})</b>`,
      `• Впервые замечен: ${displayIso(p.firstSeen)} — ${locationList(p.origins)}.`,
      `• У вас: впервые ${displayIso(p.firstSource)}; последняя активность ${displayIso(p.lastSource)}.`,
      `• Сейчас у вас: ${p.sourceActive === null ? "нет данных" : p.sourceActive ? "играет" : "активность не найдена"}.`);
    for (const d of p.destinations.slice(0,2)) lines.push(`• ${d.lastDate === result.latest?.startDate ? "Активен" : "Ранее замечен"}: ${movementPlaceText(d)}; впервые ${displayIso(d.firstDate)}, последняя активность ${displayIso(d.lastDate)}.`);
    if (p.destinations.length>2) lines.push(`• Других мест ещё: ${p.destinations.length-2}.`);
    lines.push(p.chronology === "earlier" ? "В другом месте замечен раньше, чем у вас — новым переходом не считаем."
      : p.chronology === "same" ? "Впервые замечен у вас и вне одновременно; порядок внутри недели неизвестен."
      : "В другом месте замечен позже, чем у вас; мог играть параллельно.");
  }
  if (!result.players.length) lines.push("", "Совпадений в других клубах/союзах по доступным данным нет.");
  lines.push("", `Страница ${page+1}/${Math.max(1,Math.ceil(result.players.length/size))}.`);
  const navigation = [];
  if (page) navigation.push({text:"⬅️",callback_data:`playermoves:${page-1}`});
  if ((page+1)*size<result.players.length) navigation.push({text:"➡️",callback_data:`playermoves:${page+1}`});
  return telegram("editMessageText",{chat_id:chatId,message_id:messageId,text:lines.join("\n"),parse_mode:"HTML",
    reply_markup:{inline_keyboard:[...(navigation.length?[navigation]:[]),
      ...result.players.slice(page*size,page*size+size).filter(p=>/^\d{1,20}$/.test(p.id)).map(p=>[{text:`🔎 ${p.nick.slice(0,35)} — все места`,callback_data:`playermove:${p.id}:0`}]),
      [{text:"↩️ К рекомендациям",callback_data:"weeklyhistory:overview:0"}],
      [{text:"↩️ Главное меню",callback_data:"pulse:menu"}],
    ]}});
}

async function sendPlayerMovementDetails(chatId, binding, playerId, page, messageId) {
  const result = require("../player-movements").analyze(unionPeriods.periods || [], binding);
  const player = result.players.find(p => p.id === playerId);
  if (!player) return sendPlayerMovements(chatId,binding,0,messageId);
  const size = 5;
  page = Math.min(Math.max(0,Number(page)||0),Math.max(0,Math.ceil(player.history.length/size)-1));
  const lines = [`<b>${escapeTelegramHtml(player.nick.slice(0,40))} (${escapeTelegramHtml(player.id)}) — история мест</b>`,
    `Первое наблюдение: неделя с ${displayIso(player.firstSeen)}. У вас — с ${displayIso(player.firstSource)}.`,
    "Места перечислены по первому появлению в доступных отчётах. Порядок внутри одной недели неизвестен."];
  for (const place of player.history.slice(page*size,page*size+size)) lines.push("",
    `• ${movementPlaceText(place)}${place.source ? " — у вас" : ""}${place.firstDate === player.firstSeen ? "; первое наблюдение" : ""}.`,
    `Впервые: ${displayIso(place.firstDate)}; последняя активность: ${displayIso(place.lastDate)}${place.lastDate === result.latest?.startDate ? "; активен в последнюю неделю" : ""}.`);
  lines.push("",`Страница ${page+1}/${Math.max(1,Math.ceil(player.history.length/size))}.`);
  const navigation = [];
  if (page) navigation.push({text:"⬅️",callback_data:`playermove:${player.id}:${page-1}`});
  if ((page+1)*size<player.history.length) navigation.push({text:"➡️",callback_data:`playermove:${player.id}:${page+1}`});
  return telegram("editMessageText",{chat_id:chatId,message_id:messageId,parse_mode:"HTML",text:lines.join("\n"),reply_markup:{inline_keyboard:[
    ...(navigation.length?[navigation]:[]),[{text:"↩️ Перебежчики",callback_data:"playermoves:0"}],
    [{text:"↩️ Главное меню",callback_data:"pulse:menu"}],
  ]}});
}

function playerHistoryForBinding(binding,through) {
  const reports = binding ? availableBoundReportPeriods(binding)
    .filter(p => (!through || p.endDate<=through) && Date.parse(`${p.endDate}T23:59:59.999+07:00`) < Date.now()) : [];
  return require("../weekly-recommendations").cached(binding || { type: "club", clubId: "none" }, reports, () => {
    const periods = reports.map(p => {
        const data = binding.type === "union"
          ? (p.leaguePlayerTops?.leagues || []).find(r => String(r.leagueId) === String(binding.leagueId))?.players
          : (p.directory?.clubs || []).find(r => String(r.id) === String(binding.clubId))?.playerRows;
        return { startDate: p.startDate, endDate: p.endDate, rows: Array.isArray(data) ? insightRowsForBinding(p, binding) : null };
      });
    return require("../weekly-activity").analyze(periods);
  });
}

async function sendPlayerHistory(chatId, binding, kind, page, messageId) {
  const result = playerHistoryForBinding(binding);
  const attentionPage = Math.min(Math.max(0, page), Math.max(0, Math.ceil(result.attention.length / 10) - 1));
  const reviews = kind === "attention" ? await require("../weekly-recommendations").read(redisPipeline, chatId, binding, result, result.attention.slice(attentionPage * 10, attentionPage * 10 + 10)) : {};
  if (kind === "key" && !result.currentMissing) {
    return telegram("editMessageText", { chat_id: chatId, message_id: messageId, parse_mode: "HTML",
      text: `<b>⭐ Ключевые — ${escapeTelegramHtml(binding.club || binding.league)}</b>\n\n${result.key.length} игроков дают ${Math.round(result.keyRakeShare)}% рейка за 4 календарные недели.\n\n• Стабильные — играют сейчас и минимум в 2 из 4 недель.\n• Новые ключевые — играют сейчас, пока отмечены только в одной неделе этого окна.\n• Регулярные вне ядра — играют минимум в 3 из 4 недель и входят в следующую группу по вкладу до 90% рейка.\n\nНеактивные ключевые и значимые снижения — в «Проработать».`,
      reply_markup: { inline_keyboard: [
        ...[["stablekey", "🟢 Стабильные ключевые"], ["newkey", "⭐ Новые ключевые"], ["support", "🛡 Регулярные вне ядра"], ["keyall", "📋 Все ключевые"]]
          .map(([k,label]) => [{ text: `${label} · ${result[k].length}`, callback_data: `weeklyhistory:${k}:0` }]),
        [{ text: "⚠️ Проработать", callback_data: "weeklyhistory:attention:0" }],
        [{ text: "↩️ К разбору игроков", callback_data: "weeklyhistory:analysis:0" }],
        [{ text: "↩️ Главное меню", callback_data: "pulse:menu" }],
      ] } });
  }
  if (kind === "analysis" && !result.currentMissing) {
    return telegram("editMessageText", { chat_id: chatId, message_id: messageId, parse_mode: "HTML",
      text: `<b>Разбор игроков — ${escapeTelegramHtml(binding.club || binding.league)}</b>\n⭐ Ключевые — минимальная группа, которая вместе даёт не менее 70% рейка за 4 календарные недели. Для сигналов также учитывается вклад до текущей недели.\n\nЗаметное изменение: от 1% рейка клуба прошлой недели либо от 20% рейка игрока при вкладе от 0,25% рейка клуба. Обычный уровень — медиана до 4 предыдущих недель; нужен минимум 3 отчёта и 2 игровые недели. Снижение от обычного уровня — от 20% с порогом 0,25% рейка клуба.`,
      reply_markup: { inline_keyboard: [
        ...[["key", "⭐ Ключевые"], ["growth", "📈 Выросли"], ["decline", "📉 Снизились"]].map(([k, label]) => [{ text: `${label} · ${result[k].length}`, callback_data: `weeklyhistory:${k}:0` }]),
        [{ text: "↩️ К сводке", callback_data: "weeklyhistory:overview:0" }],
        [{ text: "↩️ Главное меню", callback_data: "pulse:menu" }]] } });
  }
  if (kind === "inactive" && !result.currentMissing) {
    const current = result.periods[0];
    const text = [`<b>Перестали играть — ${escapeTelegramHtml(binding.club || binding.league)}</b>`,
      current ? `${displayIso(current.startDate)}–${displayIso(current.endDate)}` : "Нет данных",
      "", `Не играли в отчётную неделю: ${result.inactive.length}.`, "Выберите группу:"];
    return telegram("editMessageText", { chat_id: chatId, message_id: messageId, text: text.join("\n"), parse_mode: "HTML",
      reply_markup: { inline_keyboard: [...inactivityActionButtons(result),
        [{ text: "↩️ К сводке", callback_data: "weeklyhistory:overview:0" }],
        [{ text: "↩️ Главное меню", callback_data: "pulse:menu" }]] } });
  }
  const names = { keyall: "⭐ Все ключевые игроки", stablekey: "🟢 Стабильные ключевые", newkey: "⭐ Новые ключевые", support: "🛡 Регулярные вне ядра", key: "⭐ Ключевые игроки", growth: "📈 Вырос рейк", decline: "📉 Снизился рейк", attention: "⚠️ Обратить внимание", first: "Пропущена последняя неделя", middle: "Пропущены 2 недели подряд", third: "Пропущены 3 недели подряд", long: "Пропущены 4 недели подряд", older: "Пропущено больше 4 недель подряд", single: "Играли одну неделю и не вернулись", unknown: "Срок отсутствия неизвестен" };
  if (!names[kind] || result.currentMissing) {
    return telegram("editMessageText", { ...await weeklySummary(chatId, binding), message_id: messageId });
  }
  const rows = result[kind];
  page = Math.min(Math.max(0, page), Math.max(0, Math.ceil(rows.length / 10) - 1));
  const current = result.periods[0];
  const text = [`<b>${names[kind]}</b>`, escapeTelegramHtml(binding.club || binding.league),
    current ? `${displayIso(current.startDate)}–${displayIso(current.endDate)}` : "Нет данных", "",
    `Всего: ${rows.length} · страница ${page + 1}/${Math.max(1, Math.ceil(rows.length / 10))}`];
  const keyGroup = ["keyall", "stablekey", "newkey", "support"].includes(kind);
  const analytical = keyGroup || ["key", "growth", "decline", "attention"].includes(kind);
  if (analytical) text.push(`⭐ — ${result.key.length} игроков, которые вместе дают ${Math.round(result.keyRakeShare)}% рейка за 4 календарные недели.`);
  if (kind === "attention") text.push("Приоритет — по отклонению от обычного уровня; при короткой истории — по недельному снижению или рейку последней игры. Откройте сигнал, чтобы изменить статус.");
  if (["growth", "decline"].includes(kind) && !result.comparable) text.push("Нет двух последовательных отчётов с данными игроков для сравнения.");
  for (const p of rows.slice(page * 10, page * 10 + 10)) {
    const name = `${p.key ? "⭐ " : ""}${escapeTelegramHtml(p.nick.slice(0, 60))} (${escapeTelegramHtml(p.id)})`;
    if (keyGroup && kind !== "support") text.push(`${name} — доля рейка: ${p.rakeShare.toFixed(1)}%; ${playerContributionText(p, result.comparable)}`);
    else if (kind === "attention") text.push(`${name} — ${p.attentionReason}; ${weeklyReviewLabel(reviews[p.id]?.status)}; рейк недели: ${formatRake(p.currentRake)}.`);
    else if (analytical) text.push(`${name} — ${playerContributionText(p, result.comparable)}`);
    else text.push(`${name} — ${p.absentWeeks === null ? `последняя игра: ${displayIso(p.lastDate)}; есть пропуски отчётов` : `пропущено недель: ${p.absentWeeks}`}`);
  }
  if (!rows.length) text.push("Игроков в этой группе нет.");
  const keyboard = analytical && kind !== "attention" ? [[{ text: "↩️ К разбору игроков", callback_data: "weeklyhistory:analysis:0" }]] : [];
  if (keyGroup) keyboard.splice(0, 1, [{ text: "↩️ К ключевым игрокам", callback_data: "weeklyhistory:key:0" }]);
  if (kind === "attention") for (const p of rows.slice(page * 10, page * 10 + 10)) keyboard.push([{
    text: `🔎 ${p.nick.slice(0, 35)} · ${weeklyReviewLabel(reviews[p.id]?.status)}`,
    callback_data: `weeklysignal:view:${require("../weekly-recommendations").token(binding,result,p)}`,
  }]);
  if (!analytical) keyboard.push([{ text: "↩️ Перестали играть", callback_data: "weeklyhistory:inactive:0" }]);
  const navigation = [];
  if (page) navigation.push({ text: "⬅️", callback_data: `weeklyhistory:${kind}:${page - 1}` });
  if ((page + 1) * 10 < rows.length) navigation.push({ text: "➡️", callback_data: `weeklyhistory:${kind}:${page + 1}` });
  if (navigation.length) keyboard.unshift(navigation);
  keyboard.push([{ text: "↩️ К сводке", callback_data: "weeklyhistory:overview:0" }]);
  keyboard.push([{ text: "↩️ Главное меню", callback_data: "pulse:menu" }]);
  return telegram("editMessageText", { chat_id: chatId, message_id: messageId, text: text.join("\n"), parse_mode: "HTML", reply_markup: { inline_keyboard: keyboard } });
}

function weeklyReviewLabel(status) {
  return status === "checked" ? "Проверено" : status === "watch" ? "Наблюдать" : "Не разобрано";
}

async function sendWeeklySignal(chatId, binding, result, player, messageId) {
  const review = require("../weekly-recommendations");
  const statuses = await review.read(redisPipeline,chatId,binding,result,[player]);
  const state = statuses[player.id];
  const token = review.token(binding,result,player);
  const current = result.periods[0];
  const lines = [`<b>${escapeTelegramHtml(player.nick.slice(0,60))} (${escapeTelegramHtml(player.id)})</b>`,
    `${displayIso(current.startDate)}–${displayIso(current.endDate)}`,
    "", `<b>❗ Что сделать: ${escapeTelegramHtml(player.action || "Проверить изменение активности по отчётам.")}</b>`, "",
    ...(player.active ? [player.attentionReason] : []), playerContributionText(player,result.comparable),
    player.baselineReady ? `Обычный рейк: ${formatRake(player.baselineRake)}; отклонение: ${formatRake(player.baselineDelta)}.` : "Для обычного уровня пока недостаточно истории.",
    `Данные: ${player.confidence}.`,
    player.currentHands !== null && player.baselineHands !== null ? `Раздачи: обычно ${formatRake(player.baselineHands)} → сейчас ${formatRake(player.currentHands)}.` : "Число раздач недоступно для сравнения.",
    "", `Статус: ${weeklyReviewLabel(state?.status)}.`,
    ...(state?.updatedAt ? [`Изменён: ${escapeTelegramHtml(state.updatedAt)}; ID: ${escapeTelegramHtml(state.actor)}.`] : [])];
  return telegram("editMessageText", { chat_id:chatId, message_id:messageId, parse_mode:"HTML", text:lines.join("\n"),
    reply_markup:{inline_keyboard:[
      ...[ ["checked","✅ Проверено"], ["watch","👀 Наблюдать"] ].map(([action,label]) => [{text:label,callback_data:`weeklysignal:${action}:${token}`}]),
      ...( /^\d+$/.test(player.id) ? [[{text:"👤 Профиль игрока",callback_data:`pulse:weeklyplayer:${player.id}`}]] : []),
      [{text:"↩️ Все сигналы",callback_data:"weeklyhistory:attention:0"}],
      [{text:"↩️ К сводке",callback_data:"weeklyhistory:overview:0"}],
    ]} });
}

async function sendClubExport(chatId, binding, kind, selection) {
  let headers, rows;
  if (kind === "players") {
    const mask = BigInt(`0x${selection}`);
    const periods = availableBoundReportPeriods(binding).filter((p,i) => (mask & (1n << BigInt(i))) !== 0n);
    if (!periods.length) throw new Error("Не выбран период экспорта");
    headers = ["Клуб / союз", "Начало недели", "Конец недели", "ID игрока", "Ник", "Рейк", "Выигрыш", "Активен"];
    rows = require("../export-sort").players(periods.flatMap(p => insightRowsForBinding(p,binding).map(r => [binding.club || binding.league, p.startDate,p.endDate,String(r.id),r.nick,r.rake,r.winnings,r.active ? "Да" : "Нет"])));
  } else {
    const balance = kind === "payment" ? {history: []} : await getChatBalance(chatId,0);
    const payment = kind === "main" ? [] : await getPaymentBalanceHistory(chatId,Infinity);
    balance.history = balance.history.map(e => !e.rub && !e.usd && e.action ? { ...e, rub: { action: e.action, cents: e.action === "adjust" ? e.delta : e.cents } } : e);
    headers = ["Клуб / союз", "Счёт", "Дата UTC", "Валюта", "Действие", "Сумма", "Автор / контрагент", "Комментарий", "Комиссия (учтена)"];
    rows = require("../export-sort").history([["Основной",balance.history],["Реквизиты",payment]].flatMap(([name,entries]) => entries.filter(e => selection === "all" || balanceHistoryWeek(e.timestamp) === selection).flatMap(e => ["rub","usd"].filter(c => e[c]).map(c => [binding.club || binding.league,name,e.timestamp || "Неизвестна",c === "rub" ? "RUB" : "USD",e[c].action,e[c].cents/100,e.actor || "",e.comment || "",e.commission || ""]))));
  }
  const caption = `${binding.club || binding.league}: ${kind === "players" ? "игроки по выбранным неделям" : "история расчётов · " + selection}. Строк: ${rows.length}. Источник: сохранённые данные бота.`;
  return sendClubWorkbook(chatId, headers, rows, caption, `${kind}-${selection}.xlsx`);
}

async function sendClubWorkbook(chatId, headers, rows, caption, filename) {
  const bytes = require("../table-xlsx").workbook(headers, rows);
  const form = new FormData(); form.append("chat_id", String(chatId));
  form.append("caption", caption);
  form.append("document", new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), filename);
  const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendDocument`, { method: "POST", body: form, signal: AbortSignal.timeout(20000) });
  const sent = await response.json(); if (!sent.ok) throw new Error(sent.description || "Не удалось отправить Excel");
  return true;
}

function playerContributionText(player, comparable) {
  const total = `рейк за календарное окно: ${formatRake(player.totalRake)}`;
  if (!player.active) return `не играл в отчётную неделю${player.absentWeeks === null ? "; срок неизвестен" : `; пропущено недель: ${player.absentWeeks}`}; рейк последней игры: ${formatRake(player.lastRake)}`;
  if (!comparable) return `рейк недели: ${formatRake(player.currentRake)}; ${total}`;
  const change = `${player.delta > 0 ? "+" : ""}${formatRake(player.delta)}`;
  const percent = player.previousRake > 0 ? ` (${player.delta > 0 ? "+" : ""}${Math.round(player.delta / player.previousRake * 100)}%)` : "";
  return `рейк ${formatRake(player.previousRake)} → ${formatRake(player.currentRake)}; ${change}${percent}${player.key ? `; ${total}` : ""}`;
}

function weeklyActivityConclusion(result) {
  if (!result.comparable) return {
    conclusion: "Динамику игроков к прошлой неделе рассчитать нельзя: нет двух последовательных отчётов с данными.",
    recommendation: "Проверьте наличие данных текущей и предыдущей недель. Доступные сигналы показаны ниже.",
  };
  const delta = result.currentTotal - result.previousTotal;
  const activeDelta = result.active.length - result.players.filter(player => player.previousActive).length;
  const direction = delta > 0 ? "вырос" : delta < 0 ? "снизился" : "не изменился";
  const displayedDelta = delta > 0 ? `+${formatRake(delta)}` : formatRake(Math.abs(delta));
  const activity = activeDelta === 0 ? "число активных игроков не изменилось" :
    `активных игроков стало ${activeDelta > 0 ? "больше" : "меньше"} на ${Math.abs(activeDelta)}`;
  const conclusion = `Рейк ${direction} на ${displayedDelta}; ${activity}.`;
  if (result.attention.length) {
    const names = result.attention.slice(0, 3).map(player => `${player.key ? "⭐ " : ""}${escapeTelegramHtml(player.nick.slice(0, 30))}`).join(", ");
    return { conclusion, recommendation: `Проверьте сигналы: ${names}. Причины и действия — в карточках «Обратить внимание».` };
  }
  if (result.growth.length) {
    const player = result.growth[0];
    return { conclusion, recommendation: `У ${escapeTelegramHtml(player.nick.slice(0, 30))} крупнейший недельный прирост рейка. Сопоставьте его с числом раздач и обычным уровнем.` };
  }
  return { conclusion, recommendation: "Новых неразобранных сигналов по текущим критериям нет. Проверьте общий вклад групп игроков и отмеченные для наблюдения сигналы." };
}

async function weeklySummary(chatId, binding) {
  const result = playerHistoryForBinding(binding);
  const current = result.periods[0];
  const keyboard = { inline_keyboard: [[{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }]] };
  if (!current) return { chat_id: chatId, text: "Пока нет завершённых недельных отчётов.", reply_markup: keyboard };
  const title = `<b>Активность — ${escapeTelegramHtml(binding.club || binding.league)}</b>\n${displayIso(current.startDate)}–${displayIso(current.endDate)}`;
  if (result.currentMissing) return { chat_id: chatId, parse_mode: "HTML", reply_markup: keyboard, text: `${title}\n\nВ отчёте нет данных игроков. Активность не рассчитана.` };
  const reviews = await require("../weekly-recommendations").read(redisPipeline,chatId,binding,result);
  const openAttention = result.attention.filter(p => !["checked","watch"].includes(reviews[p.id]?.status));
  const watching = result.attention.filter(p => reviews[p.id]?.status === "watch");
  const checked = result.attention.filter(p => reviews[p.id]?.status === "checked");
  keyboard.inline_keyboard.unshift(...recommendationActionButtons(result));
  const summary = weeklyActivityConclusion({ ...result, attention: openAttention });
  const lines = [title, "", `<b>Краткий вывод:</b> ${summary.conclusion}`,
    "", `<b>Из ${result.players.length} игроков:</b>`,
    `• Играли — ${result.active.length}.`,
    `• Впервые играли — ${result.new.length} (из игравших).`,
    `• Вернулись — ${result.returned.length} (из игравших).`,
    `• Не играли — ${result.inactive.length}.`];
  const priorities = openAttention.slice(0, 3);
  const actions = priorities.length
    ? ["<b>❗ Главное — что сделать</b>", ...priorities.map((p, index) =>
      `${index + 1}. <b>${escapeTelegramHtml(p.nick.slice(0, 40))} (${escapeTelegramHtml(p.id)})</b>\n${escapeTelegramHtml(p.action || "Проверить изменение активности по отчётам.")}`),
      ...(openAttention.length > priorities.length ? [`Остальные ${openAttention.length - priorities.length} — в «Проработать».`] : []),
      "После проверки отметьте сигнал: «Проверено» или «Наблюдать»."]
    : ["<b>Ключевые действия</b>", watching.length ? `Проверить ${watching.length} сигналов на наблюдении при следующем отчёте.` : "Новых сигналов для проверки нет."];
  lines.splice(3, 0, "", ...actions, "");
  const highlight = (heading, rows, limit, reasons = false) => {
    lines.push("", `<b>${heading}</b>`);
    if (!rows.length) lines.push("• Нет игроков по этим критериям.");
    for (const p of rows.slice(0, limit)) {
      const reason = reasons && p.active ? `${p.attentionReason}; ` : "";
      const baseline = p.baselineReady ? `; обычный рейк: ${formatRake(p.baselineRake)}` : "";
      lines.push(`• <b>${p.key ? "⭐ " : ""}${escapeTelegramHtml(p.nick.slice(0, 40))} (${escapeTelegramHtml(p.id)})</b>`);
      const details = `${reason}${playerContributionText(p, result.comparable)}${baseline}`;
      lines.push(...details.split(/;\s*/).map(line => line.charAt(0).toUpperCase() + line.slice(1)), "");
    }
    if (rows.length > limit) lines.push(reasons
      ? `<b>❗ Ещё ${rows.length - limit} — в «Обратить внимание».</b>`
      : `Ещё ${rows.length - limit} — в «Разбор игроков → Выросли».`);
  };
  lines.push("", "<b>⚠️ Проработать</b>");
  highlight("Играли, но рейк снизился относительно прошлой недели или обычного уровня:", openAttention.filter(p => p.active), 2, true);
  highlight("Не играли — значимые пропуски:", openAttention.filter(p => !p.active), 2, true);
  lines.push("Причины снижения нужно проверить. Действия и статусы — в карточках «Обратить внимание».");
  if (watching.length || checked.length) lines.push(`• На наблюдении — ${watching.length}. Проверено — ${checked.length}; проверенные исключены из «Проработать».`);
  if (result.comparable) highlight("📈 Дополнительно отметить — заметно вырос рейк:", result.growth, 2);
  else lines.push("", "📈 Рост рейка: нет двух последовательных отчётов с данными игроков для сравнения.");
  if (result.breakdown) {
    const b = result.breakdown;
    const signed = n => `${n > 0 ? "+" : ""}${formatRake(n)}`;
    lines.push("", "<b>Вклад в изменение рейка клуба:</b>",
      `• Новые: ${signed(b.new)};`,
      `• Вернувшиеся: ${signed(b.returned)}.`,
      `• Продолжающие играть: ${signed(b.continuing)};`,
      `• Отсутствующие: ${signed(b.absent)} (по данным прошлой недели).`);
  }
  if (result.key.length) lines.push("", `⭐ <b>Ключевые:</b> ${result.key.map(p => escapeTelegramHtml(p.nick.slice(0, 40))).join(", ")}.`);
  if (!result.historyComplete) lines.push("Есть пропуски данных: новые игроки и одна игровая неделя определены по доступным отчётам.");
  return { chat_id: chatId, parse_mode: "HTML", reply_markup: keyboard, text: lines.join("\n") };
}

async function enqueueWeeklySummaries() {
  // Automatic activity broadcasts are disabled. Activity remains available on request.
  return;
}

async function sendPulseMainMenu(chatId, binding, messageId = null, editMessageId = null) {
  const owner = binding.type === "union" ? binding.league : binding.club;
  const balance = await getChatBalance(chatId);
  const requisitesCount = isRedisConfigured() ? visiblePaymentDetails(await listPaymentDetails(), chatId).length : null;
  const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    ...(editMessageId ? { message_id: editMessageId } : { reply_to_message_id: messageId }),
    text: `<b>❤️ Пульс ${binding.type === "union" ? "союза" : "клуба"} — ${escapeTelegramHtml(owner)}</b>\n\nЧто показать?`,
    parse_mode: "HTML",
    reply_markup: pulseMainKeyboard(binding, balance, requisitesCount),
  });
  return Boolean(sent.ok);
}

async function sendPulseUnionClubsMenu(chatId, binding, messageId) {
  const sent = await telegram("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: `🏢 <b>Клубы союза — ${escapeTelegramHtml(binding.league)}</b>\n\nЧто показать?`,
    parse_mode: "HTML",
    reply_markup: pulseUnionClubsKeyboard(binding),
  });
  return Boolean(sent.ok);
}

function aggregateUnionClubs(binding, periods) {
  const clubs = new Map();
  for (const period of periods) {
    const league = (period.leaguePlayerTops?.leagues || []).find((row) => String(row.leagueId) === String(binding.leagueId));
    for (const row of league?.clubs || []) {
      const id = String(row.clubId || row.id || row.club || "");
      if (!id) continue;
      const current = clubs.get(id) || { clubId: row.clubId || row.id, club: row.club || id, rake: 0, winLose: 0, players: new Set(), activePlayers: new Set(), playerCount: 0, activePlayerCount: 0 };
      current.rake += Number(row.rake || 0);
      current.winLose += Number(row.winLose || 0);
      current.playerCount = Math.max(current.playerCount, Number(row.players || 0));
      current.activePlayerCount = Math.max(current.activePlayerCount, Number(row.activePlayers || 0));
      for (const player of row.playerRows || []) {
        const playerId = String(player.playerId || player.id || "");
        if (!playerId) continue;
        current.players.add(playerId);
        if (Number(player.rake || 0) !== 0 || Number(player.winnings || 0) !== 0) current.activePlayers.add(playerId);
      }
      clubs.set(id, current);
    }
  }
  return [...clubs.values()];
}

async function sendPulseUnionClubStats(chatId, binding, metric, selectedPeriods, selectedMask, editMessageId, replyId = null, requestedPage = 0) {
  const configs = {
    list: { title: "Клубы и рейк", field: "rake", filter: (row) => row.rake !== 0 || row.winLose !== 0, sort: (a, b) => b.rake - a.rake },
    rake: { title: "Топ клубов по рейку", field: "rake", filter: (row) => row.rake !== 0, sort: (a, b) => b.rake - a.rake },
    plus: { title: "Топ клубов по выигрышу", field: "winLose", filter: (row) => row.winLose > 0, sort: (a, b) => b.winLose - a.winLose },
    minus: { title: "Топ клубов по проигрышу", field: "winLose", filter: (row) => row.winLose < 0, sort: (a, b) => a.winLose - b.winLose },
  };
  const config = configs[metric];
  const rows = aggregateUnionClubs(binding, selectedPeriods).filter(config.filter).sort(config.sort);
  const allRake = binding.system && metric === "rake";
  const page = allRake ? Math.max(0, Math.min(requestedPage, Math.ceil(rows.length / 10) - 1)) : 0;
  const shown = metric === "list" ? rows : rows.slice(page * 10, page * 10 + 10);
  const keyboard = pulseUnionClubsKeyboard(binding, metric, selectedMask);
  if (allRake && rows.length > 10) {
    const link = (text, number) => ({text, callback_data: `pulse:unionclubs:select:rake:${selectedMask.toString(16)}:${number}`});
    keyboard.inline_keyboard.unshift([
      ...(page ? [link("← Назад", page - 1)] : []),
      ...(10 * (page + 1) < rows.length ? [link("Далее →", page + 1)] : []),
    ]);
  }
  const periodLabels = selectedPeriods.slice().sort((a, b) => String(b.endDate).localeCompare(String(a.endDate)))
    .map((period) => `${displayIso(period.startDate, false)}–${displayIso(period.endDate, false)}`);
  const lines = [
    `<b>${config.title} — ${escapeTelegramHtml(binding.league)}</b>`,
    `<b>Выбрано недель: ${selectedPeriods.length}</b>`,
    `Периоды: ${periodLabels.join(", ")}`,
    "",
    ...(shown.length ? shown.map((row, index) => metric === "list"
      ? `${index + 1}. <b>${escapeTelegramHtml(row.club)}</b> (${row.clubId || "без ID"})\nИгроков: ${formatInteger(row.players.size || row.playerCount)} · активных: ${formatInteger(row.activePlayers.size || row.activePlayerCount)}\nWin/Lose: ${formatRake(row.winLose)}\nРейк: ${formatRake(row.rake)}\n<b>Итого: ${formatRake(row.winLose + row.rake)}</b>${index < shown.length - 1 ? "\n" : ""}`
      : `${page * 10 + index + 1}. <b>${escapeTelegramHtml(row.club)}</b> — ${formatRake(row[config.field])}`) : ["Нет клубов с подходящим показателем."]),
  ];
  if (allRake && rows.length) lines.push("", `<b>Итого рейк: ${formatRake(rows.reduce((sum, row) => sum + row.rake, 0))}</b>`);
  const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId, ...(editMessageId ? {message_id: editMessageId} : {reply_to_message_id: replyId}),
    text: lines.join("\n"), parse_mode: "HTML", reply_markup: keyboard,
  });
  return Boolean(sent.ok);
}

async function sendPulseScheduleMenu(chatId, binding, messageId) {
  const owner = binding.type === "union" ? binding.league : binding.club;
  const sent = await telegram("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: `📅 <b>Расписание турниров — ${escapeTelegramHtml(owner)}</b>\n\nЧто показать?`,
    parse_mode: "HTML",
    reply_markup: pulseScheduleKeyboard(),
  });
  return Boolean(sent.ok);
}

async function sendPulseUnionClubInfoMenu(chatId, binding, messageId, data = latestUnionData) {
  const league = (Array.isArray(data.leaguePlayerTops?.leagues) ? data.leaguePlayerTops.leagues : [])
    .find((row) => String(row.leagueId) === String(binding.leagueId));
  const clubs = (Array.isArray(league?.clubs) ? league.clubs : [])
    .slice()
    .sort((a, b) => String(a.club || "").localeCompare(String(b.club || ""), "ru"));
  const sent = await telegram("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: clubs.length
      ? `🔎 <b>Клубы союза — ${escapeTelegramHtml(binding.league)}</b>\n\nВыберите клуб:`
      : "В текущей статистике союза клубы не найдены.",
    parse_mode: "HTML",
    reply_markup: pulseUnionClubInfoKeyboard(binding, clubs, "", 1n),
  });
  return Boolean(sent.ok);
}

function pulseUnionClubInfoKeyboard(binding, clubs, selectedClubId, selectedMask = 1n) {
  const periods = availableBoundReportPeriods(binding).filter((period) => period.leaguePlayerTops);
  return { inline_keyboard: [
    ...periods.map((period, index) => [{
      text: `${(selectedMask & (1n << BigInt(index))) !== 0n ? "✅ " : "▫️ "}${displayIso(period.startDate, false)}–${displayIso(period.endDate, false)}`,
      callback_data: `pulse:unionclubs:infotoggle:${index}:${selectedClubId || "0"}:${selectedMask.toString(16)}`,
    }]),
    [{ text: "🔎 Найти клуб", callback_data: `pulse:unionclubs:search:${selectedMask.toString(16)}` }],
    ...clubs.slice(0, 80).map((club) => {
      const selected = String(club.clubId) === String(selectedClubId);
      return [{
        text: `${selected ? "✓ " : ""}${String(club.club || club.clubId || "Клуб")}`,
        callback_data: `pulse:unionclubs:club:${club.clubId}:${selectedMask.toString(16)}`,
        ...(selected ? { style: "success" } : {}),
      }];
    }),
    [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
  ] };
}

async function sendPulseUnionClubInfo(chatId, binding, clubId, selectedPeriods, selectedMask, editMessageId) {
  const players = new Map();
  let clubName = clubId;
  for (const period of selectedPeriods) {
    const league = (period.leaguePlayerTops?.leagues || []).find((row) => String(row.leagueId) === String(binding.leagueId));
    const club = (league?.clubs || []).find((row) => String(row.clubId) === String(clubId));
    if (!club) continue;
    clubName = club.club || clubName;
    for (const row of club.playerRows || []) {
      const id = String(row.playerId || row.id || "");
      if (!id) continue;
      const current = players.get(id) || { id, nick: row.nick || id, winnings: 0, rake: 0 };
      current.winnings += Number(row.winnings || 0);
      current.rake += Number(row.rake || 0);
      players.set(id, current);
    }
  }
  const rows = [...players.values()].sort((a, b) => b.rake - a.rake || Math.abs(b.winnings) - Math.abs(a.winnings));
  const totalWinnings = rows.reduce((sum, row) => sum + row.winnings, 0);
  const totalRake = rows.reduce((sum, row) => sum + row.rake, 0);
  const periodLabels = selectedPeriods.slice().sort((a, b) => String(b.endDate).localeCompare(String(a.endDate)))
    .map((period) => `${displayIso(period.startDate, false)}–${displayIso(period.endDate, false)}`);
  const latest = selectedPeriods[0] || latestUnionData;
  const league = (latest.leaguePlayerTops?.leagues || []).find((row) => String(row.leagueId) === String(binding.leagueId));
  const clubs = (league?.clubs || []).slice().sort((a, b) => String(a.club || "").localeCompare(String(b.club || ""), "ru"));
  const lines = [
    `<b>${escapeTelegramHtml(clubName)} (${clubId}) — ${escapeTelegramHtml(binding.league)}</b>`,
    `<b>Выбрано недель: ${selectedPeriods.length}</b>`,
    `Периоды: ${periodLabels.join(", ")}`,
    "",
    `Игроков: ${formatInteger(rows.length)}`,
    `Win/Lose: ${formatRake(totalWinnings)}`,
    `Рейк: ${formatRake(totalRake)}`,
    `<b>Итого: ${formatRake(totalWinnings + totalRake)}</b>`,
    "", "<b>Игроки</b>",
    ...(rows.length ? rows.map((row, index) => `${index + 1}. <b>${escapeTelegramHtml(row.nick)}</b> (${row.id})\nWin/Lose: ${formatRake(row.winnings)} · Рейк: ${formatRake(row.rake)} · Итого: ${formatRake(row.winnings + row.rake)}`) : ["Нет игроков в статистике за выбранный период."]),
  ];
  const sent = await telegram("editMessageText", {
    chat_id: chatId, message_id: editMessageId, text: lines.join("\n"), parse_mode: "HTML",
    reply_markup: pulseUnionClubInfoKeyboard(binding, clubs, clubId, selectedMask),
  });
  return Boolean(sent.ok);
}

async function sendPulseDynamicsMenu(chatId, binding, messageId) {
  const owner = binding.type === "union" ? binding.league : binding.club;
  const sent = await telegram("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: `<b>📈 Динамика ${binding.type === "union" ? "союза" : "клуба"} — ${escapeTelegramHtml(owner)}</b>\n\nЧто показать?`,
    parse_mode: "HTML",
    reply_markup: pulseKeyboard(""),
  });
  return Boolean(sent.ok);
}

async function sendPulseAnalyticsMenu(chatId, binding, messageId) {
  const owner = binding.type === "union" ? binding.league : binding.club;
  const sent = await telegram("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: `<b>📊 Аналитика ${binding.type === "union" ? "союза" : "клуба"} — ${escapeTelegramHtml(owner)}</b>\n\nВыберите раздел:`,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [
      [{ text: `🧠 Разбор ${binding.type === "union" ? "союза" : "клуба"}`, callback_data: "pulse:analysis" }],
      [{ text: "📈 Динамика", callback_data: "pulse:dynamics" }],
      [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
    ] },
  });
  return Boolean(sent.ok);
}

async function sendBindingPulse(chatId, binding, messageId, mode = "week", editMessageId = null) {
  const periods = insightPeriods();
  const latest = periods[0];
  const previous = periods[1];
  const currentMonth = periods.slice(0, 4);
  const previousMonth = periods.slice(4, 8);
  const monthAvailable = currentMonth.length === 4 && previousMonth.length === 4
    && consecutiveWeeklyPeriods(currentMonth.concat(previousMonth));
  if (!latest || !previous || (mode === "month" && !monthAvailable)) {
    const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
      chat_id: chatId,
      ...(editMessageId ? { message_id: editMessageId, reply_markup: pulseKeyboard(mode) } : {}),
      text: mode === "month"
        ? "Пульс за месяц пока недоступен: нужны 8 последовательных недель отчётов — последние 4 недели и предыдущие 4."
        : "Для пульса нужны как минимум два недельных отчёта.",
    });
    return Boolean(sent.ok);
  }
  const current = mode === "month" ? aggregatePulseMetrics(currentMonth, binding) : insightPulseMetrics(latest, binding);
  const prior = mode === "month" ? aggregatePulseMetrics(previousMonth, binding) : insightPulseMetrics(previous, binding);
  const currentStart = mode === "month" ? currentMonth.at(-1).startDate : latest.startDate;
  const currentEnd = latest.endDate;
  const priorStart = mode === "month" ? previousMonth.at(-1).startDate : previous.startDate;
  const priorEnd = mode === "month" ? previousMonth[0].endDate : previous.endDate;
  const owner = binding.type === "union" ? binding.league : binding.club;
  const lines = [
    `<b>❤️ Пульс ${binding.type === "union" ? "союза" : "клуба"} — ${escapeTelegramHtml(owner)}</b>`,
    `<b>Период: ${displayIso(currentStart)}–${displayIso(currentEnd)}</b>`,
    `<b>${mode === "month" ? "Динамика за месяц" : "Динамика за неделю"}</b>`,
    `Сравнение с ${displayIso(priorStart)}–${displayIso(priorEnd)}`,
    "",
    ...pulseMetricLines("Активные игроки", current.activePlayers, prior.activePlayers),
    "",
    ...pulseMetricLines("Рейк", current.rake, prior.rake, formatRake),
    "",
    ...pulseMetricLines("Выигрыш/проигрыш + рейк", current.winningsAndRake, prior.winningsAndRake, formatRake),
    ...(binding.type === "union" ? ["", ...pulseMetricLines("Активные клубы", current.activeClubs, prior.activeClubs)] : []),
  ];
  const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    ...(editMessageId ? { message_id: editMessageId } : { reply_to_message_id: messageId }),
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: pulseKeyboard(mode),
  });
  return Boolean(sent.ok);
}

function clubRaceLeague(binding, period) {
  const leagues = period?.leaguePlayerTops?.leagues || [];
  if (binding.type === "union") {
    return leagues.find((league) => String(league.leagueId) === String(binding.leagueId));
  }
  return leagues.find((league) => (league.clubs || []).some((club) => String(club.clubId || club.id) === String(binding.clubId)));
}

function clubRaceRows(league) {
  return (league?.clubs || []).map((club) => ({
    clubId: String(club.clubId || club.id || ""),
    club: String(club.club || club.name || "Без названия"),
    rake: Number(club.rake || 0),
    activePlayers: Number(club.activePlayers ?? (club.playerRows || []).filter(insightPlayerActive).length),
  })).filter((club) => club.clubId).sort((a, b) => b.rake - a.rake || a.club.localeCompare(b.club, "ru"));
}

async function sendClubRace(chatId, binding, messageId) {
  const latest = insightPeriods()[0];
  const league = clubRaceLeague(binding, latest);
  const rows = clubRaceRows(league);
  if (!league || !rows.length) {
    const sent = await telegram("sendMessage", {
      chat_id: chatId,
      text: `Для ${binding.type === "union" ? "этого союза" : "этого клуба"} гонка за последнюю неделю не найдена.`,
      reply_to_message_id: messageId,
    });
    return Boolean(sent.ok);
  }
  const lines = [
    `<b>🏁 Гонка клубов — ${escapeTelegramHtml(league.league || binding.league || "союз")}</b>`,
    `<b>Период: ${displayIso(latest.startDate)}–${displayIso(latest.endDate)}</b>`,
    "Рейтинг по рейку",
    "",
  ];
  if (binding.type === "club") {
    const index = rows.findIndex((row) => row.clubId === String(binding.clubId));
    if (index < 0) {
      lines.push(`Клуб «${escapeTelegramHtml(binding.club)}» в рейтинге не найден.`);
    } else {
      const club = rows[index];
      const above = rows[index - 1];
      const below = rows[index + 1];
      lines.push(
        `<b>${index + 1}-е место из ${rows.length}</b>`,
        `<b>${escapeTelegramHtml(club.club)}</b> — ${formatRake(club.rake)} рейка`,
        `Активных игроков: ${formatInteger(club.activePlayers)}`,
        "",
        ...(above ? [`До ${index}-го места (${escapeTelegramHtml(above.club)}): <b>${formatRake(above.rake - club.rake)}</b>`] : ["Вы лидируете в союзе 🏆"]),
        ...(below ? [`Запас перед ${index + 2}-м местом (${escapeTelegramHtml(below.club)}): <b>${formatRake(club.rake - below.rake)}</b>`] : ["Ниже конкурентов пока нет."]),
        "",
        "<b>Ближайшие позиции</b>",
        ...rows.slice(Math.max(0, index - 2), Math.min(rows.length, index + 3)).map((row) => {
          const position = rows.indexOf(row) + 1;
          return `${position === index + 1 ? "👉" : `${position}.`} ${escapeTelegramHtml(row.club)} — ${formatRake(row.rake)}`;
        }),
      );
    }
  } else {
    lines.push(...rows.slice(0, 30).map((row, index) => {
      const above = rows[index - 1];
      const gap = above ? ` · до ${index}-го места ${formatRake(above.rake - row.rake)}` : " · лидер";
      return `${index + 1}. <b>${escapeTelegramHtml(row.club)}</b> — ${formatRake(row.rake)}${gap}`;
    }));
    if (rows.length > 30) lines.push("", `Показаны первые 30 из ${rows.length} клубов.`);
  }
  const sent = await telegram("sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML", reply_to_message_id: messageId });
  return Boolean(sent.ok);
}

async function sendBoundClubPlayerTops(chatId, binding, type, data = latestUnionData, editMessageId = null, periodIndex = 0) {
  const club = boundClubData(binding, data);
  const players = Array.isArray(club?.playerRows) ? club.playerRows : [];
  const configs = {
    рейк: { title: "Топ-10 игроков по рейку", field: "rake", filter: (row) => Number(row.rake || 0) !== 0, sort: (a, b) => Number(b.rake || 0) - Number(a.rake || 0) },
    плюс: { title: "Топ-10 игроков по выигрышу", field: "winnings", filter: (row) => Number(row.winnings || 0) > 0, sort: (a, b) => Number(b.winnings || 0) - Number(a.winnings || 0) },
    минус: { title: "Топ-10 игроков по проигрышу", field: "winnings", filter: (row) => Number(row.winnings || 0) < 0, sort: (a, b) => Number(a.winnings || 0) - Number(b.winnings || 0) },
  };
  const config = configs[type];
  const rows = players.filter(config.filter).sort(config.sort).slice(0, 10);
  const lines = [
    `<b>${config.title} — ${escapeTelegramHtml(binding.club)}</b>`,
    `<b>Период: ${displayIso(data.directory?.startDate)}–${displayIso(data.directory?.endDate)}</b>`,
    "",
    ...(rows.length ? rows.map((row, index) => `${index + 1}. <b>${escapeTelegramHtml(row.nick)}</b> (${row.id}) — ${formatRake(row[config.field])}`) : ["Нет игроков с ненулевым показателем."]),
  ];
  const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    ...(editMessageId ? { message_id: editMessageId, reply_markup: pulsePlayersKeyboard(binding, { "рейк": "rake", "плюс": "plus", "минус": "minus" }[type], 1n << BigInt(periodIndex)) } : {}),
    text: lines.join("\n"),
    parse_mode: "HTML",
  });
  return Boolean(sent.ok);
}

function aggregateBindingPlayers(binding, periods) {
  const players = new Map();
  for (const period of periods) {
    let rows = [];
    if (binding.type === "union") {
      const league = (period.leaguePlayerTops?.leagues || []).find((row) => String(row.leagueId) === String(binding.leagueId));
      rows = league?.players || [];
    } else {
      rows = boundClubData(binding, period)?.playerRows || [];
    }
    for (const row of rows) {
      const id = String(row.playerId ?? row.id ?? "");
      if (!id) continue;
      const current = players.get(id) || { id, nick: row.nick || id, rake: 0, winnings: 0, clubs: new Set() };
      current.rake += Number(row.rake || 0);
      current.winnings += Number(row.winnings || 0);
      for (const club of row.clubs || []) current.clubs.add(String(club));
      players.set(id, current);
    }
  }
  return [...players.values()];
}

async function sendPulsePlayerTops(chatId, binding, metric, selectedPeriods, selectedMask, editMessageId) {
  if (metric === "activity") {
    const rows = selectedPeriods.flatMap(period => insightRowsForBinding(period, binding));
    const active = rows.filter(row => row.active);
    const owner = binding.type === "union" ? binding.league : binding.club;
    const lines = [
      `<b>Активность — ${escapeTelegramHtml(owner)}</b>`,
      `<b>Выбрано недель: ${selectedPeriods.length}</b>`,
      `Периоды: ${selectedPeriods.map(period => `${displayIso(period.startDate, false)}–${displayIso(period.endDate, false)}`).join(", ")}`,
      "",
      `Игроков в статистике: ${formatInteger(new Set(rows.map(row => row.id)).size)}`,
      `Активных игроков: ${formatInteger(new Set(active.map(row => row.id)).size)}`,
      `Рейк: ${formatRake(active.reduce((sum, row) => sum + Number(row.rake || 0), 0))}`,
      `Раздач: ${formatInteger(active.reduce((sum, row) => sum + Number(row.hands || 0), 0))}`,
    ];
    const sent = await telegram("editMessageText", { chat_id: chatId, message_id: editMessageId, text: lines.join("\n"), parse_mode: "HTML", reply_markup: pulsePlayersKeyboard(binding, metric, selectedMask) });
    return Boolean(sent.ok);
  }
  const configs = {
    rake: { title: "Топ-10 игроков по рейку", field: "rake", filter: (row) => row.rake !== 0, sort: (a, b) => b.rake - a.rake },
    plus: { title: "Топ-10 игроков по выигрышу", field: "winnings", filter: (row) => row.winnings > 0, sort: (a, b) => b.winnings - a.winnings },
    minus: { title: "Топ-10 игроков по проигрышу", field: "winnings", filter: (row) => row.winnings < 0, sort: (a, b) => a.winnings - b.winnings },
  };
  const config = configs[metric];
  const rows = aggregateBindingPlayers(binding, selectedPeriods).filter(config.filter).sort(config.sort).slice(0, 10);
  const owner = binding.type === "union" ? binding.league : binding.club;
  const periodLabels = selectedPeriods
    .slice()
    .sort((a, b) => String(b.endDate).localeCompare(String(a.endDate)))
    .map((period) => `${displayIso(period.startDate, false)}–${displayIso(period.endDate, false)}`);
  const lines = [
    `<b>${config.title} — ${escapeTelegramHtml(owner)}</b>`,
    `<b>Выбрано недель: ${selectedPeriods.length}</b>`,
    `Периоды: ${periodLabels.join(", ")}`,
    "",
    ...(rows.length ? rows.map((row, index) => {
      const clubs = binding.type === "union" && row.clubs.size ? `\n${escapeTelegramHtml([...row.clubs].join(", "))}` : "";
      return `${index + 1}. <b>${escapeTelegramHtml(row.nick)}</b> (${row.id}) — ${formatRake(row[config.field])}${clubs}`;
    }) : ["Нет игроков с ненулевым показателем."]),
  ];
  const sent = await telegram("editMessageText", {
    chat_id: chatId,
    message_id: editMessageId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: pulsePlayersKeyboard(binding, metric, selectedMask),
  });
  return Boolean(sent.ok);
}

async function sendBoundClubPlayerProfile(chatId, binding, query, data = latestUnionData, footer = "", editMessageId = null, sendResult = telegram) {
  const all = String(query).match(/^(.+?)\s+(?:все|всё|за всё время|за все время|all)$/iu);
  if (all) return sendAllTimePlayer(chatId, binding, all[1].trim(), sendResult, editMessageId);
  const club = boundClubData(binding, data);
  const players = Array.isArray(club?.playerRows) ? club.playerRows : [];
  const exact = players.find((row) => String(row.id) === String(query).trim());
  const matches = exact ? [exact] : players
    .map((row) => ({ row, score: lookupScore(row.nick, query) }))
    .filter(({ score }) => score !== null)
    .sort((a, b) => a.score - b.score || Number(b.row.rake || 0) - Number(a.row.rake || 0))
    .slice(0, 10)
    .map(({ row }) => row);
  if (!matches.length) {
    const sent = await sendResult(editMessageId ? "editMessageText" : "sendMessage", { ...(editMessageId ? { message_id: editMessageId } : {}), chat_id: chatId, text: `Игрок «${escapeTelegramHtml(query)}» в клубе «${escapeTelegramHtml(binding.club)}» не найден.${footer}`, parse_mode: "HTML" });
    return Boolean(sent.ok);
  }
  if (matches.length > 1 && lookupScore(matches[0].nick, query) === lookupScore(matches[1].nick, query)) {
    const sent = await sendResult(editMessageId ? "editMessageText" : "sendMessage", { ...(editMessageId ? { message_id: editMessageId } : {}),
      chat_id: chatId,
      text: ["Найдено несколько игроков в этом клубе. Выберите ID:", "", ...matches.map((row) => `${escapeTelegramHtml(row.nick)} (${row.id}) — <code>/игрок ${row.id}</code>`)].join("\n") + footer,
      parse_mode: "HTML",
    });
    return Boolean(sent.ok);
  }
  const player = matches[0];
  const lines = [
    `<b>${escapeTelegramHtml(player.nick)} (${player.id}) — ${escapeTelegramHtml(binding.club)}</b>`,
    `<b>Период: ${displayIso(data.directory?.startDate)}–${displayIso(data.directory?.endDate)}</b>`,
    "",
    `<b>Выигрыш: ${formatRake(player.winnings)}</b>`,
    `<b>Рейк: ${formatRake(player.rake)}</b>`,
    `Cash: ${formatRake(player.cashRake)}`,
    `MTT: ${formatRake(player.mttRake)}`,
    `SNG: ${formatRake(player.sngRake)}`,
    `Страховка: ${formatRake(player.insurance)}`,
  ];
  if (Array.isArray(player.winGames) && player.winGames.length) lines.push("", "<b>Выигрыш по играм</b>", ...player.winGames.map(([name, value]) => `${escapeTelegramHtml(name)} — ${formatRake(value)}`));
  if (Array.isArray(player.rakeGames) && player.rakeGames.length) lines.push("", "<b>Рейк по играм</b>", ...player.rakeGames.map(([name, value]) => `${escapeTelegramHtml(name)} — ${formatRake(value)}`));
  if (footer) lines.push(footer);
  const sent = await sendResult(editMessageId ? "editMessageText" : "sendMessage", { ...(editMessageId ? { message_id: editMessageId } : {}), chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML" });
  return Boolean(sent.ok);
}

async function sendBoundUnionClubs(chatId, binding, data = latestUnionData, editMessageId = null, replyMarkup = null) {
  const leagueRows = Array.isArray(data.leaguePlayerTops?.leagues) ? data.leaguePlayerTops.leagues : [];
  const league = leagueRows.find((row) => String(row.leagueId) === String(binding.leagueId));
  const clubs = Array.isArray(league?.clubs) ? league.clubs.filter((row) => Number(row.rake || 0) !== 0 || Number(row.winLose || 0) !== 0) : [];
  const totalRake = clubs.reduce((sum, row) => sum + Number(row.rake || 0), 0);
  const totalWinLose = clubs.reduce((sum, row) => sum + Number(row.winLose || 0), 0);
  const totalBalance = totalWinLose + totalRake;
  const leaguePlayers = Array.isArray(league?.players) ? league.players : [];
  const totalPlayers = leaguePlayers.length || clubs.reduce((sum, row) => sum + Number(row.players || 0), 0);
  const activePlayers = leaguePlayers.length
    ? leaguePlayers.filter((row) => Number(row.rake || 0) !== 0 || Number(row.winnings || 0) !== 0).length
    : clubs.reduce((sum, row) => sum + Number(row.activePlayers || 0), 0);
  const lines = [
    `<b>Клубы союза ${escapeTelegramHtml(binding.league)}</b>`,
    `<b>Период: ${displayIso(data.leaguePlayerTops?.startDate)}–${displayIso(data.leaguePlayerTops?.endDate)}</b>`,
    "",
    ...(clubs.length
      ? clubs.map((row, index) => `${index + 1}. <b>${escapeTelegramHtml(row.club)}</b> (${row.clubId || "без ID"})\nИгроков всего: ${formatInteger(row.players)}\nАктивных игроков: ${formatInteger(row.activePlayers)}\nWin/Lose: ${formatRake(row.winLose)}\nРейк: ${formatRake(row.rake)}\n<b>Итого: ${formatRake(Number(row.winLose || 0) + Number(row.rake || 0))}</b>\n`)
      : ["Нет клубов с ненулевым рейком."]),
    "",
    `Игроков всего: ${formatInteger(totalPlayers)}`,
    `Активных игроков: ${formatInteger(activePlayers)}`,
    `<b>Итого Win/Lose: ${formatRake(totalWinLose)}</b>`,
    `<b>Итого рейк: ${formatRake(totalRake)}</b>`,
    `<b>Общий итог: ${formatRake(totalBalance)}</b>`,
  ];
  const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    ...(editMessageId ? { message_id: editMessageId } : {}),
    text: lines.join("\n"),
    parse_mode: "HTML",
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
  return Boolean(sent.ok);
}

async function sendBoundUnionClubInfo(chatId, messageId, binding, query, data = latestUnionData, editMessageId = null) {
  const leagues = Array.isArray(data.leaguePlayerTops?.leagues) ? data.leaguePlayerTops.leagues : [];
  const league = leagues.find((row) => String(row.leagueId) === String(binding.leagueId));
  const clubs = Array.isArray(league?.clubs) ? league.clubs : [];
  const exactId = clubs.find((row) => String(row.clubId) === String(query).trim());
  const matches = exactId ? [exactId] : clubs
    .map((row) => ({ row, score: lookupScore(row.club, query) }))
    .filter(({ score }) => score !== null)
    .sort((a, b) => a.score - b.score || Number(b.row.rake || 0) - Number(a.row.rake || 0))
    .slice(0, 10)
    .map(({ row }) => row);
  if (!matches.length) {
    const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
      chat_id: chatId,
      ...(editMessageId ? { message_id: editMessageId } : {}),
      text: `Клуб «${query}» в союзе «${binding.league}» не найден.`,
      ...(!editMessageId && messageId ? { reply_to_message_id: messageId } : {}),
      ...(editMessageId ? { reply_markup: pulseUnionClubsKeyboard(binding) } : {}),
    });
    return Boolean(sent.ok);
  }
  if (matches.length > 1 && lookupScore(matches[0].club, query) === lookupScore(matches[1].club, query)) {
    const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
      chat_id: chatId,
      ...(editMessageId ? { message_id: editMessageId } : {}),
      text: [
        "Найдено несколько клубов в этом союзе. Уточните название или выберите ID:",
        "",
        ...matches.map((row) => `${escapeTelegramHtml(row.club)} (${row.clubId || "без ID"}) — <code>/клуб инфо ${row.clubId}</code>`),
      ].join("\n"),
      parse_mode: "HTML",
      ...(!editMessageId && messageId ? { reply_to_message_id: messageId } : {}),
      ...(editMessageId ? { reply_markup: pulseUnionClubsKeyboard(binding) } : {}),
    });
    return Boolean(sent.ok);
  }
  const club = matches[0];
  const directoryClubs = Array.isArray(data.directory?.clubs) ? data.directory.clubs : [];
  const directoryClub = directoryClubs.find((row) => String(row.id) === String(club.clubId));
  const clubPlayerRows = Array.isArray(club.playerRows)
    ? club.playerRows
    : Array.isArray(directoryClub?.playerRows)
    ? directoryClub.playerRows.map((row) => ({ ...row, playerId: row.id }))
    : (Array.isArray(league?.players) ? league.players : [])
      .filter((row) => (Array.isArray(row.clubs) ? row.clubs : []).some((name) => normalizeLookup(name) === normalizeLookup(club.club)));
  const players = clubPlayerRows
    .sort((a, b) => Number(b.rake || 0) - Number(a.rake || 0) || Math.abs(Number(b.winnings || 0)) - Math.abs(Number(a.winnings || 0)));
  const totalWinnings = players.reduce((sum, row) => sum + Number(row.winnings || 0), 0);
  const totalRake = players.reduce((sum, row) => sum + Number(row.rake || 0), 0);
  const header = [
    `<b>${escapeTelegramHtml(club.club)} (${club.clubId || "без ID"}) — ${escapeTelegramHtml(binding.league)}</b>`,
    `<b>Период: ${displayIso(data.leaguePlayerTops?.startDate)}–${displayIso(data.leaguePlayerTops?.endDate)}</b>`,
    "",
    `Игроков: ${formatInteger(players.length)}`,
    `Win/Lose: ${formatRake(totalWinnings)}`,
    `Рейк: ${formatRake(totalRake)}`,
    `<b>Итого: ${formatRake(totalWinnings + totalRake)}</b>`,
    "",
    "<b>Игроки</b>",
  ];
  const playerLines = players.length
    ? players.map((row, index) => `${index + 1}. <b>${escapeTelegramHtml(row.nick)}</b> (${row.playerId})\nWin/Lose: ${formatRake(row.winnings)} · Рейк: ${formatRake(row.rake)} · Итого: ${formatRake(Number(row.winnings || 0) + Number(row.rake || 0))}`)
    : ["Нет игроков в статистике за выбранный период."];
  const chunks = [];
  let current = header.join("\n");
  for (const line of playerLines) {
    if (`${current}\n${line}`.length > 3800) {
      chunks.push(current);
      current = `<b>${escapeTelegramHtml(club.club)} — продолжение</b>\n\n${line}`;
    } else {
      current += `\n${line}`;
    }
  }
  chunks.push(current);
  let allSent = true;
  for (let index = 0; index < chunks.length; index += 1) {
    const sent = await telegram(index === 0 && editMessageId ? "editMessageText" : "sendMessage", {
      chat_id: chatId,
      ...(index === 0 && editMessageId ? { message_id: editMessageId } : {}),
      text: chunks[index],
      parse_mode: "HTML",
      ...(index === 0 && !editMessageId && messageId ? { reply_to_message_id: messageId } : {}),
      ...(index === 0 && editMessageId ? { reply_markup: pulseUnionClubsKeyboard(binding) } : {}),
    });
    allSent = allSent && Boolean(sent.ok);
  }
  return allSent;
}

async function sendBoundUnionClubTop(chatId, binding, type, data = latestUnionData, editMessageId = null) {
  const leagues = Array.isArray(data.leaguePlayerTops?.leagues) ? data.leaguePlayerTops.leagues : [];
  const league = leagues.find((row) => String(row.leagueId) === String(binding.leagueId));
  const configs = {
    рейк: { title: "Топ клубов по рейку", field: "rake", filter: () => true, sort: (a, b) => Number(b.rake || 0) - Number(a.rake || 0) },
    плюс: { title: "Топ клубов по выигрышу", field: "winLose", filter: (row) => Number(row.winLose || 0) > 0, sort: (a, b) => Number(b.winLose || 0) - Number(a.winLose || 0) },
    минус: { title: "Топ клубов по проигрышу", field: "winLose", filter: (row) => Number(row.winLose || 0) < 0, sort: (a, b) => Number(a.winLose || 0) - Number(b.winLose || 0) },
  };
  const config = configs[type];
  const rows = (Array.isArray(league?.clubs) ? league.clubs : []).filter(config.filter).sort(config.sort).slice(0, 10);
  const lines = [
    `<b>${config.title} — ${escapeTelegramHtml(binding.league)}</b>`,
    `<b>Период: ${displayIso(data.leaguePlayerTops?.startDate)}–${displayIso(data.leaguePlayerTops?.endDate)}</b>`,
    "",
    ...(rows.length ? rows.map((row, index) => `${index + 1}. <b>${escapeTelegramHtml(row.club)}</b> — ${formatRake(row[config.field])}`) : ["Нет клубов с подходящим показателем."]),
  ];
  const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    ...(editMessageId ? { message_id: editMessageId } : {}),
    text: lines.join("\n"),
    parse_mode: "HTML",
    ...(editMessageId ? { reply_markup: pulseUnionClubsKeyboard(binding, { "рейк": "rake", "плюс": "plus", "минус": "minus" }[type]) } : {}),
  });
  return Boolean(sent.ok);
}

function adjustedJackpotLeagues(unionJackpotSummary) {
  return (Array.isArray(unionJackpotSummary.leagues) ? unionJackpotSummary.leagues : []).map((row) => ({
    ...row,
    fee: Number(row.fee || 0) * Number(row.exchangeRate || 1),
    payout: Number(row.payout || 0) * Number(row.exchangeRate || 1),
    mttFee: Number(row.mttFee || 0) * Number(row.exchangeRate || 1),
    mttPayout: Number(row.mttPayout || 0) * Number(row.exchangeRate || 1),
  }));
}

async function sendJackpot(chatId, messageId, data = latestUnionData) {
  const unionJackpotSummary = data.jackpot;
  const leagues = adjustedJackpotLeagues(unionJackpotSummary);
  const regularFee = Number(unionJackpotSummary.regularFee || 0);
  const regularPayout = Number(unionJackpotSummary.regularPayout || 0);
  const unclassifiedPayout = Number(unionJackpotSummary.unclassifiedPayout || 0);
  const jackpot21Fee = Number(unionJackpotSummary.jackpot21Fee || 0);
  const jackpot21Payout = Number(unionJackpotSummary.jackpot21Payout || 0);
  const jackpotMttFee = Number(unionJackpotSummary.jackpotMttFee || 0);
  const jackpotMttPayout = Number(unionJackpotSummary.jackpotMttPayout || 0);
  const jackpotTopup = Number(unionJackpotSummary.jackpotTopup || 0);
  const leaguesFee = leagues.reduce((sum, row) => sum + Number(row.fee || 0), 0);
  const totalFee = Number(unionJackpotSummary.totalFee ?? (leaguesFee + jackpot21Fee + jackpotMttFee + jackpotTopup));
  const unclassifiedFee = Number(unionJackpotSummary.unclassifiedFee ?? (leaguesFee - regularFee));
  const pokerFee = regularFee + unclassifiedFee;
  const pokerPayout = regularPayout + unclassifiedPayout;
  const pokerNet = pokerFee - pokerPayout;
  const jackpot21Net = jackpot21Fee - jackpot21Payout;
  const jackpotMttNet = jackpotMttFee - jackpotMttPayout;
  const refundRules = [
    { label: "PPCUNION", league: "PPCUNION", percent: 50, exchangeRate: 1 },
    { label: "VALT13", league: "VAULT 13", percent: 70, exchangeRate: 1 },
    { label: "ONL YSTAR", league: "ONL YSTARS", percent: 70, exchangeRate: 1 },
    { label: "Rbpoker", league: "Rbpoker", percent: 70, exchangeRate: 1 },
    { label: "QUBE", league: "QUBE", percent: 60, exchangeRate: 1 },
    { label: "AQUARIUM", league: "AQUARIUM", percent: 50, exchangeRate: 1 },
    ...(leagues.some((row) => row.league === "ALPHA ALLIANCE")
      ? [{ label: "ALPHA ALLIANCE", league: "ALPHA ALLIANCE", percent: 60, exchangeRate: 1 }] : []),
  ];
  if (unionJackpotSummary.startDate >= "2026-12-21") {
    const topTeam = leagues.find(row => String(row.leagueId) === "888888");
    if (topTeam) refundRules.push({ label: "Top Team", league: topTeam.league, percent: 50, exchangeRate: 1 });
  }
  const refunds = refundRules.map((rule) => {
    const league = leagues.find((row) => String(row.league || "").toLowerCase() === rule.league.toLowerCase());
    const refundBase = Number(league?.fee || 0) + Number(league?.mttFee || 0);
    const amount = Math.floor(refundBase * rule.exchangeRate * rule.percent / 100 + 1e-9);
    return { ...rule, amount };
  });
  const totalRefunds = refunds.reduce((sum, row) => sum + row.amount, 0);
  const finalPokerNet = pokerNet - totalRefunds;
  const finalJackpotNet = finalPokerNet + jackpot21Net + jackpotMttNet + jackpotTopup;
  const lines = [
    "Джекпот суперюниона",
    `<b>Период: ${displayIso(unionJackpotSummary.startDate)}–${displayIso(unionJackpotSummary.endDate)}</b>`,
    "",
    `<b>Общий джекпот по всем лигам: ${formatRake(totalFee)}</b>`,
  ];
  if (leagues.length) {
    lines.push(
      "",
      "<b>Сборы по лигам:</b>",
      ...leagues.map((row) => `${escapeTelegramHtml(row.league)} — ${formatRake(row.fee)}`),
    );
  }
  lines.push(
    "",
    "<b>Возвраты союзам:</b>",
    ...refunds.map((row) => `${row.label} ${row.percent}% (кеш + MTT) -${formatInteger(row.amount)}`),
    `<b>Всего возвратов: -${formatInteger(totalRefunds)}</b>`,
    "",
    ...(leagues.length ? [
      "────────────────────",
      `Проверка: лиги ${formatRake(leaguesFee)} + MTT ${formatRake(jackpotMttFee)} + пополнение ${formatRake(jackpotTopup)} = ${formatRake(totalFee)}`,
      "────────────────────",
      "",
    ] : []),
    "<b>По союзам:</b>",
    `Кеш джекпот в союзе анти-рег — ${formatRake(regularFee)}`,
    `У остальных союзов — ${formatRake(unclassifiedFee)}`,
    `<b>Итого: ${formatRake(pokerFee)}</b>`,
    `Выплаты кеш-джекпота — ${formatRake(pokerPayout)}`,
    `<b>Остаток: ${formatRake(pokerNet)}</b>`,
    "",
    `Джекпот MTT — ${formatRake(jackpotMttFee)}`,
    `Выплаты джекпота MTT — ${formatRake(jackpotMttPayout)}`,
    `Разница: ${formatRake(jackpotMttNet)}`,
    "",
    `Jackpot 21 (подтверждено) — ${formatRake(jackpot21Fee)}`,
    `Выплаты Jackpot 21 — ${formatRake(jackpot21Payout)}`,
    `Разница: ${formatRake(jackpot21Net)}`,
    ...(jackpotTopup ? ["", `Пополнение джекпота — ${formatRake(jackpotTopup)}`] : []),
    "",
    `<b>Итого джекпот кеш после откатов: ${formatRake(finalPokerNet)}</b>`,
    `<b>Итого джекпот 21: ${formatRake(jackpot21Net)}</b>`,
    `<b>Итого джекпот MTT: ${formatRake(jackpotMttNet)}</b>`,
    `<b>ОБЩИЙ ОСТАТОК ДЖЕКПОТА: ${formatRake(finalJackpotNet)}</b>`,
  );
  const sent = await telegram("sendMessage", {
    chat_id: chatId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_to_message_id: messageId,
  });
  return Boolean(sent.ok);
}

async function sendCalculations(chatId, messageId, data = latestUnionData) {
  const summary = data.jackpot || {};
  const calculations = summary.calculations || {};
  const leagues = adjustedJackpotLeagues(summary);
  const jackpotFee = Number(summary.totalFee ?? (leagues.reduce((sum, row) => sum + Number(row.fee || 0), 0)
    + Number(summary.jackpot21Fee || 0) + Number(summary.jackpotMttFee || 0) + Number(summary.jackpotTopup || 0)));
  const jackpotPayout = Number(summary.totalPayout || 0);
  const winLose = Number(calculations.winLose || 0);
  const fee = Number(calculations.fee || 0);
  const insurance = Number(calculations.insurance || 0);
  const overlay = Number(calculations.overlay || 0);
  // The 31 Aug–6 Sep export omitted these payouts; later exports include them in winnings.
  const mttPayout = summary.startDate === "2026-08-31" && summary.endDate === "2026-09-06"
    ? Number(summary.jackpotMttPayout || 0) : 0;
  const total = winLose + mttPayout + fee + insurance + jackpotFee - jackpotPayout - overlay;
  const lines = [
    "Расчёты суперюниона",
    `<b>Период: ${displayIso(summary.startDate)}–${displayIso(summary.endDate)}</b>`,
    "",
    `Win/lose всех лиг ${formatRake(winLose)}`,
    ...(mttPayout ? [`MTT-джекпот получателям (вне Win/lose) +<b>${formatRake(mttPayout)}</b>`] : []),
    `Fee всех лиг +<b>${formatRake4(fee)}</b>`,
    `Страховка всех лиг +<b>${formatRake(insurance)}</b>`,
    `Джекпот всех лиг +<b>${formatRake(jackpotFee)}</b>`,
    `Выплаты джекпота -<b>${formatRake(jackpotPayout)}</b>`,
    `Оверлей -<b>${formatRake(overlay)}</b>`,
    "",
    `<b>Итого: ${formatRake(total)}</b>`,
  ];
  const sent = await telegram("sendMessage", {
    chat_id: chatId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_to_message_id: messageId,
  });
  return Boolean(sent.ok);
}

function getUnionReportGroups(data = latestUnionData) {
  const payload = data.leagueReports || {};
  const reports = Array.isArray(payload.reports) ? payload.reports : [];
  const romanLeagueNames = ["VAULT 13", "Rbpoker", "QUASAR", "PPCUNION", "ONL YSTARS", "Ginger", "BRO.POKER", "Bambuk", "AF UNION", "casino masino", "Top Team"];
  const reportByName = new Map(reports.map((report) => [String(report.league || "").toLowerCase(), report]));
  const romanReports = romanLeagueNames.map((name) => reportByName.get(name.toLowerCase())).filter(Boolean);
  const ilyaReports = [reportByName.get("jokers")].filter(Boolean);
  const assignedReports = new Set([...romanReports, ...ilyaReports]);
  const sergeyReports = reports.filter((report) => !assignedReports.has(report));
  return {
    reports,
    groups: [
    { heading: "❗ ДЛЯ РОМАНА:", recipient: "Роман", reports: romanReports },
    { heading: "❗ ДЛЯ СЕРГЕЯ:", recipient: "Сергей", reports: sergeyReports },
    { heading: "❗ ДЛЯ ИЛЬИ:", recipient: "Илья", reports: ilyaReports },
    ],
  };
}

function formatUnionTotals(groups, data = latestUnionData) {
  const totals = groups.filter((group) => group.reports.length > 0).map((group) => {
    const total = group.reports.reduce((sum, report) => sum + Number(report.metrics?.total || 0), 0);
    const intermediate = group.reports
      .map((report) => `${escapeTelegramHtml(report.league)}: ${formatRake(report.metrics?.total)}`)
      .join("\n");
    return `<b>${group.recipient}:</b>\n<b>ИТОГО: ${formatRake(total)}</b>\n${intermediate}`;
  }).join("\n\n");
  const grandTotal = groups.reduce((sum, group) => sum + group.reports.reduce((subtotal, report) => subtotal + Number(report.metrics?.total || 0), 0), 0);
  return `${reportPeriodLine(data)}\n\n${totals}\n\n<b>Всего по союзам: ${formatRake(grandTotal)}</b>`;
}

async function sendUnionTotals(chatId, messageId, data = latestUnionData) {
  const { reports, groups } = getUnionReportGroups(data);
  if (reports.length === 0) return false;
  const sent = await telegram("sendMessage", {
    chat_id: chatId,
    text: formatUnionTotals(groups, data),
    parse_mode: "HTML",
    reply_to_message_id: messageId,
  });
  return Boolean(sent.ok);
}

async function sendUnionReports(chatId, messageId, data = latestUnionData, stopGeneration = 0) {
  const { reports, groups } = getUnionReportGroups(data);
  let allSent = reports.length > 0;
  for (const [groupIndex, group] of groups.entries()) {
    if (await chatCommandWasStopped(chatId, stopGeneration)) return false;
    if (group.reports.length === 0) continue;
    const headingSent = await telegram("sendMessage", {
      chat_id: chatId,
      text: `<b>${group.heading}</b>`,
      parse_mode: "HTML",
      ...(groupIndex === 0 ? { reply_to_message_id: messageId } : {}),
    });
    allSent = allSent && Boolean(headingSent.ok);
    const media = group.reports.map((report) => {
      const metrics = report.metrics || {};
      const lines = [
        `<b>${escapeTelegramHtml(report.league)}</b>`,
        `<b>Период: ${displayIso(report.startDate)}–${displayIso(report.endDate)}</b>`,
        "",
        `Выигрыш: ${formatRake(metrics.winnings)}`,
        ...(Number(metrics.jackpotMttPayout || 0) !== 0 ? [`Выплата MTT-джекпота: +${formatRake(metrics.jackpotMttPayout)}`] : []),
        `Комиссия кэш + MTT: ${formatRake(metrics.commission)}`,
        `Баланс (выигрыш + комиссия): ${formatRake(metrics.balance)}`,
        `Штрафы мошенников: ${formatRake(metrics.fraud)}`,
        `Overly: ${formatRake(metrics.overly)}`,
        `<b>Профит итог: ${formatRake(metrics.balanceFinal)}</b>`,
        `Акция: ${formatRake(metrics.promo)}`,
        `Единый платёж за обслуживание ${formatPercent(metrics.servicePercent)}%: ${formatRake(metrics.service)}`,
        ...reportRebateLines(metrics, formatRake),
        ...(Number(metrics.jackpotRefund || 0) > 0
          ? [`Возврат джекпота: +${formatRake(metrics.jackpotRefund)}`]
          : []),
        "",
        `<b>Итого к расчёту: ${formatRake(metrics.total)}</b>`,
      ];
      return {
        type: "photo",
        media: `${APP_ORIGIN}${report.imagePath}?v=refund-optional-2`,
        caption: lines.join("\n"),
        parse_mode: "HTML",
      };
    });
    const sent = media.length === 1
      ? await telegramPhotoUpload(chatId, media[0])
      : await telegramMediaGroupUpload(chatId, media);
    allSent = allSent && Boolean(sent.ok);
  }
  if (await chatCommandWasStopped(chatId, stopGeneration)) return false;
  const totalsSent = await telegram("sendMessage", {
    chat_id: chatId,
    text: formatUnionTotals(groups, data),
    parse_mode: "HTML",
  });
  allSent = allSent && Boolean(totalsSent.ok);
  return allSent;
}

function getClubReportGroups(data = latestUnionData) {
  const metricFields = ["winnings", "commission", "balance", "fraud", "overly", "balanceFinal", "promo", "salary", "service", "rebate", "jackpotRefund", "total"];
  const reports = (Array.isArray(data.clubReports?.reports) ? data.clubReports.reports : [])
    .filter((report) => metricFields.some((field) => Math.abs(Number(report.metrics?.[field] || 0)) >= 0.005));
  const romanClubNames = ["River21", "T O T", "Sibir 70", "Два Туза", "РИВЕР КЛУБ", "Храм", "PC Arena", "GoRiLaZzz", "GARAGE", "RealPokerGame", "Джентельмены", "Клёвое место"];
  const reportByClub = new Map(reports.map((report) => [report.club, report]));
  const reportById = new Map(reports.map((report) => [String(report.clubId), report]));
  const romanReports = [
    ...romanClubNames.map((club) => club === "Клёвое место"
      ? reportById.get("493900") || reportByClub.get(club)
      : reportByClub.get(club)),
    reportById.get("113559"),
  ].filter(Boolean);
  const romanClubs = new Set(romanReports);
  const ilyaClubs = new Set(["Joker♦️Poker", "Joker♦️VIP♦️Poker", "Pattaya"]);
  const timurClubs = new Set(["Kings KO", "Fish Hunter", "Лудоманы"]);
  return {
    reports,
    groups: [
      { heading: "❗ ДЛЯ РОМАНА:", recipient: "Роман", reports: romanReports },
      { heading: "❗ ДЛЯ СЕРГЕЯ:", recipient: "Сергей", reports: reports.filter((report) => !romanClubs.has(report) && !ilyaClubs.has(report.club) && !timurClubs.has(report.club)) },
      { heading: "❗ ДЛЯ ИЛЬИ:", recipient: "Илья", reports: reports.filter((report) => ilyaClubs.has(report.club)) },
      { heading: "❗ ДЛЯ ТИМУРА:", recipient: "Тимур", reports: reports.filter((report) => timurClubs.has(report.club)) },
    ],
  };
}

function formatClubTotals(groups, data = latestUnionData) {
  const totals = groups.filter((group) => group.reports.length > 0).map((group) => {
    const total = group.reports.reduce((sum, report) => sum + Number(report.metrics?.total || 0), 0);
    const intermediate = group.reports
      .map((report) => `${escapeTelegramHtml(report.club)}: ${formatRake(report.metrics?.total)}`)
      .join("\n");
    return `<b>${group.recipient}:</b>\n<b>ИТОГО: ${formatRake(total)}</b>\n${intermediate}`;
  }).join("\n\n");
  const grandTotal = groups.reduce((sum, group) => sum + group.reports.reduce((subtotal, report) => subtotal + Number(report.metrics?.total || 0), 0), 0);
  return `${reportPeriodLine(data)}\n\n${totals}\n\n<b>Всего по клубам: ${formatRake(grandTotal)}</b>`;
}

async function sendClubTotals(chatId, messageId, data = latestUnionData) {
  const { reports, groups } = getClubReportGroups(data);
  if (reports.length === 0) return false;
  const sent = await telegram("sendMessage", {
    chat_id: chatId,
    text: formatClubTotals(groups, data),
    parse_mode: "HTML",
    reply_to_message_id: messageId,
  });
  return Boolean(sent.ok);
}

async function sendClubReports(chatId, messageId, data = latestUnionData, stopGeneration = 0) {
  const { reports, groups } = getClubReportGroups(data);
  let allSent = reports.length > 0;
  for (const [groupIndex, group] of groups.entries()) {
    if (await chatCommandWasStopped(chatId, stopGeneration)) return false;
    if (group.reports.length === 0) continue;
    const headingSent = await telegram("sendMessage", {
      chat_id: chatId,
      text: `<b>${group.heading}</b>`,
      parse_mode: "HTML",
    });
    allSent = allSent && Boolean(headingSent.ok);
    const media = group.reports.map((report) => {
      const metrics = report.metrics || {};
      const lines = [
        `<b>${escapeTelegramHtml(report.club)}</b>`,
        `Союз: ${escapeTelegramHtml(report.league)}`,
        `<b>Период: ${displayIso(report.startDate)}–${displayIso(report.endDate)}</b>`,
        "",
        `Выигрыш: ${formatRake(metrics.winnings)}`,
        ...(Number(metrics.jackpotMttPayout || 0) !== 0 ? [`Выплата MTT-джекпота: +${formatRake(metrics.jackpotMttPayout)}`] : []),
        `Комиссия кэш + MTT: ${formatRake(metrics.commission)}`,
        `Баланс (выигрыш + комиссия): ${formatRake(metrics.balance)}`,
        `Штрафы мошенников: ${formatRake(metrics.fraud)}`,
        `Overly: ${formatRake(metrics.overly)}`,
        `<b>Профит итог: ${formatRake(metrics.balanceFinal)}</b>`,
        `Акция: ${formatRake(metrics.promo)}`,
        ...(Number(metrics.salary || 0) !== 0 ? [`ЗП: ${formatRake(metrics.salary)} ₽`] : []),
        `Единый платёж за обслуживание ${formatPercent(metrics.servicePercent)}%: ${formatRake(metrics.service)}`,
        ...reportRebateLines(metrics, formatRake),
        ...(Number(metrics.jackpotRefund || 0) > 0 ? [`Возврат джекпота: +${formatRake(metrics.jackpotRefund)}`] : []),
        "",
        `<b>Итого к расчёту: ${formatRake(metrics.total)}</b>`,
      ];
      return { type: "photo", media: `${APP_ORIGIN}${report.imagePath}?v=club-salary-5`, caption: lines.join("\n"), parse_mode: "HTML" };
    });
    for (let index = 0; index < media.length; index += 10) {
      if (await chatCommandWasStopped(chatId, stopGeneration)) return false;
      const chunk = media.slice(index, index + 10);
      const sent = chunk.length === 1
        ? await telegramPhotoUpload(chatId, chunk[0])
        : await telegramMediaGroupUpload(chatId, chunk);
      allSent = allSent && Boolean(sent.ok);
    }
  }
  if (await chatCommandWasStopped(chatId, stopGeneration)) return false;
  const totalsSent = await telegram("sendMessage", { chat_id: chatId, text: formatClubTotals(groups, data), parse_mode: "HTML" });
  return allSent && Boolean(totalsSent.ok);
}

const CHINESE_RAKE_RULES = [
  { type: "club", id: "384445", label: "Клуб 384445", percent: 8 },
  { id: "184691", label: "Anti-Reg", percent: 8 },
  { id: "0", label: "Anti-Reg (0)", percent: 8 },
  { id: "259822", label: "PPCUNION", percent: 5 },
  { id: "556801", label: "3-BET", percent: 10 },
  { id: "393100", label: "Jokers", percent: 5 },
  { id: "592389", label: "Casino Dreamer", percent: 8 },
  { id: "840346", label: "Ginger", percent: 5 },
  { id: "184285", label: "Off Cheats", percent: 8 },
  { id: "319222", label: "RELAX", percent: 8 },
  { id: "729923", label: "Bambuk", percent: 6 },
  { id: "375194", label: "Sibiria Gold", percent: 6 },
  { id: "715066", label: "СССР", percent: 8 },
  { id: "854851", label: "Rbpoker", percent: 5 },
  { id: "537272", label: "WHITE", percent: 7 },
  { id: "806449", label: "B&R UNION", percent: 6 },
  { id: "150442", label: "M&R UNION", percent: 6 },
  { id: "524236", label: "BEAST", percent: 6 },
  { id: "77777", label: "AQUARIUM", percent: 6 },
  { id: "859570", label: "VAULT 13", percent: 6 },
  { id: "398790", label: "ONLYSTARS", percent: 5 },
  { id: "935974", label: "QUASAR", percent: 5 },
  { id: "287920", label: "BRAZIL", percent: 5 },
  { id: "685702", label: "BG Union", percent: 8 },
  { id: "538879", label: "Bro Poker", percent: 5 },
  { id: "993268", label: "Poker 2025", percent: 10 },
  { id: "565743", label: "ALPHA ALLIANCE", percent: 5 },
  { id: "596499", label: "AF UNION", percent: 5 },
  { id: "360281", label: "Family Oushan", percent: 10 },
  { id: "544305", label: "POKER21 PHILIPPINES", percent: 5 },
  { id: "9966", label: "casino masino", percent: 5 },
];

async function getDiamondSales(data = latestUnionData) {
  if (!isRedisConfigured()) return 0;
  const result = await redisPipeline([["GET", diamondSalesKey(data)]], { context: "telegram-report.diamond-sales.get", timeoutMs: 2000 });
  return Number(result?.[0]?.result || 0) / 100;
}

function calculateChineseRake(data = latestUnionData, diamondSales = 0) {
  const roundMoney = (value) => Math.round((Number(value) + 1e-9) * 100) / 100;
  const leagues = Array.isArray(data.jackpot?.leagues) ? data.jackpot.leagues : [];
  const clubs = Array.isArray(data.directory?.clubs) ? data.directory.clubs : [];
  const rows = CHINESE_RAKE_RULES.map((rule) => {
    const source = rule.type === "club"
      ? clubs.find((club) => String(club.id) === rule.id)
      : leagues.find((league) => String(league.leagueId) === rule.id);
    const rake = rule.type === "club"
      ? Number(source?.rake || 0)
      : Number(source?.feeTotal || 0) * Number(source?.exchangeRate || 1);
    const periodStart = data.jackpot?.startDate || data.clubReports?.startDate || data.leagueReports?.startDate || "";
    const percent = rule.id === "565743" && rake > 1000000 ? 4
      : rule.id === "184285" && periodStart >= "2026-12-14" && rake > 500000 ? 7 : rule.percent;
    const amount = roundMoney(rake * percent / 100);
    return { ...rule, percent, rake, amount };
  }).filter((row) => row.rake !== 0 || row.amount !== 0);
  const totalRake = roundMoney(rows.reduce((sum, row) => sum + row.rake, 0));
  const total = roundMoney(rows.reduce((sum, row) => sum + row.amount, 0) + Number(diamondSales || 0));
  const share = (percent) => roundMoney(total * percent / 100);
  return { rows, totalRake, total, diamondSales: roundMoney(diamondSales), share };
}

async function creditPartnerShares(data, diamondCents, user) {
  const keys = await scanRedisKeys("poker21:telegram-report:club-chat:*", "partner-shares.bindings");
  const values = keys.length ? await redisPipeline(keys.map(key => ["GET", key]), { context: "partner-shares.bindings.get", timeoutMs: 4000 }) : [];
  const bindings = keys.flatMap((key, i) => {
    try { return [{ chatId: key.slice("poker21:telegram-report:club-chat:".length), binding: JSON.parse(values[i].result) }]; }
    catch (_) { return []; }
  }).filter(row => row.binding && !isMainReportChat(row.chatId));
  const { share } = calculateChineseRake(data, diamondCents / 100);
  const targets = [
    { name: "PPCUNION", percent: 2, matches: b => b.type === "union" && String(b.leagueId) === "259822" },
    { name: "PC Arena", percent: 4, matches: b => b.type === "club" && String(b.clubId) === "600344" },
  ];
  const start = data.clubReports?.startDate || data.leagueReports?.startDate;
  const end = data.clubReports?.endDate || data.leagueReports?.endDate;
  if (!start || !end) throw new Error("Не определён период начисления долей");
  const resolved = targets.map(target => {
    const found = bindings.filter(row => target.matches(row.binding));
    if (found.length !== 1) throw new Error(`Не определён единственный баланс ${target.name}: найдено ${found.length}`);
    return { ...target, ...found[0], cents: Math.round(share(target.percent) * 100) };
  });
  const actor = user?.username ? `@${user.username}` : String(user?.id || "администратор");
  const redisKeys = [];
  const args = [];
  for (const row of resolved) {
    redisKeys.push(chatBalanceKey(row.chatId), chatBalanceHistoryKey(row.chatId),
      `poker21:partner-share:${start}:${end}:${row.name}`, UNRECORDED_BALANCE_OPERATIONS_KEY);
    args.push(String(row.cents), JSON.stringify({ actor, timestamp: new Date().toISOString(),
      chatId: row.chatId, type: row.binding.type,
      name: row.binding.type === "union" ? row.binding.league : row.binding.club,
      comment: "доля" }));
  }
  const script = `
    for i=1,2 do
      local k=(i-1)*4
      local target=tonumber(ARGV[(i-1)*2+1])
      local old=tonumber(redis.call('GET',KEYS[k+3]) or '0')
      local balance=tonumber(redis.call('GET',KEYS[k+1]) or '0')
      if not target or not old or not balance then return redis.error_reply('Invalid share balance') end
    end
    local result={}
    for i=1,2 do
      local k=(i-1)*4
      local target=tonumber(ARGV[(i-1)*2+1])
      local old=tonumber(redis.call('GET',KEYS[k+3]) or '0')
      local delta=target-old
      if delta~=0 then
        local balance=redis.call('INCRBY',KEYS[k+1],delta)
        local entry=cjson.decode(ARGV[(i-1)*2+2])
        entry.rub={action='adjust',cents=delta}
        entry.cents=balance
        local json=cjson.encode(entry)
        redis.call('LPUSH',KEYS[k+2],json)
        redis.call('LPUSH',KEYS[k+4],json)
      end
      redis.call('SET',KEYS[k+3],target)
      table.insert(result,delta)
    end
    return result`;
  const result = await redisPipeline([["EVAL", script, String(redisKeys.length), ...redisKeys, ...args]], { context: "partner-shares.credit", timeoutMs: 4000 });
  if (!Array.isArray(result?.[0]?.result)) throw new Error("Не удалось начислить доли на балансы");
  const balances = await Promise.all(resolved.map(row => getChatBalance(row.chatId, 1)));
  const deliveries = await Promise.all(resolved.map((row, i) => telegram("sendMessage", {
    chat_id: row.chatId,
    text: [
      "<b>ДОЛЯ</b>",
      `Период: <b>${displayIso(start)}–${displayIso(end)}</b>`,
      "",
      `${escapeTelegramHtml(row.name)} — ${row.percent}%: <b>${formatRake(row.cents / 100)} ₽</b>`,
      `Изменение баланса: <b>${result[0].result[i] >= 0 ? "+" : ""}${formatRake(result[0].result[i] / 100)} ₽</b>`,
      `Текущий баланс: <b>${formatRake(Number(balances[i].cents || 0) / 100)} ₽</b>`,
      "Комментарий: доля",
    ].join("\n"),
    parse_mode: "HTML",
  })));
  return {
    summary: resolved.map((row, i) => `${row.name}: доля ${formatRake(row.cents / 100)} ₽ · изменение баланса ${formatRake(result[0].result[i] / 100)} ₽`).join("\n"),
    delivered: resolved.filter((_, i) => deliveries[i]?.ok).map(row => row.name),
    failed: resolved.filter((_, i) => !deliveries[i]?.ok).map(row => row.name),
  };
}

async function sendChineseRake(chatId, data = latestUnionData) {
  const diamondSales = await getDiamondSales(data);
  const { totalRake, total, share } = calculateChineseRake(data, diamondSales);
  const lines = [
    reportPeriodLine(data),
    "",
    `<b>ИТОГО РЕЙК: ${formatRake(totalRake)}</b>`,
    `Продажа алмазов: <b>+${formatRake(diamondSales)}</b>`,
    `<b>ИТОГО ПРОЦЕНТ: ${formatRake(total)}</b>`,
    "",
    `60% Джеку = ${formatRake(share(60))}`,
    `40% наша доля = ${formatRake(share(40))}`,
  ];
  const sent = await telegramPhotoUpload(chatId, {
    media: `${APP_ORIGIN}/assets/reports/share/${data.jackpot.startDate}_${data.jackpot.endDate}.png?v=share-period-1`,
    caption: lines.join("\n"),
    parse_mode: "HTML",
  });
  return Boolean(sent.ok);
}

async function sendShareDistribution(chatId, data = latestUnionData) {
  const diamondSales = await getDiamondSales(data);
  const { totalRake, total, share } = calculateChineseRake(data, diamondSales);
  const lines = [
    reportPeriodLine(data),
    "",
    `<b>ИТОГО РЕЙК: ${formatRake(totalRake)}</b>`,
    `Продажа алмазов: <b>+${formatRake(diamondSales)}</b>`,
    `<b>ИТОГО ПРОЦЕНТ: ${formatRake(total)}</b>`,
    "",
    `60% Джеку = ${formatRake(share(60))}`,
    `40% наша доля = ${formatRake(share(40))}`,
    "",
    "<b>Распределение нашей доли:</b>",
    `Андрюха 2% = ${formatRake(share(2))}`,
    `Роман 2% = ${formatRake(share(2))}`,
    `Макс 3% = ${formatRake(share(3))}`,
    `Серёга 3,25% = ${formatRake(share(3.25))}`,
    `Диман 4% = ${formatRake(share(4))}`,
    `Костян 4% = ${formatRake(share(4))}`,
    `Илюха 7% = ${formatRake(share(7))}`,
    `Роман 14,75% = ${formatRake(share(14.75))}`,
  ];
  const sent = await telegramPhotoUpload(chatId, {
    media: `${APP_ORIGIN}/assets/reports/share/${data.jackpot.startDate}_${data.jackpot.endDate}-full.png?v=share-period-full-1`,
    caption: lines.join("\n"),
    parse_mode: "HTML",
  });
  return Boolean(sent.ok);
}

async function sendOverview(chatId, data = latestUnionData) {
  const diamondSales = await getDiamondSales(data);
  const { share } = calculateChineseRake(data, diamondSales);
  const jackpot = data.jackpot || {};
  const leagues = adjustedJackpotLeagues(jackpot);
  const jackpotFee = Number(jackpot.totalFee ?? leagues.reduce((sum, row) => sum + Number(row.fee || 0), 0));
  const jackpotPayout = Number(jackpot.totalPayout || 0);
  const refundRules = [
    ["PPCUNION", 50], ["VAULT 13", 70], ["ONL YSTARS", 70],
    ["Rbpoker", 70], ["QUBE", 60], ["AQUARIUM", 50], ["ALPHA ALLIANCE", 60],
  ];
  if (jackpot.startDate >= "2026-12-21") {
    const topTeam = leagues.find(row => String(row.leagueId) === "888888");
    if (topTeam) refundRules.push([topTeam.league, 50]);
  }
  const refunds = refundRules.reduce((sum, [name, percent]) => {
    const league = leagues.find((row) => String(row.league || "").toLowerCase() === name.toLowerCase());
    const refundBase = Number(league?.fee || 0) + Number(league?.mttFee || 0);
    return sum + Math.floor(refundBase * percent / 100 + 1e-9);
  }, 0);
  const jackpotNet = jackpotFee - jackpotPayout - refunds;
  const insurance = Number(jackpot.calculations?.insurance || 0);
  const clubReports = Array.isArray(data.clubReports?.reports) ? data.clubReports.reports : [];
  const antiRegClubs = clubReports
    .filter((report) => String(report.leagueId) === "184691")
    .reduce((sum, report) => sum + Number(report.metrics?.total || 0), 0);
  const kickbacks = clubReports.reduce((sum, report) => {
    const commission = Number(report.metrics?.commission || 0);
    const percent = Number(report.metrics?.servicePercent || 0);
    return sum + commission * (percent - 8) / 100;
  }, 0);
  const salaries = Math.abs(clubReports.reduce((sum, report) => sum + Number(report.metrics?.salary || 0), 0));
  const leagueReports = Array.isArray(data.leagueReports?.reports) ? data.leagueReports.reports : [];
  const otherUnions = leagueReports
    .filter((report) => String(report.leagueId) !== "184691")
    .reduce((sum, report) => sum + Number(report.metrics?.total || 0), 0);
  const tournaments = Array.isArray(data.overlays?.tournaments) ? data.overlays.tournaments : [];
  const overlay = tournaments.reduce((sum, tournament) => sum + Number(tournament.overlay || 0), 0);
  // Продажа уже прибавлена к базе рассчитанных долей. В сверке вычитаем её
  // отдельной строкой, чтобы не смешивать алмазы с расчётом по рейку.
  const overviewBeforeReconciliation = share(60) + share(40) - diamondSales + jackpotNet + antiRegClubs + otherUnions + kickbacks - overlay + salaries + insurance;
  const overviewTotal = Math.round(overviewBeforeReconciliation * 100) / 100;
  const lines = [
    "<b>СВОДКА</b>",
    reportPeriodLine(data),
    "",
    `1. Доля разработчика (китайцев): <b>${formatRake(share(60))}</b> — /китайцы`,
    `2. Наша доля: <b>${formatRake(share(40))}</b> — /доля`,
    `3. Продажа алмазов (уже в долях): <b>-${formatRake(diamondSales)}</b>`,
    `4. Джекпоты: <b>${formatRake(jackpotNet)}</b> — /джекпот`,
    `5. Клубы нашего союза (Anti-Reg): <b>${formatRake(antiRegClubs)}</b> — /клубы итого`,
    `6. Другие союзы без Anti-Reg: <b>${formatRake(otherUnions)}</b> — /союзы итого`,
    `7. Откаты: <b>+${formatRake(kickbacks)}</b> — /откаты`,
    `8. Оверлей: <b>-${formatRake(overlay)}</b> — /оверлеи`,
    `9. ЗП: <b>+${formatRake(salaries)}</b> — /клубы`,
    `10. Страховка: <b>${insurance >= 0 ? "+" : ""}${formatRake(insurance)}</b>`,
    "",
    `<b>ИТОГО: ${formatRake(overviewTotal)}</b>`,
    ...(Math.abs(overviewTotal) >= 0.005 ? ["Расхождение сверки — причина уточняется."] : []),
    "",
    data.leaderboardRewards?.available
      ? `Выплаты за лидерборды (справочно): <b>${formatRake(data.leaderboardRewards.total)} ₽</b> — /лидерборды`
      : "Выплаты за лидерборды: данные за эту неделю не загружены — /лидерборды",

  ];
  const sent = await telegram("sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML" });
  return Boolean(sent.ok);
}

const KICKBACK_GROUPS = [
  {
    recipient: "Роман",
    clubIds: ["493900", "113559"], // Клёвое место 21, GoldenLuck
    clubs: ["Два Туза", "PANCAKE", "PC Arena", "T O T", "GARAGE", "Sibir 70", "GoRiLaZzz", "River21", "Клёвое место AP", "Храм", "RealPokerGame", "РИВЕР КЛУБ", "Джентельмены", "Клёвое место"],
  },
  {
    recipient: "Сергей",
    clubIds: ["397966", "378769"], // ТИО Club, KARAVAN
    clubs: ["Kampashka 21", "TipTop", "ШАНС", "CHICAGO.21", "SalamBro", "new balance", "KurganPokerClub", "The easy life", "GKpoker", "VERSAL", "Амиго", "MAGILAN", "CORONA", "KARAVAN", "Collaboration Club", "IMMORTALS", "HILTON", "Спарта", "Beer and Bear", "Siberians", "FEBOS", "POKER 21", "Чехов"],
  },
  { recipient: "Тимур", clubs: ["Fish Hunter", "Kings KO", "Лудоманы"] },
];

function kickbackReports(group, reports) {
  return reports.filter(report =>
    group.clubIds?.includes(String(report.clubId)) || group.clubs.includes(report.club)
  );
}

async function sendKickbacks(chatId, data = latestUnionData) {
  const reports = Array.isArray(data.clubReports?.reports) ? data.clubReports.reports : [];
  let grandTotal = 0;
  const sections = KICKBACK_GROUPS.map((group) => {
    let recipientTotal = 0;
    const rows = kickbackReports(group, reports).map((report) => {
      const commission = Number(report.metrics?.commission || 0);
      const percent = Number(report.metrics?.servicePercent || 0);
      const amount = commission * (percent - 8) / 100;
      recipientTotal += amount;
      grandTotal += amount;
      return { club: report.club, percent, amount };
    }).filter((row) => Math.abs(row.amount) >= 0.005);
    return [
      `<b>${group.recipient}:</b>`,
      ...rows.map((row) => `${escapeTelegramHtml(row.club)} ${formatPercent(row.percent)}% — +${formatRake(row.amount)}`),
      `<b>Итого ${group.recipient.toLowerCase() === "роман" ? "Роману" : group.recipient.toLowerCase() === "сергей" ? "Сергею" : "Тимуру"}: ${formatRake(recipientTotal)}</b>`,
    ].join("\n");
  });
  const lines = [
    "<b>ОТКАТЫ ОТ ПРОЦЕНТА ВЫШЕ 8%</b>",
    reportPeriodLine(data),
    "",
    ...sections.flatMap((section, index) => index ? ["", section] : [section]),
    "",
    `<b>ВСЕГО ОТКАТОВ: ${formatRake(grandTotal)}</b>`,
  ];
  const sent = await telegram("sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML" });
  return Boolean(sent.ok);
}

function romanKickbackTotal(data = latestUnionData) {
  const reports = Array.isArray(data.clubReports?.reports) ? data.clubReports.reports : [];
  const roman = KICKBACK_GROUPS.find((group) => group.recipient === "Роман");
  return kickbackReports(roman, reports).reduce((sum, report) => {
    const commission = Number(report.metrics?.commission || 0);
    const percent = Number(report.metrics?.servicePercent || 0);
    return sum + commission * (percent - 8) / 100;
  }, 0);
}

async function sendRomanTotal(chatId, messageId, data = latestUnionData) {
  const canApply = isAntiregReportChat(chatId) && isRedisConfigured();
  const appliedKey = romanTotalApplyKey(chatId, data);
  const [mainBalance, sentValues, diamondSales, applied] = await Promise.all([
    getChatBalance(chatId),
    redisPipeline([
      ["GET", romanTotalSentKey("vika", data)],
      ["GET", romanTotalSentKey("anya", data)],
      ["GET", romanTotalSentKey("managers", data)],
    ], { context: "telegram-report.roman-total.sent.get", timeoutMs: 3000 }),
    getDiamondSales(data),
    canApply ? redisPipeline([["GET", appliedKey], ["GET", chatBalanceKey(chatId)]], { context: "telegram-report.roman-total.applied", timeoutMs: 2000 }) : null,
  ]);
  const appliedRecord = applied?.[0]?.result;
  let savedBaseCents;
  if (appliedRecord) {
    try { savedBaseCents = JSON.parse(appliedRecord)?.baseCents; } catch (_) {}
  }
  const { share } = calculateChineseRake(data, diamondSales);
  const romanShare = share(14.75);
  const romanClubs = getClubReportGroups(data).groups.find((group) => group.recipient === "Роман")?.reports
    .reduce((sum, report) => sum + Number(report.metrics?.total || 0), 0) || 0;
  const romanUnions = getUnionReportGroups(data).groups.find((group) => group.recipient === "Роман")?.reports
    .reduce((sum, report) => sum + Number(report.metrics?.total || 0), 0) || 0;
  const romanKickback = romanKickbackTotal(data);
  const sentVika = Number(sentValues?.[0]?.result || 0) / 100;
  const sentAnya = Number(sentValues?.[1]?.result || 0) / 100;
  const sentManagers = sentValues?.[2]?.result != null
    ? Number(sentValues[2].result) / 100 : sentVika + sentAnya;
  const rubBalance = (Number.isSafeInteger(savedBaseCents) ? savedBaseCents : Number(mainBalance.cents || 0)) / 100;
  const usdBalance = Number(mainBalance.usdCents || 0) / 100;
  const ppcShare = share(2);
  const arenaShare = share(4);
  // Баланс хранится со стороны группы: доходы Романа и выданные ему переводы
  // увеличивают его минус перед группой.
  const total = rubBalance - ppcShare - arenaShare - romanShare - romanClubs - romanUnions - romanKickback - sentManagers;
  const lines = [
    "<b>ИТОГО РОМАН</b>",
    reportPeriodLine(data), "",
    ...(appliedRecord ? [
      Number.isSafeInteger(savedBaseCents)
        ? "Повторный расчёт по балансу до первой записи."
        : "Повторный расчёт от текущего баланса. Исходный баланс до первой записи не сохранён.",
      "Баланс не изменён.", "",
    ] : []),
    `Баланс рубли: <b>${formatRake(rubBalance)} ₽</b>`,
    `Баланс доллары: <b>${formatRake(usdBalance)} $</b>`, "",
    `Продажа алмазов в базе долей: <b>${formatRake(diamondSales)} ₽</b>`,
    `− Доля PPC (2%): <b>${formatRake(ppcShare)} ₽</b>`,
    `− Доля PC Arena (4%): <b>${formatRake(arenaShare)} ₽</b>`,
    `− Доля Романа: <b>${formatRake(romanShare)} ₽</b>`,
    `− Клубы Романа: <b>${formatRake(romanClubs)} ₽</b>`,
    `− Союзы Романа: <b>${formatRake(romanUnions)} ₽</b>`,
    `− Откат Романа: <b>${formatRake(romanKickback)} ₽</b>`, "",
    `− Отправили менеджеры: <b>${formatRake(sentManagers)} ₽</b>`, "",
    `<b>ИТОГО: ${formatRake(total)} ₽</b>`,
    `<b>ДОЛЛАРЫ: ${formatRake(usdBalance)} $</b>`,
  ];
  let replyMarkup;
  if (canApply && /^.+:sent:\d{4}-\d{2}-\d{2}:\d{4}-\d{2}-\d{2}:applied:/.test(appliedKey)
      && applied?.length === 2 && applied.every((row) => row && !row.error && "result" in row)
      && Number(applied[1].result || 0) === Number(mainBalance.cents || 0) && sentValues?.length === 3
      && sentValues.every((row) => row && !row.error) && Number.isSafeInteger(Number(mainBalance.cents || 0))
      && Number.isSafeInteger(Math.round(total * 100))) {
    const token = String(messageId);
    const preview = {
      token, period: appliedKey, baseCents: Number(mainBalance.cents || 0),
      calculationBaseCents: Math.round(rubBalance * 100), totalCents: Math.round(total * 100),
      replace: Boolean(appliedRecord),
    };
    const saved = await redisPipeline([["SET", romanTotalPreviewKey(chatId), JSON.stringify(preview), "EX", "3600"]],
      { context: "telegram-report.roman-total.preview", timeoutMs: 2000 });
    if (saved?.[0]?.result === "OK") {
      replyMarkup = { inline_keyboard: [[{ text: appliedRecord ? "Перезаписать баланс" : "Применить к балансу", callback_data: `roman-total:apply:${token}` }]] };
    }
  }
  const sent = await telegram("sendMessage", {
    chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML", reply_to_message_id: messageId,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
  return Boolean(sent.ok);
}

async function sendGames(chatId, messageId, data = latestUnionData) {
  const unionGameRakeSummary = data.games;
  const games = Array.isArray(unionGameRakeSummary.games)
    ? unionGameRakeSummary.games.slice().filter((row) => Number(row.rake || 0) !== 0)
    : [];
  games.sort((a, b) => Number(b.rake || 0) - Number(a.rake || 0));
  const total = games.reduce((sum, row) => sum + Number(row.rake || 0), 0);
  const lines = [
    "Рейк союза по видам игр",
    `<b>Период: ${displayIso(unionGameRakeSummary.startDate)}–${displayIso(unionGameRakeSummary.endDate)}</b>`,
    "",
    `<b>Весь рейк союза: ${formatRake(total)}</b>`,
    "",
    ...games.map((row) => `${row.name} — ${formatRake(row.rake)}`),
  ];
  const sent = await telegram("sendMessage", {
    chat_id: chatId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_to_message_id: messageId,
  });
  return Boolean(sent.ok);
}

async function sendOverlays(chatId, messageId, data = latestUnionData) {
  const unionOverlaySummary = data.overlays;
  const tournaments = Array.isArray(unionOverlaySummary.tournaments)
    ? unionOverlaySummary.tournaments.slice().filter((row) => Number(row.overlay || 0) !== 0)
    : [];
  tournaments.sort((a, b) => Number(b.overlay || 0) - Number(a.overlay || 0));
  const total = tournaments.reduce((sum, row) => sum + Number(row.overlay || 0), 0);
  const lines = [
    "Оверлеи турниров",
    `<b>Период: ${displayIso(unionOverlaySummary.startDate)}–${displayIso(unionOverlaySummary.endDate)}</b>`,
    "",
    ...tournaments.map((row, index) => `${index + 1}. ${escapeTelegramHtml(row.name)} — ${formatRake(row.overlay)}`),
    "",
    `<b>Итого оверлей: ${formatRake(total)}</b>`,
  ];
  const sent = await telegram("sendMessage", {
    chat_id: chatId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_to_message_id: messageId,
  });
  return Boolean(sent.ok);
}

async function sendCommands(chatId, messageId) {
  const antiregMain = isAntiregReportChat(chatId);
  const lines = [
    "<b>Доступные команды</b>",
    "<b>Столы сейчас</b> или <b>/tables</b> — все параметры столов с игроками",
    "",
    ...(antiregMain ? [
      "<b>Главное</b>",
      "<b>/алмазы</b> — указать сумму продажи алмазов для расчёта долей",
      "<b>/сводка</b> — общие итоги по направлениям",
      "<b>/лидерборды</b> — выплаты по дням и игрокам из отчёта",
      "<b>/итого Роман</b> — расчёт Романа и фиксация отправлений Вике или Ане",
      "",
      "<b>Расчёты</b>",
      "<b>/расчеты</b> — win/lose, fee, джекпот, оверлей и итог",
      "<b>/рейк клубов</b> — рейк клубов Anti-Reg по неделям",
      "<b>/рейк союзов</b> — рейк по союзам с выбором недель",
      "<b>/китайцы</b> — рейк союзов и расчёт доли",
      "<b>/доля</b> — распределение нашей доли",
      "<b>/джекпот</b> — все сборы и выплаты джекпота",
      "<b>/откаты</b> — разница клубных процентов выше 8%",
      "<b>/оверлеи</b> — оверлеи турниров по убыванию",
      "<b>/союзы</b> — отдельный отчёт и картинка по каждому союзу",
      "<b>/союзы итого</b> — только сводка по союзам",
      "<b>/клубы</b> — отдельный отчёт и картинка по каждому клубу",
      "<b>/клубы итого</b> — только сводка по клубам",
      "",
    ] : []),
    ...(!antiregMain ? [
      "<b>Расписание</b>",
      "<b>/расписание сегодня</b> — турниры на сегодня",
      "<b>/расписание общее</b> — полное расписание турниров",
      "<b>/поменять расписание</b> — добавить, изменить или удалить турнир (администратор)",
      "",
      "<b>Общая бухгалтерия</b>",
      ...(isMainReportChat(chatId) ? ["<b>/балансы</b> — текущие балансы союзов и клубов"] : []),
      ...(isMainReportChat(chatId) ? ["<b>/итого Роман</b> — расчёт Романа и фиксация отправлений Вике или Ане"] : []),
      ...(isMainReportChat(chatId) ? ["<b>/переводы</b> — балансы переводов союзов и клубов"] : []),
      ...(canViewRequisiteBalances(chatId) ? ["<b>/баланс реквизиты</b> — балансы клубов и союзов по подтверждённым оплатам реквизитов"] : []),
      ...(isMainReportChat(chatId) ? ["<b>/записать</b> — отметить текущие операции записанными"] : []),
      ...(isMainReportChat(chatId) ? ["<b>/реквизиты</b> или <b>/платежи</b> — общий реестр заявок на оплату"] : []),
    ] : []),
    ...(!antiregMain ? [
      "<b>/сводка</b> — общие итоги по направлениям",
      "<b>/джекпот</b> — все сборы и выплаты джекпота",
      "<b>/расчеты</b> — win/lose, fee, джекпот, оверлей и итог",
      "<b>/китайцы</b> — рейк союзов и расчёт доли",
      "<b>/доля</b> — распределение нашей доли",
      "<b>/алмазы</b> — указать сумму продажи алмазов для расчёта долей",
      "<b>/откаты</b> — разница клубных процентов выше 8%",
      "<b>/оверлеи</b> — оверлеи турниров по убыванию",
    ] : []),
    "",
    ...(!antiregMain ? [
      "<b>Союзы и клубы</b>",
      "<b>/союзы</b> — отдельный отчёт и картинка по каждому союзу",
      "<b>/союзы итого</b> — только сводка по союзам",
      "<b>/клубы</b> — отдельный отчёт и картинка по каждому клубу",
      "<b>/клубы итого</b> — только сводка по клубам",
      "<b>/клубы рейк</b> — клубы по рейку за подготовленную неделю",
      "<b>/игры</b> — весь рейк союза и рейк по видам игр",
      "<b>/клуб Два Туза</b> — подробная сводка клуба; можно указать ID",
      "",
    ] : []),
    ...(!antiregMain ? [
      "<b>Игроки</b>",
      "<b>/игроки рейк</b> — топ-10 игроков по рейку",
      "<b>/игроки минус</b> — топ-10 игроков по проигрышу",
      "<b>/игроки плюс</b> — топ-10 игроков по выигрышу",
      "<b>/игрок 230740</b> — профиль игрока по ID или части ника",
      "<b>/активность</b> — активность союзов и клубов, включая нулевые",
      "",
    ] : []),
    ...(!antiregMain ? [
      "<b>Периоды</b>",
      "<b>/период 20.07-26.07</b> — проверить доступность недели",
      "К любой команде статистики можно добавить период, например: <code>/игры 20.07-26.07</code>",
      "",
    ] : []),
    ...(!antiregMain ? [
      "<b>Отчёты</b>",
      "<b>/отчет 13.07-19.07</b> — отчёт за указанный период",
      "<b>/отчет прошлая неделя</b> — отчёт за прошлую неделю",
      "<b>/отчет позапрошлая неделя</b> — отчёт за позапрошлую неделю",
      "",
    ] : []),
    "<b>Справка</b>",
    "<b>/команды</b> — показать эту справку",
    "<b>/отмена</b> — отменить ожидающий ввод",
    "<b>/стоп</b> — остановить текущую длинную отправку",
    "<b>/создать клуб Название</b> — создать ручной клуб только для учёта баланса",
  ];
  const sent = await telegram("sendMessage", {
    chat_id: chatId,
    text: lines.join("\n"),
    reply_markup: liveTablesKeyboard(), parse_mode: "HTML",
    reply_to_message_id: messageId,
  });
  return Boolean(sent.ok);
}

function formatRake(value) {
  return Number(value || 0).toLocaleString("ru-RU", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatRakeWhole(value) {
  return Number(value || 0).toLocaleString("ru-RU", {
    maximumFractionDigits: 0,
  });
}

function formatRake4(value) {
  return Number(value || 0).toLocaleString("ru-RU", {
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  });
}

async function sendRakeSummary(chatId, messageId, data = latestUnionData) {
  const unionMemberRakeSummary = data.memberRake;
  const clubs = Array.isArray(unionMemberRakeSummary.clubs) ? unionMemberRakeSummary.clubs : [];
  const sorted = clubs.slice().sort((a, b) => Number(b.rake || 0) - Number(a.rake || 0));
  const active = sorted.filter((row) => Number(row.rake || 0) !== 0);
  const zero = sorted.filter((row) => Number(row.rake || 0) === 0);
  const totalRake = active.reduce((sum, row) => sum + Number(row.rake || 0), 0);
  const lines = [
    "Сводка клубов по рейку",
    `<b>Период: ${displayIso(unionMemberRakeSummary.startDate)}–${displayIso(unionMemberRakeSummary.endDate)}</b>`,
    "",
    ...active.map((row, index) => `${index + 1}. ${row.club} — ${formatRake(row.rake)}`),
    "",
    `<b>Итого рейк: ${formatRake(totalRake)}</b>`,
  ];
  if (zero.length) {
    lines.push(
      "",
      "Нулевой рейк:",
      ...zero.map((row, index) => `${active.length + index + 1}. ${row.club} — ${formatRake(row.rake)}`),
    );
  }
  const sent = await telegram("sendMessage", {
    chat_id: chatId,
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_to_message_id: messageId,
  });
  return Boolean(sent.ok);
}

function sumGameBreakdowns(reports, field) {
  const totals = new Map();
  for (const report of reports) {
    const rows = report.gameBreakdown && Array.isArray(report.gameBreakdown[field]) ? report.gameBreakdown[field] : [];
    for (const row of rows) {
      const name = String(row && row.name || "").trim();
      if (name) totals.set(name, Math.round(((totals.get(name) || 0) + Number(row.value || 0)) * 100) / 100);
    }
  }
  return Array.from(totals, ([name, value]) => ({ name, value })).filter((row) => row.value !== 0);
}

const TOTAL_METRICS = [
  ["winnings", "Выигрыш игроков"],
  ["commission", "Комиссия (рейк)"],
  ["commissionMtt", "Комиссия MTT"],
  ["insurance", "Страховка"],
  ["balanceApp", "Итого к расчёту"],
  ["fraud", "Штрафы мошенников"],
  ["overly", "Overly"],
  ["salary", "ЗП"],
  ["balanceFinal", "Профит итог"],
  ["promo", "Акция"],
  ["refund", "Возврат"],
  ["service", "Обслуживание 8%"],
  ["rebate", "Рибейт 10%"],
  ["jackpot", "Джекпот"],
  ["rbMtt", "РБ МТТ"],
  ["overlay", "Оверлей"],
];

let pulseReportFonts = null;

function getPulseReportFonts() {
  if (!pulseReportFonts) {
    const parseFont = (file) => {
      const buffer = fs.readFileSync(file);
      return opentype.parse(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
    };
    pulseReportFonts = {
      regular: parseFont(require.resolve("../../assets/fonts/NotoSans-Regular.ttf")),
      bold: parseFont(require.resolve("../../assets/fonts/NotoSans-Bold.ttf")),
    };
  }
  return pulseReportFonts;
}

async function generatePulseTotalsImage({ owner, period, reportCount, metrics, total, serviceLabel }) {
  const fonts = getPulseReportFonts();
  const optionalRows = [
    ["Штрафы мошенников", metrics.fraud],
    ["Overly", metrics.overly],
    ["Акция", metrics.promo],
    ["Возврат", metrics.refund],
    ["Джекпот", metrics.jackpot],
    ["РБ МТТ", metrics.rbMtt],
    ["Оверлей", metrics.overlay],
  ].filter(([, value]) => Math.abs(Number(value || 0)) >= 0.005);
  const rows = [
    ["Выигрыш игроков", metrics.winnings],
    ["Комиссия (рейк)", metrics.commission],
    ["Профит (приложение)", metrics.balanceApp],
    ...optionalRows,
    [serviceLabel, metrics.service],
    ...(Number(metrics.rebate || 0) !== 0 ? [["Рибейт 10%", metrics.rebate]] : []),
  ];
  const height = Math.max(780, 330 + rows.length * 76);
  const pathText = (text, x, baseline, maxWidth, fontSize, color, bold = false, align = "left") => {
    const font = bold ? fonts.bold : fonts.regular;
    const value = String(text ?? "");
    const glyphs = Array.from(value, (character) => font.charToGlyph(character));
    const measure = (size) => glyphs.reduce((sum, glyph) => sum + Number(glyph.advanceWidth || 0) * size / font.unitsPerEm, 0);
    const measured = measure(fontSize);
    const fittedSize = measured > maxWidth ? fontSize * maxWidth / measured : fontSize;
    const width = measure(fittedSize);
    const left = align === "right" ? x + maxWidth - width : x;
    let cursor = left;
    const paths = glyphs.map((glyph) => {
      const data = glyph.getPath(cursor, baseline, fittedSize).toPathData(2);
      cursor += Number(glyph.advanceWidth || 0) * fittedSize / font.unitsPerEm;
      return data;
    }).join(" ");
    return `<path d="${paths}" fill="${color}"/>`;
  };
  const rowSvg = rows.map(([label, value], index) => {
    const y = 282 + index * 76;
    const amount = Number(value || 0);
    const color = amount > 0 ? "#6ee7b7" : amount < 0 ? "#fb7185" : "#d1d5db";
    return `<g>
      <rect x="62" y="${y - 42}" width="956" height="62" rx="10" fill="${index % 2 ? "#0d3d32" : "#0a332b"}"/>
      ${pathText(label, 86, y, 500, 28, "#d1fae5")}
      ${pathText(formatRub(amount), 590, y, 404, 30, color, true, "right")}
    </g>`;
  }).join("");
  const totalY = 282 + rows.length * 76 + 28;
  const svg = Buffer.from(`<svg width="1080" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <rect width="1080" height="${height}" fill="#031c18"/>
    <rect x="30" y="30" width="1020" height="${height - 60}" rx="28" fill="#072a24" stroke="#2dd4bf" stroke-width="3"/>
    ${pathText(owner, 62, 92, 956, 42, "#ffffff", true)}
    ${pathText("ОТЧЁТ ЗА ВЫБРАННЫЙ ПЕРИОД", 62, 142, 956, 29, "#99f6e4")}
    ${pathText(period, 62, 190, 620, 31, "#d1fae5")}
    ${pathText(`Отчётов: ${reportCount}`, 720, 190, 298, 25, "#94a3b8", false, "right")}
    <line x1="62" y1="215" x2="1018" y2="215" stroke="#2dd4bf" stroke-width="2"/>
    ${rowSvg}
    <line x1="62" y1="${totalY - 35}" x2="1018" y2="${totalY - 35}" stroke="#2dd4bf" stroke-width="3"/>
    ${pathText("ИТОГО К РАСЧЁТУ", 62, totalY + 18, 500, 34, "#ffffff", true)}
    ${pathText(formatRub(total), 570, totalY + 18, 448, 38, Number(total || 0) >= 0 ? "#6ee7b7" : "#fb7185", true, "right")}
  </svg>`);
  return sharp(svg).png({ compressionLevel: 9 }).toBuffer();
}

async function sendTelegramPhotoBuffer(chatId, imageBuffer, caption, replyMarkup, editMessageId = null) {
  try {
    const form = new FormData();
    form.append("chat_id", String(chatId));
    const image = new Blob([imageBuffer], { type: "image/png" });
    if (editMessageId) {
      form.append("message_id", String(editMessageId));
      form.append("media", JSON.stringify({ type: "photo", media: "attach://pulse_report", caption, parse_mode: "HTML" }));
      form.append("pulse_report", image, "pulse-totals.png");
    } else {
      form.append("photo", image, "pulse-totals.png");
      if (caption) form.append("caption", caption);
      form.append("parse_mode", "HTML");
    }
    if (replyMarkup) form.append("reply_markup", JSON.stringify(replyMarkup));
    const method = editMessageId ? "editMessageMedia" : "sendPhoto";
    const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, { method: "POST", body: form });
    return response.json().catch(() => ({}));
  } catch (error) {
    console.error("telegram-report-webhook: pulse totals image upload failed", error?.message || error);
    return { ok: false, description: error?.message || "Pulse totals image upload failed" };
  }
}

function expectedWeekRanges(startDate, endDate) {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  const daysUntilSunday = (7 - new Date(start).getUTCDay()) % 7;
  const firstSunday = start + daysUntilSunday * 86400000;
  const weeks = [];
  for (let sunday = firstSunday; sunday <= end; sunday += 7 * 86400000) {
    weeks.push({
      startDate: isoDateFromUtc(sunday - 6 * 86400000),
      endDate: isoDateFromUtc(sunday),
    });
  }
  return weeks;
}

async function sendTotal(chatId, messageId, command, servicePercent, clubId = null, editMessageId = null, binding = null, replyMarkup = null) {
  const belongsToScope = (report) => clubId
    ? String(report.clubId) === String(clubId)
    : binding?.type === "union"
      ? String(report.leagueId) === String(binding.leagueId)
    : String(report.chatId) === String(chatId);
  const historicalReports = binding ? historicalBindingReports(binding) : clubId ? historicalClubReports(clubId) : [];
  const indexedReports = historicalReports.length ? historicalReports : (reportIndex.reports || []);
  let period;
  if (command.type === "all") {
    const chatReports = indexedReports.filter(belongsToScope);
    if (!chatReports.length) {
      const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
        chat_id: chatId,
        ...(editMessageId ? { message_id: editMessageId } : { reply_to_message_id: messageId }),
        text: "Для этого чата пока нет подготовленных отчётов.",
        ...(binding ? { reply_markup: replyMarkup || pulseTotalsKeyboard(binding, true) } : {}),
      });
      return Boolean(sent.ok);
    }
    period = {
      startDate: chatReports.map((report) => report.startDate).sort()[0],
      endDate: chatReports.map((report) => report.endDate).sort().at(-1),
      title: "всё время",
    };
  } else if (command.type === "selected") {
    const selectedReports = indexedReports.filter(belongsToScope).filter((report) => command.endDates.includes(report.endDate));
    if (!selectedReports.length) {
      const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
        chat_id: chatId,
        ...(editMessageId ? { message_id: editMessageId } : { reply_to_message_id: messageId }),
        text: "Выбранные отчёты не найдены.",
        ...(binding ? { reply_markup: replyMarkup || pulseTotalsKeyboard(binding, true) } : {}),
      });
      return Boolean(sent.ok);
    }
    period = {
      startDate: selectedReports.map((report) => report.startDate).sort()[0],
      endDate: selectedReports.map((report) => report.endDate).sort().at(-1),
      title: "выбранные недели",
    };
  } else if (command.type === "previousMonth") period = previousMonthPeriod();
  else if (command.type === "season") period = latestSeasonPeriod(command.season);
  else period = previousWeeksPeriod(command.count);

  const lastCompletedSunday = calendarWeekPeriod(1).endDate;
  const effectiveEndDate = period.endDate > lastCompletedSunday ? lastCompletedSunday : period.endDate;

  const reports = indexedReports
    .filter(belongsToScope)
    .filter((report) => report.endDate >= period.startDate && report.endDate <= effectiveEndDate)
    .filter((report) => command.type !== "selected" || command.endDates.includes(report.endDate))
    .map((report) => report.metrics?.serviceIsReportSpecific || report.metrics?.servicePercent != null
      ? report
      : reportWithServicePercent(report, servicePercent))
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  const servicePercents = [...new Set(reports
    .map((report) => Number(report.metrics?.servicePercent))
    .filter((value) => Number.isFinite(value)))];
  const hasReportSpecificService = reports.some((report) => report.metrics?.serviceIsReportSpecific);
  const serviceLabel = servicePercents.length === 1
    ? `Обслуживание ${formatPercent(servicePercents[0])}%`
    : servicePercents.length > 1 || hasReportSpecificService
      ? "Обслуживание по ставкам отчётов"
      : `Обслуживание ${formatPercent(servicePercent)}%`;
  const total = reports.reduce((sum, report) => sum + Number(report.total || 0), 0);
  const metricTotals = Object.fromEntries(TOTAL_METRICS.map(([key]) => [
    key,
    reports.reduce((sum, report) => sum + Number(report.metrics?.[key] || 0), 0),
  ]));
  const winningsBreakdown = sumGameBreakdowns(reports, "winnings");
  const feeBreakdown = sumGameBreakdowns(reports, "fees");
  const cashFeeBreakdown = feeBreakdown.filter((row) => !/^(?:MTT|SNG)-/i.test(row.name));
  const mttFeeBreakdown = feeBreakdown.filter((row) => /^MTT-/i.test(row.name));
  const sngFeeBreakdown = feeBreakdown.filter((row) => /^SNG-/i.test(row.name));
  const cashFeeTotal = Math.round(cashFeeBreakdown
    .reduce((sum, row) => sum + Number(row.value || 0), 0) * 100) / 100;
  const mttFeeTotal = Math.round(mttFeeBreakdown.concat(sngFeeBreakdown)
    .reduce((sum, row) => sum + Number(row.value || 0), 0) * 100) / 100;
  const lines = [
    `Итого за ${period.title}`,
    `Период: ${displayIso(period.startDate)}–${displayIso(effectiveEndDate)}`,
    `Учтено отчётов: ${reports.length}`,
    "",
    `<b>Выигрыш игроков: ${formatRub(metricTotals.winnings)}</b>`,
    ...winningsBreakdown.map((row) => `${row.name}: ${formatRub(row.value)}`),
    "",
    `<b>Комиссия (рейк): ${formatRub(metricTotals.commission)}</b>`,
    `<b>-Итого рейк кеш: ${formatRub(cashFeeTotal)}</b>`,
    ...cashFeeBreakdown.map((row) => `${row.name}: ${formatRub(row.value)}`),
    `<b>-Комиссия MTT: ${formatRub(mttFeeTotal)}</b>`,
    ...mttFeeBreakdown.map((row) => `${row.name}: ${formatRub(row.value)}`),
    ...sngFeeBreakdown.map((row) => `${row.name}: ${formatRub(row.value)}`),
    `Страховка: ${formatRub(metricTotals.insurance)}`,
    "",
    `<b>Профит (приложение): ${formatRub(metricTotals.balanceApp)}</b>`,
    `Штрафы мошенников: ${formatRub(metricTotals.fraud)}`,
    `Overly: ${formatRub(metricTotals.overly)}`,
    `ЗП: ${formatRub(metricTotals.salary)}`,
    `Профит итог: ${formatRub(metricTotals.balanceFinal)}`,
    `Акция: ${formatRub(metricTotals.promo)}`,
    `Возврат: ${formatRub(metricTotals.refund)}`,
    `${serviceLabel}: ${formatRub(metricTotals.service)}`,
    ...(reports.some((report) => report.metrics?.rebate != null) ? reportRebateLines(metricTotals, formatRub) : []),
    ...(Number(metricTotals.jackpot || 0) !== 0 ? [`Джекпот: ${formatRub(metricTotals.jackpot)}`] : []),
    `РБ МТТ: ${formatRub(metricTotals.rbMtt)}`,
    `Оверлей: ${formatRub(metricTotals.overlay)}`,
    "",
    `<b>Итого выигрыш + рейк: ${formatRub(total)}</b>`,
  ];
  if (command.type !== "selected" && (reports.length || command.type !== "all")) {
    const present = new Set(reports.map((report) => `${report.startDate}/${report.endDate}`));
    const missing = expectedWeekRanges(period.startDate, effectiveEndDate).filter((week) => !present.has(`${week.startDate}/${week.endDate}`));
    if (missing.length) lines.push(`Нет отчётов: ${missing.map((week) => `${displayIso(week.startDate, false)}–${displayIso(week.endDate, false)}`).join(", ")}`);
  }
  lines.push("Месяцы и сезоны: неделя относится к периоду по дате воскресенья.");
  const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    ...(editMessageId ? { message_id: editMessageId, reply_markup: replyMarkup || pulseTotalsKeyboard(binding || { type: "club" }, Boolean(binding)) } : { reply_to_message_id: messageId }),
    text: lines.join("\n"),
    parse_mode: "HTML",
  });
  return Boolean(sent.ok);
}

function parseReportPeriod(text) {
  const normalized = String(text || "").trim();
  const relative = normalized.match(
    /^\/(?:отчет|отчёт|report)(?:@[A-Za-z0-9_]+)?\s+(позапрошлая|прошлая)(?:\s+неделя)?$/iu
  );
  if (relative) return calendarWeekPeriod(relative[1].toLowerCase() === "прошлая" ? 1 : 2);
  return parseShortPeriod(normalized);
}

function dateParts(isoDate) {
  const [year, month, day] = String(isoDate).split("-").map(Number);
  return { year, month, day };
}

function findReport(chatId, period, clubId = null) {
  return (reportIndex.reports || [])
    .filter((report) => clubId ? String(report.clubId) === String(clubId) : String(report.chatId) === String(chatId))
    .filter((report) => {
      if (period.startDate && period.endDate) {
        return report.startDate === period.startDate && report.endDate === period.endDate;
      }
      const start = dateParts(report.startDate);
      const end = dateParts(report.endDate);
      return (
        start.day === period.startDay &&
        start.month === period.startMonth &&
        end.day === period.endDay &&
        end.month === period.endMonth
      );
    })
    .sort((a, b) => String(b.endDate).localeCompare(String(a.endDate)))[0];
}

async function telegram(method, body, retryCount = 0) {
  ({ method, body } = interaction.navigation(method, body));
  try {
    const payload = JSON.stringify(body);
    const { statusCode, result } = await new Promise((resolve, reject) => {
      const request = https.request({
        hostname: "api.telegram.org",
        family: 4,
        path: `/bot${BOT_TOKEN}/${method}`,
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(payload),
        },
        timeout: 15000,
      }, (response) => {
        let responseBody = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => { responseBody += chunk; });
        response.on("end", () => {
          let parsed = {};
          try { parsed = JSON.parse(responseBody); } catch (_) {}
          resolve({ statusCode: Number(response.statusCode || 0), result: parsed });
        });
      });
      request.on("timeout", () => request.destroy(new Error("Telegram request timed out")));
      request.on("error", reject);
      request.end(payload);
    });
    const retryAfter = Number(result?.parameters?.retry_after || 0);
    if (!result.ok && statusCode === 429 && retryCount === 0 && retryAfter > 0 && retryAfter <= 15) {
      console.warn(`telegram-report-webhook: Telegram rate limit for ${method}, retrying after ${retryAfter}s`);
      await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000));
      return telegram(method, body, retryCount + 1);
    }
    if (!result.ok && method === "editMessageText" && /no text in the message/i.test(result.description || "")) {
      const { text, ...captionBody } = body;
      return telegram("editMessageCaption", { ...captionBody, caption: text });
    }
    if (!result.ok) {
      console.error(`telegram-report-webhook: Telegram rejected ${method}`, statusCode, result.description || "Unknown error");
    }
    await trackMenu(method, body, result);
    return result;
  } catch (error) {
    console.error(`telegram-report-webhook: Telegram request failed for ${method}`, error?.message || error);
    return { ok: false, description: error?.message || "Telegram request failed" };
  }
}

async function downloadTelegramMedia(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Report image download failed: ${response.status}`);
  return response.blob();
}

async function telegramPhotoUpload(chatId, item) {
  try {
    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("caption", String(item.caption || ""));
    if (item.parse_mode) form.append("parse_mode", String(item.parse_mode));
    form.append("photo", await downloadTelegramMedia(item.media), "report.png");
    const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, { method: "POST", body: form });
    const result = await response.json().catch(() => ({}));
    if (!result.ok) console.error("telegram-report-webhook: Telegram rejected photo upload", result.description || result);
    return result;
  } catch (error) {
    console.error("telegram-report-webhook: photo upload failed", error?.message || error);
    return { ok: false, description: error?.message || "Photo upload failed" };
  }
}

async function telegramMediaGroupUpload(chatId, items, replyToMessageId = null) {
  try {
    const blobs = await Promise.all(items.map((item) => item.blob || downloadTelegramMedia(item.media)));
    const media = items.map((item, index) => ({
      type: item.type || "photo",
      media: `attach://report_${index}`,
      caption: item.caption,
      parse_mode: item.parse_mode,
    }));
    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("media", JSON.stringify(media));
    if (replyToMessageId) form.append("reply_to_message_id", String(replyToMessageId));
    blobs.forEach((blob, index) => form.append(`report_${index}`, blob, `report-${index + 1}.${blob.type === "image/jpeg" ? "jpg" : "png"}`));
    const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMediaGroup`, { method: "POST", body: form });
    const result = await response.json().catch(() => ({}));
    if (!result.ok) console.error("telegram-report-webhook: Telegram rejected media group upload", result.description || result);
    return result;
  } catch (error) {
    console.error("telegram-report-webhook: media group upload failed", error?.message || error);
    return { ok: false, description: error?.message || "Media group upload failed" };
  }
}

function bannerTournamentText(date = new Date()) {
  const day = new Intl.DateTimeFormat('en-US', {weekday:'short', timeZone:'Europe/Moscow'}).format(date).toLowerCase();
  const event = eveningTournaments[day];
  const when = new Intl.DateTimeFormat('ru-RU', {weekday:'long', day:'numeric', month:'long', timeZone:'Europe/Moscow'}).format(date);
  const money = value => value.toLocaleString('ru-RU') + ' ₽';
  let badBeat;
  if (event.buyIn === 300) badBeat = 100000;
  else if (event.buyIn >= 500 && event.buyIn <= 1000) badBeat = 200000;
  else if (event.buyIn >= 1001) badBeat = 300000;
  return [
    '🏆 ' + event.title,
    '📅 ' + when + ' · ' + event.time,
    event.format && 'Формат: ' + event.format,
    'Гарантия: ' + money(event.guarantee),
    'Бай-ин: ' + money(event.buyIn),
    event.rebuy && 'Ребай: ' + money(event.rebuy),
    event.addon && 'Аддон: ' + money(event.addon),
    'Джекпоты за комбинации' + (event.comboMinimum ? ' от ' + event.comboMinimum : '') + ' — до 20:00 МСК.',
    badBeat && 'Бэдбит-джекпот: ' + money(badBeat),
  ].filter(Boolean).join('\n');
}

async function sendCabinetLink(message, section='cabinet') {
  const banners=section==='banners';
  const configured=[process.env.TELEGRAM_MINI_APP_LINK,process.env.MINI_APP_URL].find(link=>/^https:\/\/t\.me\//i.test(link||''));
  const link=new URL(configured||'https://t.me/poker21app_bot/start');
  link.searchParams.set('startapp',section);
  const url=link.href;
  return telegram('sendMessage',{chat_id:message.chat.id,text:banners?bannerTournamentText():'Кабинет Poker21\n'+url,
    ...(message.message_thread_id?{message_thread_id:message.message_thread_id}:{}),
    link_preview_options:{is_disabled:true},reply_markup:{inline_keyboard:[[{text:banners?'Открыть баннеры':'Открыть кабинет',url}]]}});
}

async function ensureCallbackQueriesEnabled() {
  const result = await telegram("setWebhook", {
    url: `${APP_ORIGIN}/api/telegram-report-webhook`,
    secret_token: WEBHOOK_SECRET,
    allowed_updates: ["message", "edited_message", "callback_query", "widget_query"],
  });
  return Boolean(result.ok);
}

async function mayManageClubPayment(chatId,userId,binding){
  if(await isTelegramChatAdmin(chatId,userId))return true;
  const club=binding||await getClubBinding(chatId);
  return club?.type==="club" && !isMainReportChat(chatId) && await require("../club-team").hasClubPaymentAccess(club.clubId,userId);
}

async function isTelegramChatAdmin(chatId, userId) {
  if (userId == null) return false;
  const result = await telegram("getChatMember", { chat_id: chatId, user_id: userId });
  return Boolean(result.ok && ["creator", "administrator"].includes(String(result.result?.status || "")));
}

function formatBalanceTimestamp(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Europe/Moscow",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date).replace(",", "") + " МСК";
}

function formatBalanceAmount(cents, symbol, showPlus = false) {
  const value = Number(cents || 0);
  const marker = value > 0 ? "🟢" : value < 0 ? "🔴" : "⚪";
  const plus = showPlus && value > 0 ? "+" : "";
  return `${marker} ${plus}${formatRake(value / 100)} ${symbol}`;
}

function formatBalanceOwner(binding) {
  if (!binding) return "баланс";
  const type = binding.type === "union" ? "союза" : "клуба";
  const name = binding.type === "union" ? binding.league : binding.club;
  return `баланс ${type}${name ? ` «${escapeTelegramHtml(name)}»` : ""}`;
}

function formatBalanceHistoryEntry(entry, weekly = false) {
  const changes = [];
  const append = (change, symbol) => {
    if (!change) return;
    changes.push(change.action === "adjust"
      ? `<b>${formatBalanceAmount(change.cents, symbol, true)}</b>`
      : `установлен <b>${formatBalanceAmount(change.cents, symbol)}</b>`);
  };
  append(entry.rub, "₽");
  append(entry.usd, "$");
  if (!changes.length && entry.action) append({ action: entry.action, cents: entry.action === "adjust" ? entry.delta : entry.cents }, "₽");
  const timestamp = formatBalanceTimestamp(entry.timestamp);
  const details = [
    ...(timestamp ? [timestamp] : []),
    escapeTelegramHtml(entry.actor || "администратор"),
    ...(entry.commission ? [escapeTelegramHtml(entry.commission)] : []),
    ...(entry.comment ? [`Комментарий: ${escapeTelegramHtml(entry.comment)}`] : []),
  ].join("\n");
  const amount = changes.join(", ");
  if (weekly === true) {
    return [amount, entry.balanceLine, "<i>" + details + "</i>"].filter(Boolean).join("\n");
  }
  return [amount, details].join("\n");
}

async function getPaymentBalanceHistory(chatId, limit = 3) {
  const account=ledgerAccount(chatId);
  if (!isRedisConfigured()) return [];
  await mergeSharedLedger(chatId,redisPipeline);
  // Read saved requests directly: the public registry only retains 200 IDs.
  const keys = (await scanRedisKeys("poker21:telegram-report:payment-details:*", "telegram-report.payment-history.scan"))
    .filter((key) => key !== PAYMENT_DETAILS_INDEX_KEY);
  const history = [];
  for (let offset = 0; offset < keys.length; offset += 100) {
    const results = await redisPipeline(keys.slice(offset, offset + 100).map((key) => ["GET", key]), { context: "telegram-report.payment-history.read", timeoutMs: 3000 });
    for (const result of results) {
      let item;
      try { item = JSON.parse(String(result?.result || "")); } catch (_) { continue; }
      if (item?.status !== "confirmed") continue;
      const owner = ledgerAccount(item.owner?.chatId) === account;
      if (!owner && ledgerAccount(item.payer?.chatId) !== account) continue;
      const delta = item.balanceOperation?.[owner ? "ownerDeltaCents" : "payerDeltaCents"]
        ?? (owner ? -1 : 1) * Number(item.amountCents || 0);
      const fee = Number((owner ? item.balanceOperation?.ownerFeeCents : undefined) ?? item.balanceOperation?.feeCents ?? 0);
      history.push({
        [item.currency === "usd" ? "usd" : "rub"]: { action: "adjust", cents: delta },
        balanceDealId:item.id,side:owner?"owner":"payer",after:item[owner?"ownerAfter":"payerAfter"],balanceDelta:delta,
        dealId:item.id&&require('../club-deal-reversal').eligible(item)?item.id:undefined,
        timestamp: item.confirmedAt,
        dealActors:[
          {role:'Отметил оплату',...item.paymentActor},
          item.confirmationActor?{role:'Подтвердил',...item.confirmationActor}:item.createdBy?{role:'Выставил реквизит',id:item.createdBy}:{role:'Подтвердил'}
        ],
        actor: `${owner ? "Получено от" : "Оплачено за"} ${(owner ? item.payer : item.owner)?.name || "—"}`,
        commission: fee > 0 ? `Комиссия${item.balanceOperation?.feePercent ? ` ${item.balanceOperation.feePercent}%` : ""}: −${formatRake(fee / 100)} ${item.currency === "usd" ? "$" : "₽"}` : "",
      });
    }
  }
  for (let offset = 0; ; offset += 500) {
    const transfers = await redisPipeline([["LRANGE", paymentMergeHistoryKey(chatId), String(offset), String(offset + 499)]], { context: "payment-history.merges", timeoutMs: 2000 });
    const entries = Array.isArray(transfers?.[0]?.result) ? transfers[0].result : [];
    for (const raw of entries) {
      try {
        const entry = JSON.parse(raw);
        if (entry.actor === "Депозиты") entry.actor = "В Два туза";
        history.push(entry);
      } catch (_) {}
    }
    if (entries.length < 500) break;
  }
  return history.sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || ""))).slice(0, limit);
}

function formatUnrecordedBalanceOperation(entry) {
  const entity = entry?.type === "union" ? "Союз" : "Клуб";
  const name = escapeTelegramHtml(entry?.name || entry?.chatId || "—");
  return `${entity} <b>${name}</b> — ${formatBalanceHistoryEntry(entry)}`;
}

const XPOKER_UNRECORDED_NAMES = new Set([
  "bro.poker", "bro poker",
  "кингс", "кингс ко", "kings ko",
  "джокер", "джокер покер", "joker poker",
  "натс и блаф", "nuts and bluff",
  "коллаб", "collaboration club",
  "пент",
  "арена", "pc arena",
]);

function isXpokerUnrecordedOperation(entry) {
  return XPOKER_UNRECORDED_NAMES.has(normalizeLookup(entry?.name));
}

function isXpokerBalanceRow(row) {
  return XPOKER_UNRECORDED_NAMES.has(normalizeLookup(row?.label));
}

function balanceMenuKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "📋 История основного баланса", callback_data: "balmenu:main:history" }],
      [{ text: "📋 История реквизитов", callback_data: "balmenu:payment:history" }],
      [{ text: "Переводы", callback_data: "balmenu:transfers:0" }],
      [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
    ],
  };
}

async function sendChatBalance(chatId, binding, editMessageId = null) {
  const balance = await getChatBalance(chatId, -1);
  const owner = formatBalanceOwner(binding);
  const lines = balance.cents == null && balance.usdCents == null
    ? [`<b>Текущий ${owner} ещё не задан.</b>`]
    : [`<b>Текущий ${owner}:</b>`, ...(balance.cents == null ? [] : [formatBalanceAmount(balance.cents, "₽")]), ...(balance.usdCents == null ? [] : [formatBalanceAmount(balance.usdCents, "$")])];
  lines.push("", "<b>Баланс по реквизитам:</b>", formatBalanceAmount(balance.paymentCents, "₽", true));
  if (balance.paymentUsdCents) lines.push(formatBalanceAmount(balance.paymentUsdCents, "$", true));
  const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    ...(editMessageId ? { message_id: editMessageId } : {}),
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: balanceMenuKeyboard(),
  });
  return Boolean(sent.ok);
}

function balanceHistoryWeek(timestamp) {
  const date = new Date(timestamp);
  if (!timestamp || Number.isNaN(date.getTime())) return "unknown";
  const local = new Date(date.getTime() + 3 * 60 * 60 * 1000);
  local.setUTCDate(local.getUTCDate() - (local.getUTCDay() + 6) % 7);
  return local.toISOString().slice(0, 10);
}

function balanceHistoryWeekLabel(week) {
  if (week === "unknown") return "Без даты";
  const end = new Date(`${week}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 6);
  const label = value => value.split("-").reverse().join(".");
  return `${label(week)}–${label(end.toISOString().slice(0, 10))}`;
}

function balanceTransferClubId(chatId,binding){
  if(binding?.type==='club')return String(binding.clubId);
  if(binding?.type!=='union')return null;
  const peer=ledgerPeer(chatId);
  if(peer?.startsWith('club-'))return peer.slice(5);
  return [...require('../club-credit').directAccounts].find(([,chats])=>chats.includes(String(chatId)))?.[0];
}

async function sendChatTransfers(chatId,binding,messageId,page){
  const clubId=balanceTransferClubId(chatId,binding);
  const pageSize=10;
  const lines=['<b>Переводы между клубами</b>'];
  const buttons=[];
  if(clubId){
    const key=require('../club-transfers').history+':'+clubId;
    const [result]=await redisPipeline([['ZREVRANGE',key,String(page*pageSize),String((page+1)*pageSize)]],
      {context:'club-transfer.telegram-history',throwOnError:true});
    const rows=result.result||[];
    for(const raw of rows.slice(0,pageSize)){
      const transfer=JSON.parse(raw);
      const outgoing=String(transfer.clubId)===clubId;
      const symbol=transfer.account.toLowerCase().endsWith('usd')?'$':'₽';
      const cents=outgoing?transfer.amount:(transfer.credited??transfer.amount);
      const counterparty=outgoing?(transfer.toName||transfer.to):(transfer.fromName||transfer.clubId);
      const date=new Date(transfer.at).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});
      lines.push('',(outgoing?'🔴 В клуб ':'🟢 Из клуба ')+
        '<b>'+escapeTelegramHtml(counterparty)+' · '+(outgoing?'−':'+')+formatRake(cents/100)+' '+symbol+'</b>',
        date+' МСК · '+(transfer.account.startsWith('payment')?'Реквизиты':'Основной баланс'));
    }
    if(!rows.length)lines.push('',page?'На этой странице переводов нет.':'Межклубных переводов пока нет.');
    const navigation=[];
    if(page>0)navigation.push({text:'⬅️',callback_data:'balmenu:transfers:'+(page-1)});
    if(rows.length>pageSize)navigation.push({text:'➡️',callback_data:'balmenu:transfers:'+(page+1)});
    if(navigation.length)buttons.push(navigation);
  }else{
    lines.push('К этой группе не привязан счёт клуба для межклубных переводов.');
  }
  buttons.push([{text:'⬅️ Баланс',callback_data:'balmenu:show'}]);
  const sent=await telegram('editMessageText',{chat_id:chatId,message_id:messageId,text:lines.join('\n'),
    parse_mode:'HTML',reply_markup:{inline_keyboard:buttons}});
  return Boolean(sent.ok);
}

async function sendChatBalanceHistory(chatId, binding, editMessageId = null, week = null, page = 0, account = null) {
  const balance=await getChatBalance(chatId,account==='payment'?-1:0);
  const groups=[];
  if(account!=='payment')groups.push(['Текущий баланс',balance.history]);
  if(account!=='main')groups.push(['Реквизиты',await getPaymentBalanceHistory(chatId,Infinity)]);
  const menu = account ? `balmenu:${account}` : "balmenu";
  const heading = account === "main" ? "История основного баланса" : account === "payment" ? "История реквизитов" : "История переводов";
  const owner = formatBalanceOwner(binding);
  const peer=ledgerPeer(chatId);
  const clubId=balanceTransferClubId(chatId,binding);
  const transfers=[];
  if(clubId&&isRedisConfigured()){
    const key=require('../club-transfers').history+':'+clubId;
    const result=await redisPipeline([['ZREVRANGE',key,0,-1]],{context:'club-transfer.history'});
    for(const raw of result[0].result||[]){
      const t=JSON.parse(raw),payment=t.account.startsWith('payment');
      if(account&&account!==(payment?'payment':'main'))continue;
      if(binding.type==='union'&&peer&&!payment&&mainLedgerAccount(peer)!==mainLedgerAccount(chatId))continue;
      const outgoing=String(t.clubId)===clubId,currency=t.account.toLowerCase().endsWith('usd')?'usd':'rub';
      const cents=outgoing?-t.amount:(t.credited??t.amount);
      transfers.push({timestamp:new Date(t.at).toISOString(),payment,[currency]:{action:'adjust',cents},
        after:outgoing?t.senderAfter:t.recipientAfter,actor:t.fromName+' → '+t.toName,
        comment:payment?'Реквизиты':'Основной баланс',commission:t.fee?'Комиссия: '+formatBalanceAmount(t.fee,currency==='usd'?'$':'₽'):undefined});
    }
  }
  for(const [title,rows] of groups){
    rows.push(...transfers.filter(row=>row.payment===(title==='Реквизиты')));
  }
  if(week){
    const read=async commands=>(await redisPipeline(commands,{context:'club-history.snapshots',throwOnError:true})).map(row=>row.result);
    for(const [title,rows] of groups){
      const payment=title==='Реквизиты';
      await require('../club-operation-balances').fillDealBalances(rows.filter(row=>balanceHistoryWeek(row.timestamp)===week),read);
      const cursor={rub:payment?balance.paymentCents:balance.cents,usd:payment?balance.paymentUsdCents:balance.usdCents};
      const timeline=rows.slice().sort((a,b)=>Date.parse(b.timestamp)-Date.parse(a.timestamp));
      for(const row of timeline){
        const transitions=[];
        for(const [currency,symbol] of [['rub','₽'],['usd','$']]){
          const change=row[currency]||(!row.usd&&currency==='rub'&&row.action?{action:row.action,cents:row.action==='adjust'?row.delta:row.cents}:null);
          if(!change)continue;
          const after=row.after??(currency==='rub'?row.cents:row.usdCents)??cursor[currency];
          const before=row.before??(Number.isSafeInteger(after)&&change.action==='adjust'?after-change.cents:null);
          const fmt=value=>Number.isSafeInteger(value)?(value/100).toLocaleString('ru-RU')+' '+symbol:'—';
          transitions.push(fmt(before)+' → '+fmt(after));
          cursor[currency]=before;
        }
        row.balanceLine=transitions.length?'Баланс: '+transitions.join(' · '):'';
      }
    }
  }
  const weeks = [...new Set(groups.flatMap(([, rows]) => rows.map(entry => balanceHistoryWeek(entry.timestamp))))].sort().reverse();
  const buttons = [];
  const lines = [`<b>${heading} — ${owner}:</b>`, "Недели: понедельник–воскресенье, МСК."];
  if (!week) {
    page = Math.min(Math.max(0, page), Math.max(0, Math.ceil(weeks.length / 8) - 1));
    lines.push("", weeks.length ? "Выберите неделю:" : "История переводов пока пуста.");
    for (const value of weeks.slice(page * 8, page * 8 + 8)) buttons.push([{ text: balanceHistoryWeekLabel(value), callback_data: `${menu}:week:${value}:0` }]);
    const nav = [];
    if (page > 0) nav.push({ text: "⬅️", callback_data: `${menu}:weeks:${page - 1}` });
    if ((page + 1) * 8 < weeks.length) nav.push({ text: "➡️", callback_data: `${menu}:weeks:${page + 1}` });
    if (nav.length) buttons.push(nav);
  } else {
    const entries = [];
    let paymentCommission = "";
    for (const [title, rows] of groups) {
      const selected = rows.filter(entry => balanceHistoryWeek(entry.timestamp) === week).sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
      if (title === "Реквизиты") paymentCommission = require("../settlement-commission").periodLine(selected);
      entries.push(`<b>${title}</b>`, ...selected.map(row => formatBalanceHistoryEntry(row, true)));
      if (!selected.length) entries.push("Нет операций.");
    }
    const pages = [[]];
    for (const entry of entries) {
      if ([...pages.at(-1), entry].join("\n").length > 3000 && pages.at(-1).length) pages.push([]);
      pages.at(-1).push(entry);
    }
    page = Math.min(Math.max(0, page), pages.length - 1);
    lines.push(balanceHistoryWeekLabel(week));
    if (paymentCommission) lines.push("", paymentCommission, "");
    lines.push(`Страница ${page + 1}/${pages.length}`, "", ...pages[page]);
    const nav = [];
    if (page > 0) nav.push({ text: "⬅️", callback_data: `${menu}:week:${week}:${page - 1}` });
    if (page + 1 < pages.length) nav.push({ text: "➡️", callback_data: `${menu}:week:${week}:${page + 1}` });
    if (nav.length) buttons.push(nav);
    buttons.push([{ text: "📅 Выбрать неделю", callback_data: `${menu}:history` }]);
  }
  buttons.push([{ text: "📥 Скачать Excel", callback_data: `clubexport:${account || "history"}:${week || "all"}` }]);
  buttons.push([{ text: "⬅️ Баланс", callback_data: "balmenu:show" }]);
  const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    ...(editMessageId ? { message_id: editMessageId } : {}),
    text: lines.join("\n"),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: buttons },
  });
  return Boolean(sent.ok);
}

function paymentDetailsStatusText(item) {
  if(item.paymentReportedAt&&item.status!=="confirmed"){
    if(item.paymentDisputedAt)return "Получатель не видит перевод · требуется сверка администратора";
    if(item.status==="awaiting_receipt")return (item.payer?.name||"Плательщик")+" сообщил об оплате · ждём чек";
  }
  const secondsLeft = ["claimed", "awaiting_receipt"].includes(item.status)
    ? Math.max(0, Math.ceil(((item.claimExpiresAt||Date.parse(item.claimedAt)+PAYMENT_CLAIM_TTL_MS) - Date.now()) / 1000))
    : 0;
  const minutesLeft = Math.max(1, Math.ceil(secondsLeft / 60));
  if (item.status === "open") return "Ожидает плательщика";
  if (item.status === "claimed") return `В работе у «${item.payer?.name || "—"}», осталось до ${minutesLeft} мин.`;
  if (item.status === "awaiting_receipt") return `Ожидает чек от «${item.payer?.name || "—"}», осталось до ${minutesLeft} мин.`;
  return "Оплачено, ожидает подтверждения";
}

async function sendPaymentPlacementMessage(chatId, userId, text, buttons = [[{ text: "⬅️ Реквизиты", callback_data: "paymenu:list" }]], preferredMessageId = null) {
  const key = paymentPlacementMessageKey(chatId, userId);
  const stored = preferredMessageId == null ? await redisPipeline([["GET", key]], { context: "payment-placement.message.get", timeoutMs: 2000 }) : null;
  let messageId = preferredMessageId || Number(stored?.[0]?.result) || null;
  const payload = { chat_id: chatId, text, parse_mode: "HTML", reply_markup: { inline_keyboard: buttons } };
  payload.reply_markup.inline_keyboard = [...buttons,
    [{ text: "✅ Завершить ввод", callback_data: `input:finish:${userId}` }],
    [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
  ];
  let sent = messageId ? await telegram("editMessageText", { ...payload, message_id: messageId }) : null;
  if (!sent?.ok && !String(sent?.description || "").includes("message is not modified")) {
    sent = await telegram("sendMessage", payload);
    messageId = sent.result?.message_id;
  }
  const ok = Boolean(sent?.ok || String(sent?.description || "").includes("message is not modified"));
  if (ok && messageId) await redisPipeline([["SET", key, String(messageId), "EX", "600"]], { context: "payment-placement.message.save", timeoutMs: 2000 });
  return ok;
}

async function sendOrEditPaymentMessage(chatId, text, buttons, messageId) {
  const payload = {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: buttons || [] },
  };
  if (messageId != null) {
    const edited = await telegram("editMessageText", { ...payload, message_id: messageId });
    if (edited.ok || String(edited.description || "").includes("message is not modified")) return true;
  }
  const sent = await telegram("sendMessage", payload);
  return Boolean(sent.ok);
}

function paymentDetailsMenuButtons(preference = null) {
  const enabled = ["under5000", "from5000", "all"].includes(preference);
  return [
    [
      { text: "➕ Разместить", callback_data: "paymenu:place", style: "success" },
      { text: "🗑 Убрать", callback_data: "paymenu:remove", style: "danger" },
    ],
    [{ text: enabled ? "🔔 Уведомления — вкл" : "🔕 Уведомления — выкл", callback_data: "paymenu:notify" }],
    [{ text: "⬅️ Назад", callback_data: "pulse:menu" }],
  ];
}

function paymentRegistryButton(item, index, chatId) {
  const ownMark = String(item.owner?.chatId) === String(chatId) ? "🏠 " : "";
  const takenByUs = String(item.payer?.chatId) === String(chatId);
  const inWork = takenByUs && ["claimed", "awaiting_receipt"].includes(item.status);
  const awaiting = takenByUs && item.status === "paid";
  return { text: `${inWork ? "🟡 " : awaiting ? "🔵 " : ""}${ownMark}${index + 1} · ${formatPaymentAmount(item)}`, callback_data: `payreq:view:${item.id}` };
}

function visiblePaymentDetails(items, chatId, allowActions = true) {
  return items.filter((item) => {
    if (editLocked(item) || !["open", "claimed", "awaiting_receipt", "paid"].includes(item.status)) return false;
    if (!allowActions || item.status === "open") return true;
    return cabinetAccount(item.owner?.chatId) === cabinetAccount(chatId) || cabinetAccount(item.payer?.chatId) === cabinetAccount(chatId);
  });
}

function editLocked(item){
  return item?.editLease?.persistent===true||Number(item?.editLease?.until)>Date.now();
}

async function allRequisiteItems({ strict = false } = {}) {
  const keys = [...new Set(await scanRedisKeys("poker21:telegram-report:payment-details:*", "requisites.all", { strict }))].filter(key => key !== PAYMENT_DETAILS_INDEX_KEY);
  const items = [];
  for (let i = 0; i < keys.length; i += 100) {
    const batch = keys.slice(i, i + 100);
    const rows = await redisPipeline(batch.map(key => ["GET", key]), { context: "requisites.all.read", timeoutMs: 3000 });
    if (strict && (!Array.isArray(rows) || rows.length !== batch.length || rows.some(row => !row || row.error))) {
      throw Error("Requisites records unavailable");
    }
    for (const row of rows) { try { const item = JSON.parse(row.result); if (item?.id) items.push(item); } catch (_) {} }
  }
  return items;
}

async function readHistoryPages(key) {
  const entries = [];
  for (let offset = 0; ; offset += 500) {
    const rows = await redisPipeline([["LRANGE", key, String(offset), String(offset + 499)]], { context: "reconciliation.history", timeoutMs: 3000 });
    const page = rows[0].result || [];
    for (const raw of page) { try { entries.push(JSON.parse(raw)); } catch (_) {} }
    if (page.length < 500) break;
  }
  return entries;
}

async function sendRequisiteManagement(chatId, action, messageId, page = 0, id = "") {
  const items = await allRequisiteItems();
  const keyboard = [[{ text: "⬅️ Незавершённые сделки", callback_data: "reqadmin:pending:0" }], [{ text: "Балансы реквизитов", callback_data: "reqadmin:balances:0" }]];
  let text;
  if (action === "audit") {
    const keys = [...new Set(await scanRedisKeys("poker21:telegram-report:payment-balance:*", "reconciliation.accounts"))];
    const ids = [...new Set([...keys.map(k => k.split(":").at(-1)), ...items.flatMap(i => [i.owner?.chatId, i.payer?.chatId]).filter(Boolean)].map(ledgerAccount))];
    const accounts = [];
    for (const accountId of ids) {
      const binding = await getClubBinding(accountId);
      const rows = await redisPipeline([["GET", paymentBalanceKey(accountId)], ["GET", chatBalanceKey(accountId)]], { context: "reconciliation.balance", timeoutMs: 2000 });
      accounts.push({ id: accountId, name: binding?.club || binding?.league || accountId, balance: Number(rows[0].result || 0), mainBalance: rows[1].result == null ? null : Number(rows[1].result),
        transfers: await readHistoryPages(paymentMergeHistoryKey(accountId)), mainHistory: await readHistoryPages(chatBalanceHistoryKey(accountId)) });
    }
    const found = requisiteOverview.reconcile(items, accounts);
    const fingerprints = found.map(issue => reconciliationFingerprint(issue, items, accounts));
    const reviews = fingerprints.length ? await redisPipeline(fingerprints.map(key => ["GET", `poker21:reconciliation:reviewed:${key}`]), { context: "reconciliation.reviews", timeoutMs: 3000 }) : [];
    const pending = found.map((issue, index) => ({ issue, key: fingerprints[index] })).filter((_, index) => !reviews[index]?.result);
    const issues = pending.map(row => row.issue);
    const shown = pending.slice(page * 10, page * 10 + 10);
    if (shown.length) {
      const token = require("crypto").randomUUID();
      await redisPipeline([["SET", `poker21:reconciliation:screen:${token}`, JSON.stringify({ chatId: String(chatId), messageId, issues: shown }), "EX", "86400"]], { context: "reconciliation.screen", timeoutMs: 2000 });
      keyboard.unshift([{ text: "✅ Проверил", callback_data: `reqadmin:review:${token}` }]);
    }
    text = issues.length ? `❗ <b>Сверка: ${issues.length} расхождений</b>\n\n${issues.slice(page * 10, page * 10 + 10).map(escapeTelegramHtml).join("\n\n")}\n\nПроверяются сохранённые сделки, комиссии и переносы; старые ручные корректировки могут требовать отдельной проверки.` : "✅ <b>Расхождений нет</b>\nБалансы реквизитов совпадают с сохранёнными сделками и переносами. Парные записи переносов в основные балансы проверены.";
    if ((page + 1) * 10 < issues.length) keyboard.unshift([{ text: "Следующие расхождения", callback_data: `reqadmin:audit:${page + 1}` }]);
    if (!issues.length && found.length) text = "✅ <b>Новых расхождений нет</b>\nТекущие расхождения отмечены как проверенные. Балансы и история сохранены.";
    if (shown.length) text += "\n\n«Проверил» закрывает только расхождения на этой странице.";
  } else if (action === "deal") {
    const item = items.find(i => i.id === id);
    text = item ? `<b>Сделка ${escapeTelegramHtml(item.id)}</b>\nВладелец: ${escapeTelegramHtml(item.owner?.name)}\nПлательщик: ${escapeTelegramHtml(item.payer?.name || "ещё нет")}\nСумма: ${formatPaymentAmount(item)}\nСтатус: ${escapeTelegramHtml(paymentDetailsStatusText(item))}\nСоздана: ${formatBalanceTimestamp(item.createdAt)}\nВ работе с: ${formatBalanceTimestamp(item.claimedAt) || "—"}\n${item.status === "paid" ? "Нужно подтверждение владельца" : item.status === "awaiting_receipt" ? "Нужен чек от плательщика" : item.status === "claimed" ? "Ожидается оплата" : ""}` : "Сделка не найдена.";
  } else {
    const pending = items.filter(i => ['open', 'claimed', 'awaiting_receipt', 'paid'].includes(i.status)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const shown = pending.slice(page * 8, page * 8 + 8);
    text = `<b>Незавершённые сделки — ${pending.length}</b>\n\n` + (shown.map(i => `${escapeTelegramHtml(i.owner?.name)} → ${escapeTelegramHtml(i.payer?.name || "нет плательщика")}\n${formatPaymentAmount(i)} · ${i.paymentDisputedAt ? "требуется сверка администратора" : i.status === "paid" ? "ждём подтверждения" : i.status === "awaiting_receipt" ? "нужен чек" : i.status === "claimed" ? "в работе" : "размещена"}\nОжидание: ${Math.max(0, Math.floor((Date.now() - Date.parse(i.paidAt || i.receiptRequestedAt || i.claimedAt || i.createdAt)) / 60000))} мин.`).join("\n\n") || "Нет незавершённых сделок.");
    keyboard.unshift(...shown.map(i => [{ text: `${i.owner?.name} · ${formatPaymentAmount(i)}`, callback_data: `reqadmin:deal:${i.id}` }]));
    if (page > 0) keyboard.push([{ text: "Предыдущая страница", callback_data: `reqadmin:pending:${page - 1}` }]);
    if ((page + 1) * 8 < pending.length) keyboard.push([{ text: "Следующая страница", callback_data: `reqadmin:pending:${page + 1}` }]);
  }
  return sendOrEditPaymentMessage(chatId, text, keyboard, messageId);
}

async function placementAvailability(chatId,items,accountBinding) {
  await mergeSharedLedger(chatId,redisPipeline);
  const binding=accountBinding||await getClubBinding(chatId);
  if(binding?.type==='club'){
    const script=clubCredit.roomLua+" local limit=redis.call('GET',KEYS[1]); if not limit then return {} end; return clubRoom(ARGV[1],limit,cjson.decode(ARGV[2]))";
    const rows=await redisPipeline([['EVAL',script,1,clubCredit.key(binding.clubId),String(binding.clubId),excludedCreditChats]],{context:'requisites.club-credit'});
    const room=rows?.[0]?.result;
    if(!Array.isArray(room))throw Error('Не удалось проверить кредит клуба');
    if(room.length)return requisiteOverview.placementRoom(...room.map(Number));
  }
  const commands=[["GET",paymentBalanceKey(chatId)],["GET",requisiteLimitKey(chatId)]];
  if(binding?.type==="club")commands.push(["GET",placementMainKey(binding.clubId,chatId)]);
  const values=await redisPipeline(commands,{context:"requisites.availability",timeoutMs:2000,throwOnError:true});
  return requisiteOverview.availability(Number(values[0].result||0),Number(values[1].result||0),
    items ?? await allRequisiteItems(),chatId,commands.length===3?Number(values[2].result||0):0);
}

async function paymentDetailsRegistryPayload(chatId, allowActions = true, snapshot = null) {
  const payload = (text, buttons) => ({ chat_id: chatId, text, parse_mode: "HTML", reply_markup: { inline_keyboard: buttons } });
  if (!isRedisConfigured()) {
    return payload("Реестр реквизитов недоступен: Redis не настроен.", []);
  }
  const active = visiblePaymentDetails(snapshot ? snapshot.visible : await listPaymentDetails(), chatId, allowActions);
  const notificationRows = allowActions ? await redisPipeline([["GET", paymentDetailsNotificationsKey(chatId)]], { context: "payment-details.notifications.menu", timeoutMs: 2000 }) : null;
  const menuButtons = paymentDetailsMenuButtons(notificationRows?.[0]?.result);
  const room = await placementAvailability(chatId,snapshot?.all);
  const roomText = ["<b>Доступно к размещению</b>", `Баланс по реквизитам: ${formatRake(room.balance / 100)} ₽`, ...(room.mainBalance!==0?[`Основной баланс: ${formatRake(room.mainBalance / 100)} ₽`]:[]), `Кредитный лимит: ${formatRake(room.limit / 100)} ₽`, `Занято заявками: ${formatRake(room.reserved / 100)} ₽`, `<b>Можно разместить: ${formatRake(room.available / 100)} ₽</b>`, `Одним платежом: до ${formatRake(room.perRequest / 100)} ₽. Размещение бесплатно. Комиссия плательщика зависит от тарифа клуба.`].join("\n");
  if (!active.length) {
    return payload([
      "Активных реквизитов пока нет.",
      "", roomText,
    ].join("\n"), allowActions ? menuButtons : []);
  }
  const lines = [`<b>Доступные реквизиты — ${active.length}</b>`, ""];
  active.forEach((item, index) => {
    const bank = String(item.details || "").split(/\r?\n/u).map((part) => part.trim()).filter(Boolean)[1] || "—";
    const marker = item.status === "open" ? "🟢" : item.status === "paid" ? "🔵" : "🟡";
    const ownMark = String(item.owner?.chatId) === String(chatId) ? " · <b>ваши</b>" : "";
    lines.push(`${index + 1}. ${marker} <b>${formatPaymentAmount(item)}</b> · ${escapeTelegramHtml(item.owner.name)} · ${escapeTelegramHtml(bank)}${ownMark}`);
  });
  const actionButtons = active.map((item, index) => paymentRegistryButton(item, index, chatId));
  lines.push("", roomText);
  const keyboard = [];
  for (let index = 0; index < actionButtons.length; index += 2) keyboard.push(actionButtons.slice(index, index + 2));
  if (allowActions) keyboard.push(...menuButtons);
  return payload(lines.join("\n"), keyboard);
}

async function sendPaymentDetailsRegistry(chatId, allowActions = true, messageId = null) {
  const payload = await paymentDetailsRegistryPayload(chatId, allowActions);
  return sendOrEditPaymentMessage(chatId, payload.text, payload.reply_markup.inline_keyboard, messageId);
}

function paymentRegistryRenderer() {
  let snapshot;
  return async chatId => {
    // Share the database snapshot across all open registries in this refresh.
    snapshot ||= Promise.all([listPaymentDetails(), allRequisiteItems()]).then(([visible, all]) => ({ visible, all }));
    return paymentDetailsRegistryPayload(chatId, true, await snapshot);
  };
}

async function notifyPaymentAdmin(party,text,buttons){
  if(party?.type!=='club'||!party.id)return false;
  const [row]=await redisPipeline([['GET','poker21:club-cabinet:access:v1']],{context:'payment.admin'});
  const admin=String(JSON.parse(row.result||'{}').clubs?.[party.id]?.owner||'');
  if(!/^[1-9]\d*$/.test(admin))return false;
  return notifyPaymentParty(admin,text,buttons);
}

async function notifyPaymentParty(chatId, text, buttons) {
  const sent = await telegram("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    ...(buttons?.length ? { reply_markup: { inline_keyboard: buttons } } : {}),
  });
  return Boolean(sent.ok);
}

async function broadcastPaymentDetailsNotification(item) {
  if (!isRedisConfigured()) return 0;
  const bindingKeys = await scanRedisKeys("poker21:telegram-report:club-chat:*", "telegram-report.payment-details.notifications.scan");
  const chatIds = bindingKeys
    .map((key) => String(key).slice("poker21:telegram-report:club-chat:".length))
    .filter((chatId) => chatId && chatId !== String(item.owner?.chatId));
  if (!chatIds.length) return 0;
  const preferences = await redisPipeline(
    chatIds.map((chatId) => ["GET", paymentDetailsNotificationsKey(chatId)]),
    { context: "telegram-report.payment-details.notifications.get", timeoutMs: 3000 },
  );
  const amountCents = Number(item.amountCents || 0);
  let sentCount = 0;
  for (let index = 0; index < chatIds.length; index += 1) {
    const preference = String(preferences?.[index]?.result || "");
    const matches = preference === "all"
      || (preference === "under5000" && amountCents < 500000)
      || (preference === "from5000" && amountCents >= 500000);
    if (!matches) continue;
    const bank = String(item.details || "").split(/\r?\n/u).map((part) => part.trim()).filter(Boolean)[1] || "—";
    const sent = await notifyPaymentParty(chatIds[index], [
      "🔔 <b>Новые реквизиты</b>",
      "",
      `${item.owner.type === "union" ? "Союз" : "Клуб"}: <b>${escapeTelegramHtml(item.owner.name)}</b>`,
      `Сумма: <b>${formatPaymentAmount(item)}</b>`,
      `Банк: ${escapeTelegramHtml(bank)}`,
    ].join("\n"), [[{ text: "Открыть заявку", callback_data: `payreq:view:${item.id}` }]]);
    if (sent) sentCount += 1;
  }
  return sentCount;
}

const BALANCE_UNION_ROWS = [
  { label: "Ваулт AA FRIENDS", id: "859570", bold: true },
  { label: "RBpoker Karik", id: "854851", bold: true },
  { label: "COSMOS (QUASAR)", id: "935974", bold: true },
  { label: "PPC UNION", id: "259822", bold: true },
  { label: "Only StarS", id: "398790", bold: true },
  { label: "GINGER", id: "840346", bold: true },
  { label: "Покер21 Бамбук", id: "729923", bold: true, bambuk: "main" },
  { label: "Бамбук Супра", id: "729923", bold: false, bambuk: "supra" },
  { label: "All friends Владик", id: "596499", bold: true },
];

const BALANCE_CLUB_ROWS = [
  { label: "Ривер МИША", id: "345180" },
  { label: "ТОТ АЛЬФА", id: "626238" },
  { label: "Сибирь", id: "944687" },
  { label: "Моряк Папай", id: "535996" },
  { label: "Клевое место", id: "493900" },
  { label: "Храм", id: "392560" },
  { label: "Арена", id: "600344" },
  { label: "Горилаз", id: "600335" },
  { label: "Гараж", id: "301285" },
  { label: "Реалпокер", id: "410724" },
];
const HIDDEN_BALANCE_CLUB_IDS = new Set(["680649", "758417"]); // Kampashka 21, Два Туза
const HIDDEN_BALANCE_CLUB_NAMES = new Set(["кампашка", "kampashka 21"]);
const HIDDEN_BALANCE_UNION_IDS = new Set(["184285"]); // Off Cheats

function isHiddenBalanceBinding(binding) {
  if (binding?.excludeFromBalances) return true;
  if (binding?.type === "club" && HIDDEN_BALANCE_CLUB_IDS.has(String(binding.clubId))) return true;
  if (binding?.type === "club" && HIDDEN_BALANCE_CLUB_NAMES.has(normalizeLookup(binding.club))) return true;
  return binding?.type === "union" && HIDDEN_BALANCE_UNION_IDS.has(String(binding.leagueId));
}

function formatStoredBalance(balance) {
  const rub = Number(balance?.cents || 0);
  const usd = Number(balance?.usdCents || 0);
  const values = [];
  if (rub) values.push(`${formatRake(rub / 100)} ₽`);
  if (usd) values.push(`${formatRake(usd / 100)} $`);
  return values.length ? values.join(", ") : "0";
}

function storedBalanceMarker(balance) {
  const value = Number(balance?.cents || balance?.usdCents || 0);
  return value > 0 ? "🔴" : value < 0 ? "🟢" : "⚪";
}

function balanceRecordKeyboard() {
  return { inline_keyboard: [[{ text: "✅ Записать", callback_data: "balances:record", style: "success" }]] };
}

function formatCompactClubBalance(rubCents, usdCents) {
  const amounts = [];
  const whole = value => {
    const amount = (value / 100).toLocaleString("ru-RU", {maximumFractionDigits: 0, signDisplay: "exceptZero"});
    if (amount.startsWith("+")) return "🟢 " + amount;
    if (amount.startsWith("-")) return "🔴 " + amount;
    return amount;
  };
  if (Number(rubCents)) amounts.push(whole(rubCents));
  if (Number(usdCents)) amounts.push(whole(usdCents) + " $");
  return amounts.join(", ") || "0";
}

async function sendPrivateClubBalances(chatId, messageId, clubs) {
  const read = async commands => {
    const rows = await redisPipeline(commands, {context:"telegram-report.private-club-balances", timeoutMs:4000});
    if (!Array.isArray(rows) || rows.some(row => row.error)) throw Error("Club balances unavailable");
    return rows.map(row => row.result);
  };
  const keys = await scanRedisKeys("poker21:telegram-report:club-chat:*", "telegram-report.private-club-balances.scan");
  for (let offset = 0; offset < keys.length; offset += 100) {
    const [bindings] = await read([["MGET", ...keys.slice(offset, offset + 100)]]);
    for (const value of bindings) {
      const binding = JSON.parse(value || "null");
      if (binding?.type === "club" && binding.clubId && !clubs.has(String(binding.clubId)))
        clubs.set(String(binding.clubId), binding.club || String(binding.clubId));
    }
  }
  const balances = await module.exports.clubBalanceTotals([...clubs.keys()], read);
  const title = "<b>Балансы клубов</b>";
  const pages = [title];
  const sections = [...clubs].sort((a,b) => a[1].localeCompare(b[1],"ru"));
  if (!sections.length) pages[0] += "\nКлубов пока нет.";
  for (const [id,name] of sections) {
    const value = balances.get(id);
    const main = formatCompactClubBalance(value?.rub, value?.usd);
    const requisites = formatCompactClubBalance(value?.paymentRub, value?.paymentUsd);
    const line = `<b>${escapeTelegramHtml(name)}</b>\nОсн ${main}, рекв ${requisites}`;
    const last = pages.length - 1;
    if (pages[last].length + line.length + 1 > 3800) pages.push(title);
    pages[pages.length - 1] += "\n" + line;
  }
  for (let i = 0; i < pages.length; i++) {
    const sent = await telegram("sendMessage", {chat_id:chatId,text:pages[i],parse_mode:"HTML",...(i===0?{reply_to_message_id:messageId}:{})});
    if (!sent.ok) return false;
  }
  return true;
}

async function sendAllChatBalances(chatId, messageId) {
  if (!isRedisConfigured()) {
    const sent = await telegram("sendMessage", { chat_id: chatId, text: "Балансы недоступны: Redis не настроен.", reply_to_message_id: messageId });
    return Boolean(sent.ok);
  }
  const keys = await scanRedisKeys("poker21:telegram-report:club-chat:*", "telegram-report.balances.scan");
  const bindingsResult = keys.length
    ? await redisPipeline(keys.map((key) => ["GET", key]), { context: "telegram-report.balances.bindings", timeoutMs: 4000 })
    : [];
  const entries = [];
  for (let index = 0; index < keys.length; index += 1) {
    try {
      const binding = JSON.parse(String(bindingsResult?.[index]?.result || ""));
      const boundId = binding.type === "union" ? binding.leagueId : binding.clubId;
      if (!boundId) continue;
      if (isHiddenBalanceBinding(binding)) continue;
      entries.push({ chatId: String(keys[index]).slice("poker21:telegram-report:club-chat:".length), binding, boundId: String(boundId), title: "" });
    } catch (_) {}
  }
  const bambukEntries = entries.filter((entry) => entry.binding.type === "union" && entry.boundId === "729923");
  await Promise.all(bambukEntries.map(async (entry) => {
    const result = await telegram("getChat", { chat_id: entry.chatId });
    entry.title = String(result?.result?.title || "");
  }));
  const balanceCommands = entries.flatMap((entry) => [["GET", chatBalanceKey(entry.chatId)], ["GET", chatBalanceUsdKey(entry.chatId)]]);
  const balancesResult = balanceCommands.length
    ? await redisPipeline(balanceCommands, { context: "telegram-report.balances.values", timeoutMs: 4000 })
    : [];
  entries.forEach((entry, index) => {
    const rub = balancesResult?.[index * 2]?.result;
    const usd = balancesResult?.[index * 2 + 1]?.result;
    entry.balance = { cents: rub == null ? null : Number(rub), usdCents: usd == null ? null : Number(usd) };
  });
  const balanceFor = (target, type) => {
    let candidates = entries.filter((entry) => entry.binding.type === type && entry.boundId === target.id);
    if (target.bambuk === "supra") candidates = candidates.filter((entry) => normalizeLookup(entry.title).includes("supra") || normalizeLookup(entry.title).includes("супра"));
    if (target.bambuk === "main") candidates = candidates.filter((entry) => !normalizeLookup(entry.title).includes("supra") && !normalizeLookup(entry.title).includes("супра"));
    const selected = candidates.find((entry) => Number(entry.balance?.cents || 0) !== 0 || Number(entry.balance?.usdCents || 0) !== 0) || candidates[0];
    return { text: formatStoredBalance(selected?.balance), marker: storedBalanceMarker(selected?.balance) };
  };
  const dynamicRows = (type, fixedRows) => {
    const fixedIds = new Set(fixedRows.map((row) => String(row.id)));
    const rowsById = new Map();
    for (const entry of entries) {
      if (entry.binding.type !== type || fixedIds.has(entry.boundId) || rowsById.has(entry.boundId)) continue;
      const name = type === "union" ? entry.binding.league : entry.binding.club;
      rowsById.set(entry.boundId, { id: entry.boundId, label: name || entry.boundId });
    }
    return [...rowsById.values()].sort((a, b) => String(a.label).localeCompare(String(b.label), "ru"));
  };
  const unionRows = [...BALANCE_UNION_ROWS, ...dynamicRows("union", BALANCE_UNION_ROWS)];
  const clubRows = [...BALANCE_CLUB_ROWS, ...dynamicRows("club", BALANCE_CLUB_ROWS)];
  const regularUnionRows = unionRows.filter((row) => !isXpokerBalanceRow(row));
  const regularClubRows = clubRows.filter((row) => !isXpokerBalanceRow(row));
  const xpokerRows = [
    ...unionRows.filter(isXpokerBalanceRow).map((row) => ({ row, type: "union" })),
    ...clubRows.filter(isXpokerBalanceRow).map((row) => ({ row, type: "club" })),
  ];
  const unionLines = regularUnionRows.map((row) => {
    const label = row.bold ? `<b>${escapeTelegramHtml(row.label)}</b>` : escapeTelegramHtml(row.label);
    const balance = balanceFor(row, "union");
    return `${balance.marker} ${label} — ${balance.text}`;
  });
  const clubLines = regularClubRows.map((row) => {
    const balance = balanceFor(row, "club");
    return `${balance.marker} ${escapeTelegramHtml(row.label)} — ${balance.text}`;
  });
  const xpokerLines = xpokerRows.map(({ row, type }) => {
    const balance = balanceFor(row, type);
    return `${balance.marker} ${escapeTelegramHtml(row.label)} — ${balance.text}`;
  });
  const unrecorded = await listUnrecordedBalanceOperations();
  const unrecordedXpokerLines = unrecorded
    .filter(isXpokerUnrecordedOperation)
    .map(formatUnrecordedBalanceOperation);
  const unrecordedUnionLines = unrecorded
    .filter((entry) => entry?.type === "union" && !isXpokerUnrecordedOperation(entry))
    .map(formatUnrecordedBalanceOperation);
  const unrecordedClubLines = unrecorded
    .filter((entry) => entry?.type !== "union" && !isXpokerUnrecordedOperation(entry))
    .map(formatUnrecordedBalanceOperation);
  const unrecordedLines = unrecorded.length
    ? [
        "<b>Союзы</b>",
        "",
        ...(unrecordedUnionLines.length ? unrecordedUnionLines : ["Нет новых операций по союзам."]),
        "",
        "<b>Клубы</b>",
        "",
        ...(unrecordedClubLines.length ? unrecordedClubLines : ["Нет новых операций по клубам."]),
        "",
        "<b>Хпокер</b>",
        "",
        ...(unrecordedXpokerLines.length ? unrecordedXpokerLines : ["Нет новых операций Хпокер."]),
      ]
    : ["Нет новых операций."];
  const balanceLines = [
    "<b>Балансы союзов</b>", "", ...unionLines,
    "", "<b>Балансы клубов</b>", "", ...clubLines,
    "", "<b>Балансы Хпокер</b>", "", ...(xpokerLines.length ? xpokerLines : ["Нет привязанных балансов."]),
  ];
  const fullText = [...balanceLines, "", "<b>Не записано</b>", "", ...unrecordedLines].join("\n");
  if (fullText.length <= 3800) {
    const sent = await telegram("sendMessage", { chat_id: chatId, text: fullText, parse_mode: "HTML", reply_to_message_id: messageId, reply_markup: balanceRecordKeyboard() });
    return Boolean(sent.ok);
  }
  const balancesSent = await telegram("sendMessage", {
    chat_id: chatId,
    text: balanceLines.join("\n"),
    parse_mode: "HTML",
    reply_to_message_id: messageId,
  });
  if (!balancesSent.ok) return false;
  const chunks = [];
  let current = ["<b>Не записано</b>", ""];
  for (const line of unrecordedLines) {
    if ([...current, line].join("\n").length > 3800 && current.length > 2) {
      chunks.push(current.join("\n"));
      current = ["<b>Не записано — продолжение</b>", ""];
    }
    current.push(line);
  }
  chunks.push(current.join("\n"));
  for (let index = 0; index < chunks.length; index += 1) {
    const sent = await telegram("sendMessage", {
      chat_id: chatId,
      text: chunks[index],
      parse_mode: "HTML",
      ...(index === chunks.length - 1 ? { reply_markup: balanceRecordKeyboard() } : {}),
    });
    if (!sent.ok) return false;
  }
  return true;
}

async function mergeRequisiteBalances(operationId, actor, clubAccounts) {
  let accounts;
  if (clubAccounts) {
    accounts = clubAccounts;
  } else {
    const prefix = "poker21:telegram-report:payment-balance:";
    const keys = [...new Set(await scanRedisKeys(prefix + "*", "requisite-merge.scan"))];
    accounts = keys.map(source => {
      const chatId = source.slice(prefix.length);
      return { chatId, source, target: chatBalanceKey(chatId), history: chatBalanceHistoryKey(chatId),
        paymentHistory: paymentMergeHistoryKey(chatId) };
    });
  }
  const script = `
    local saved = redis.call('GET', KEYS[1])
    if saved then
      if saved == '1' then return {0, 0, 0, 0, '[]'} end
      return cjson.decode(saved)
    end
    local queueType = redis.call('TYPE', 'poker21:financial-outbox:due').ok
    if queueType ~= 'none' and queueType ~= 'zset' then return redis.error_reply('Invalid outbox') end
    local accounts = cjson.decode(ARGV[1])
    local balances = {}
    for _, a in ipairs(accounts) do
      for _, k in ipairs({a.source, a.target}) do
        local v = redis.call('GET', k) or '0'
        if not string.match(v, '^%-?%d+$') or math.abs(tonumber(v)) > 900000000000000
            or string.format('%.0f', tonumber(v)) ~= v then
          return redis.error_reply('Invalid balance')
        end
        balances[k] = tonumber(v)
      end
      for _, k in ipairs({a.history, a.paymentHistory, KEYS[2]}) do
        local t = redis.call('TYPE', k).ok
        if t ~= 'none' and t ~= 'list' then return redis.error_reply('Invalid history') end
      end
    end
    for _, a in ipairs(accounts) do
      balances[a.target] = balances[a.target] + balances[a.source]
      if math.abs(balances[a.target]) > 900000000000000 then return redis.error_reply('Balance out of range') end
    end
    local count = 0
    local total = {rub=0, usd=0}
    local transfers, changedClubs = {}, {}
    local clubCount = 0
    for index, a in ipairs(accounts) do
      local amount = tonumber(redis.call('GET', a.source) or '0')
      if amount ~= 0 then
        local currency = a.currency or 'rub'
        local balance = redis.call('INCRBY', a.target, string.format('%.0f', amount))
        table.insert(transfers, {chatId=a.chatId, amount=amount, before=balance-amount, after=balance,
          currency=currency, clubId=a.clubId, clubName=a.clubName, groupIds=a.groupIds})
        redis.call('SET', a.source, '0')
        local entry = {[currency]={action='adjust', cents=amount}, actor=ARGV[2], timestamp=ARGV[3],
          comment='Перенос из баланса реквизитов', chatId=a.chatId, name=a.clubName,
          operationId=ARGV[5] == 'clubs' and (ARGV[4] .. ':' .. index) or ARGV[4]}
        entry[currency == 'usd' and 'usdCents' or 'cents'] = balance
        redis.call('LPUSH', a.history, cjson.encode(entry))
        redis.call('LPUSH', KEYS[2], cjson.encode(entry))
        entry[currency].cents = -amount
        entry[currency == 'usd' and 'usdCents' or 'cents'] = 0
        entry.comment = 'Перенос в основной баланс'
        redis.call('LPUSH', a.paymentHistory, cjson.encode(entry))
        count = count + 1
        total[currency] = total[currency] + amount
        if a.clubId and not changedClubs[a.clubId] then
          changedClubs[a.clubId] = true
          clubCount = clubCount + 1
        end
      end
    end
    if count > 0 then
      local eventId = 'merge:' .. ARGV[4]
      redis.call('SET', 'poker21:financial-outbox:' .. eventId, cjson.encode({
        kind=ARGV[5] == 'clubs' and 'club-balance-merge' or 'merge', id=ARGV[4], transfers=transfers, notifyGroups=ARGV[5] == 'clubs'
      }))
      redis.call('ZADD', 'poker21:financial-outbox:due', 0, eventId)
    end
    local result = {count, total.rub, total.usd, clubCount, count > 0 and cjson.encode(transfers) or '[]'}
    redis.call('SET', KEYS[1], cjson.encode(result))
    return result
  `;
  const rows = await redisPipeline([["EVAL", script, "2", `poker21:telegram-report:requisite-merge:${operationId}`, UNRECORDED_BALANCE_OPERATIONS_KEY,
    JSON.stringify(accounts), actor, new Date().toISOString(), operationId, clubAccounts ? "clubs" : "legacy"]], { context: "requisite-merge.commit", timeoutMs: 5000 });
  if (!Array.isArray(rows?.[0]?.result)) return null;
  const [count, cents, usdCents, clubCount, encoded] = rows[0].result;
  const transfers = JSON.parse(encoded);
  if (Number(count) > 0) markRequisitesChanged();
  if (clubAccounts && Number(count) > 0) {
    const groups = new Set(transfers.flatMap(transfer => transfer.groupIds || []));
    await Promise.all([
      ...[...groups].map(chatId => refreshMenu(chatId, telegram, undefined, paymentRegistryRenderer())),
      drainFinancialOutbox({ eventId: 'merge:' + operationId, budgetMs: 16000 })
        .catch(error => console.error('financial-outbox', error.message)),
    ]);
  } else if (!clubAccounts) {
    await drainFinancialOutbox().catch(error => console.error('financial-outbox', error.message));
    await Promise.all(accounts.map(a => refreshMenu(a.chatId, telegram)));
  }
  return { count: Number(count), cents: Number(cents), usdCents: Number(usdCents), clubCount: Number(clubCount) };
}

async function totalRequisiteFees() {
  const keys = [...new Set(await scanRedisKeys("poker21:telegram-report:payment-details:*", "requisite-fees.scan"))]
    .filter(key => key !== PAYMENT_DETAILS_INDEX_KEY);
  let cents = 0;
  for (let offset = 0; offset < keys.length; offset += 100) {
    const rows = await redisPipeline(keys.slice(offset, offset + 100).map(key => ["GET", key]), { context: "requisite-fees.read", timeoutMs: 3000 });
    if (!Array.isArray(rows) || rows.some(row => row.error)) return null;
    for (const row of rows) {
      let item;
      try { item = JSON.parse(String(row.result || "")); } catch (_) { continue; }
      if (item?.status !== "confirmed" || item.currency === "usd") continue;
      const fee = Number(item.balanceOperation?.feeCents || 0);
      if (Number.isSafeInteger(fee) && fee > 0) cents += fee + (item.balanceOperation.ownerFeeCents ?? fee);
    }
  }
  return cents;
}

async function referralRequisiteSummary(chatId, report = {}) {
  async function read(keys, context) {
    if (!keys.length) throw new Error(context);
    const rows = await redisPipeline(keys.map(key => ["GET", key]), { context, timeoutMs: 4000 });
    return keys.map((_, i) => {
      const row = rows?.[i];
      if (!row || row.error || row.result === undefined) throw new Error(context);
      return row.result;
    });
  }
  const referrals = require("../club-referrals");
  const [groupRaw, stateRaw] = await read([clubBindingKey(chatId), referrals.accessKey], "refs.directory");
  const group = JSON.parse(groupRaw);
  const state = JSON.parse(stateRaw);
  referrals.seedKampashka(state);
  // Resolve the requesting group from stored links only, including shared union ledgers.
  const candidates = new Set();
  if (group?.type === "club" && group.clubId) candidates.add(String(group.clubId));
  const peer = ledgerPeer(chatId);
  if (peer?.startsWith("club-")) candidates.add(peer.slice(5));
  for (const [id, chats] of clubCredit.directAccounts) {
    if (chats.some(chat => ledgerAccount(chat) === chatId)) candidates.add(id);
  }
  if (candidates.size !== 1) return null;
  const [parent] = candidates;
  if (!state?.clubs?.[parent] || state.deletedClubs?.[parent]) return null;
  const names = require("../club-team").clubDirectory(state);
  const children = referrals.directReferrals(parent, state, names).filter(child => !state.deletedClubs?.[child.id]);
  const clubs = new Map(children.map(c => [c.id, c.name]));
  if (isAntiregReportChat(chatId)) {
    clubs.delete("964699"); // Kings KO
    clubs.delete("577707"); // Joker Poker
    if (!state.deletedClubs?.["535731"]) clubs.set("535731", names.get("535731") || "CHICAGO.21");
  }
  if (!clubs.size) return "У клуба нет привязанных рефералов.";
  const prefix = clubBindingKey("");
  const keys = [...new Set(await scanRedisKeys(prefix + "*", "refs.scan", { strict: true }))];
  const bindings = keys.length ? await read(keys, "refs.bindings") : [];
  const accounts = [...clubs.keys()].map(id => ({ id, chat: "club-" + id }));
  bindings.forEach((value, i) => {
    const binding = JSON.parse(value);
    const id = String(binding?.clubId);
    if (binding?.type === "club" && clubs.has(id)) accounts.push({ id, chat: keys[i].slice(prefix.length) });
  });
  for (const id of clubs.keys()) {
    for (const chat of clubCredit.directAccounts.get(id) || []) accounts.push({ id, chat });
  }
  const byChat = new Map();
  for (const {chat, id} of accounts) {
    const account = ledgerAccount(chat);
    if (byChat.has(account) && byChat.get(account) !== id) return null;
    byChat.set(account, id);
  }
  const stats = new Map();
  for (const [id, name] of clubs) {
    stats.set(id, { name, count: 0, cents: 0 });
  }

  // Zero balances have no history entry. Find the two global operations across all chats.
  const historyPrefix = "poker21:telegram-report:payment-merge-history:";
  let pending = [...new Set(await scanRedisKeys(historyPrefix + "*", "refs.merges", { strict: true }))];
  const operations = new Map();
  for (let offset = 0; pending.length; offset += 50) {
    const rows = await redisPipeline(pending.map(key => ["LRANGE", key, offset, offset + 49]),
      { context: "refs.transfers", timeoutMs: 4000 });
    pending = pending.filter((key, index) => {
      const entries = rows?.[index]?.result;
      if (!Array.isArray(entries)) throw new Error("Missing transfer history");
      const chat = key.slice(historyPrefix.length);
      const seen = new Set();
      for (const raw of entries) {
        const entry = JSON.parse(raw);
        if (entry.comment !== "Перенос в основной баланс") continue;
        const time = new Date(entry.timestamp).getTime();
        const cents = entry.usd && !entry.rub ? 0 : entry.rub?.cents;
        // Cabinet transfers append a separate account index to the shared operation ID.
        const operation = String(entry.operationId).replace(/^(cabinet:.+):[0-9]+$/, "$1");
        if (!entry.operationId || !Number.isFinite(time) || !Number.isSafeInteger(cents)) throw new Error("Invalid transfer");
        const op = operations.get(operation) || { time, amounts: new Map() };
        if (op.time !== time) throw new Error("Conflicting transfer dates");
        op.amounts.set(chat, (op.amounts.get(chat) || 0) - cents);
        operations.set(operation, op);
        seen.add(operation);
        if (seen.size === 2) return false;
      }
      return entries.length === 50;
    });
  }
  const [end, start] = [...operations.values()].sort((a, b) => b.time - a.time);
  if (!start || start.time === end.time) return "Для отчёта нужны два завершённых переноса реквизитов в основной баланс.";
  for (const [chat, cents] of end.amounts) {
    const stat = stats.get(byChat.get(ledgerAccount(chat)));
    if (stat) stat.cents += cents;
  }
  const operationsForExport = new Map([...clubs.keys()].map(id => [id, []]));
  let count = 0;
  try {
    const historyKeys = [...new Set(await scanRedisKeys("poker21:telegram-report:payment-details:*", "refs.history", { strict: true }))]
      .filter(key => key !== PAYMENT_DETAILS_INDEX_KEY);
    for (let i = 0; i < historyKeys.length; i += 100) {
      const rows = await read(historyKeys.slice(i, i + 100), "refs.payments");
      for (const raw of rows) {
        const item = JSON.parse(raw);
        if (item?.status !== "confirmed" || item.currency === "usd") continue;
        const time = new Date(item.confirmedAt).getTime();
        if (!item.confirmedAt || !Number.isFinite(time)) throw new Error("Invalid confirmation date");
        if (time < start.time || time >= end.time) continue;
        const involved = new Set([item.owner, item.payer].map(side => byChat.get(ledgerAccount(side?.chatId))).filter(Boolean));
        if (!involved.size) continue;
        const label = side => clubs.get(byChat.get(ledgerAccount(side?.chatId))) || side?.name || "—";
        const row = [time, String(item.id || ""), label(item.payer), label(item.owner), item.amountCents / 100];
        count++;
        for (const id of involved) {
          stats.get(id).count++;
          operationsForExport.get(id).push(row);
        }
      }
    }
  } catch {
    count = null;
  }
  const date = time => new Date(time).toLocaleString("ru-RU", {
    timeZone: "Europe/Moscow", dateStyle: "short", timeStyle: "medium",
  });
  const format = cents => (cents > 0 ? "+" : "") + String(cents / 100).replace(".", ",");
  const lines = ["💰 <b>Реквизиты · перенос в основной</b>", date(start.time) + " — " + date(end.time) + " МСК", ""];
  let total = 0;
  for (const stat of stats.values()) {
    lines.push(format(stat.cents) + " ₽ " + escapeTelegramHtml(stat.name) + (count === null ? "" : " · сделок: " + stat.count));
    total += stat.cents;
  }
  lines.push("──────────", "✅ <b>" + format(total) + " ₽ итого</b>",
    count === null ? "Количество сделок недоступно." : "Всего сделок: " + count);
  try {
    let commission = 0;
    // Delayed imports can put older confirmations at the head of the list.
    const history = "poker21:club-referrals:" + parent + ":history";
    for (let offset = 0; ; offset += 200) {
      const rows = await redisPipeline([["LRANGE", history, offset, offset + 199]],
        { context: "refs.commission", timeoutMs: 4000 });
      const entries = rows?.[0]?.result;
      if (!Array.isArray(entries)) throw new Error("Missing referral history");
      for (const raw of entries) {
        const entry = JSON.parse(raw);
        if (entry.currency !== "rub" || !clubs.has(String(entry.child)) || String(entry.child) === parent) continue;
        const time = new Date(entry.at).getTime();
        if (!entry.at || !Number.isFinite(time)) throw new Error("Invalid referral date");
        if (time < start.time || time >= end.time) continue;
        if (!Number.isSafeInteger(entry.credit)) throw new Error("Invalid referral credit");
        commission += entry.credit;
      }
      if (entries.length < 200) break;
    }
    lines.push("<b>Реф комиссия итого: " + (commission / 100).toLocaleString("ru-RU") + " ₽</b>");
  } catch {
    lines.push("Реф комиссия итого: данные недоступны");
  }
  if (count !== null) {
    report.period = date(start.time) + " — " + date(end.time) + " МСК";
    const dates = date(start.time).split(",")[0] + " — " + date(end.time).split(",")[0];
    report.files = Array.from(operationsForExport, ([id, rows]) => ({
      name: clubs.get(id), period: report.period, dates,
      rows: rows.sort((a, b) => a[0] - b[0]).map(([time, ...fields]) => [date(time), ...fields]),
    }));
  }
  return lines.join("\n");
}

async function sendReferralOperations(chatId, messageId, report) {
  const bytes = require("../table-xlsx").workbook(
    ["Дата подтверждения (МСК)", "Идентификатор операции", "Плательщик", "Владелец реквизитов", "Сумма сделки, ₽"], report.rows);
  const form = new FormData();
  form.append("chat_id", chatId);
  form.append("reply_to_message_id", String(messageId));
  const filename = report.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim();
  form.append("caption", report.name + " · Операции по реквизитам\n" + report.period);
  form.append("document", new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), filename + " — " + report.dates + ".xlsx");
  const response = await fetch("https://api.telegram.org/bot" + BOT_TOKEN + "/sendDocument",
    { method: "POST", body: form, signal: AbortSignal.timeout(20000) });
  return Boolean((await response.json()).ok);
}

async function sendAllPaymentBalances(chatId, messageId, requisites = false) {
  if (!isRedisConfigured()) {
    const sent = await telegram("sendMessage", { chat_id: chatId, text: "Балансы переводов недоступны: Redis не настроен.", reply_to_message_id: messageId });
    return Boolean(sent.ok);
  }
  const keys = await scanRedisKeys("poker21:telegram-report:club-chat:*", "telegram-report.transfer-balances.scan");
  const bindingsResult = keys.length
    ? await redisPipeline(keys.map((key) => ["GET", key]), { context: "telegram-report.transfer-balances.bindings", timeoutMs: 4000 })
    : [];
  const entries = [];
  for (let index = 0; index < keys.length; index += 1) {
    try {
      const binding = JSON.parse(String(bindingsResult?.[index]?.result || ""));
      const name = binding.type === "union" ? binding.league : binding.club;
      const includeRequisiteClub = requisites && binding.type === "club"
        && ["758417", "680649"].includes(String(binding.clubId)); // Два Туза, Kampashka 21
      if (!name || (isHiddenBalanceBinding(binding) && !includeRequisiteClub)) continue;
      entries.push({
        chatId: String(keys[index]).slice("poker21:telegram-report:club-chat:".length),
        type: binding.type === "union" ? "union" : "club",
        name: String(name),
      });
    } catch (_) {}
  }
  const balanceCommands = entries.flatMap((entry) => [["GET", paymentBalanceKey(entry.chatId)], ["GET", paymentBalanceUsdKey(entry.chatId)]]);
  const balancesResult = balanceCommands.length
    ? await redisPipeline(balanceCommands, { context: "telegram-report.transfer-balances.values", timeoutMs: 4000 })
    : [];
  entries.forEach((entry, index) => {
    const rub = balancesResult?.[index * 2]?.result;
    const usd = balancesResult?.[index * 2 + 1]?.result;
    entry.balance = { cents: Number(rub || 0), usdCents: requisites ? 0 : Number(usd || 0) };
  });
  const unique = new Map();
  for (const entry of entries) {
    const key = `${entry.type}:${normalizeLookup(entry.name)}`;
    const current = unique.get(key);
    if (!current || (!Number(current.balance?.cents || 0) && !Number(current.balance?.usdCents || 0))) unique.set(key, entry);
  }
  const linesFor = (type) => [...unique.values()]
    .filter((entry) => entry.type === type)
    .sort((a, b) => a.name.localeCompare(b.name, "ru"))
    .map((entry) => `${storedBalanceMarker(entry.balance)} ${escapeTelegramHtml(entry.name)} — ${formatStoredBalance(entry.balance)}`);
  const unionLines = linesFor("union");
  const clubLines = linesFor("club");
  const fees = requisites ? await totalRequisiteFees() : null;
  const lines = [
    requisites ? "<b>Балансы по реквизитам</b>" : "<b>Балансы переводов</b>",
    ...(requisites ? ["Только подтверждённые оплаты в рублях. Комиссию за взятие платит плательщик по тарифу клуба. Размещение бесплатно."] : []),
    "",
    "<b>Союзы</b>",
    "",
    ...(unionLines.length ? unionLines : ["Нет привязанных союзов."]),
    "",
    "<b>Клубы</b>",
    "",
    ...(clubLines.length ? clubLines : ["Нет привязанных клубов."]),
    ...(requisites ? ["", fees === null ? "❗ Не удалось подсчитать комиссии." : `<b>Итого списано комиссии: ${formatRake(fees / 100)} ₽</b>`, "За всё время по подтверждённым операциям с учётом тарифа на дату подтверждения."] : []),
  ];
  let chunk = [];
  for (const line of [...lines, null]) {
    if (line === null || [...chunk, line].join("\n").length > 3800) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: chunk.join("\n"), parse_mode: "HTML", reply_to_message_id: messageId,
        ...(line === null && requisites && String(chatId) === "-1004472155269" ? { reply_markup: { inline_keyboard: [[{ text: "Объединить балансы", callback_data: "requisites:merge" }], [{ text: "Незавершённые сделки", callback_data: "reqadmin:pending:0" }], [{ text: "Сверка", callback_data: "reqadmin:audit:0" }]] } } : {}),
      });
      if (!sent.ok) return false;
      chunk = [];
    }
    if (line !== null) chunk.push(line);
  }
  return true;
}

async function sendBoundClubCommands(chatId, binding) {
  if (binding.type === "union") {
    const lines = [
      `<b>Команды союза «${escapeTelegramHtml(binding.league)}»</b>`,
      "",
      "<b>Статистика</b>",
      "<b>/пульс</b> — динамика, игроки, отчёты, клубы, расписание и баланс",
      "<b>/разбор союза</b> — история игроков, причины изменений и ядро союза",
      "<b>/гонка клубов</b> — рейтинг клубов союза и разрывы по рейку",
      "<b>/игрок ID или ник</b> — найти игрока в союзе\n<b>/игрок ID все</b> — вся загруженная история",
      "<b>/активность</b> — активность союза",
      "",
      "<b>Реквизиты</b>",
      "<b>/реквизиты</b> — заявки и управление реквизитами",
      "",
      "<b>Автоматическая отправка</b>",
      "<b>/автоотчет вкл</b> — автоматически присылать новый отчёт",
      "<b>/автоотчет выкл</b> — отключить автоматическую отправку",
    ];
    const sent = await telegram("sendMessage", { chat_id: chatId, text: lines.join("\n"), reply_markup: liveTablesKeyboard(), parse_mode: "HTML" });
    return Boolean(sent.ok);
  }
  const lines = [
    `<b>Команды клуба «${escapeTelegramHtml(binding.club)}»</b>`,
    "<b>/кабинет</b> — открыть кабинет Poker21",
    "<code>" + usdCalculator.example + "</code> — рассчитать сумму в долларах без изменения баланса",
    "",
    "<b>Статистика</b>",
    "<b>/пульс</b> — динамика, игроки, отчёты и баланс клуба",
    "<b>/разбор клуба</b> — история игроков, причины изменений и ядро клуба",
    "<b>/гонка клубов</b> — место клуба в союзе и разрыв до конкурентов",
    "<b>/игрок ID или ник</b> — найти игрока в клубе\n<b>/игрок ID все</b> — вся загруженная история",
    "<b>/активность</b> — активность клуба",
    "",
    "<b>Реквизиты</b>",
    "<b>/реквизиты</b> — заявки и управление реквизитами",
    "",
    "<b>Расписание</b>",
    "<b>/расписание</b> — турниры Poker21",
    "<b>/банеры</b> — банеры турниров",
    "",
    "<b>Автоматическая отправка</b>",
    "<b>/автоотчет вкл</b> — автоматически присылать новый отчёт",
    "<b>/автоотчет выкл</b> — отключить автоматическую отправку",
  ];
  const sent = await telegram("sendMessage", { chat_id: chatId, text: lines.join("\n"), reply_markup: liveTablesKeyboard(), parse_mode: "HTML" });
  return Boolean(sent.ok);
}

function reportsPeriodKeyboard(periods, selectedIndex) {
  if (!Array.isArray(periods) || !periods.length) return undefined;
  return {
    inline_keyboard: periods.map((period, index) => [{
      text: `${index === selectedIndex ? "✓ " : ""}${displayIso(period.startDate, false)}–${displayIso(period.endDate, false)}`,
      callback_data: `reports:period:${index}`,
    }]),
  };
}

async function sendCurrentBoundClub(chatId, binding, data = latestUnionData, options = {}) {
  await ensureCallbackQueriesEnabled();
  const editMessageId = options.editMessageId || null;
  const carouselMarkup = reportsPeriodKeyboard(options.periods, options.periodIndex);
  if (binding.type === "union") {
    const reports = Array.isArray(data.leagueReports?.reports) ? data.leagueReports.reports : [];
    const report = reports.find((row) => String(row.leagueId) === String(binding.leagueId));
    if (report) {
      const metrics = report.metrics || {};
      const lines = [
        `<b>${escapeTelegramHtml(report.league)}</b>`,
        `<b>Период: ${displayIso(report.startDate)}–${displayIso(report.endDate)}</b>`,
        "",
        `Выигрыш: ${formatRake(metrics.winnings)}`,
        ...(Number(metrics.jackpotMttPayout || 0) !== 0 ? [`Выплата MTT-джекпота: +${formatRake(metrics.jackpotMttPayout)}`] : []),
        `Комиссия кэш + MTT: ${formatRake(metrics.commission)}`,
        `Баланс: ${formatRake(metrics.balance)}`,
        `Обслуживание ${formatPercent(metrics.servicePercent)}%: ${formatRake(metrics.service)}`,
        ...reportRebateLines(metrics, formatRake),
        ...(Number(metrics.jackpotRefund || 0) > 0 ? [`Возврат джекпота: +${formatRake(metrics.jackpotRefund)}`] : []),
        "",
        `<b>Итого к расчёту: ${formatRake(metrics.total)}</b>`,
      ];
      const detailMarkup = {
          inline_keyboard: [
            [{ text: "Клубы", callback_data: "bound:clubs" }, { text: "Короткое итого", callback_data: "bound:total" }],
            [{ text: "Топ по рейку", callback_data: "bound:top:rake" }, { text: "Игроки", callback_data: "bound:players" }],
          ],
        };
      const photo = `${APP_ORIGIN}${report.imagePath}?v=bound-union-2-${report.endDate}`;
      const sent = await telegram(editMessageId ? "editMessageMedia" : "sendPhoto", editMessageId ? {
        chat_id: chatId,
        message_id: editMessageId,
        media: { type: "photo", media: photo, caption: lines.join("\n"), parse_mode: "HTML" },
        reply_markup: carouselMarkup || detailMarkup,
      } : {
        chat_id: chatId,
        photo,
        caption: lines.join("\n"),
        parse_mode: "HTML",
        reply_markup: carouselMarkup || detailMarkup,
      });
      return Boolean(sent.ok);
    }
    if (String(binding.leagueId) === "184691") {
      const clubReports = (data.clubReports?.reports || []).filter((row) => String(row.leagueId) === "184691");
      const total = (field) => clubReports.reduce((sum, row) => sum + Number(row.metrics?.[field] || 0), 0);
      const lines = [
        "<b>Anti-Reg</b>",
        `<b>Период: ${displayIso(data.clubReports?.startDate)}–${displayIso(data.clubReports?.endDate)}</b>`,
        "",
        `Выигрыш: ${formatRake(total("winnings"))}`,
        `Комиссия кэш + MTT: ${formatRake(total("commission"))}`,
        `Баланс: ${formatRake(total("balance"))}`,
        `Обслуживание клубов: ${formatRake(total("service"))}`,
        ...(total("rebate") !== 0 ? reportRebateLines({ rebate: total("rebate") }, formatRake) : []),
        `ЗП: ${formatRake(total("salary"))}`,
        "",
        `<b>Итого к расчёту: ${formatRake(total("total"))}</b>`,
      ];
      const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
        chat_id: chatId,
        ...(editMessageId ? { message_id: editMessageId } : {}),
        text: lines.join("\n"),
        parse_mode: "HTML",
        ...(carouselMarkup ? { reply_markup: carouselMarkup } : {}),
      });
      return Boolean(sent.ok);
    }
    const sent = await telegram("sendMessage", { chat_id: chatId, text: `Для союза «${binding.league}» нет отчёта за текущую неделю.` });
    return Boolean(sent.ok);
  }
  const reports = Array.isArray(data.clubReports?.reports) ? data.clubReports.reports : [];
  const report = reports.find((row) => String(row.clubId) === String(binding.clubId));
  if (!report) {
    const sent = await telegram("sendMessage", { chat_id: chatId, text: `Для клуба «${binding.club}» нет отчёта за текущую неделю.` });
    return Boolean(sent.ok);
  }
  const metrics = report.metrics || {};
  const lines = [
    `<b>${escapeTelegramHtml(report.club)}</b>`,
    `<b>Период: ${displayIso(report.startDate)}–${displayIso(report.endDate)}</b>`,
    "",
    `Выигрыш: ${formatRake(metrics.winnings)}`,
        ...(Number(metrics.jackpotMttPayout || 0) !== 0 ? [`Выплата MTT-джекпота: +${formatRake(metrics.jackpotMttPayout)}`] : []),
    `Комиссия кэш + MTT: ${formatRake(metrics.commission)}`,
    `Баланс: ${formatRake(metrics.balance)}`,
    `Обслуживание ${formatPercent(metrics.servicePercent)}%: ${formatRake(metrics.service)}`,
    ...reportRebateLines(metrics, formatRake),
    ...(Number(metrics.salary || 0) !== 0 ? [`ЗП: ${formatRake(metrics.salary)} ₽`] : []),
    "",
    `<b>Итого к расчёту: ${formatRake(metrics.total)}</b>`,
  ];
  const photo = `${APP_ORIGIN}${report.imagePath}?v=bound-club-1-${report.endDate}`;
  const sent = await telegram(editMessageId ? "editMessageMedia" : "sendPhoto", editMessageId ? {
    chat_id: chatId,
    message_id: editMessageId,
    media: { type: "photo", media: photo, caption: lines.join("\n"), parse_mode: "HTML" },
    ...(carouselMarkup ? { reply_markup: carouselMarkup } : {}),
  } : {
    chat_id: chatId,
    photo,
    caption: lines.join("\n"),
    parse_mode: "HTML",
    ...(carouselMarkup ? { reply_markup: carouselMarkup } : {}),
  });
  return Boolean(sent.ok);
}

function availableBoundReportPeriods(binding) {
  return (unionPeriods.periods || [])
    .filter((period) => {
      if (binding.type === "club") {
        return (period.clubReports?.reports || []).some((row) => String(row.clubId) === String(binding.clubId));
      }
      if ((period.leagueReports?.reports || []).some((row) => String(row.leagueId) === String(binding.leagueId))) return true;
      return String(binding.leagueId) === "184691"
        && (period.clubReports?.reports || []).some((row) => String(row.leagueId) === "184691");
    })
    .sort((a, b) => String(b.endDate).localeCompare(String(a.endDate)));
}

async function sendBoundReportsMenu(chatId, binding, messageId = null, editMessageId = null) {
  await ensureCallbackQueriesEnabled();
  const periods = availableBoundReportPeriods(binding);
  if (periods.length) {
    return sendCurrentBoundClub(chatId, binding, periods[0], {
      editMessageId,
      periodIndex: 0,
      periods,
    });
  }
  const title = binding.type === "union" ? `союза «${binding.league}»` : `клуба «${binding.club}»`;
  const text = `<b>Отчёты ${escapeTelegramHtml(title)}</b>\nДоступных отчётов пока нет.`;
  const sent = await telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    ...(editMessageId ? { message_id: editMessageId } : { reply_to_message_id: messageId }),
    text,
    parse_mode: "HTML",
  });
  return Boolean(sent.ok);
}

async function sendBoundUnionTotal(chatId, binding, data = latestUnionData, editMessageId = null) {
  const sendPayload = (text) => telegram(editMessageId ? "editMessageText" : "sendMessage", {
    chat_id: chatId,
    ...(editMessageId ? { message_id: editMessageId, reply_markup: pulseTotalsKeyboard(binding) } : {}),
    text,
    parse_mode: "HTML",
  });
  const reports = Array.isArray(data.leagueReports?.reports) ? data.leagueReports.reports : [];
  const report = reports.find((row) => String(row.leagueId) === String(binding.leagueId));
  if (report) {
    const metrics = report.metrics || {};
    const lines = [
      `<b>${escapeTelegramHtml(report.league)} — короткое итого</b>`,
      `<b>Период: ${displayIso(report.startDate)}–${displayIso(report.endDate)}</b>`,
      "",
      `Выигрыш: ${formatRake(metrics.winnings)}`,
        ...(Number(metrics.jackpotMttPayout || 0) !== 0 ? [`Выплата MTT-джекпота: +${formatRake(metrics.jackpotMttPayout)}`] : []),
      `Рейк: ${formatRake(metrics.commission)}`,
      `Баланс: ${formatRake(metrics.balance)}`,
      `Обслуживание: ${formatRake(metrics.service)}`,
      ...reportRebateLines(metrics, formatRake),
      ...(Number(metrics.jackpotRefund || 0) > 0 ? [`Возврат джекпота: +${formatRake(metrics.jackpotRefund)}`] : []),
      `<b>Итого: ${formatRake(metrics.total)}</b>`,
    ];
    const sent = await sendPayload(lines.join("\n"));
    return Boolean(sent.ok);
  }
  if (String(binding.leagueId) === "184691") {
    const rows = (data.clubReports?.reports || []).filter((row) => String(row.leagueId) === "184691");
    const total = (field) => rows.reduce((sum, row) => sum + Number(row.metrics?.[field] || 0), 0);
    const lines = [
      "<b>Anti-Reg — короткое итого</b>",
      `<b>Период: ${displayIso(data.clubReports?.startDate)}–${displayIso(data.clubReports?.endDate)}</b>`,
      "",
      `Выигрыш: ${formatRake(total("winnings"))}`,
      `Рейк: ${formatRake(total("commission"))}`,
      `Баланс: ${formatRake(total("balance"))}`,
      `Обслуживание: ${formatRake(total("service"))}`,
      ...(total("rebate") !== 0 ? reportRebateLines({ rebate: total("rebate") }, formatRake) : []),
      `ЗП: ${formatRake(total("salary"))}`,
      `<b>Итого: ${formatRake(total("total"))}</b>`,
    ];
    const sent = await sendPayload(lines.join("\n"));
    return Boolean(sent.ok);
  }
  const sent = await telegram("sendMessage", { chat_id: chatId, text: `Для союза «${binding.league}» нет итога за текущую неделю.` });
  return Boolean(sent.ok);
}

async function telegramDocument(body, fileUrl, filename) {
  try {
    const fileResponse = await fetch(fileUrl);
    if (!fileResponse.ok) return { ok: false, description: `Excel download failed: ${fileResponse.status}` };
    const form = new FormData();
    form.append("chat_id", String(body.chat_id));
    form.append("document", new Blob([await fileResponse.arrayBuffer()], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }), filename);
    if (body.caption) form.append("caption", body.caption);
    if (body.reply_to_message_id) form.append("reply_to_message_id", String(body.reply_to_message_id));
    const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendDocument`, {
      method: "POST",
      body: form,
    });
    return response.json().catch(() => ({}));
  } catch (error) {
    return { ok: false, description: error && error.message ? error.message : "Excel upload failed" };
  }
}

function escapeSvgText(value) {
  return String(value || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function generateBoundEntityImage(description, entityName) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 52000) : null;
  try {
    const response = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-image-2",
        prompt: [
          "Create a polished square promotional image for a poker club or poker union.",
          `User description: ${description}`,
          `Brand context: ${entityName}.`,
          "Do not render any words, letters, numbers, logos, watermarks, UI, or captions; the exact title will be overlaid separately.",
          "Leave a visually calm dark area along the bottom for a title overlay.",
        ].join("\n"),
        size: "1024x1024",
        quality: "medium",
        output_format: "png",
      }),
      signal: controller?.signal,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result?.data?.[0]?.b64_json) {
      const error = new Error(result?.error?.message || `OpenAI image generation failed: ${response.status}`);
      error.status = response.status;
      throw error;
    }
    const title = escapeSvgText(entityName);
    const fontSize = entityName.length > 28 ? 40 : entityName.length > 18 ? 48 : 58;
    const overlay = Buffer.from(`<svg width="1024" height="1024" xmlns="http://www.w3.org/2000/svg">
      <rect x="0" y="824" width="1024" height="200" fill="rgba(0,0,0,0.72)"/>
      <text x="512" y="925" text-anchor="middle" dominant-baseline="middle" fill="#ffffff" font-family="Arial, Helvetica, sans-serif" font-size="${fontSize}" font-weight="700">${title}</text>
    </svg>`);
    return sharp(Buffer.from(result.data[0].b64_json, "base64"))
      .resize(1024, 1024, { fit: "cover" })
      .composite([{ input: overlay }])
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function sendGeneratedTelegramPhoto(chatId, imageBuffer, caption) {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("photo", new Blob([imageBuffer], { type: "image/jpeg" }), "generated-poker21.jpg");
  if (caption) form.append("caption", caption);
  const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, { method: "POST", body: form });
  return response.json().catch(() => ({}));
}

function requisiteSearchStatus(item) {
  const closed = { confirmed: "Подтверждена", cancelled: "Отменена", removed: "Удалена", rejected: "Отклонена", expired: "Истекла", reversed: "Сторнирована" };
  return closed[item.status] || paymentDetailsStatusText(item);
}

function requisiteSearchEvents(item) {
  return [item.createdAt, item.claimedAt, item.receiptRequestedAt, item.paidAt,
    item.confirmedAt, item.cancelledAt, item.removedAt, item.rejectedAt, item.expiredAt]
    .map(value => value ? new Date(value).getTime() : NaN).filter(Number.isFinite);
}

async function answerClubQuestion(question, membership, previous = null, followUp = null, exportKind = null) {
  const { clubId, name, role } = membership;
  const { intent, periodFor, dealDirection, containsDate, inPeriod, weekBefore, HELP } = require("../club-assistant");
  const topics = intent(question);
  const period = followUp?.period || previous?.period || periodFor(question);
  const context = {
    question, period, clubId, role,
    metric: followUp?.metric || previous?.metric,
    playerId: previous?.playerId,
    reportDate: followUp?.period ? undefined : previous?.reportDate,
    dealId: previous?.dealId,
    direction: followUp?.allDirections ? null : followUp?.direction || (previous ? previous.direction : dealDirection(question)),
    total: Boolean(followUp?.total || previous?.total),
    dealStatus: followUp?.status || previous?.dealStatus || null,
  };
  const dealOnly = followUp?.total || followUp?.count || followUp?.status || followUp?.direction || followUp?.allDirections || followUp?.dealDetail;
  const lines = [name];
  const buttons = [];
  const rub = amount => amount == null ? "—" : formatRub(amount);
  if (period.error) return { text: period.error, buttons };
  if (period.month) {
    if (role !== "owner") return { text: "Отчёты клуба доступны владельцу.", buttons };
    if (exportKind || topics.player || topics.balance || topics.deals || !topics.report || followUp?.compare) {
      return { text: "За месяц могу показать рейк или игровой результат клуба. Для остальных данных укажите неделю или дату.", buttons };
    }
    const [start, end] = period.month;
    const asksResult = context.metric ? context.metric !== "рейк" : /выигрыш|проигрыш|игровой результат/iu.test(question);
    const asksRake = !asksResult || (!context.metric && /р[еэ]йк/iu.test(question));
    const metrics = [...(asksRake ? ["rake"] : []), ...(asksResult ? ["winnings"] : [])];
    for (const field of metrics) {
      const metric = field === "rake" ? "Рейк" : "Игровой результат";
      const byPeriod = new Map();
      for (const data of [...insightPeriods(), latestUnionData]) {
        const first = data.startDate || data.directory?.startDate;
        const last = data.endDate || data.directory?.endDate;
        const amount = boundClubData({ type: "club", clubId }, data)?.[field];
        if (first && last && first >= start && last <= end && Number.isFinite(amount)) {
          byPeriod.set(first + "/" + last, { first, last, amount });
        }
      }
      const rows = [...byPeriod.values()].sort((a, b) => a.first.localeCompare(b.first));
      lines.push("", `${metric} за ${displayIso(start)}–${displayIso(end)}`);
      if (!rows.length) {
        lines.push("Внутри этого месяца нет отчётов, которые можно учесть целиком.");
      } else if (rows.some((row, i) => i && rows[i - 1].last >= row.first)) {
        lines.push("Периоды отчётов пересекаются. Сумму по ним надёжно не посчитать.");
      } else {
        const complete = rows[0].first === start && rows.at(-1).last === end &&
          rows.every((row, i) => !i || Date.parse(row.first) - Date.parse(rows[i - 1].last) === 86400000);
        const total = rows.reduce((sum, row) => sum + Math.round(row.amount * 100), 0) / 100;
        lines.push(`${complete ? "Итого за месяц" : "Частичный итог"}: ${rub(total)}`);
        for (const row of rows) lines.push(`${displayIso(row.first)}–${displayIso(row.last)}: ${rub(row.amount)}`);
        if (!complete) lines.push("Учтены только даты из списка. Пограничную неделю можно включить после разбивки по дням.");
      }
    }
    return { text: lines.join("\n"), buttons, context };
  }
  if (!exportKind && topics.balance && !dealOnly && !followUp?.metric && !followUp?.compare) {
    const balances = await module.exports.clubBalances(clubId, role === "owner", false, { settle: false });
    lines.push("", "Баланс сейчас");
    if (period.date) lines.push("Исторический остаток недоступен. Ниже текущий баланс и операции из доступной истории.");
    if (balances.balanceError || !balances.accounts.length) lines.push("Не удалось получить баланс клуба.");
    else {
      for (const [i, account] of balances.accounts.entries()) {
        if (balances.accounts.length > 1) lines.push(`Счёт ${i + 1}`);
        lines.push(`Основной: ${account.rub == null ? "—" : formatRub(account.rub / 100)} · Реквизиты: ${formatRub(account.paymentRub / 100)}`);
        if (account.usd != null || account.paymentUsd) {
          lines.push(`USD: ${account.usd == null ? "—" : formatRake(account.usd / 100) + " $"} · Реквизиты: ${formatRake(account.paymentUsd / 100)} $`);
        }
      }
      if (period.date || /операци|движени|проводк|списан|зачислен|куда|почему/iu.test(question)) {
        const operations = balances.accounts.flatMap(account => (account.operations || [])
          .filter((_, i) => inPeriod(account.operationRows[i]?.at, period))
          .map(value => value.slice(0, 230)));
        if (role !== "owner") lines.push("История операций доступна владельцу клуба.");
        else lines.push("Из последних 10 записей по каждому счёту:", ...(operations.slice(0, 6).length
          ? operations.slice(0, 6) : ["Подходящих записей в этой выборке нет."]));
      }
    }
  }
  if (exportKind === "players" || (!exportKind && (topics.report || topics.player) && !dealOnly)) {
    lines.push("");
    if (role !== "owner") lines.push("Отчёты и статистика игроков доступны владельцу клуба.");
    else {
      const binding = { type: "club", clubId };
      const periods = [...new Map([...insightPeriods(), latestUnionData].map(data => {
        const start = data.startDate || data.directory?.startDate;
        const end = data.endDate || data.directory?.endDate;
        return [end, { data, club: boundClubData(binding, data), dates: [start, end] }];
      })).values()].filter(row => row.club && row.dates.every(Boolean))
        .sort((a, b) => b.dates[1].localeCompare(a.dates[1]));
      const reportDate = period.date || context.reportDate;
      const selected = periods.find(row => containsDate(row.dates, reportDate));
      if (followUp?.compare) {
        const earlier = selected && weekBefore({ reportDate: selected.dates[1] });
        const baseline = earlier && periods.find(row => containsDate(row.dates, earlier.date));
        if (!selected || !baseline) return { text: "Не нашёл отчёты клуба за обе соседние недели для сравнения.", buttons };
        const duration = ({ dates }) => Date.parse(dates[1]) - Date.parse(dates[0]);
        if (duration(selected) !== duration(baseline)) {
          return { text: "В отчётах разное число дней. Для сравнения нужны две недели одинаковой длины.", buttons };
        }
        const player = row => (row.club.playerRows || []).find(item => String(item.id) === previous.playerId);
        const current = previous.playerId ? player(selected) : selected.club;
        const prior = previous.playerId ? player(baseline) : baseline.club;
        if (!current || !prior) return { text: "В одном из двух отчётов нет записи об этом игроке.", buttons };
        const days = ({ dates }) => dates.map(date => displayIso(date)).join("–");
        lines.push(`Сравнение ${days(selected)} и ${days(baseline)}`);
        if (previous.playerId) lines.push(`${current.nick} · ID ${previous.playerId}`);
        for (const [field, label] of previous.playerId ? [["rake", "Рейк"], ["winnings", "Игровой результат"]] : [["rake", "Рейк клуба"]]) {
          const values = [prior[field], current[field]];
          if (values.some(value => value == null || !Number.isFinite(Number(value)))) {
            lines.push(`${label}: в одном из отчётов нет значения`);
            continue;
          }
          const [before, after] = values.map(Number);
          const delta = Math.round((after - before) * 100) / 100;
          const sign = delta > 0 ? "+" : "";
          lines.push(`${label}: ${rub(before)} → ${rub(after)} · ${sign}${rub(delta)}`);
        }
        return { text: lines.join("\n"), buttons };
      }
      const reports = [...reportIndex.reports.filter(row => String(row.clubId) === clubId), ...historicalClubReports(clubId)]
        .filter(row => containsDate([row.startDate, row.endDate], reportDate))
        .sort((a, b) => b.endDate.localeCompare(a.endDate));
      const report = selected ? reports.find(row => row.endDate === selected.dates[1]) : reports[0];
      context.reportDate = selected?.dates[1] || report?.endDate;
      if (topics.player || exportKind === "players") {
        const quoted = question.match(/[«“"]([^»”"]+)[»”"]/u)?.[1];
        const playerQuestion = question.replace(/\b\d{4}-\d{2}-\d{2}\b|\d{1,2}\.\d{1,2}\.\d{4}/gu, "");
        const tokens = [...playerQuestion.matchAll(/[\p{L}\p{N}_@-]+/gu)]
          .map(match => match[0].replace(/^@/, "")).filter(token => token.length >= 3);
        const input = context.playerId ? [context.playerId] : quoted ? [quoted.trim()] : tokens;
        const players = selected?.club.playerRows || [];
        const ranked = players.map(player => {
          const scores = input.map(value => String(player.id) === value ? -1
            : context.playerId ? null : playerNicknameScore(player.nick, value)).filter(score => score !== null && score <= (quoted ? 2 : 0.5));
          return { player, score: scores.length ? Math.min(...scores) : Infinity };
        }).filter(row => Number.isFinite(row.score)).sort((a, b) => a.score - b.score);
        const top = /топ|больше (?:всех|всего)|наибольш|лидер/u.test(question.toLowerCase());
        const count = /сколько\s+(?:активных\s+)?игроков/iu.test(question);
        const list = /^(?:(?:покажи|дай|список)\s+)?(?:(?:всех|активных)\s+)?игрок(?:ов|и)(?:[.!?]*$|\s+за\s+|\s+клуба(?:\s|$))/iu.test(question);
        const single = ranked.length && ranked[0].score !== ranked[1]?.score;
        const activeOnly = /активных\s+игроков/iu.test(question);
        let activityIds;
        if (selected && (exportKind === "players" || list)) {
          const reportIds = selected.data.activity?.activeIdsByClub?.[clubId];
          activityIds = new Set(Array.isArray(reportIds) ? reportIds.map(String)
            : players.filter(insightPlayerActive).map(player => String(player.id)));
        }
        const playerList = () => [...players].filter(player => !activeOnly || activityIds.has(String(player.id)))
          .sort((left, right) => Number(right.rake || 0) - Number(left.rake || 0));
        if (exportKind === "players") {
          if (!selected) return { text: "За этот период нет статистики игроков клуба.", buttons };
          const matches = single ? [ranked[0].player] : !ranked.length && (top || count || list) ? playerList() : [];
          if (!matches.length) return { text: "В выбранной выборке нет игроков для выгрузки. Можно уточнить ник, ID или период.", buttons };
          const [start, end] = selected.dates;
          return { export: {
            filename: `players-${clubId}-${end}.xlsx`,
            caption: `${name} · Игроки · ${displayIso(start)}–${displayIso(end)}`,
            headers: ["Клуб", "Начало недели", "Конец недели", "ID игрока", "Ник", "Рейк", "Игровой результат", "Активен"],
            rows: matches.map(player => [name, start, end, String(player.id), player.nick,
              player.rake, player.winnings, activityIds.has(String(player.id)) ? "Да" : "Нет"]),
          } };
        }
        if (!selected) lines.push("За этот период нет статистики игроков клуба.");
        else if (single) {
          const { player } = ranked[0];
          context.playerId = String(player.id);
          const asksRake = /р[еэ]йк/iu.test(question);
          const asksResult = /выигрыш|проигрыш|игровой результат/iu.test(question);
          const metric = context.metric || (asksRake === asksResult ? null : asksRake ? "рейк" : "игровой результат");
          lines.push(`${player.nick} · ID ${player.id}`,
            `${displayIso(selected.dates[0])}–${displayIso(selected.dates[1])}`,
            metric === "рейк" ? `Рейк: ${rub(player.rake)}`
              : metric ? `Игровой результат: ${rub(player.winnings)}`
              : `Рейк: ${rub(player.rake)} · Игровой результат: ${rub(player.winnings)}`);
          if (/рейкб[эе]к/iu.test(question)) lines.push("Здесь показан рейк из отчёта. Начисления рейкбэка в помощнике пока недоступны.");
        } else if (!ranked.length && !quoted && count) {
          const totals = selected.data.activity?.clubs?.find(row => String(row.clubId) === clubId);
          lines.push(`Отчёт за ${displayIso(selected.dates[0])}–${displayIso(selected.dates[1])}`,
            totals?.activePlayers == null ? `Строк игроков в отчёте: ${players.length}. Число активных отдельно не указано.`
              : `Активных игроков: ${totals.activePlayers}`);
        } else if (ranked.length) {
          lines.push("Нашёл несколько игроков. Уточните ID:", ...ranked.slice(0, 5).map(({player}) => `${player.nick} · ${player.id}`));
        } else if (list) {
          const matches = playerList();
          lines.push(`Игроки · ${displayIso(selected.dates[0])}–${displayIso(selected.dates[1])} · найдено ${matches.length}`,
            ...matches.slice(0, 5).map(player => `${player.nick} · ID ${player.id} · ${rub(player.rake)}`));
          if (matches.length > 5) lines.push("Показано 5 игроков. Полный список можно выгрузить в Excel.");
        } else if (top && players.length) {
          lines.push(`Топ по рейку · ${displayIso(selected.dates[0])}–${displayIso(selected.dates[1])}`,
            ...[...players].sort((a, b) => Number(b.rake || 0) - Number(a.rake || 0)).slice(0, 5)
              .map(player => `${player.nick} · ID ${player.id} · ${rub(player.rake)}`));
        } else lines.push("Укажите ID или точный ник игрока в кавычках. В выбранной неделе запись по запросу не найдена.");
      } else if (selected || report) {
        const dates = selected?.dates || [report.startDate, report.endDate];
        lines.push(`Отчёт за ${displayIso(dates[0])}–${displayIso(dates[1])}`);
        if (selected) {
          const club = selected.club;
          const asksResult = context.metric ? context.metric !== "рейк" : /выигрыш|проигрыш|игровой результат/iu.test(question);
          if (!asksResult || (!context.metric && /р[еэ]йк/iu.test(question))) lines.push(`Рейк: ${rub(club.rake)}`,
            `Кеш: ${rub(club.cashRake)} · MTT: ${rub(club.mttRake)} · SNG: ${rub(club.sngRake)}`);
          if (asksResult) lines.push(`Игровой результат: ${rub(club.winnings)}`);
        }
        const total = report?.total ?? report?.metrics?.total;
        if (typeof total === "number" && Number.isFinite(total)) lines.push(`К расчёту: ${formatRub(total)}`);
      } else lines.push("За этот период отчёта клуба нет.");
      const reportDates = selected?.dates || (report && [report.startDate, report.endDate]);
      if (period.date && !period.week && reportDates && reportDates[0] !== reportDates[1]) {
        lines.push(`Отдельных данных за ${displayIso(period.date)} нет. Показан отчёт за весь указанный период.`);
      }
      const reportPath = report?.imagePath || report?.excelPath;
      if (typeof reportPath === "string" && reportPath.startsWith("/assets/reports/")) {
        buttons.push([{ text: "Открыть отчёт", url: new URL(reportPath, APP_ORIGIN).href }]);
      }
    }
  }
  if (exportKind === "deals" || (!exportKind && topics.deals && !followUp?.metric && !followUp?.compare)) {
    const accounts = (await cabinetAccountIds([clubId], async commands => {
      const rows = await redisPipeline(commands, { context: "club-assistant.accounts", throwOnError: true });
      if (!Array.isArray(rows) || rows.length !== commands.length) throw Error("Счета недоступны");
      return rows.map(row => row.result);
    })).get(clubId) || new Set();
    const id = context.dealId || /(?:\bid\b|#)\s*[:№]?\s*([a-z0-9_-]{1,48})/iu.exec(question)?.[1];
    const rawAmount = /(?:^|\s)(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)([,.]\d{1,2})?\s*(?:₽|руб)/iu.exec(question);
    const amount = rawAmount ? Number(rawAmount[1].replace(/\s/gu, "")) * 100
      + Number((rawAmount[2]?.slice(1) || "").padEnd(2, "0")) : null;
    const transferred = /сколько.*(?:перевел|перевёл|перевод|заплатил)/iu.test(question);
    context.dealStatus ||= /жд.{0,30}подтверж|ожида.{0,30}подтверж|неподтвержд/iu.test(question) ? "paid"
      : /отмен[её]н/iu.test(question) ? "cancelled"
      : transferred || /подтвержд[её]н/iu.test(question) ? "confirmed"
      : /жд|ожида|в работе|незаверш|открыт/iu.test(question) ? "pending" : "all";
    const paid = context.dealStatus === "paid";
    const pending = context.dealStatus === "pending";
    const closedStatus = ["confirmed", "cancelled"].includes(context.dealStatus) ? context.dealStatus : null;
    if (!previous && transferred && !paid && closedStatus === "confirmed") context.direction ||= "outgoing";
    const deals = (await allRequisiteItems()).filter(item => {
      const incoming = accounts.has(String(item.owner?.chatId));
      const outgoing = accounts.has(String(item.payer?.chatId));
      if (!incoming && !outgoing) return false;
      if (context.direction === "incoming" && (!incoming || outgoing)) return false;
      if (context.direction === "outgoing" && (!outgoing || incoming)) return false;
      if (id && item.id !== id || amount !== null && ((item.currency || "rub") !== "rub" || Number(item.amountCents) !== amount)) return false;
      if (paid && item.status !== "paid") return false;
      if (!paid && closedStatus && item.status !== closedStatus) return false;
      if (!paid && !closedStatus && pending && !["open", "claimed", "paid", "awaiting_receipt"].includes(item.status)) return false;
      if (!paid && closedStatus === "confirmed") return inPeriod(item.confirmedAt, period);
      return requisiteSearchEvents(item).some(time => inPeriod(new Date(time).toISOString(), period)) || !period.date;
    }).map(item => ({ item, time: Math.max(0, ...requisiteSearchEvents(item)) })).sort((a, b) => b.time - a.time);
    // A one-row date listing still represents a query, not an explicit deal selection.
    context.dealId = id || (amount !== null && deals.length === 1 ? deals[0].item.id : undefined);
    if (followUp?.dealDetail) {
      const item = deals[0]?.item;
      if (!item) lines.push("Сделка по сохранённому запросу сейчас не найдена.");
      else {
        const detail = followUp.dealDetail === "confirmedAt"
          ? `Подтверждена: ${formatBalanceTimestamp(item.confirmedAt) || "время не записано"}`
          : requisiteSearchStatus(item);
        lines.push(`Сделка ${item.id} · ${detail}`);
      }
      return { text: lines.join("\n"), buttons, context };
    }
    const directionLabel = context.direction === "incoming" ? " · входящие" : context.direction === "outgoing" ? " · исходящие" : "";
    const periodLabel = period.date ? ` · ${period.week ? "неделя с " : ""}${displayIso(period.date)} (МСК)` : "";
    const dealLabel = `Сделки${paid ? " в ожидании подтверждения" : closedStatus === "confirmed" ? " подтверждённые" : closedStatus === "cancelled" ? " отменённые" : pending ? " в работе" : ""}${directionLabel}${periodLabel}`;
    if (exportKind === "deals") {
      if (!deals.length) return { text: "По текущим фильтрам сделок для выгрузки нет.", buttons };
      return { export: {
        filename: `deals-${clubId}-${period.date || "all"}.xlsx`,
        caption: `${name} · ${dealLabel}`,
        headers: ["Клуб", "Время (МСК)", "ID сделки", "Сумма", "Валюта", "Направление", "Статус"],
        rows: deals.map(({ item, time }) => {
          const incoming = accounts.has(String(item.owner?.chatId));
          const outgoing = accounts.has(String(item.payer?.chatId));
          const direction = incoming && outgoing ? "Внутри клуба" : incoming ? "Входящая" : "Исходящая";
          return [name, formatBalanceTimestamp(time), String(item.id), Number(item.amountCents) / 100,
            String(item.currency || "rub").toUpperCase(), direction, requisiteSearchStatus(item)];
        }),
      } };
    }
    lines.push("", `${dealLabel} · найдено ${deals.length}`);
    if (context.total || transferred && !paid && closedStatus === "confirmed") {
      const totals = new Map();
      for (const { item } of deals) {
        const currency = item.currency || "rub";
        totals.set(currency, (totals.get(currency) || 0) + Number(item.amountCents));
      }
      lines.push("Общая сумма: " + ([...totals].map(([currency, cents]) =>
        currency === "rub" ? formatRub(cents / 100) : formatRake(cents / 100) + " " + currency.toUpperCase()).join(" · ") || "—"));
    }
    const summaryOnly = followUp?.total || followUp?.count;
    for (const { item, time } of deals.slice(0, summaryOnly ? 0 : 6)) {
      lines.push(`${item.id} · ${formatPaymentAmount(item)} · ${requisiteSearchStatus(item)}${time ? " · " + formatBalanceTimestamp(time) : ""}`);
    }
    if (!summaryOnly && deals.length > 6) lines.push("Показано 6 последних. Можно уточнить сумму, дату или ID.");
  }
  return { text: lines.length > 1 ? lines.join("\n") : HELP, buttons, context: lines.length > 1 ? context : null };
}

async function handlePrivateClubAssistant(update) {
  const callback = update.callback_query;
  const choice = /^clubask:(\d{1,18})$/.exec(String(callback?.data || ""));
  const message = choice ? callback.message : update.message;
  const actor = choice ? callback.from : message?.from;
  if (message?.chat?.type !== "private" || !actor?.id || String(actor.id) !== String(message.chat.id)) return null;
  const raw = String(message.text || "").trim();
  const command = /^\/(?:помощник|assistant)(?:@poker21app_bot)?(?:\s+|$)/iu.exec(raw);
  if (!choice && (!raw || (raw.startsWith("/") && !command))) return null;
  const { HELP, intent, followUpFor, excelRequest, splitGreeting, smallTalk, weekBefore } = require("../club-assistant");
  const { greeting, question } = splitGreeting(command ? raw.slice(command[0].length).trim() : raw);
  const followUp = followUpFor(question);
  const exportRequest = excelRequest(question);
  const conversational = greeting && !question ? "greeting" : smallTalk(question);
  const topics = intent(question);
  const unknown = !choice && !followUp && !exportRequest && !conversational && !Object.values(topics).some(Boolean);
  const needsActiveSession = (unknown && !command) || conversational === "ack";
  const chat = String(actor.id);
  if (choice) await telegram("answerCallbackQuery", { callback_query_id: callback.id });
  const reply = (text, buttons = []) => telegram("sendMessage", {
    chat_id: chat, text: greeting ? "Привет! " + text : text, ...(buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {}),
  });
  const team = require("../club-team");
  const contextKey = `poker21:club-assistant:context:${chat}`;
  const activeKey = `poker21:club-assistant:active:${chat}`;
  let hasActiveSession = false;
  try {
    let lastContext = null;
    if (needsActiveSession) {
      const [active, stored] = await redisPipeline([["GET", activeKey], ["GET", contextKey]],
        { context: "club-assistant.activity.get" }) || [];
      try { lastContext = JSON.parse(stored?.result || "null"); } catch {}
      hasActiveSession = Boolean(active?.result || lastContext);
      if (!hasActiveSession && !command) return null;
    }
    const memberships = await team.clubMemberships(chat);
    if (!memberships.length) return command || choice || greeting ? reply("Активируйте ключ клуба в кабинете Poker21.") : null;
    if (command || choice || greeting || conversational === "presence" || conversational === "help") {
      await redisPipeline([["SET", activeKey, "1", "EX", 3600]], { context: "club-assistant.activity.save" });
    }
    if (conversational === "ack") return reply("Пожалуйста. Если нужно, продолжим.");
    if (unknown && question) {
      const previous = memberships.some(club => club.clubId === lastContext?.clubId && club.role === lastContext.role)
        ? intent(lastContext.question) : null;
      const hint = previous?.deals ? "Например, «Только исходящие», «А сколько их?» или «Скинь это в Excel»."
        : previous?.player ? "Например, «А выигрыш?» или «А за прошлую неделю?»."
        : previous?.report ? "Например, «А неделей раньше?» или «Покажи отчёт за прошлую неделю»."
        : "Уточните, что посмотреть: баланс, отчёт, сделки или игрока. Например, «Какие сделки ждут подтверждения?»";
      return reply("Не понял вопрос. " + hint);
    }
    if (conversational === "greeting") return reply("Я на связи. Могу показать рейк, игровой результат, баланс или сделки клуба.");
    if (conversational === "presence") return reply("Да, на связи. Спросите про баланс, отчёт, сделки или игроков вашего клуба.");
    if (conversational === "help") return reply(HELP);
    const key = `poker21:club-assistant:scope:${chat}`;
    const menu = (text) => reply(text, memberships.map(({ clubId, name }) => [{ text: name, callback_data: `clubask:${clubId}` }]));
    if (choice) {
      const club = memberships.find(({clubId}) => clubId === choice[1]);
      if (!club) return reply("Доступ к этому клубу закрыт.");
      await redisPipeline([["SET", key, club.clubId, "EX", 86400], ["DEL", contextKey]], { context: "club-assistant.scope.save" });
      return reply(`Выбран клуб «${club.name}». Напишите вопрос.\n\n${HELP}`);
    }
    if (!question) return memberships.length > 1 ? menu(HELP + "\n\nВыберите клуб.") : reply(HELP);
    const saved = memberships.length > 1
      ? (await redisPipeline([["GET", key]], { context: "club-assistant.scope.get" }))?.[0]?.result : null;
    const club = memberships.length === 1 ? memberships[0] : memberships.find(({clubId}) => clubId === saved);
    if (!club) return menu("Выберите клуб и повторите вопрос.");
    if (question.length > 500) return reply("Сократите вопрос до 500 символов.");
    let previous = null;
    let exportKind = null;
    if (followUp || exportRequest) {
      const [stored] = await redisPipeline([["GET", contextKey]], { context: "club-assistant.context.get" });
      try { previous = JSON.parse(stored?.result || "null"); } catch {}
      if (previous?.clubId !== club.clubId || previous.role !== club.role) {
        return reply("Сначала задайте вопрос о клубе, затем добавьте уточнение.");
      }
      const previousTopics = intent(previous.question);
      if (followUp?.compare && (!previous.reportDate || !(previousTopics.report || previousTopics.player)
        || (previousTopics.player && !previous.playerId))) {
        return reply("Сначала откройте отчёт клуба или статистику конкретного игрока за нужную неделю.");
      }
      if (followUp?.earlier) {
        const period = weekBefore(previous);
        if (!period) return reply("Уточните неделю, от которой считать. Например, «за прошлую неделю».");
        followUp.period = period;
      }
      if (exportRequest) {
        const choices = [
          ...(previousTopics.deals ? ["deals"] : []),
          ...(previousTopics.player && club.role === "owner" ? ["players"] : []),
        ];
        if (exportRequest === "auto" && choices.length > 1) {
          return reply("Уточните, что выгрузить: «Сделки в Excel» или «Игроков в Excel».");
        }
        exportKind = exportRequest === "auto" ? choices[0] : choices.find(kind => kind === exportRequest);
        if (!exportKind) return reply("Сначала запросите сделки или игроков клуба, затем попросите выгрузить их в Excel.");
      }

      if ((followUp?.total || followUp?.count || followUp?.status || followUp?.direction || followUp?.allDirections) && !previousTopics.deals) {
        return reply("Уточните, какие сделки посмотреть. Например, «Исходящие сделки за вчера».");
      }
      if (followUp?.dealDetail && (!previousTopics.deals || !previous.dealId)) {
        return reply("Укажите ID сделки, по которой нужны данные.");
      }
      if (followUp?.metric && (previousTopics.player ? !previous.playerId : !previousTopics.report || /у (?:него|нее|неё)/iu.test(question))) {
        return reply("Укажите ID или ник игрока, по которому нужны данные.");
      }
    }
    const answer = await answerClubQuestion(previous?.question || question, club, previous, followUp, exportKind);
    const current = (await team.clubMemberships(chat)).find(({clubId}) => clubId === club.clubId);
    if (current?.role !== club.role) return reply("Доступ к клубу изменился. Откройте /помощник заново.");
    if (answer.export) {
      const { headers, rows, filename, caption } = answer.export;
      if (rows.length > 100000) return reply("В выборке больше 100 000 строк. Уточните период для выгрузки.");
      const sent = await sendClubWorkbook(chat, headers, rows, `${caption}. Строк: ${rows.length}.`, filename);
      return { ok: sent };
    }
    if (answer.context) {
      await redisPipeline([["SET", contextKey, JSON.stringify(answer.context), "EX", 3600]], { context: "club-assistant.context.save" });
    }
    return reply(answer.text.slice(0, 3900), answer.buttons);
  } catch (error) {
    if (needsActiveSession && !command && !hasActiveSession) return null;
    console.error("club-assistant:", error?.status || error?.name);
    return reply(exportRequest ? "Не удалось сформировать или отправить Excel. Попробуйте ещё раз."
      : "Данные клуба сейчас недоступны. Попробуйте ещё раз.");
  }
}

function isBoundRequisitesGroup(chat, binding) {
  return (chat?.type === "group" || chat?.type === "supergroup")
    && !isMainReportChat(chat.id) && !binding?.balanceOnly
    && (binding?.type === "club" || binding?.type === "union");
}

async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  if (!BOT_TOKEN || !WEBHOOK_SECRET) return res.status(500).json({ ok: false, error: "Bot webhook is not configured" });
  if (req.headers["x-telegram-bot-api-secret-token"] !== WEBHOOK_SECRET) {
    return res.status(403).json({ ok: false });
  }

  const update = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
  const migration=require('../telegram-group-migration');
  const pair=migration.migrationPair(update.message);
  if(pair){
    if(pair.some(isMainReportChat))return res.status(200).json({ok:true,migration:'protected'});
    const [result]=await redisPipeline([migration.command(...pair)],{context:'telegram-report.group-migration',throwOnError:true});
    if(!result?.result || result.error)throw Error('Cannot migrate Telegram group');
    if(result.result==='conflict')console.warn('Group migration needs reconciliation',...pair);
    pair.forEach(id=>clubChatBindings.delete(id));
    return res.status(200).json({ok:true,migration:result.result});
  }
  if(await require('../requisite-requests').handle(update,telegram))return res.status(200).json({ok:true});
  const widget=require('../requisite-widget');
  if(update.callback_query?.data?.startsWith('rq:')){
    const query = update.callback_query;
    const chat = query.message?.chat;
    const group = /^rq:list:(?:all|from5000)$/.test(query.data)
      && (chat?.type === "group" || chat?.type === "supergroup")
      && (isPublicScheduleChat(chat) || isBoundRequisitesGroup(chat, await getClubBinding(chat.id)));
    await widget.callback(query, telegram, require('../club-team'), redisPipeline, { group });
    return res.status(200).json({ok:true});
  }
  if(update.widget_query){
    await widget.answer(update.widget_query,telegram,require('../club-team'));
    return res.status(200).json({ok:true});
  }
  const weekCallback=update.callback_query;
  const weekView=/^weekdeals:(\d{1,13}):(week|clubs:(\d{1,8})|([0-6]):(\d{1,8}))$/.exec(weekCallback?.data||'');
  if(weekView){
    const message=weekCallback.message;
    if(message?.chat?.type!=='private'||message.chat.id!==weekCallback.from?.id)return res.status(200).json({ok:true});
    let view;
    try{
      const selection={start:Number(weekView[1]),view:weekView[3]===undefined?'days':'clubs',day:weekView[4]===undefined?null:Number(weekView[4]),page:Number(weekView[3]??weekView[5]??0)};
      [view]=await require('../club-team').weekDeals(weekCallback.from.id,false,selection);
    }catch(error){
      console.error('week-deals',error.code||error.name);
    }
    await telegram('answerCallbackQuery',{callback_query_id:weekCallback.id,...(!view?{text:'Список сделок недоступен.'}:{})});
    if(!view)return res.status(200).json({ok:true});
    const edited=await telegram('editMessageText',{chat_id:message.chat.id,message_id:message.message_id,...view});
    const ok=edited.ok||String(edited.description).includes('message is not modified');
    return res.status(ok?200:503).json({ok:Boolean(ok)});
  }
  const incoming=update.message;
  const dealsCommand=/^\/сделки(?:@poker21app_bot)?\s+(сегодня|(?:текущая\s+)?неделя|прошлая\s+неделя)$/iu.exec(String(incoming?.text||'').trim());
  if(dealsCommand&&incoming.chat?.type==='private'&&incoming.chat.id===incoming.from?.id){
    let parts;
    try{
      const service=require('../club-team'),period=dealsCommand[1].toLowerCase();
      parts=period==='сегодня'?await service.todayDeals(incoming.from.id):await service.weekDeals(incoming.from.id,period.startsWith('прошлая'));
    }
    catch(error){console.error('today-deals',error.code||error.name);parts=['Не удалось загрузить сделки. Повторите команду позже.'];}
    for(const part of parts){
      const sent=await telegram('sendMessage',{chat_id:incoming.chat.id,...(typeof part==='string'?{text:part}:part)});
      if(!sent.ok)return res.status(503).json({ok:false});
    }
    return res.status(200).json({ok:true});
  }
  if(['group','supergroup'].includes(incoming?.chat?.type) && isPublicScheduleChat(incoming.chat)
    && /^\/(?:реквизиты|requisites)(?:@poker21app_bot)?$/iu.test(String(incoming.text||'').trim())){
    const sent=await widget.send(incoming.chat.id,telegram,require('../club-team'),redisPipeline,
      {group:true,threadId:incoming.message_thread_id});
    return res.status(sent.ok?200:503).json({ok:Boolean(sent.ok)});
  }
  const publicCallback=update.callback_query;
  const publicPage=/^publicreq:(\d{1,8})$/.exec(publicCallback?.data||'');
  if(publicPage && isPublicScheduleChat(publicCallback.message?.chat)){
    await telegram('answerCallbackQuery',{callback_query_id:publicCallback.id});
    const list=await widget.publicList(Number(publicPage[1]),require('../club-team'));
    const edited=await telegram('editMessageText',{chat_id:publicCallback.message.chat.id,message_id:publicCallback.message.message_id,...list});
    const ok=edited.ok||String(edited.description).includes('message is not modified');
    return res.status(ok?200:503).json({ok});
  }
  if(update.message?.chat?.type==='private' && /^\/(?:реквизиты|requisites|start\s+requisites)$/iu.test(String(update.message.text||'').trim())){
    await ensureCallbackQueriesEnabled();
    const sent=await widget.send(update.message.chat.id,telegram,require('../club-team'),redisPipeline);
    return res.status(200).json({ok:true,sent:Boolean(sent.ok)});
  }
  if (update.bannerIdle) {
    const closed = await closeIdleBanner(update.bannerIdle);
    return res.status(200).json({ ok: true, bannerIdle: true, closed });
  }
  const withdrawalCallback=update.callback_query;
  const decision=/^norc:(need|confirm):([a-zA-Z0-9_-]{1,50})$/.exec(withdrawalCallback?.data||'');
  if(decision){
    const chat=withdrawalCallback.message?.chat;
    let text='Действие доступно получателю в личном чате.';
    if(chat?.type==='private'&&chat.id===withdrawalCallback.from?.id){
      try{
        const item=await getPaymentDetails(decision[2]);
        const [access]=await redisPipeline([['GET','poker21:club-cabinet:access:v1']],{context:'receipt-decision.access',throwOnError:true});
        const club=JSON.parse(access.result||'{}').clubs?.[item?.owner?.id];
        if(club&&require('../financial-outbox').keyHolders({club}).includes(String(chat.id))){
          if(item.status!=='awaiting_receipt'||!item.paymentReportedAt){
            text=item.status==='confirmed'?'Поступление уже подтверждено.':'Статус изменился. Проверьте карточку заявки.';
          }else if(decision[1]==='confirm'){
            item.confirmationActor={id:String(chat.id),username:withdrawalCallback.from.username};
            await confirmRegisteredPayment(item);
            text='Поступление подтверждено.';
          }else{
            if(!item.receiptRequiredAt){
              item.receiptRequiredAt=new Date().toISOString();
              await savePaymentDetails(item,item,'',{kind:'receipt-required',id:'receipt-required:'+item.id+':'+item.paymentReportedAt,
                clubId:item.payer.id,itemId:item.id,owner:item.owner.name,amount:formatPaymentAmount(item)});
            }
            text='Чек запрошен у плательщика.';
          }
          await telegram('editMessageText',{chat_id:chat.id,message_id:withdrawalCallback.message.message_id,
            text:withdrawalCallback.message.text.split('\n\nОтвет:')[0]+'\n\nОтвет: '+text,
            reply_markup:{inline_keyboard:decision[1]==='need'&&item.status==='awaiting_receipt'?[[{text:'Подтвердить',callback_data:'norc:confirm:'+item.id}]]:[]}});
        }
      }catch(error){text=error.status===409?'Статус изменился. Проверьте карточку заявки.':'Не удалось проверить результат. Попробуйте ещё раз.';}
    }
    await telegram('answerCallbackQuery',{callback_query_id:withdrawalCallback.id,text,show_alert:true});
    return res.status(200).json({ok:true});
  }
  const confirmation=/^depconfirm:([a-f0-9-]{36})$/.exec(withdrawalCallback?.data||'');
  if(confirmation){
    const chat=withdrawalCallback.message?.chat;
    let text='Подтвердить оплату можно только в своём личном чате.';
    if(chat?.type==='private'&&chat.id===withdrawalCallback.from?.id){
      try{
        const result=await require('../club-team').confirmWithdrawal(String(chat.id),confirmation[1]);
        const outbox=require('../financial-outbox');
        const receiptEvent='withdrawal-confirmed:'+confirmation[1];
        await redisPipeline([['EVAL',"if redis.call('SET',KEYS[1],ARGV[1],'NX') then redis.call('ZADD',KEYS[2],ARGV[2],ARGV[3]) end return 1",2,outbox.PREFIX+receiptEvent,outbox.DUE,JSON.stringify({kind:'withdrawal-confirmed',reservationId:confirmation[1]}),String(Date.now()),receiptEvent]],{context:'withdrawal.confirmed-copies',throwOnError:true});
        text=result.alreadyConfirmed?'Оплата уже подтверждена в Депозитах.':'Оплата подтверждена в Депозитах.';
        const original=withdrawalCallback.message;
        const field=original.caption?'caption':'text';
        await telegram(original.caption?'editMessageCaption':'editMessageText',{chat_id:chat.id,message_id:original.message_id,
          [field]:require('../financial-outbox').confirmedMessage(original[field]||''),reply_markup:{inline_keyboard:[]}});
      }catch(error){text=error.status&&error.status<500?error.message:'Не удалось проверить результат. Нажмите ещё раз.';}
    }
    await telegram('answerCallbackQuery',{callback_query_id:withdrawalCallback.id,text,show_alert:true});
    return res.status(200).json({ok:true});
  }
  const reply=update.message;
  if(reply?.chat?.type==='private' && reply.reply_to_message && reply.from?.id===reply.chat.id){
    const userId=String(reply.from.id);
    const [record]=await redisPipeline([['GET','poker21:dialog-reply:'+userId+':'+reply.reply_to_message.message_id]],{context:'club-dialog.reply'});
    if(record?.result){
      await drainFinancialOutbox({ budgetMs: 1000 }).catch(error => console.error('financial-outbox', error.message));
      const route=JSON.parse(record.result);
      let reason;
      if(!await require('../club-team').hasClubPaymentAccess(route.clubId,userId))reason='Доступ к клубу закрыт.';
      else if(!reply.text?.trim()||reply.text.length>2000)reason='Ответьте текстом до 2000 символов.';
      else{
        const author=reply.from.username?'@'+reply.from.username:[reply.from.first_name,reply.from.last_name].filter(Boolean).join(' ');
        const requestId=require('crypto').createHash('sha256').update(userId+':'+reply.message_id).digest('hex').slice(0,36);
        try{
          await module.exports.cabinetRequisites(route.clubId,userId,{action:'message',chatId:route.chatId,item:route.item,text:reply.text,author,requestId},route);
        }catch(error){if(!error.status||error.status>=500)throw error;reason=error.message;}
      }
      if(reason)await telegram('sendMessage',{chat_id:userId,text:reason,reply_to_message_id:reply.message_id});
      return res.status(200).json({ok:true});
    }
  }
  const clubAssistant = await handlePrivateClubAssistant(update);
  if (clubAssistant) return res.status(200).json({ ok: true, sent: Boolean(clubAssistant.ok) });
  await drainFinancialOutbox({ budgetMs: 1000 }).catch(error => console.error('financial-outbox', error.message));
  const callbackQuery = await routePulseRootCallback(update.callback_query || null);
  if (await require("../offer-preferences").handle(callbackQuery,redisPipeline,telegram)) return res.status(200).json({ok:true});
  const romanTotalApply = /^roman-total:apply:(\d+)$/.exec(String(callbackQuery?.data || ""));
  if (romanTotalApply && callbackQuery?.message?.chat?.id != null) {
    const result = await applyRomanTotal(callbackQuery, romanTotalApply[1], String(callbackQuery.message.chat.id));
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id, text: result, show_alert: true });
    return res.status(200).json({ ok: true, romanTotalApply: true });
  }
  const broBatchDecision = /^brobatch:(approve|reject):([a-f0-9]{20})$/.exec(String(callbackQuery?.data || ""));
  if (broBatchDecision && callbackQuery?.message?.chat?.id != null) {
    const sourceChatId = String(callbackQuery.message.chat.id);
    const sourceBinding = await getClubBinding(sourceChatId);
    if (!isBroPokerSource(callbackQuery.message.chat, sourceBinding)
      || !await isTelegramChatAdmin(sourceChatId, callbackQuery.from?.id)) {
      await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id,
        text: "Решение доступно администраторам группы «Бро покер».", show_alert: true });
      return res.status(200).json({ ok: true, broPokerBatchDecision: false, forbidden: true });
    }
    let decision;
    try {
      decision = await flushBroPokerBatch({ id: broBatchDecision[2],
        approved: broBatchDecision[1] === "approve", rejected: broBatchDecision[1] === "reject",
        telegram, redisPipeline, sourceBinding, expectedSourceChatId: sourceChatId });
    } catch (error) {
      console.error("bro-poker-batch-decision", error.message);
      await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id,
        text: "Не удалось завершить отправку отчётов. Повторите /посчитать. Выполненные операции повторно не начисляются.", show_alert: true });
      return res.status(200).json({ ok: false, broPokerBatchDecision: true, failed: true });
    }
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id,
      text: decision.rejected ? "Пакет отклонён." : decision.routed ? "Пакет обработан." : decision.pending ? "Проверьте новый расчёт и подтвердите его." : decision.blocked ? "Расчёт остановлен: конфликт или частично обработанные дубли. Нужна проверка." : "Пакет пока не обработан.", show_alert: !decision.routed && !decision.rejected });
    if (decision.rejected || decision.routed) await telegram("editMessageReplyMarkup", {
      chat_id: sourceChatId, message_id: callbackQuery.message.message_id, reply_markup: { inline_keyboard: [] },
    });
    return res.status(200).json({ ok: true, broPokerBatchDecision: true, ...decision });
  }
  if (callbackQuery?.data === "pulse:menu" && isPublicScheduleChat(callbackQuery.message?.chat)) {
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const sent = await sendPublicPulseMenu(String(callbackQuery.message.chat.id), null, callbackQuery.message.message_id);
    return res.status(200).json({ ok: true, publicPulse: true, sent });
  }
  if (callbackQuery?.data === "tables:now" && callbackQuery.message?.chat?.id != null) {
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const sent = await sendLiveTablesMenu(String(callbackQuery.message.chat.id), null, callbackQuery.message.message_id);
    return res.status(200).json({ ok: true, liveTables: "tables", sent });
  }
  const cashSelection = /^tables:cash:(l\d{1,18}|u\d{1,18}|none):(\d{1,6})$/.exec(String(callbackQuery?.data || ""));
  if (cashSelection && callbackQuery.message?.chat?.id != null) {
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const sent = await sendLiveTables(String(callbackQuery.message.chat.id), null, "cash", callbackQuery.message.message_id, Number(cashSelection[2]), cashSelection[1]);
    return res.status(200).json({ ok: true, liveTables: "cash", scope: cashSelection[1], sent });
  }
  const tablesSelection = /^tables:(cash|tournaments|other|list|online)(?::(\d{1,6}))?$/.exec(String(callbackQuery?.data || ""));
  if (tablesSelection && callbackQuery.message?.chat?.id != null) {
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const mode = tablesSelection[1] === "list" ? "tables" : tablesSelection[1];
    const sent = await sendLiveTables(String(callbackQuery.message.chat.id), null, mode, callbackQuery.message.message_id, Number(tablesSelection[2] || 0));
    return res.status(200).json({ ok: true, liveTables: mode, sent });
  }

  if (String(callbackQuery?.data || "").startsWith("reqadmin:")) {
    const target = String(callbackQuery.message?.chat?.id || "");
    if (target !== "-1004472155269" || !await isTelegramChatAdmin(target, callbackQuery.from?.id)) {
      await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id, text: "Доступно управляющему в группе «Балансы».", show_alert: true });
      return res.status(200).json({ ok: true });
    }
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const [, action, value] = callbackQuery.data.split(":");
    if (action === "review") {
      const rows = await redisPipeline([["GET", `poker21:reconciliation:screen:${value}`]], { context: "reconciliation.screen.read", timeoutMs: 2000 });
      let snapshot;
      try { snapshot = JSON.parse(rows[0]?.result || "null"); } catch (_) {}
      if (!snapshot || snapshot.chatId !== target || Number(snapshot.messageId) !== Number(callbackQuery.message.message_id)) {
        await telegram("sendMessage", { chat_id: target, text: "Сверка устарела. Откройте её заново перед проверкой." });
        return res.status(200).json({ ok: true });
      }
      const timestamp = new Date().toISOString();
      await redisPipeline(snapshot.issues.map(row => ["SET", `poker21:reconciliation:reviewed:${row.key}`, JSON.stringify({ issue: row.issue, reviewedBy: String(callbackQuery.from.id), username: callbackQuery.from.username || "", timestamp, chatId: target }), "NX"]), { context: "reconciliation.review.save", timeoutMs: 3000 });
      const sent = await sendRequisiteManagement(target, "audit", callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, sent });
    }
    const sent = action === "balances" ? await sendAllPaymentBalances(target, null, true) : await sendRequisiteManagement(target, action, callbackQuery.message.message_id, Number(value) || 0, value);
    return res.status(200).json({ ok: true, sent });
  }
  const signalCallback = /^weeklysignal:(view|checked|watch|open):([a-f0-9]{24})$/.exec(String(callbackQuery?.data || ""));
  if (signalCallback) {
    const chatId = String(callbackQuery.message.chat.id);
    const binding = await getPulseBinding(chatId);
    if (!binding) {
      await telegram("answerCallbackQuery", { callback_query_id:callbackQuery.id, text:"Группа не привязана к клубу." });
      return res.status(200).json({ok:true});
    }
    const result = playerHistoryForBinding(binding);
    const review = require("../weekly-recommendations");
    const player = result.attention.find(p => review.token(binding,result,p) === signalCallback[2]);
    if (!player) {
      await telegram("answerCallbackQuery", { callback_query_id:callbackQuery.id, text:"Сигнал устарел. Откройте рекомендации заново." });
      return res.status(200).json({ok:true});
    }
    if (signalCallback[1] !== "view") {
      if (!await isTelegramChatAdmin(chatId,callbackQuery.from?.id)) {
        await telegram("answerCallbackQuery", { callback_query_id:callbackQuery.id, text:"Статус меняют администраторы группы." });
        return res.status(200).json({ok:true});
      }
      await review.save(redisPipeline,chatId,binding,result,signalCallback[2],signalCallback[1],callbackQuery.from.id);
    }
    await telegram("answerCallbackQuery", { callback_query_id:callbackQuery.id });
    await sendWeeklySignal(chatId,binding,result,player,callbackQuery.message.message_id);
    return res.status(200).json({ok:true});
  }
  const movementDetailsCallback = /^playermove:(\d{1,20}):(\d+)$/.exec(String(callbackQuery?.data || ""));
  const movementsCallback = /^playermoves:(\d+)$/.exec(String(callbackQuery?.data || ""));
  if (movementsCallback || movementDetailsCallback) {
    const chatId = String(callbackQuery.message.chat.id);
    const binding = await getPulseBinding(chatId);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id, ...(!binding ? {text:"Группа не привязана к клубу или союзу."} : {}) });
    if (binding) {
      if (movementDetailsCallback) await sendPlayerMovementDetails(chatId,binding,movementDetailsCallback[1],Number(movementDetailsCallback[2]),callbackQuery.message.message_id);
      else await sendPlayerMovements(chatId,binding,Number(movementsCallback[1]),callbackQuery.message.message_id);
    }
    return res.status(200).json({ok:true});
  }
  const exportCallback = /^(?:clubexport):(players|history|main|payment):([a-f0-9]+|all|unknown|\d{4}-\d{2}-\d{2})$/.exec(String(callbackQuery?.data || ""));
  const historyCallback = /^weeklyhistory:(overview|analysis|inactive|first|middle|third|long|older|unknown|single|stopped|risk|growth|contact|key|keyall|stablekey|newkey|support|decline|attention):(\d+)(?::(all|week))?$/.exec(String(callbackQuery?.data || ""));
  if (exportCallback || historyCallback) {
    const chatId = String(callbackQuery.message.chat.id);
    const binding = await getPulseBinding(chatId);
    if (!binding) {
      await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id, text: "Группа не привязана к клубу." });
      return res.status(200).json({ ok: true });
    }
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    if (exportCallback) await sendClubExport(chatId,binding,exportCallback[1],exportCallback[2]);
    else if (historyCallback[1] === "overview") {
      const payload = await weeklySummary(chatId, binding);
      await telegram("editMessageText", { ...payload, message_id: callbackQuery.message.message_id });
    } else await sendPlayerHistory(chatId,binding,historyCallback[1],Number(historyCallback[2]),callbackQuery.message.message_id);
    return res.status(200).json({ ok: true });
  }
  if (callbackQuery?.data === "pulse:weekly") {
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const binding = await getPulseBinding(String(callbackQuery.message.chat.id));
    const payload = await weeklySummary(String(callbackQuery.message.chat.id), binding);
    const sent = await telegram("editMessageText", { ...payload, message_id: callbackQuery.message.message_id });
    return res.status(200).json({ ok: true, sent: Boolean(sent.ok) });
  }
  const weeklyPlayer = /^pulse:weeklyplayer:(\d+)$/.exec(String(callbackQuery?.data || ""));
  if (weeklyPlayer) {
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const chatId = String(callbackQuery.message.chat.id);
    const binding = await getPulseBinding(chatId);
    const period = binding && availableBoundReportPeriods(binding).find(p => insightRowsForBinding(p, binding).some(row => String(row.id) === weeklyPlayer[1]));
    if (!period) return res.status(200).json({ ok: true });
    const send = (method, body) => telegram(method, { ...body, reply_markup: { inline_keyboard: [[{ text: "⬅️ К выводу недели", callback_data: "pulse:weekly" }], [{ text: "↩️ Главное меню", callback_data: "pulse:menu" }]] } });
    const sent = binding.type === "union"
      ? await sendBoundUnionPlayerProfile(chatId, binding, weeklyPlayer[1], period, "", callbackQuery.message.message_id, send)
      : await sendBoundClubPlayerProfile(chatId, binding, weeklyPlayer[1], period, "", callbackQuery.message.message_id, send);
    return res.status(200).json({ ok: true, sent });
  }
  const finishInput = /^input:finish:(\d+)$/.exec(String(callbackQuery?.data || ""));
  if (finishInput && finishInput[1] !== String(callbackQuery.from?.id)) {
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id, text: "Это ввод другого пользователя." });
    return res.status(200).json({ ok: true });
  }
  if (callbackQuery?.message && (finishInput || ["pulse:menu", "pulse:players", "pulse:unionclubs", "paymenu:list"].includes(callbackQuery.data)) && isRedisConfigured()) {
    const inputChat = String(callbackQuery.message.chat.id);
    const user = String(callbackQuery.from.id);
    await redisPipeline([
      ["DEL", playerSearchPendingKey(inputChat, user), unionClubSearchKey(inputChat, user), paymentPlacementMessageKey(inputChat, user)],
      ["EVAL", "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0", "1", paymentDetailsPlacementKey(inputChat), user],
    ], { context: "input.finish", timeoutMs: 2000 });
  }
  if (finishInput) {
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    await telegram("editMessageText", { chat_id: callbackQuery.message.chat.id, message_id: callbackQuery.message.message_id,
      text: "Ввод завершён. Можно писать обычные сообщения.", reply_markup: { inline_keyboard: [[{ text: "⬅️ Назад", callback_data: "paymenu:list" }], [{ text: "↩️ Главное меню", callback_data: "pulse:menu" }]] } });
    return res.status(200).json({ ok: true });
  }
  if (callbackQuery?.data === "requisites:merge") {
    const chatId = String(callbackQuery.message?.chat?.id || "");
    if (chatId !== "-1004472155269" || !await isTelegramChatAdmin(chatId, callbackQuery.from?.id)) {
      await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id, text: "Доступно только администратору группы «Балансы».", show_alert: true });
      return res.status(200).json({ ok: true, forbidden: true });
    }
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const actor = callbackQuery.from.username ? `@${callbackQuery.from.username}` : String(callbackQuery.from.id);
    const result = await mergeRequisiteBalances(`${chatId}:${callbackQuery.message.message_id}`, actor);
    await telegram("editMessageText", {
      chat_id: chatId, message_id: callbackQuery.message.message_id,
      text: result ? `Балансы перенесены в основные с сохранением знака.\nСчетов: ${result.count}.\nИтого перенесено: ${formatRake(result.cents / 100)} ₽.\nБалансы реквизитов обнулены, история сохранена.\nОбновить список: /баланс реквизиты` : "❗ Не удалось подтвердить перенос. Проверьте балансы и повторите попытку.",
      reply_markup: { inline_keyboard: [] },
    });
    return res.status(200).json({ ok: true, merged: Boolean(result) });
  }
  const finishPlayerSearch = /^pulse:search:finish:(\d+)$/.exec(String(callbackQuery?.data || ""));
  if (finishPlayerSearch && callbackQuery?.message?.chat?.id != null) {
    if (String(callbackQuery.from?.id) !== finishPlayerSearch[1]) {
      await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id, text: "Это поиск другого пользователя." });
      return res.status(200).json({ ok: true, forbidden: true });
    }
    if (isRedisConfigured()) {
      await redisPipeline([["DEL", playerSearchPendingKey(callbackQuery.message.chat.id, callbackQuery.from.id)]], {
        context: "telegram-report.player-search.finish-button", timeoutMs: 2000,
      });
    }
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id, text: "Поиск завершён" });
    const sent = await telegram("editMessageText", {
      chat_id: callbackQuery.message.chat.id,
      message_id: callbackQuery.message.message_id,
      text: "Поиск завершён. Теперь можно писать обычные сообщения.",
      reply_markup: { inline_keyboard: [] },
    });
    return res.status(200).json({ ok: true, playerSearch: false, finished: true, sent: Boolean(sent.ok) });
  }
  if (callbackQuery?.data === "pulse:player:activity" && callbackQuery.message?.chat?.id != null) {
    const chatId = String(callbackQuery.message.chat.id);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const binding = await getPulseBinding(chatId);
    const periods = binding ? availableBoundReportPeriods(binding) : [];
    const sent = binding ? await sendPulsePlayerTops(chatId, binding, "activity", periods.slice(0, 1), 1n, callbackQuery.message.message_id) : false;
    return res.status(200).json({ ok: true, boundActivity: Boolean(binding), sent });
  }
  if (update.callback_query && !callbackQuery) {
    await telegram("answerCallbackQuery", { callback_query_id: update.callback_query.id, text: "Не удалось открыть раздел. Попробуйте ещё раз." });
    return res.status(200).json({ ok: true, pulseWorkspace: false });
  }
  const balanceCallback = callbackQuery ? String(callbackQuery.data || "").match(/^balance:(op|apply):(add|subtract)(?::(rub|usd))?:(\d+)$/) : null;
  const paymentNotificationCallback = callbackQuery ? String(callbackQuery.data || "").match(/^paynotify:set:(under5000|from5000|all|off)$/) : null;
  const paymentCallback = callbackQuery ? String(callbackQuery.data || "").match(/^payreq:(view|list|remove|take|paid|cancel|confirm|reject):([A-Za-z0-9_-]+)$/) : null;
  const paymentMenuCallback = callbackQuery ? String(callbackQuery.data || "").match(/^paymenu:(list|place|remove|notify)$/) : null;
  const clubInsightCallback = callbackQuery ? String(callbackQuery.data || "").match(/^clubinsight:(new|sleeping|sleeping2|returned|stable)$/) : null;
  const pulseInsightCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:insight:(new|sleeping|sleeping2|returned|stable)$/) : null;
  const pulseCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:(week|month)$/) : null;
  const pulseMenuCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:(menu|analytics|dynamics|players|totals|reports|clubs|schedule|balance|calculations)$/) : null;
  const pulsePlayerCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:player:(rake|plus|minus)(?::(\d{1,2}))?$/) : null;
  const pulsePlayerPeriodCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:players:period:(\d{1,2})$/) : null;
  const pulsePlayerSelectCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:player:select:(activity|rake|plus|minus):([0-9a-f]+)$/) : null;
  const pulsePlayerToggleCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:players:toggle:(\d{1,2}):(none|activity|rake|plus|minus):([0-9a-f]+)$/) : null;
  const pulsePlayerSearchCallback = callbackQuery && String(callbackQuery.data || "") === "pulse:player:search";
  const pulseTotalCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:total:(choose|month|all|union)$/) : null;
  const pulseWeeksCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:total:weeks:(\d{1,2})$/) : null;
  const pulseWeeksToggleCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:total:toggle:(\d{1,2}):([0-9a-f]+)$/) : null;
  const pulseWeeksApplyCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:total:apply:([0-9a-f]+)$/) : null;
  const pulseUnionRakeCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:unionrake:(open|toggle|page)(?::(\d{1,2}):([0-9a-f]+))?$/) : null;
  const pulseUnionClubsCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:unionclubs:(list|info)$/) : null;
  const pulseUnionClubsSelectCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:unionclubs:select:(list|rake|plus|minus):([0-9a-f]+)(?::(\d{1,4}))?$/) : null;
  const pulseUnionClubsToggleCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:unionclubs:toggle:(\d{1,2}):(none|list|rake|plus|minus):([0-9a-f]+)$/) : null;
  const pulseUnionClubTopCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:unionclubs:top:(rake|plus|minus)$/) : null;
  const pulseUnionClubInfoCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:unionclubs:club:(\d+)(?::([0-9a-f]+))?$/) : null;
  const pulseUnionClubInfoToggleCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:unionclubs:infotoggle:(\d{1,2}):(\d+):([0-9a-f]+)$/) : null;
  const pulseUnionClubSearchCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:unionclubs:search:([0-9a-f]+)$/) : null;
  const globalClubCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:globalclub:(\d+)$/) : null;
  const pulseScheduleViewCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:schedule:(today|all)$/) : null;
  const pulseAnalysisCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:analysis(?::(overview|core|cohorts))?(?::c:(\d+))?$/) : null;
  const pulseAnalysisListCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:analysis:list:(inactive|recent|dormant|oneweek|returned|new|core|stable|stars|risk|support):(\d{1,3})(?::c:(\d+))?$/) : null;
  const pulseAnalysisCohortCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:analysis:cohort:(\d{1,3}):(\d{1,3})(?::c:(\d+))?$/) : null;
  const pulseAnalysisScopeCallback = callbackQuery ? String(callbackQuery.data || "").match(/^pulse:analysis:scope:(union|club)(?::(\d+))?$/) : null;
  const pulseAnalysisClubsCallback = callbackQuery && String(callbackQuery.data || "") === "pulse:analysis:clubs";
  const reportsPeriodCallback = callbackQuery ? String(callbackQuery.data || "").match(/^reports:period:(\d{1,2})$/) : null;
  const balanceMenuCallback = callbackQuery ? String(callbackQuery.data || "").match(/^balmenu:(?:(main|payment):)?(show|history|current-week|set|add|subtract|transfers:\d{1,6}|weeks:\d+|week:(?:\d{4}-\d{2}-\d{2}|unknown):\d+)$/) : null;
  const scheduleBannersCallback = callbackQuery ? String(callbackQuery.data || "").match(/^schedule:banners(?::(square|story|landscape):([1-9]\d?))?$/) : null;
  const scheduleBannersFormatCallback = callbackQuery ? String(callbackQuery.data || "").match(/^schedule:banners:format:(square|story|landscape):(mon|tue|wed|thu|fri|sat|sun|leaderboard|month3000|highhand)$/) : null;
  const scheduleBannersAllCallback = callbackQuery ? String(callbackQuery.data || "").match(/^schedule:banners:all:(square|story):(mon|tue|wed|thu|fri|sat|sun|leaderboard|month3000|highhand)$/) : null;
  const scheduleViewCallback = callbackQuery ? String(callbackQuery.data || "").match(/^schedule:view:(today|all)$/) : null;
  const scheduleCallback = callbackQuery ? String(callbackQuery.data || "").match(/^schedule:(add|edit|delete)(?::(?:(group):(month|day|daily)|([A-Za-z0-9_-]+)))?$/) : null;
  if (callbackQuery?.data === "schedule:banners:close" && callbackQuery?.message?.chat?.id != null) {
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    if (!isBannerChat(callbackQuery.message.chat)) return res.status(200).json({ ok: true, scheduleBanners: false });
    const chatId = String(callbackQuery.message.chat.id);
    const sent = callbackQuery.message.photo?.length
      ? await telegram("deleteMessage", { chat_id: chatId, message_id: callbackQuery.message.message_id })
      : await sendPublicPulseMenu(chatId, null, callbackQuery.message.message_id);
    if (sent?.ok && callbackQuery.message.photo?.length && isRedisConfigured()) {
      await redisPipeline([["DEL", bannerIdleKey(chatId, callbackQuery.message.message_id)]], { context: "banner-idle.manual-close" });
    }
    return res.status(200).json({ ok: true, scheduleBanners: true, sent: Boolean(sent?.ok || sent === true) });
  }
  if (scheduleBannersAllCallback && callbackQuery?.message?.chat?.id != null) {
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    if (!isBannerChat(callbackQuery.message.chat)) return res.status(200).json({ ok: true, scheduleBanners: false });
    const sent = await sendScheduleBannerDay(String(callbackQuery.message.chat.id), scheduleBannersAllCallback[1], scheduleBannersAllCallback[2]);
    return res.status(200).json({ ok: true, scheduleBanners: true, sent });
  }
  if ((scheduleBannersCallback || scheduleBannersFormatCallback) && callbackQuery?.message?.chat?.id != null) {
    const actorChatId = String(callbackQuery.message.chat.id);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    if (!isBannerChat(callbackQuery.message.chat)) return res.status(200).json({ ok: true, scheduleBanners: false });
    const selection = scheduleBannerCallbackSelection(scheduleBannersCallback, scheduleBannersFormatCallback, callbackQuery.message.caption);
    const sent = await showScheduleBanners(actorChatId, callbackQuery.message.message_id,
      selection.page, selection.isPhoto, selection.format);
    return res.status(200).json({ ok: true, scheduleBanners: true, sent });
  }
  if (scheduleViewCallback && callbackQuery?.message?.chat?.id != null) {
    const actorChatId = String(callbackQuery.message.chat.id);
    const viewMode = scheduleViewCallback[1];
    const publicScheduleChat = isPublicScheduleChat(callbackQuery.message.chat);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const isPhoto = Boolean(callbackQuery.message.photo?.length);
    const sent = await sendTournamentSchedule(
      actorChatId,
      null,
      publicScheduleChat ? ANTIREG_REPORT_CHAT_ID : actorChatId,
      viewMode,
      isPhoto ? null : callbackQuery.message.message_id,
      false,
      publicScheduleChat,
    );
    if (sent && isPhoto) await telegram("deleteMessage", { chat_id: actorChatId, message_id: callbackQuery.message.message_id });
    return res.status(200).json({ ok: true, schedule: true, viewMode, sent });
  }
  if (clubInsightCallback && callbackQuery?.message?.chat?.id != null) {
    const actorChatId = String(callbackQuery.message.chat.id);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const binding = await getPulseBinding(actorChatId);
    if (!binding) {
      const sent = await telegram("sendMessage", { chat_id: actorChatId, text: "Сначала привяжите эту группу к клубу или союзу." });
      return res.status(200).json({ ok: true, clubInsight: false, unbound: true, sent: Boolean(sent.ok) });
    }
    const kind = clubInsightCallback[1];
    const sent = await sendInsightPlayers(actorChatId, binding, kind, callbackQuery.message.message_id);
    return res.status(200).json({ ok: true, clubInsight: kind, sent });
  }
  const playerPeriod = callbackQuery?.data?.match(/^pp:(pick|toggle|apply|all):(\d+):([0-9a-f]+)(?::(\d+))?$/);
  if (playerPeriod && callbackQuery?.message?.chat?.id != null) {
    const chat = String(callbackQuery.message.chat.id);
    const binding = await getPulseBinding(chat);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    if (!binding) return res.status(200).json({ok:true, unbound:true});
    const periods = availableBoundReportPeriods(binding);
    let mask = BigInt('0x' + playerPeriod[3]) & ((1n << BigInt(periods.length)) - 1n);
    if (playerPeriod[1] === 'all') mask = (1n << BigInt(periods.length)) - 1n;
    if (playerPeriod[1] === 'toggle' && Number(playerPeriod[4]) < periods.length) mask ^= 1n << BigInt(playerPeriod[4]);
    const sender = playerSearchSender({chat: callbackQuery.message.chat, from: callbackQuery.from});
    if (mask) {
      if (isRedisConfigured()) await redisPipeline([['SET', playerPeriodPreferenceKey(chat, callbackQuery.from.id), JSON.stringify({
        all: mask === (1n << BigInt(periods.length)) - 1n,
        dates: periods.filter((_,i) => mask & (1n << BigInt(i))).map(p => `${p.startDate}:${p.endDate}`),
      })]], {context:'player-period.save', timeoutMs:2000});
      const sent = await sendAllTimePlayer(chat, binding, playerPeriod[2], sender, callbackQuery.message.message_id, null, '', mask);
      return res.status(200).json({ok:true, sent});
    }
    await sender('editMessageText', {chat_id:chat, message_id:callbackQuery.message.message_id, text:'📅 Выберите хотя бы одну неделю — данные игрока обновятся автоматически.', reply_markup:playerPeriodKeyboard(binding, playerPeriod[2], mask)});
    return res.status(200).json({ok:true, playerPeriod:true});
  }
  if (pulsePlayerSearchCallback && callbackQuery?.message?.chat?.id != null) {
    const actorChatId = String(callbackQuery.message.chat.id);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const binding = await getPulseBinding(actorChatId);
    if (!binding) {
      const sent = await telegram("sendMessage", { chat_id: actorChatId, text: "Сначала привяжите эту группу к клубу или союзу." });
      return res.status(200).json({ ok: true, playerSearch: false, unbound: true, sent: Boolean(sent.ok) });
    }
    const sent = await telegram("sendMessage", {
      chat_id: actorChatId,
      text: "🔎 <b>Поиск игрока</b>\n\nВведите ID или примерный ник игрока. В карточке игрока можно выбрать одну или несколько отчётных недель. Можно отправлять несколько запросов подряд без цитирования.\n\nПоиск активен 10 минут. Для выхода — /пульс.",
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "✅ Завершить", callback_data: `pulse:search:finish:${callbackQuery.from.id}` }]] },
    });
    if (sent.ok && isRedisConfigured()) {
      await redisPipeline([["SET", playerSearchPendingKey(actorChatId, callbackQuery.from.id), String(sent.result?.message_id || 1), "EX", 600]], {
        context: "telegram-report.player-search.pending", timeoutMs: 2000,
      });
    }
    return res.status(200).json({ ok: true, playerSearch: true, prompt: true, sent: Boolean(sent.ok) });
  }
  if (pulseInsightCallback && callbackQuery?.message?.chat?.id != null) {
    const actorChatId = String(callbackQuery.message.chat.id);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const binding = await getPulseBinding(actorChatId);
    if (!binding) {
      const sent = await telegram("sendMessage", { chat_id: actorChatId, text: "Сначала привяжите эту группу к клубу или союзу." });
      return res.status(200).json({ ok: true, pulseInsight: false, unbound: true, sent: Boolean(sent.ok) });
    }
    const kind = pulseInsightCallback[1];
    const sent = await sendInsightPlayers(actorChatId, binding, kind, callbackQuery.message.message_id, true);
    return res.status(200).json({ ok: true, pulseInsight: kind, sent });
  }
  if (pulseUnionClubSearchCallback && callbackQuery?.message?.chat?.id != null) {
    const actorChatId = String(callbackQuery.message.chat.id);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const binding = await getPulseBinding(actorChatId);
    if (!binding || binding.type !== "union") {
      const sent = await telegram("sendMessage", { chat_id: actorChatId, text: "Поиск клуба доступен в группе, привязанной к союзу." });
      return res.status(200).json({ ok: true, unionClubSearch: false, sent: Boolean(sent.ok) });
    }
    const prompt = await telegram("sendMessage", {
      chat_id: actorChatId,
      text: "🔎 <b>Поиск клуба</b>\n\nВведите название клуба или его ID:",
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "✅ Завершить", callback_data: `input:finish:${callbackQuery.from.id}` }]] },
    });
    const promptMessageId = Number(prompt?.result?.message_id || 0);
    if (promptMessageId && isRedisConfigured()) {
      await redisPipeline([["SET", unionClubSearchKey(actorChatId, callbackQuery.from?.id), JSON.stringify({
        mask: pulseUnionClubSearchCallback[1],
        promptMessageId,
        global: isAntiregReportChat(actorChatId),
      }), "EX", "600"]], { context: "telegram-report.union-club-search.set", timeoutMs: 2000 });
    }
    return res.status(200).json({ ok: true, unionClubSearch: true, prompt: true, sent: Boolean(prompt.ok) });
  }
  if (globalClubCallback && callbackQuery?.message?.chat?.id != null) {
    const actorChatId = String(callbackQuery.message.chat.id);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    if (!isAntiregReportChat(actorChatId)) {
      return res.status(200).json({ ok: true, globalClub: false, forbidden: true });
    }
    const sent = await sendGlobalClubProfile(actorChatId, callbackQuery.message.message_id, globalClubCallback[1]);
    return res.status(200).json({ ok: true, globalClub: true, clubId: globalClubCallback[1], sent });
  }
  if (reportsPeriodCallback && callbackQuery?.message?.chat?.id != null) {
    const actorChatId = String(callbackQuery.message.chat.id);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const binding = await getPulseBinding(actorChatId);
    if (!binding) {
      const sent = await telegram("sendMessage", { chat_id: actorChatId, text: "Сначала привяжите эту группу к клубу или союзу." });
      return res.status(200).json({ ok: true, reports: false, unbound: true, sent: Boolean(sent.ok) });
    }
    const periods = availableBoundReportPeriods(binding);
    const selectedPeriod = periods[Number(reportsPeriodCallback[1])];
    if (!selectedPeriod) {
      const sent = await sendBoundReportsMenu(actorChatId, binding, null, callbackQuery.message.photo?.length ? callbackQuery.message.message_id : null);
      return res.status(200).json({ ok: true, reports: false, unavailable: true, sent });
    }
    const canEditReport = Boolean(callbackQuery.message.photo?.length)
      || (binding.type === "union" && String(binding.leagueId) === "184691");
    const sent = await sendCurrentBoundClub(actorChatId, binding, selectedPeriod, {
      editMessageId: canEditReport ? callbackQuery.message.message_id : null,
      periodIndex: Number(reportsPeriodCallback[1]),
      periods,
    });
    return res.status(200).json({ ok: true, reports: true, period: selectedPeriod.endDate, sent });
  }
  if (balanceMenuCallback && callbackQuery?.message?.chat?.id != null) {
    const actorChatId = String(callbackQuery.message.chat.id);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const binding = await getPulseBinding(actorChatId);
    if (!binding) {
      const sent = await telegram("sendMessage", { chat_id: actorChatId, text: "Сначала привяжите эту группу к клубу или союзу." });
      return res.status(200).json({ ok: true, balanceMenu: false, unbound: true, sent: Boolean(sent.ok) });
    }
    const [, account, action] = balanceMenuCallback;
    if(action.startsWith('transfers:')){
      const sent=await sendChatTransfers(actorChatId,binding,callbackQuery.message.message_id,Number(action.split(':')[1]));
      return res.status(200).json({ok:true,balanceMenu:'transfers',sent});
    }
    if(action==='current-week'){
      const week=balanceHistoryWeek(new Date());
      const sent=await sendChatBalanceHistory(actorChatId,binding,null,week,0,account);
      return res.status(200).json({ok:true,balanceMenu:action,sent});
    }
    if (action === "show") {
      const sent = await sendChatBalance(actorChatId, binding, callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, balanceMenu: action, sent });
    }
    if (action === "history" || action.startsWith("week")) {
      const parts = action.split(":");
      const sent = await sendChatBalanceHistory(actorChatId, binding, callbackQuery.message.message_id, parts[0] === "week" ? parts[1] : null, Number(parts.at(-1)) || 0, account);
      return res.status(200).json({ ok: true, balanceMenu: action, sent });
    }
    const instructions = {
      set: ["<b>Установить баланс</b>", "Отправьте команду с новой суммой:", "<code>/баланс 300р, 40$</code>"],
      add: ["<b>Пополнить баланс</b>", "Отправьте команду с плюсом:", "<code>/баланс +500р</code> или <code>/баланс +50$</code>"],
      subtract: ["<b>Списать с баланса</b>", "Отправьте команду с минусом:", "<code>/баланс -500р</code> или <code>/баланс -50$</code>"],
    }[action];
    const edited = await telegram("editMessageText", {
      chat_id: actorChatId,
      message_id: callbackQuery.message.message_id,
      text: [...instructions, "", "Изменять баланс может только администратор группы."].join("\n"),
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "⬅️ Баланс", callback_data: "balmenu:show" }]] },
    });
    return res.status(200).json({ ok: true, balanceMenu: action, sent: Boolean(edited.ok) });
  }
  if (pulseCallback && callbackQuery?.message?.chat?.id != null) {
    const actorChatId = String(callbackQuery.message.chat.id);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const binding = await getPulseBinding(actorChatId);
    if (!binding) {
      const sent = await telegram("sendMessage", { chat_id: actorChatId, text: "Сначала привяжите эту группу к клубу или союзу." });
      return res.status(200).json({ ok: true, pulse: false, unbound: true, sent: Boolean(sent.ok) });
    }
    const mode = pulseCallback[1];
    const sent = await sendBindingPulse(actorChatId, binding, null, mode, callbackQuery.message.message_id);
    return res.status(200).json({ ok: true, pulse: mode, sent });
  }
  if ((pulseUnionRakeCallback || pulseMenuCallback || pulsePlayerCallback || pulsePlayerPeriodCallback || pulsePlayerSelectCallback || pulsePlayerToggleCallback || pulseTotalCallback || pulseWeeksCallback || pulseWeeksToggleCallback || pulseWeeksApplyCallback || pulseUnionClubsCallback || pulseUnionClubsSelectCallback || pulseUnionClubsToggleCallback || pulseUnionClubTopCallback || pulseUnionClubInfoCallback || pulseUnionClubInfoToggleCallback || pulseScheduleViewCallback || pulseAnalysisCallback || pulseAnalysisListCallback || pulseAnalysisCohortCallback || pulseAnalysisScopeCallback || pulseAnalysisClubsCallback) && callbackQuery?.message?.chat?.id != null) {
    const actorChatId = String(callbackQuery.message.chat.id);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const binding = await getPulseBinding(actorChatId);
    if (!binding) {
      const sent = await telegram("sendMessage", { chat_id: actorChatId, text: "Сначала привяжите эту группу к клубу или союзу." });
      return res.status(200).json({ ok: true, pulse: false, unbound: true, sent: Boolean(sent.ok) });
    }
    if (pulseAnalysisCallback || pulseAnalysisListCallback || pulseAnalysisCohortCallback || pulseAnalysisScopeCallback || pulseAnalysisClubsCallback) {
      if (pulseAnalysisClubsCallback) {
        const sent = binding.type === "union"
          ? await sendUnionAnalysisClubsMenu(actorChatId, binding, callbackQuery.message.message_id)
          : await sendClubAnalysisMenu(actorChatId, binding, callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseAnalysis: "clubs", sent });
      }
      if (pulseAnalysisScopeCallback) {
        const scoped = pulseAnalysisScopeCallback[1] === "club"
          ? unionAnalysisClubBinding(binding, pulseAnalysisScopeCallback[2])
          : binding;
        const sent = scoped
          ? await sendClubAnalysisMenu(actorChatId, scoped, callbackQuery.message.message_id)
          : await sendUnionAnalysisClubsMenu(actorChatId, binding, callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseAnalysis: "scope", scope: pulseAnalysisScopeCallback[1], sent });
      }
      const scopedClubId = pulseAnalysisListCallback?.[3] || pulseAnalysisCohortCallback?.[3] || pulseAnalysisCallback?.[2];
      const analysisBinding = scopedClubId && binding.type === "union"
        ? unionAnalysisClubBinding(binding, scopedClubId)
        : binding;
      if (!analysisBinding) {
        const sent = await sendUnionAnalysisClubsMenu(actorChatId, binding, callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseAnalysis: false, missingClub: true, sent });
      }
      if (pulseAnalysisListCallback) {
        const sent = await sendClubAnalysisList(actorChatId, analysisBinding, pulseAnalysisListCallback[1], Number(pulseAnalysisListCallback[2]), callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseAnalysis: pulseAnalysisListCallback[1], page: Number(pulseAnalysisListCallback[2]), sent });
      }
      if (pulseAnalysisCohortCallback) {
        const sent = await sendClubCohortList(actorChatId, analysisBinding, Number(pulseAnalysisCohortCallback[1]), Number(pulseAnalysisCohortCallback[2]), callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseAnalysis: "cohort", cohort: Number(pulseAnalysisCohortCallback[1]), page: Number(pulseAnalysisCohortCallback[2]), sent });
      }
      const section = pulseAnalysisCallback[1] || "menu";
      if (section === "menu" && binding.type === "union" && !scopedClubId) {
        const sent = await sendUnionAnalysisScopeMenu(actorChatId, binding, callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseAnalysis: "scope-menu", sent });
      }
      const sent = section === "overview"
        ? await sendClubAnalysisOverview(actorChatId, analysisBinding, callbackQuery.message.message_id)
        : section === "core"
          ? await sendClubCore(actorChatId, analysisBinding, callbackQuery.message.message_id)
          : section === "cohorts"
            ? await sendClubCohortsMenu(actorChatId, analysisBinding, callbackQuery.message.message_id)
          : await sendClubAnalysisMenu(actorChatId, analysisBinding, callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, pulseAnalysis: section, sent });
    }
    if (pulseMenuCallback) {
      const section = pulseMenuCallback[1];
      if (section === "menu") {
        const hasPhoto = Boolean(callbackQuery.message.photo?.length);
        const sent = await sendPulseMainMenu(actorChatId, binding, null, callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseMenu: section, sent });
      }
      if (section === "dynamics") {
        const sent = await sendPulseDynamicsMenu(actorChatId, binding, callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseMenu: section, sent });
      }
      if (section === "analytics") {
        const sent = await sendPlayerHistory(actorChatId, binding, "analysis", 0, callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseMenu: section, sent });
      }
      if (section === "clubs") {
        const sent = binding.type === "union"
          ? await sendPulseUnionClubsMenu(actorChatId, binding, callbackQuery.message.message_id)
          : await sendPulseMainMenu(actorChatId, binding, null, callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseMenu: section, sent });
      }
      if (section === "schedule") {
        const sent = await sendPulseScheduleMenu(actorChatId, binding, callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseMenu: section, sent });
      }
      if (section === "balance") {
        const sent = await sendChatBalance(actorChatId, binding, callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseMenu: section, sent });
      }
      if (section === "calculations") {
        const sent = binding.system && String(binding.leagueId) === "184691"
          ? await sendPulseCalculationsMenu(actorChatId, callbackQuery.message.message_id)
          : await sendPulseMainMenu(actorChatId, binding, null, callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseMenu: section, sent });
      }
      if (section === "reports") {
        const sent = binding.system && String(binding.leagueId) === "184691"
          ? await sendBoundReportsMenu(actorChatId, binding, null, callbackQuery.message.message_id)
          : await sendPulseMainMenu(actorChatId, binding, null, callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseMenu: section, sent });
      }
      if (section === "totals") {
        const hasPhoto = Boolean(callbackQuery.message.photo?.length);
        if (hasPhoto) {
          const sent = await telegram("editMessageCaption", {
            chat_id: actorChatId,
            message_id: callbackQuery.message.message_id,
            caption: `📊 <b>Отчёты — ${escapeTelegramHtml(binding.type === "union" ? binding.league : binding.club)}</b>\n\nКакой период показать?`,
            parse_mode: "HTML",
            reply_markup: pulseTotalsKeyboard(binding),
          });
          return res.status(200).json({ ok: true, pulseMenu: section, sent: Boolean(sent.ok) });
        }
        const sent = await sendPulseSubmenu(actorChatId, binding, section, callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseMenu: section, sent });
      }
      const sent = await sendPulseSubmenu(actorChatId, binding, section, callbackQuery.message.message_id, "", 1n, Boolean(callbackQuery.message.photo?.length));
      return res.status(200).json({ ok: true, pulseMenu: section, sent });
    }
    if (pulseUnionRakeCallback) {
      if (!binding.system || String(binding.leagueId) !== "184691") {
        return res.status(200).json({ ok: true, forbidden: true });
      }
      const periods = unionRakePeriods();
      const allowedMask = periods.length ? (1n << BigInt(periods.length)) - 1n : 0n;
      let mask = pulseUnionRakeCallback[1] === "open" ? 1n : BigInt(`0x${pulseUnionRakeCallback[3] || "1"}`) & allowedMask;
      if (pulseUnionRakeCallback[1] === "toggle") {
        const index = Number(pulseUnionRakeCallback[2]);
        if (index >= 0 && index < periods.length) {
          const toggled = mask ^ (1n << BigInt(index));
          if (toggled) mask = toggled;
        }
      }
      const sent = await sendPulseUnionRake(actorChatId, callbackQuery.message.message_id, mask, pulseUnionRakeCallback[1] === "page" ? Number(pulseUnionRakeCallback[2]) : 0);
      return res.status(200).json({ ok: true, pulseUnionRake: true, sent });
    }
    if (binding.type === "union" && pulseUnionClubsCallback) {
      if (pulseUnionClubsCallback[1] === "info") {
        const sent = await sendPulseUnionClubInfoMenu(actorChatId, binding, callbackQuery.message.message_id);
        return res.status(200).json({ ok: true, pulseUnionClubs: "info", sent });
      }
      const periods = availableBoundReportPeriods(binding).filter((period) => period.leaguePlayerTops);
      const sent = await sendPulseUnionClubStats(actorChatId, binding, "list", periods.slice(0, 1), 1n, callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, pulseUnionClubs: "list", sent });
    }
    if (binding.type === "union" && (pulseUnionClubsSelectCallback || pulseUnionClubsToggleCallback)) {
      const periods = availableBoundReportPeriods(binding).filter((period) => period.leaguePlayerTops);
      const allowedMask = periods.length ? (1n << BigInt(periods.length)) - 1n : 0n;
      const match = pulseUnionClubsSelectCallback || pulseUnionClubsToggleCallback;
      const metric = pulseUnionClubsSelectCallback ? match[1] : match[2] === "none" ? "" : match[2];
      let mask = BigInt(`0x${pulseUnionClubsSelectCallback ? match[2] : match[3]}`) & allowedMask;
      if (pulseUnionClubsToggleCallback) {
        const index = Number(match[1]);
        if (index >= 0 && index < periods.length) {
          const toggled = mask ^ (1n << BigInt(index));
          if (toggled) mask = toggled;
        }
      }
      if (!mask && periods.length) mask = 1n;
      const selectedPeriods = periods.filter((_, index) => (mask & (1n << BigInt(index))) !== 0n);
      const sent = metric
        ? await sendPulseUnionClubStats(actorChatId, binding, metric, selectedPeriods, mask, callbackQuery.message.message_id, null, Number(pulseUnionClubsSelectCallback?.[3] || 0))
        : await sendPulseUnionClubsMenu(actorChatId, binding, callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, pulseUnionClubs: metric || "period", selectedPeriods: selectedPeriods.length, sent });
    }
    if (binding.type === "union" && pulseUnionClubTopCallback) {
      const type = { rake: "рейк", plus: "плюс", minus: "минус" }[pulseUnionClubTopCallback[1]];
      const sent = await sendBoundUnionClubTop(actorChatId, binding, type, latestUnionData, callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, pulseUnionClubs: "top", type, sent });
    }
    if (binding.type === "union" && pulseUnionClubInfoCallback) {
      const periods = availableBoundReportPeriods(binding).filter((period) => period.leaguePlayerTops);
      const allowedMask = periods.length ? (1n << BigInt(periods.length)) - 1n : 0n;
      let mask = BigInt(`0x${pulseUnionClubInfoCallback[2] || "1"}`) & allowedMask;
      if (!mask && periods.length) mask = 1n;
      const selectedPeriods = periods.filter((_, index) => (mask & (1n << BigInt(index))) !== 0n);
      const sent = await sendPulseUnionClubInfo(actorChatId, binding, pulseUnionClubInfoCallback[1], selectedPeriods, mask, callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, pulseUnionClubs: "club", clubId: pulseUnionClubInfoCallback[1], sent });
    }
    if (binding.type === "union" && pulseUnionClubInfoToggleCallback) {
      const periods = availableBoundReportPeriods(binding).filter((period) => period.leaguePlayerTops);
      const allowedMask = periods.length ? (1n << BigInt(periods.length)) - 1n : 0n;
      const index = Number(pulseUnionClubInfoToggleCallback[1]);
      const clubId = pulseUnionClubInfoToggleCallback[2];
      let mask = BigInt(`0x${pulseUnionClubInfoToggleCallback[3]}`) & allowedMask;
      if (index >= 0 && index < periods.length) {
        const toggled = mask ^ (1n << BigInt(index));
        if (toggled) mask = toggled;
      }
      if (!mask && periods.length) mask = 1n;
      const selectedPeriods = periods.filter((_, periodIndex) => (mask & (1n << BigInt(periodIndex))) !== 0n);
      const sent = clubId === "0"
        ? await sendPulseUnionClubInfoMenu(actorChatId, binding, callbackQuery.message.message_id, periods[0] || latestUnionData)
        : await sendPulseUnionClubInfo(actorChatId, binding, clubId, selectedPeriods, mask, callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, pulseUnionClubs: "club-period", clubId, selectedPeriods: selectedPeriods.length, sent });
    }
    if (pulseScheduleViewCallback) {
      const sent = await sendTournamentSchedule(
        actorChatId,
        null,
        ANTIREG_REPORT_CHAT_ID,
        pulseScheduleViewCallback[1],
        callbackQuery.message.message_id,
        true,
      );
      return res.status(200).json({ ok: true, pulseSchedule: pulseScheduleViewCallback[1], sent });
    }
    if (pulsePlayerCallback) {
      const type = { rake: "рейк", plus: "плюс", minus: "минус" }[pulsePlayerCallback[1]];
      const periods = availableBoundReportPeriods(binding);
      const periodIndex = Math.min(Number(pulsePlayerCallback[2] || 0), Math.max(0, periods.length - 1));
      const periodData = periods[periodIndex] || latestUnionData;
      const sent = binding.type === "union"
        ? await sendBoundUnionPlayerTops(actorChatId, binding, type, periodData, callbackQuery.message.message_id, periodIndex)
        : await sendBoundClubPlayerTops(actorChatId, binding, type, periodData, callbackQuery.message.message_id, periodIndex);
      return res.status(200).json({ ok: true, pulsePlayers: type, sent });
    }
    if (pulsePlayerSelectCallback) {
      const periods = availableBoundReportPeriods(binding);
      const allowedMask = periods.length ? (1n << BigInt(periods.length)) - 1n : 0n;
      let mask = BigInt(`0x${pulsePlayerSelectCallback[2]}`) & allowedMask;
      if (!mask && periods.length) mask = 1n;
      const selectedPeriods = periods.filter((_, index) => (mask & (1n << BigInt(index))) !== 0n);
      const metric = pulsePlayerSelectCallback[1];
      const sent = await sendPulsePlayerTops(actorChatId, binding, metric, selectedPeriods, mask, callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, pulsePlayers: metric, selectedPeriods: selectedPeriods.length, sent });
    }
    if (pulsePlayerToggleCallback) {
      const periods = availableBoundReportPeriods(binding);
      const index = Number(pulsePlayerToggleCallback[1]);
      const metric = pulsePlayerToggleCallback[2] === "none" ? "rake" : pulsePlayerToggleCallback[2];
      const allowedMask = periods.length ? (1n << BigInt(periods.length)) - 1n : 0n;
      let mask = BigInt(`0x${pulsePlayerToggleCallback[3]}`) & allowedMask;
      if (index >= 0 && index < periods.length) {
        const toggled = mask ^ (1n << BigInt(index));
        if (toggled) mask = toggled;
      }
      const selectedPeriods = periods.filter((_, periodIndex) => (mask & (1n << BigInt(periodIndex))) !== 0n);
      const sent = metric
        ? await sendPulsePlayerTops(actorChatId, binding, metric, selectedPeriods, mask, callbackQuery.message.message_id)
        : await sendPulseSubmenu(actorChatId, binding, "players", callbackQuery.message.message_id, "", mask);
      return res.status(200).json({ ok: true, pulsePlayersPeriod: true, metric: metric || null, selectedPeriods: selectedPeriods.length, sent });
    }
    if (pulsePlayerPeriodCallback) {
      const periods = availableBoundReportPeriods(binding);
      const periodIndex = Math.min(Number(pulsePlayerPeriodCallback[1]), Math.max(0, periods.length - 1));
      const sent = await sendPulseSubmenu(actorChatId, binding, "players", callbackQuery.message.message_id, "", 1n << BigInt(periodIndex));
      return res.status(200).json({ ok: true, pulsePlayersPeriod: periodIndex, sent });
    }
    if (pulseTotalCallback?.[1] === "choose") {
      const hasPhoto = Boolean(callbackQuery.message.photo?.length);
      const sent = await sendPulseWeeksMenu(actorChatId, binding, callbackQuery.message.message_id, 0n, hasPhoto);
      return res.status(200).json({ ok: true, pulseTotal: "choose", sent });
    }
    if (pulseWeeksToggleCallback) {
      const reports = availableConsecutiveClubReports(binding);
      const index = Number(pulseWeeksToggleCallback[1]);
      let mask = BigInt(`0x${pulseWeeksToggleCallback[2]}`);
      const allowedMask = reports.length ? (1n << BigInt(reports.length)) - 1n : 0n;
      mask &= allowedMask;
      if (index >= 0 && index < reports.length) mask ^= 1n << BigInt(index);
      const endDates = reports
        .filter((_, reportIndex) => (mask & (1n << BigInt(reportIndex))) !== 0n)
        .map((report) => report.endDate);
      const sent = endDates.length
        ? await sendTotal(
          actorChatId,
          null,
          { type: "selected", endDates },
          DEFAULT_SERVICE_PERCENT,
          binding.type === "club" ? binding.clubId : null,
          callbackQuery.message.message_id,
          binding,
          pulseWeeksKeyboard(binding, mask),
        )
        : await sendPulseWeeksMenu(actorChatId, binding, callbackQuery.message.message_id, 0n, false);
      return res.status(200).json({ ok: true, pulseTotal: "select", selected: mask.toString(16), sent });
    }
    if (pulseWeeksApplyCallback) {
      const reports = availableConsecutiveClubReports(binding);
      const mask = BigInt(`0x${pulseWeeksApplyCallback[1]}`);
      const endDates = reports.filter((_, index) => (mask & (1n << BigInt(index))) !== 0n).map((report) => report.endDate);
      if (!endDates.length) {
        const sent = await sendPulseWeeksMenu(actorChatId, binding, callbackQuery.message.message_id, 0n, Boolean(callbackQuery.message.photo?.length));
        return res.status(200).json({ ok: true, pulseTotal: false, selected: 0, sent });
      }
      const hasPhoto = Boolean(callbackQuery.message.photo?.length);
      const sent = await sendTotal(actorChatId, null, { type: "selected", endDates }, DEFAULT_SERVICE_PERCENT, binding.type === "club" ? binding.clubId : null, hasPhoto ? null : callbackQuery.message.message_id, binding);
      return res.status(200).json({ ok: true, pulseTotal: "selected", selected: endDates.length, sent });
    }
    const totalType = pulseWeeksCallback ? "weeks" : pulseTotalCallback[1];
    if (totalType === "union") {
      const sent = await sendBoundUnionTotal(actorChatId, binding, latestUnionData, callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, pulseTotal: "union", sent });
    }
    const selectedWeeks = pulseWeeksCallback ? Number(pulseWeeksCallback[1]) : 0;
    const availableWeeks = availableConsecutiveReportWeeks(binding);
    if (totalType === "weeks" && (!selectedWeeks || selectedWeeks > availableWeeks)) {
      const sent = await sendPulseWeeksMenu(actorChatId, binding, callbackQuery.message.message_id, 0n, Boolean(callbackQuery.message.photo?.length));
      return res.status(200).json({ ok: true, pulseTotal: false, unavailableWeeks: selectedWeeks, sent });
    }
    const command = totalType === "weeks" ? { type: "weeks", count: selectedWeeks }
      : totalType === "month" ? { type: "previousMonth" }
        : { type: "all" };
    const hasPhoto = Boolean(callbackQuery.message.photo?.length);
    const sent = await sendTotal(actorChatId, null, command, DEFAULT_SERVICE_PERCENT, binding.type === "club" ? binding.clubId : null, hasPhoto ? null : callbackQuery.message.message_id, binding);
    return res.status(200).json({ ok: true, pulseTotal: totalType, sent });
  }
  if (scheduleCallback && callbackQuery?.message?.chat?.id != null) {
    const actorChatId = String(callbackQuery.message.chat.id);
    const actorId = callbackQuery.from?.id;
    const action = scheduleCallback[1];
    const selectedCategory = scheduleCallback[2] === "group" ? scheduleCallback[3] : "";
    const itemId = scheduleCallback[4] || "";
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    if (!await isTelegramChatAdmin(actorChatId, actorId)) {
      await telegram("sendMessage", { chat_id: actorChatId, text: "Менять расписание может только администратор группы." });
      return res.status(200).json({ ok: true, schedule: false, forbidden: true });
    }
    if (!isRedisConfigured()) {
      await telegram("sendMessage", { chat_id: actorChatId, text: "Расписание недоступно: Redis не настроен." });
      return res.status(200).json({ ok: true, schedule: false, redis: false });
    }
    const storedRows = await getTournamentSchedule(actorChatId);
    const normalized = normalizedScheduleRows(storedRows);
    const rows = normalized.rows;
    if (normalized.changed) await saveTournamentSchedule(actorChatId, rows);
    if ((action === "edit" || action === "delete") && !itemId && !selectedCategory) {
      if (!rows.length) {
        await telegram("sendMessage", { chat_id: actorChatId, text: "Расписание пока пустое. Сначала добавьте турнир." });
        return res.status(200).json({ ok: true, schedule: true, empty: true });
      }
      await telegram("sendMessage", {
        chat_id: actorChatId,
        text: action === "edit" ? "В какой группе изменить турнир?" : "Из какой группы удалить турнир?",
        reply_markup: scheduleCategoryKeyboard(action, rows),
      });
      return res.status(200).json({ ok: true, schedule: true, action, categorySelection: true });
    }
    if ((action === "edit" || action === "delete") && selectedCategory) {
      const categoryRows = rows.filter((row) => row.category === selectedCategory);
      if (!categoryRows.length) {
        await telegram("sendMessage", { chat_id: actorChatId, text: `В разделе «${SCHEDULE_CATEGORY_LABELS[selectedCategory]}» пока нет турниров.` });
        return res.status(200).json({ ok: true, schedule: true, empty: true, selectedCategory });
      }
      const buttons = categoryRows.slice(0, 50).map((row, index) => [{
        text: `${index + 1}. ${String(row.text).replace(/\s+/g, " ").slice(0, 45)}`,
        callback_data: `schedule:${action}:${row.id}`,
      }]);
      await telegram("sendMessage", {
        chat_id: actorChatId,
        text: `${SCHEDULE_CATEGORY_LABELS[selectedCategory]}\n\n${action === "edit" ? "Какой турнир изменить?" : "Какой турнир удалить?"}`,
        reply_markup: { inline_keyboard: buttons },
      });
      return res.status(200).json({ ok: true, schedule: true, action, selection: true, selectedCategory });
    }
    if (action === "delete" && itemId) {
      const item = rows.find((row) => String(row.id) === itemId);
      if (!item) {
        await telegram("sendMessage", { chat_id: actorChatId, text: "Турнир уже удалён или не найден." });
        return res.status(200).json({ ok: true, schedule: true, deleted: false });
      }
      await saveTournamentSchedule(actorChatId, rows.filter((row) => String(row.id) !== itemId));
      await telegram("sendMessage", { chat_id: actorChatId, text: `🗑 Турнир удалён:\n${item.text}` });
      return res.status(200).json({ ok: true, schedule: true, deleted: true });
    }
    const item = itemId ? rows.find((row) => String(row.id) === itemId) : null;
    if (action === "edit" && !item) {
      await telegram("sendMessage", { chat_id: actorChatId, text: "Турнир не найден." });
      return res.status(200).json({ ok: true, schedule: true, found: false });
    }
    await redisPipeline(
      [["SET", tournamentSchedulePendingKey(actorChatId, actorId), JSON.stringify({ action, itemId }), "EX", "600"]],
      { context: "telegram-report.schedule.pending.set", timeoutMs: 2000 },
    );
    await telegram("sendMessage", {
      chat_id: actorChatId,
      text: action === "add"
        ? "Отправьте турнир обычной строкой в любом формате. После него можно сразу отправить следующий.\n\nНапример:\nПятница 20:00 — Турнир дня — Friday Special — вход 3 000 ₽ — GTD 100 000 ₽\n\nДля разделения используйте в тексте: «Турнир месяца», «Турнир дня» или «Ежедневный». Без пометки турнир попадёт в блок «Турниры дня».\n\nКогда закончите: /готово\nДля отмены: /отмена"
        : `Отправьте новый текст турнира одним сообщением.\n\nСейчас:\n${item.text}\n\nДля отмены: /отмена`,
      reply_markup: { force_reply: true, selective: true, input_field_placeholder: "Введите данные турнира" },
    });
    return res.status(200).json({ ok: true, schedule: true, action, pending: true });
  }
  if (paymentMenuCallback && callbackQuery?.message?.chat?.id != null) {
    const actorChatId = String(callbackQuery.message.chat.id);
    const action = paymentMenuCallback[1];
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const binding = await getClubBinding(actorChatId);
    if (!binding) {
      await telegram("sendMessage", { chat_id: actorChatId, text: "Сначала привяжите эту группу к клубу или союзу." });
      return res.status(200).json({ ok: true, paymentMenu: false, unbound: true });
    }
    if (action === "list") {
      const sent = await sendPaymentDetailsRegistry(actorChatId, true, callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, paymentMenu: action, sent });
    }
    if (!(action==="place" ? await mayManageClubPayment(actorChatId,callbackQuery.from?.id,binding) : await isTelegramChatAdmin(actorChatId,callbackQuery.from?.id))) {
      await telegram("sendMessage", { chat_id: actorChatId, text: "Управлять реквизитами может только администратор этой группы." });
      return res.status(200).json({ ok: true, paymentMenu: false, forbidden: true });
    }
    if (action === "place") {
      if (!isRedisConfigured()) {
        await telegram("sendMessage", { chat_id: actorChatId, text: "Реквизиты недоступны: Redis не настроен." });
        return res.status(200).json({ ok: true, paymentMenu: false, redis: false });
      }
      await redisPipeline(
        [["SET", paymentDetailsPlacementKey(actorChatId), String(callbackQuery.from?.id || ""), "EX", "600"]],
        { context: "telegram-report.payment-details.placement.menu", timeoutMs: 2000 },
      );
      const sent = await sendPaymentPlacementMessage(actorChatId, callbackQuery.from?.id, paymentDetailsFormText(), [[{ text: "⬅️ Реквизиты", callback_data: "paymenu:list" }]], callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, paymentMenu: action, sent });
    }
    if (action === "remove") {
      const ownOpen = (await listPaymentDetails()).filter((item) => item.status === "open" && String(item.owner?.chatId) === actorChatId);
      const lines = ownOpen.length ? ["<b>Какие реквизиты убрать?</b>", ""] : ["У этой группы нет открытых реквизитов, которые можно убрать."];
      ownOpen.forEach((item, index) => {
        const bank = String(item.details || "").split(/\r?\n/u).map((part) => part.trim()).filter(Boolean)[1] || "—";
        lines.push(`${index + 1}. <b>${formatPaymentAmount(item)}</b> · ${escapeTelegramHtml(bank)}`);
      });
      const buttons = ownOpen.map((item, index) => [{
        text: `Убрать ${index + 1} · ${formatPaymentAmount(item)}`,
        callback_data: `payreq:remove:${item.id}`,
      }]);
      buttons.push([{ text: "⬅️ Реквизиты", callback_data: "paymenu:list" }]);
      const sent = await sendOrEditPaymentMessage(actorChatId, lines.join("\n"), buttons, callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, paymentMenu: action, removable: ownOpen.length, sent });
    }
    const sent = await sendOrEditPaymentMessage(actorChatId, "О каких новых реквизитах уведомлять эту группу?", [
      [{ text: "До 5 000 ₽", callback_data: "paynotify:set:under5000" }],
      [{ text: "От 5 000 ₽", callback_data: "paynotify:set:from5000" }],
      [{ text: "И те и те", callback_data: "paynotify:set:all" }],
      [{ text: "Выключить", callback_data: "paynotify:set:off" }],
      [{ text: "⬅️ Реквизиты", callback_data: "paymenu:list" }],
    ], callbackQuery.message.message_id);
    return res.status(200).json({ ok: true, paymentMenu: action, sent });
  }
  if (paymentNotificationCallback && callbackQuery?.message?.chat?.id != null) {
    const actorChatId = String(callbackQuery.message.chat.id);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const binding = await getClubBinding(actorChatId);
    if (!binding) {
      await telegram("sendMessage", { chat_id: actorChatId, text: "Сначала привяжите эту группу к клубу или союзу." });
      return res.status(200).json({ ok: true, paymentNotifications: false, unbound: true });
    }
    if (!await isTelegramChatAdmin(actorChatId, callbackQuery.from?.id)) {
      await telegram("sendMessage", { chat_id: actorChatId, text: "Настраивать уведомления может только администратор этой группы." });
      return res.status(200).json({ ok: true, paymentNotifications: false, forbidden: true });
    }
    const preference = paymentNotificationCallback[1];
    const saved = await redisPipeline(
      [preference === "off"
        ? ["DEL", paymentDetailsNotificationsKey(actorChatId)]
        : ["SET", paymentDetailsNotificationsKey(actorChatId), preference]],
      { context: "telegram-report.payment-details.notifications.set", timeoutMs: 2000 },
    );
    const labels = { under5000: "реквизиты до 5 000 ₽", from5000: "реквизиты от 5 000 ₽", all: "все реквизиты" };
    const success = preference === "off" ? saved?.[0]?.result != null : saved?.[0]?.result === "OK";
    await sendOrEditPaymentMessage(actorChatId, success
      ? preference === "off" ? "Уведомления о новых реквизитах выключены." : `Уведомления включены: ${labels[preference]}.`
      : "Не удалось сохранить настройку уведомлений.", [[
      { text: "⬅️ Реквизиты", callback_data: "paymenu:list" },
    ]], callbackQuery.message.message_id);
    return res.status(200).json({ ok: true, paymentNotifications: success && preference !== "off", preference });
  }
  if (paymentCallback && callbackQuery?.message?.chat?.id != null) {
    const action = paymentCallback[1];
    const id = paymentCallback[2];
    const actorChatId = String(callbackQuery.message.chat.id);
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const isReadOnlyMainRegistry = isMainReportChat(actorChatId) && ["view", "list"].includes(action);
    const binding = await getClubBinding(actorChatId);
    if (!binding && !isReadOnlyMainRegistry) {
      await telegram("sendMessage", { chat_id: actorChatId, text: "Сначала привяжите эту группу к клубу или союзу." });
      return res.status(200).json({ ok: true, paymentDetails: false, unbound: true });
    }
    if(action==='take' && (binding?.type!=='club'||!await require('../club-team').hasClubPaymentAccess(binding.clubId,callbackQuery.from?.id))){
      await telegram('sendMessage',{chat_id:actorChatId,text:'Чтобы взять реквизит, активируйте ключ клуба. Запросите ключ в Telegram у @Roman1787443.'});
      return res.status(200).json({ok:true,forbidden:true});
    }
    if (!isReadOnlyMainRegistry && !await mayManageClubPayment(actorChatId, callbackQuery.from?.id,binding)) {
      await telegram("sendMessage", { chat_id: actorChatId, text: "Для этой операции нужен доступ к оплатам клуба." });
      return res.status(200).json({ ok: true, paymentDetails: false, forbidden: true });
    }
    if (action === "list") {
      const sent = await sendPaymentDetailsRegistry(actorChatId, !isReadOnlyMainRegistry, callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, paymentDetails: true, action, sent });
    }
    const item = await getPaymentDetails(id);
    if (!item) {
      await telegram("sendMessage", { chat_id: actorChatId, text: "Заявка уже удалена или не найдена." });
      return res.status(200).json({ ok: true, paymentDetails: false, missing: true });
    }
    if (action === "remove") {
      if (item.status !== "open" || String(item.owner?.chatId) !== actorChatId) {
        await telegram("sendMessage", { chat_id: actorChatId, text: "Эти реквизиты уже нельзя убрать: заявка взята в работу или принадлежит другой группе." });
        return res.status(200).json({ ok: true, paymentDetails: false, removed: false, invalidState: true });
      }
      const removed = await removeOpenPayment(id,actorChatId);
      await sendOrEditPaymentMessage(actorChatId, removed
        ? `Реквизиты на <b>${formatPaymentAmount(item)}</b> убраны из списка.`
        : "Не удалось убрать реквизиты. Попробуйте ещё раз.",
      [[{ text: "Назад к списку", callback_data: `payreq:list:${id}` }]], callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, paymentDetails: removed, removed });
    }
    if ((action==="view"||action==="take")&&editLocked(item)) {
      await sendPaymentDetailsRegistry(actorChatId,!isReadOnlyMainRegistry,callbackQuery.message.message_id);
      return res.status(200).json({ok:true});
    }
    if (action === "view") {
      const buttons = [];
      const isOwner = String(item.owner?.chatId) === actorChatId;
      if (!isReadOnlyMainRegistry && item.status === "open" && isOwner) {
        buttons.push([{ text: "Убрать реквизиты", callback_data: `payreq:remove:${id}`, style: "danger" }]);
      }
      if (!isReadOnlyMainRegistry && item.status === "open" && String(item.owner?.chatId) !== actorChatId) {
        buttons.push([item.minimumCents?{text:"Выбрать сумму",url:require("../requisite-widget").dealUrl(id)}:{ text: "Взять в работу", callback_data: `payreq:take:${id}` }]);
      } else if (item.status === "claimed" && String(item.payer?.chatId) === actorChatId) {
        buttons.push([
          { text: "Я оплатил", callback_data: `payreq:paid:${id}` },
          { text: "Отменить", callback_data: `payreq:cancel:${id}` },
        ]);
      } else if (item.status === "awaiting_receipt" && String(item.payer?.chatId) === actorChatId) {
        if(!item.paymentReportedAt)buttons.push([{ text: "Отменить", callback_data: `payreq:cancel:${id}` }]);
      } else if ((item.status === "paid" || (item.paymentReportedAt && item.status==="awaiting_receipt")) && String(item.owner?.chatId) === actorChatId) {
        buttons.push([
          { text: "Подтвердить", callback_data: `payreq:confirm:${id}` },
          { text: "Не поступило", callback_data: `payreq:reject:${id}` },
        ]);
      }
      buttons.push([{ text: "Назад к списку", callback_data: `payreq:list:${id}` }]);
      await sendOrEditPaymentMessage(actorChatId, [
        `${isOwner ? "🏠 <b>Ваши реквизиты</b>\n" : ""}<b>${item.owner.type === "union" ? "Союз" : "Клуб"}: ${escapeTelegramHtml(item.owner.name)}</b>`,
        `Сумма: <b>${formatPaymentAmount(item)}</b>`,
        escapeTelegramHtml(item.details),
        `Статус: ${escapeTelegramHtml(paymentDetailsStatusText(item))}`,
      ].join("\n"), buttons, callbackQuery.message.message_id);
      return res.status(200).json({ ok: true, paymentDetails: true, action });
    }
    if (action === "take") {
      if (item.status !== "open") {
        await telegram("sendMessage", { chat_id: actorChatId, text: "Эту заявку уже взяли в работу." });
        return res.status(200).json({ ok: true, paymentDetails: false, busy: true });
      }
      if (ledgerAccount(item.owner.chatId) === ledgerAccount(actorChatId)) {
        await telegram("sendMessage", { chat_id: actorChatId, text: "Нельзя взять в работу собственные реквизиты." });
        return res.status(200).json({ ok: true, paymentDetails: false, own: true });
      }
      if(item.minimumCents){
        await telegram("sendMessage",{chat_id:actorChatId,text:"Укажите сумму брони в кабинете.",reply_markup:{inline_keyboard:[[{text:"Выбрать сумму",url:require("../requisite-widget").dealUrl(id)}]]}});
        return res.status(200).json({ok:true});
      }
      if (!await takeRegisteredPayment(item, binding, actorChatId, callbackQuery.message.message_id, undefined, {id:String(callbackQuery.from.id),username:callbackQuery.from.username})) {
        await telegram("sendMessage", { chat_id: actorChatId, text: "Эту заявку уже взяли в работу." });
        return res.status(200).json({ ok: true, paymentDetails: false, busy: true });
      }
      return res.status(200).json({ ok: true, paymentDetails: true, action });
    }
    if (action === "cancel") {
      if (item.paymentReportedAt || !["claimed", "awaiting_receipt"].includes(item.status) || String(item.payer?.chatId) !== actorChatId) {
        await telegram("sendMessage", { chat_id: actorChatId, text: "Эту заявку уже нельзя отменить из данной группы." });
        return res.status(200).json({ ok: true, paymentDetails: false, invalidState: true });
      }
      const payerName = item.payer?.name || "Плательщик";
      item.status = "open";
      item.reopenedAt = new Date().toISOString();
      delete item.payer;
      delete item.bookingActor;
      delete item.claimedAt;
      await savePaymentDetails(item);
      await sendOrEditPaymentMessage(actorChatId, `Оплата <b>${formatPaymentAmount(item)}</b> отменена. Заявка возвращена в общий список.`, [[
        { text: "Назад к списку", callback_data: `payreq:list:${id}` },
      ]], callbackQuery.message.message_id);
      await notifyPaymentAdmin(item.owner, `<b>${escapeTelegramHtml(payerName)}</b> отменил оплату <b>${formatPaymentAmount(item)}</b>. Заявка снова доступна другим.`);
      return res.status(200).json({ ok: true, paymentDetails: true, action });
    }
    if (action === "paid") {
      if (item.status !== "claimed" || String(item.payer?.chatId) !== actorChatId) {
        await telegram("sendMessage", { chat_id: actorChatId, text: "Эту оплату нельзя отметить оплаченной из данной группы." });
        return res.status(200).json({ ok: true, paymentDetails: false, invalidState: true });
      }
      item.status = "awaiting_receipt";
      item.receiptRequestedAt = new Date().toISOString();
      item.receiptRequestedBy = String(callbackQuery.from?.id || "");
      item.paymentReportedAt=item.receiptRequestedAt;
      delete item.claimExpiresAt;
      item.receiptPromptMessageId=String(callbackQuery.message.message_id);
      await savePaymentDetails(item);
      await telegram("editMessageText", {
        chat_id: actorChatId,
        message_id: callbackQuery.message.message_id,
        text: [
          `Вы взяли реквизиты у ${item.owner.type === "union" ? "союза" : "клуба"} <b>«${escapeTelegramHtml(item.owner.name)}»</b>.`,
          "",
          "Вот полные данные:",
          `Сумма: <b>${formatPaymentAmount(item)}</b>`,
          escapeTelegramHtml(item.details),
          "",
          "<b>Прикрепите чек ответом на это сообщение.</b>",
        ].join("\n"),
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [
          [{ text: "Назад к списку", callback_data: `payreq:list:${id}` }],
        ] },
      });

      return res.status(200).json({ ok: true, paymentDetails: true, action });
    }
    if (!item.owner || String(item.owner.chatId) !== actorChatId || !(item.status==="paid"||(item.status==="awaiting_receipt"&&item.paymentReportedAt))) {
      await telegram("sendMessage", { chat_id: actorChatId, text: "Подтвердить эту оплату из данной группы нельзя." });
      return res.status(200).json({ ok: true, paymentDetails: false, invalidState: true });
    }
    if (action === "reject") {
      if(item.paymentReportedAt){
        item.paymentDisputedAt=new Date().toISOString();
        await savePaymentDetails(item);
        await sendOrEditPaymentMessage(actorChatId,paymentDetailsStatusText(item),[],callbackQuery.message.message_id);
        return res.status(200).json({ok:true});
      }
      item.status = "claimed";
      item.rejectedAt = new Date().toISOString();
      item.claimedAt = item.rejectedAt;
      delete item.claimExpiresAt;
      await savePaymentDetails(item);
      await sendOrEditPaymentMessage(actorChatId, "Отмечено: платёж пока не поступил.", [], callbackQuery.message.message_id);
      await notifyPaymentAdmin(item.payer, `<b>${escapeTelegramHtml(item.owner.name)}</b> сообщил, что платёж <b>${formatPaymentAmount(item)}</b> пока не поступил.\n\nПерепроверьте перевод в кабинете в течение 15 минут, иначе реквизиты вернутся в список реквизитов.`, [[
        { text: "Я оплатил", callback_data: `payreq:paid:${id}` },
        { text: "Отменить", callback_data: `payreq:cancel:${id}` },
      ]]);
      return res.status(200).json({ ok: true, paymentDetails: true, action });
    }

    item.confirmationActor={id:String(callbackQuery.from.id),username:callbackQuery.from.username};
    await confirmRegisteredPayment(item,callbackQuery.message.message_id);
    return res.status(200).json({ ok: true, paymentDetails: true, action });
  }

  const receiptMessage = update.message;
  const hasReceiptAttachment = Boolean(receiptMessage && (receiptMessage.photo?.length || receiptMessage.document));
  if (hasReceiptAttachment && receiptMessage.chat?.id != null) {
    const payerChatId = String(receiptMessage.chat.id);
    const item = selectReceiptRequest(await listPaymentDetails(), payerChatId, receiptMessage.reply_to_message?.message_id);
    if (item) {
      if (!await mayManageClubPayment(payerChatId, receiptMessage.from?.id)) {
        await telegram("sendMessage", { chat_id: payerChatId, text: "Для этой операции нужен доступ к оплатам клуба." });
        return res.status(200).json({ ok: true, paymentDetails: false, receipt: false, forbidden: true });
      }
      item.status = "paid";
      item.paidAt = new Date().toISOString();
      item.paymentActor={id:String(receiptMessage.from.id),username:receiptMessage.from.username};
      item.receiptMessageId = String(receiptMessage.message_id);
      const file=receiptMessage.photo?.at(-1)||receiptMessage.document;
      item.telegramReceiptFile=file?.file_id;
      delete item.cabinetReceipt;
      await savePaymentDetails(item);
      await sendOrEditPaymentMessage(
        payerChatId,
        `Чек доступен в кабинете получателя. Оплата <b>${formatPaymentAmount(item)}</b> ожидает подтверждения.`,
        [],
        item.receiptPromptMessageId || null,
      );
      await notifyPaymentAdmin(item.owner, `<b>${escapeTelegramHtml(item.payer.name)}</b> сообщил об оплате <b>${formatPaymentAmount(item)}</b>.\n\nПроверьте чек и поступление, затем подтвердите.`, [[
        { text: "Подтвердить", callback_data: `payreq:confirm:${item.id}` },
        { text: "Не поступило", callback_data: `payreq:reject:${item.id}` },
      ]]);
      return res.status(200).json({ ok: true, paymentDetails: true, receipt: true, sent: true });
    }
  }

  const nonTextPlacementMessage = update.message;
  if (isNonTextPlacementInput(nonTextPlacementMessage) && isRedisConfigured()) {
    const placementChatId = String(nonTextPlacementMessage.chat.id);
    const placement = await redisPipeline(
      [["GET", paymentDetailsPlacementKey(placementChatId)]],
      { context: "telegram-report.payment-details.placement.non-text", timeoutMs: 2000 },
    );
    if (String(placement?.[0]?.result || "") === String(nonTextPlacementMessage.from?.id || "")) {
      const sent = await sendPaymentPlacementMessage(
        placementChatId, nonTextPlacementMessage.from.id,
        `❗ Введите данные текстовым сообщением.\n\n${paymentDetailsFormText()}`,
      );
      return res.status(200).json({ ok: true, paymentDetails: false, prompt: true, textRequired: true, sent });
    }
  }
  if (balanceCallback?.[1] === "op" && callbackQuery?.message?.chat?.id != null) {
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    if (!await isTelegramChatAdmin(String(callbackQuery.message.chat.id), callbackQuery.from?.id)) {
      await telegram("sendMessage", { chat_id: String(callbackQuery.message.chat.id), text: "Изменять баланс может только администратор этой группы." });
      return res.status(200).json({ ok: true, balanceChoice: false, forbidden: true });
    }
    const action = balanceCallback[2];
    const cents = balanceCallback[4];
    const sent = await telegram("sendMessage", {
      chat_id: String(callbackQuery.message.chat.id),
      text: "В какой валюте изменить баланс?",
      reply_markup: {
        inline_keyboard: [[
          { text: "Рубли ₽", callback_data: `balance:apply:${action}:rub:${cents}` },
          { text: "Доллары $", callback_data: `balance:apply:${action}:usd:${cents}` },
        ]],
      },
    });
    return res.status(200).json({ ok: true, balanceChoice: "currency", sent: Boolean(sent.ok) });
  }
  const callbackCommands = {
    "bound:report": "/отчет",
    "bound:clubs": "/клубы_союза",
    "bound:total": "/итого_союза",
    "bound:top:rake": "/топ_клубов рейк",
    "bound:players": "/игроки рейк",
    "calc:calculations": "/расчеты",
    "calc:summary": "/сводка",
    "calc:chinese": "/китайцы",
    "calc:share": "/доля",
    "calc:jackpot": "/джекпот",
    "calc:kickbacks": "/откаты",
    "calc:overlays": "/оверлеи",
    "balances:record": "/записать",
    "pulse:player:activity": "/активность",
    "pulse:player:games": "/игры",
  };
  const callbackLabels = {
    "bound:report": "Отчёт",
    "bound:clubs": "Клубы",
    "bound:total": "Короткое итого",
    "bound:top:rake": "Топ по рейку",
    "bound:players": "Игроки",
    "calc:calculations": "Расчёты",
    "calc:summary": "Сводка",
    "calc:chinese": "Китайцы",
    "calc:share": "Доля",
    "calc:jackpot": "Джекпот",
    "calc:kickbacks": "Откаты",
    "calc:overlays": "Оверлеи",
    "balances:record": "Записать",
    "pulse:player:activity": "Активность",
    "pulse:player:games": "Игры",
  };
  const callbackText = balanceCallback?.[1] === "apply"
    ? `/баланс ${balanceCallback[2] === "add" ? "+" : "-"}${Number(balanceCallback[4]) / 100}${balanceCallback[3] === "usd" ? "$" : "р"}`
    : callbackQuery ? callbackCommands[String(callbackQuery.data || "")] : null;
  const sourceMessage = update.message || update.edited_message || callbackQuery?.message;
  const message = sourceMessage && callbackText
    ? { ...sourceMessage, text: callbackText, from: callbackQuery.from || sourceMessage.from }
    : sourceMessage;
  if (callbackQuery) {
    await telegram("answerCallbackQuery", { callback_query_id: callbackQuery.id });
    const callbackLabel = callbackLabels[String(callbackQuery.data || "")];
    if (callbackLabel && callbackQuery.message?.chat?.id != null) {
      const actor = callbackQuery.from?.username
        ? `@${callbackQuery.from.username}`
        : [callbackQuery.from?.first_name, callbackQuery.from?.last_name].filter(Boolean).join(" ") || `ID ${callbackQuery.from?.id || "—"}`;
      await telegram("sendMessage", {
        chat_id: String(callbackQuery.message.chat.id),
        text: `👤 ${escapeTelegramHtml(actor)} нажал кнопку «${escapeTelegramHtml(callbackLabel)}»`,
        parse_mode: "HTML",
      });
    }
  }
  if (!message || !message.chat) return res.status(200).json({ ok: true });

  if (imageFileId(message)) {
    const sourceBinding = await getClubBinding(message.chat.id);
    const routed = await routeBroPokerImage({
      message,
      updateId: update.update_id,
      sourceBinding,
      telegram,
      redisPipeline,
      redisConfigured: isRedisConfigured(),
      botToken: BOT_TOKEN,
    });
    if (routed.handled) {
      if (routed.reason === "error") console.error("bro-poker-image-router:", routed.error);
      return res.status(200).json({ ok: true, broPokerImage: true, ...routed });
    }
  }

  if (!message.text) return res.status(200).json({ ok: true });

  const cabinetCommand = update.message === message && ['group','supergroup'].includes(message.chat.type)
    && /^\/кабинет(?:@poker21app_bot)?$/iu.test(message.text.trim());
  if (cabinetCommand && isPublicScheduleChat(message.chat)) {
    const sent = await sendCabinetLink(message);
    return res.status(200).json({ok:true,cabinet:true,sent:Boolean(sent.ok)});
  }
  const chatId = String(message.chat.id);
  if (/^\/реквизиты(?:@poker21app_bot)?\s+рефы$/iu.test(message.text.trim())) {
    if (update.message !== message || !["group", "supergroup"].includes(message.chat.type) || isPublicScheduleChat(message.chat)) return res.status(200).json({ ok: true });
    const report = {};
    const text = await referralRequisiteSummary(chatId, report).catch(() => "Не удалось прочитать историю переносов. Повторите /реквизиты рефы.");
    if (!text) return res.status(200).json({ ok: true, referralRequisites: false });
    const sent = await telegram("sendMessage", { chat_id: chatId, text, parse_mode: "HTML", reply_to_message_id: message.message_id });
    let exported = false;
    if (sent.ok && report.files) {
      const failed = [];
      for (const file of report.files) {
        const ok = await sendReferralOperations(chatId, message.message_id, file).catch(() => false);
        if (!ok) failed.push(file.name);
      }
      exported = failed.length === 0;
      if (!exported) await telegram("sendMessage", { chat_id: chatId, text: "Не удалось отправить Excel для " + failed.join(", ") + ". Повторите /реквизиты рефы.", reply_to_message_id: message.message_id });
    }
    return res.status(200).json({ ok: true, referralRequisites: true, sent: Boolean(sent.ok), exported });
  }
  if (/^\/добавить(?:@\w+)?\s*$/iu.test(String(message.text).trim()) && isBroPokerSource(message.chat, await getClubBinding(chatId))) {
    if (!await isTelegramChatAdmin(chatId, message.from?.id)) {
      await telegram("sendMessage", { chat_id: chatId, text: "Добавлять скриншоты могут администраторы группы «Бро покер»." });
      return res.status(200).json({ ok: true, broPokerAdd: false, forbidden: true });
    }
    const original = await photoFromReply(message, telegram);
    if (!original) {
      await telegram("sendMessage", { chat_id: chatId,
        text: "Не удалось получить фото из ответа Telegram. Проверьте, что команда /добавить отправлена ответом именно на фото." });
      return res.status(200).json({ ok: true, broPokerAdd: false, missingPhoto: true });
    }
    const sourceBinding = await getClubBinding(chatId);
    const added = await routeBroPokerImage({
      message: { ...original, chat: message.chat }, updateId: update.update_id,
      sourceBinding, telegram, redisPipeline, redisConfigured: isRedisConfigured(), botToken: BOT_TOKEN,
    });
    const text = added.staged ? "Скриншот добавлен. После добавления остальных отправьте /посчитать."
      : added.duplicate ? "Этот скриншот уже добавлен."
      : added.reason === "not-a-report" ? "На этом изображении не удалось найти таблицу отчёта."
      : "Не удалось добавить скриншот. Проверьте изображение и попробуйте ещё раз.";
    await telegram("sendMessage", { chat_id: chatId, text });
    return res.status(200).json({ ok: true, broPokerAdd: true, ...added });
  }
  if (isBannerChat(message.chat) && isBannersCommand(message.text)) {
    const sent = await sendCabinetLink(message, 'banners');
    return res.status(200).json({ ok: true, scheduleBanners: true, sent: Boolean(sent.ok) });
  }
  if (/^\/(?:клубы|клубы_бро)(?:@\w+)?\s*$/iu.test(String(message.text).trim())) {
    const sourceBinding = await getClubBinding(chatId);
    if (isBroPokerSource(message.chat, sourceBinding)) {
      const text = await listBroPokerClubs({ chatId, redisPipeline });
      const sent = await telegram("sendMessage", { chat_id: chatId, text, parse_mode: "HTML",
        reply_to_message_id: message.message_id });
      return res.status(200).json({ ok: true, broPokerClubs: true, sent: Boolean(sent.ok) });
    }
  }
  if (/^\/посчитать(?:@\w+)?\s*$/iu.test(String(message.text).trim())) {
    const sourceBinding = await getClubBinding(chatId);
    if (!isBroPokerSource(message.chat, sourceBinding)) return res.status(200).json({ ok: true, broPokerCount: false });
    if (!await isTelegramChatAdmin(chatId, message.from?.id)) {
      await telegram("sendMessage", { chat_id: chatId, text: "Команда /посчитать доступна администраторам группы «Бро покер»." });
      return res.status(200).json({ ok: true, broPokerCount: false, forbidden: true });
    }
    const counted = await countBroPokerReports({ chatId, sourceBinding, sourceTitle: message.chat.title, telegram, redisPipeline, botToken: BOT_TOKEN });
    if (counted.empty) await telegram("sendMessage", { chat_id: chatId,
      text: "Новых скриншотов для расчёта нет. Перешлите фото в эту группу и повторите /посчитать." });
    if (counted.results?.length) {
      const status = counted.results.map((row) => row.clubNoticesUpdated
        ? `сообщения с балансом обновлены в ${row.clubNoticesUpdated} клубных группах`
        : row.noticeUpdated ? "сообщение с балансом обновлено"
        : row.sourceSignCorrected ? "знак общего баланса исправлен"
        : row.routed ? "расчёт завершён"
        : row.pending ? "ожидается подтверждение расчёта"
        : row.unbound?.length ? `расчёт остановлен, не найдены группы для ${row.unbound.join(", ")}`
        : row.reason === "conflicting-reports" ? `расчёт остановлен, у клуба «${row.club}» разные итоги в отчётах за один период`
        : row.reason === "duplicate-partial-delivery" ? "расчёт остановлен, в пакете есть дубли отчётов и часть операций уже выполнена"
        : row.processing ? "расчёт уже выполняется"
        : row.duplicate ? "этот пакет уже обработан"
        : `расчёт не выполнен (${row.reason || "проверьте скриншоты"})`);
      await telegram("sendMessage", { chat_id: chatId, text: `Результат /посчитать: ${status.join("; ")}.` });
    }
    return res.status(200).json({ ok: true, broPokerCount: true, ...counted });
  }
  const liveTablesCommand = parseLiveTablesCommand(message.text);
  if (liveTablesCommand) {
    const sent = liveTablesCommand === "tables"
      ? await sendLiveTablesMenu(chatId, message.message_id)
      : await sendLiveTables(chatId, message.message_id, liveTablesCommand);
    return res.status(200).json({ ok: true, liveTables: liveTablesCommand, sent });
  }
  if (/^\/завершить(?:@\w+)?\s*$/iu.test(String(message.text || "").trim())) {
    if (isRedisConfigured()) {
      await redisPipeline([["DEL", playerSearchPendingKey(chatId, message.from?.id)]], {
        context: "telegram-report.player-search.finish", timeoutMs: 2000,
      });
    }
    const sent = await telegram("sendMessage", { chat_id: chatId, text: "Поиск завершён. Теперь можно писать обычные сообщения." });
    return res.status(200).json({ ok: true, playerSearch: false, finished: true, sent: Boolean(sent.ok) });
  }
  let clubSearchState = null;
  if (!String(message.text || "").startsWith("/") && isRedisConfigured()) {
    const pending = await redisPipeline([["GET", unionClubSearchKey(chatId, message.from?.id)]], { context: "club-search.pending", timeoutMs: 2000 });
    try { clubSearchState = JSON.parse(pending?.[0]?.result || "null"); } catch (_) {}
  }
  if (clubSearchState || /^🔎\s*Поиск клуба/iu.test(String(message.reply_to_message?.text || ""))) {
    const binding = await getPulseBinding(chatId);
    const stateRows = isRedisConfigured()
      ? await redisPipeline([["GET", unionClubSearchKey(chatId, message.from?.id)], ["DEL", unionClubSearchKey(chatId, message.from?.id)]], { context: "telegram-report.union-club-search.get", timeoutMs: 2000 })
      : null;
    let state = null;
    try { state = JSON.parse(String(stateRows?.[0]?.result || "")); } catch (_) {}
    const promptMessageId = Number(state?.promptMessageId || message.reply_to_message?.message_id || 0);
    if (!binding || binding.type !== "union" || !state || (message.reply_to_message && promptMessageId !== Number(message.reply_to_message.message_id || 0))) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Поиск устарел. Откройте «Клубы подробно» и нажмите «Найти клуб» ещё раз." });
      return res.status(200).json({ ok: true, unionClubSearch: false, expired: true, sent: Boolean(sent.ok) });
    }
    const periods = availableBoundReportPeriods(binding).filter((period) => period.leaguePlayerTops);
    const allowedMask = periods.length ? (1n << BigInt(periods.length)) - 1n : 0n;
    let mask = 1n;
    try { mask = BigInt(`0x${state.mask || "1"}`) & allowedMask; } catch (_) {}
    if (!mask && periods.length) mask = 1n;
    const query = String(message.text || "").trim();
    const latest = periods[0] || latestUnionData;
    const league = (latest.leaguePlayerTops?.leagues || []).find((row) => String(row.leagueId) === String(binding.leagueId));
    const unionClubs = Array.isArray(league?.clubs) ? league.clubs : [];
    const globalMatches = state.global ? findGlobalClubMatches(query) : null;
    const exactId = state.global ? null : unionClubs.find((club) => String(club.clubId || club.id || "") === query);
    const matches = state.global ? globalMatches.map((entry) => ({ ...entry.club, _data: entry.data })) : exactId ? [exactId] : unionClubs
      .map((club) => ({ club, score: lookupScore(club.club || club.name, query) }))
      .filter((row) => row.score !== null)
      .sort((a, b) => a.score - b.score || Number(b.club.rake || 0) - Number(a.club.rake || 0))
      .slice(0, 10)
      .map((row) => row.club);
    if (!matches.length) {
      const sent = await telegram("editMessageText", {
        chat_id: chatId,
        message_id: promptMessageId,
        text: state.global
          ? `Клуб «${escapeTelegramHtml(query)}» не найден ни в одном союзе доступных отчётов.`
          : `Клуб «${escapeTelegramHtml(query)}» в союзе «${escapeTelegramHtml(binding.league)}» не найден.`,
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [[{ text: "🔎 Попробовать ещё раз", callback_data: `pulse:unionclubs:search:${mask.toString(16)}` }]] },
      });
      return res.status(200).json({ ok: true, unionClubSearch: true, found: false, sent: Boolean(sent.ok) });
    }
    if (matches.length > 1 && lookupScore(matches[0].club || matches[0].name, query) === lookupScore(matches[1].club || matches[1].name, query)) {
      const sent = await telegram("editMessageText", {
        chat_id: chatId,
        message_id: promptMessageId,
        text: "Найдено несколько клубов. Выберите нужный:",
        reply_markup: { inline_keyboard: [
          ...matches.map((club) => [{
            text: `${String(club.club || club.name || club.clubId)}${state.global && club.league ? ` · ${club.league}` : ""}`,
            callback_data: state.global
              ? `pulse:globalclub:${club.clubId || club.id}`
              : `pulse:unionclubs:club:${club.clubId || club.id}:${mask.toString(16)}`,
          }]),
          [{ text: "🔎 Новый поиск", callback_data: `pulse:unionclubs:search:${mask.toString(16)}` }],
        ] },
      });
      return res.status(200).json({ ok: true, unionClubSearch: true, matches: matches.length, sent: Boolean(sent.ok) });
    }
    if (state.global) {
      const sent = await sendClubProfile(chatId, message.message_id, String(matches[0].id || matches[0].clubId || ""), matches[0]._data || latestUnionData);
      return res.status(200).json({ ok: true, unionClubSearch: true, global: true, found: true, clubId: String(matches[0].id || matches[0].clubId || ""), sent });
    }
    const selectedPeriods = periods.filter((_, index) => (mask & (1n << BigInt(index))) !== 0n);
    const clubId = String(matches[0].clubId || matches[0].id || "");
    const sent = await sendPulseUnionClubInfo(chatId, binding, clubId, selectedPeriods, mask, promptMessageId);
    return res.status(200).json({ ok: true, unionClubSearch: true, found: true, clubId, selectedPeriods: selectedPeriods.length, sent });
  }
  if (await acceptsPlayerSearchMessage(message)) {
    const query = String(message.text || "").trim();
    const binding = await getPulseBinding(chatId);
    if (!query || !binding) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Не удалось выполнить поиск. Откройте его ещё раз через /пульс." });
      return res.status(200).json({ ok: true, playerSearch: false, sent: Boolean(sent.ok) });
    }
    const footer = "\n\n<b>Если хотите продолжить поиск, то просто продолжайте вводить ник</b> либо введите /завершить, чтобы выйти из поиска.";
    const all = String(query).match(/^(.+?)\s+(?:все|всё|за всё время|за все время|all)$/iu);
    let preference = null;
    if (isRedisConfigured()) {
      const stored = await redisPipeline([['GET', playerPeriodPreferenceKey(chatId, message.from.id)]], {context:'player-period.load', timeoutMs:2000});
      try { preference = JSON.parse(stored?.[0]?.result || 'null'); } catch (_) {}
    }
    const searchMask = playerPeriodMask(availableBoundReportPeriods(binding), all ? {all:true} : preference);
    const sent = await sendAllTimePlayer(chatId, binding, all ? all[1].trim() : query, playerSearchSender(message), message.playerSearchMessageId, null, footer, searchMask);
    return res.status(200).json({ ok: true, playerSearch: true, query, sent });
  }
  const publicScheduleChat = isPublicScheduleChat(message.chat);
  if (publicScheduleChat && isPulseCommand(message.text)) {
    const sent = await sendPublicPulseMenu(chatId, message.message_id);
    return res.status(200).json({ ok: true, publicPulse: true, sent });
  }
  if (publicScheduleChat && !isScheduleCommand(message.text)) {
    return res.status(200).json({ ok: true, ignored: true, publicScheduleChat: true });
  }
  if (isCancelCommand(message.text)) {
    if (!isRedisConfigured()) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Сейчас нет активного ввода для отмены." });
      return res.status(200).json({ ok: true, cancel: true, cancelled: false, sent: Boolean(sent.ok) });
    }
    const result = await redisPipeline(
      [
        ["DEL", romanTotalPendingKey(chatId, message.from?.id)],
        ["DEL", diamondSalesPendingKey(chatId, message.from?.id)],
        ["DEL", tournamentSchedulePendingKey(chatId, message.from?.id)],
      ],
      { context: "telegram-report.pending.cancel", timeoutMs: 2000 },
    );
    const romanCancelled = Number(result?.[0]?.result || 0) > 0;
    const diamondsCancelled = Number(result?.[1]?.result || 0) > 0;
    const scheduleCancelled = Number(result?.[2]?.result || 0) > 0;
    const cancelled = romanCancelled || diamondsCancelled || scheduleCancelled;
    const cancelledText = [romanCancelled, diamondsCancelled, scheduleCancelled].filter(Boolean).length > 1
      ? "✅ Ожидающий ввод отменён."
      : scheduleCancelled
        ? "✅ Изменение расписания отменено."
      : diamondsCancelled
        ? "✅ Ввод суммы продажи алмазов отменён."
        : "✅ Ввод после /итого Роман отменён.";
    const sent = await telegram("sendMessage", {
      chat_id: chatId,
      text: cancelled ? cancelledText : "Сейчас нет активного ввода для отмены.",
      reply_to_message_id: message.message_id,
    });
    return res.status(200).json({ ok: true, cancel: true, cancelled, sent: Boolean(sent.ok) });
  }
  if (isScheduleDoneCommand(message.text)) {
    if (!isRedisConfigured()) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Сейчас нет активного добавления турниров." });
      return res.status(200).json({ ok: true, schedule: false, done: false, sent: Boolean(sent.ok) });
    }
    const pendingKey = tournamentSchedulePendingKey(chatId, message.from?.id);
    const result = await redisPipeline([["DEL", pendingKey]], { context: "telegram-report.schedule.pending.done", timeoutMs: 2000 });
    if (!Number(result?.[0]?.result || 0)) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Сейчас нет активного добавления турниров." });
      return res.status(200).json({ ok: true, schedule: false, done: false, sent: Boolean(sent.ok) });
    }
    const sent = await sendTournamentSchedule(chatId, message.message_id);
    return res.status(200).json({ ok: true, schedule: true, done: true, sent });
  }
  if (isRedisConfigured() && !String(message.text || "").trim().startsWith("/")) {
    const pendingKey = tournamentSchedulePendingKey(chatId, message.from?.id);
    const pending = await redisPipeline([["GET", pendingKey]], { context: "telegram-report.schedule.pending.get", timeoutMs: 2000 });
    if (pending?.[0]?.result) {
      let state = null;
      try { state = JSON.parse(String(pending[0].result)); } catch (_) {}
      const tournamentText = String(message.text || "").trim();
      if (!state || !["add", "edit"].includes(state.action)) {
        await redisPipeline([["DEL", pendingKey]], { context: "telegram-report.schedule.pending.invalid", timeoutMs: 2000 });
      } else if (tournamentText.length < 3 || tournamentText.length > 1000) {
        const sent = await telegram("sendMessage", {
          chat_id: chatId,
          text: "Описание турнира должно содержать от 3 до 1000 символов. Отправьте его ещё раз или используйте /отмена.",
          reply_to_message_id: message.message_id,
        });
        return res.status(200).json({ ok: true, schedule: true, recorded: false, invalid: true, sent: Boolean(sent.ok) });
      } else {
        const rows = await getTournamentSchedule(chatId);
        let savedRows;
        let addedCount = 1;
        if (state.action === "edit") {
          const index = rows.findIndex((row) => String(row.id) === String(state.itemId || ""));
          if (index < 0) {
            await redisPipeline([["DEL", pendingKey]], { context: "telegram-report.schedule.pending.missing", timeoutMs: 2000 });
            const sent = await telegram("sendMessage", { chat_id: chatId, text: "Турнир уже удалён или не найден." });
            return res.status(200).json({ ok: true, schedule: true, recorded: false, missing: true, sent: Boolean(sent.ok) });
          }
          savedRows = rows.slice();
          savedRows[index] = { ...savedRows[index], text: tournamentText, updatedAt: new Date().toISOString() };
        } else {
          const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
          const parsed = normalizedScheduleRows([{ id, text: tournamentText, createdAt: new Date().toISOString() }]).rows;
          addedCount = parsed.length;
          savedRows = [...rows, ...parsed];
        }
        await saveTournamentSchedule(chatId, savedRows);
        if (state.action === "edit") {
          await redisPipeline([["DEL", pendingKey]], { context: "telegram-report.schedule.pending.clear", timeoutMs: 2000 });
        } else {
          await redisPipeline([["EXPIRE", pendingKey, "600"]], { context: "telegram-report.schedule.pending.extend", timeoutMs: 2000 });
        }
        const sent = await telegram("sendMessage", {
          chat_id: chatId,
          text: state.action === "edit"
            ? "✅ Турнир изменён.\n\nПоказать список: /расписание общее"
            : `${addedCount > 1 ? `✅ Добавлено турниров: ${addedCount}.` : "✅ Турнир добавлен."} Отправьте следующую строку или нажмите /готово.`,
          reply_to_message_id: message.message_id,
        });
        return res.status(200).json({ ok: true, schedule: true, recorded: true, action: state.action, sent: Boolean(sent.ok) });
      }
    }
  }
  if (isMainReportChat(chatId) && isRedisConfigured() && !String(message.text || "").trim().startsWith("/")) {
    const pendingKey = diamondSalesPendingKey(chatId, message.from?.id);
    const pending = await redisPipeline([["GET", pendingKey]], { context: "telegram-report.diamond-sales.pending.get", timeoutMs: 2000 });
    if (pending?.[0]?.result) {
      const cents = parseRomanAmountInput(message.text);
      if (cents == null) {
        const sent = await telegram("sendMessage", {
          chat_id: chatId,
          text: "Введите сумму продажи алмазов только числом. Например: 50000. Если продаж не было — 0.",
          reply_to_message_id: message.message_id,
        });
        return res.status(200).json({ ok: true, diamondSales: true, recorded: false, invalid: true, sent: Boolean(sent.ok) });
      }
      const reportData = latestUnionData;
      const entry = JSON.stringify({
        cents,
        startDate: reportData.clubReports?.startDate || reportData.leagueReports?.startDate || null,
        endDate: reportData.clubReports?.endDate || reportData.leagueReports?.endDate || null,
        actorId: String(message.from?.id || ""),
        timestamp: new Date().toISOString(),
      });
      const partnerShares = await creditPartnerShares(reportData, cents, message.from);
      await redisPipeline([
        ["SET", diamondSalesKey(reportData), String(cents)],
        ["LPUSH", "poker21:telegram-report:diamond-sales:history", entry],
        ["LTRIM", "poker21:telegram-report:diamond-sales:history", "0", "99"],
        ["DEL", pendingKey],
      ], { context: "telegram-report.diamond-sales.record", timeoutMs: 3000 });
      const sent = await telegram("sendMessage", {
        chat_id: chatId,
        text: [
          `✅ Продажа алмазов: ${formatRake(cents / 100)} ₽.`,
          "Сумма учтена в /китайцы, /доля и распределении долей.",
          "",
          partnerShares.delivered.length
            ? `✅ Отчёты за долю отправлены в группы: ${partnerShares.delivered.join(", ")}.`
            : "⚠️ Отчёты за долю не отправлены.",
          "✅ Изменения внесены в балансы с комментарием «доля»:",
          partnerShares.summary,
          ...(partnerShares.failed.length ? [`⚠️ Не удалось отправить отчёт: ${partnerShares.failed.join(", ")}.`] : []),
        ].join("\n"),
        reply_to_message_id: message.message_id,
      });
      return res.status(200).json({ ok: true, diamondSales: true, recorded: true, cents, sent: Boolean(sent.ok) });
    }
  }
  if (isMainReportChat(chatId) && isRedisConfigured() && !String(message.text || "").trim().startsWith("/")) {
    const pendingKey = romanTotalPendingKey(chatId, message.from?.id);
    const pending = await redisPipeline([["GET", pendingKey]], { context: "telegram-report.roman-total.pending.get", timeoutMs: 2000 });
    if (pending?.[0]?.result) {
      let state = { stage: "managers", vikaCents: 0 };
      try { state = { ...state, ...JSON.parse(String(pending[0].result)) }; } catch (_) {}
      const cents = parseRomanAmountInput(message.text);
      if (cents == null) {
        const sent = await telegram("sendMessage", {
          chat_id: chatId,
          text: "Введите общую сумму, которую отправили менеджеры, только числом. Например: 50000. Если ничего не отправили — 0.",
          reply_to_message_id: message.message_id,
        });
        return res.status(200).json({ ok: true, romanTotal: true, recorded: false, invalid: true, sent: Boolean(sent.ok) });
      }
      const timestamp = new Date().toISOString();
      // Finish a previously opened second step without losing the first amount.
      const managersCents = cents + (state.stage === "anya" ? Number(state.vikaCents || 0) : 0);
      const entry = JSON.stringify({ managersCents, actorId: String(message.from?.id || ""), timestamp });
      await redisPipeline([
        ["SET", romanTotalSentKey("managers"), String(managersCents)],
        ["LPUSH", "poker21:telegram-report:roman-total:history", entry],
        ["LTRIM", "poker21:telegram-report:roman-total:history", "0", "99"],
        ["DEL", pendingKey],
      ], { context: "telegram-report.roman-total.sent.record", timeoutMs: 3000 });
      const summarySent = await sendRomanTotal(chatId, message.message_id);
      return res.status(200).json({ ok: true, romanTotal: true, recorded: true, managersCents, sent: summarySent });
    }
  }
  if (isStopCommand(message.text)) {
    const stopped = await stopChatCommands(chatId);
    const sent = await telegram("sendMessage", {
      chat_id: chatId,
      text: stopped ? "⛔ Текущая отправка остановлена." : "Сейчас нет активной отправки.",
    });
    return res.status(200).json({ ok: true, stop: true, stopped, sent: Boolean(sent.ok) });
  }
  if (isScheduleCommand(message.text)) {
    const viewMode = scheduleViewMode(message.text);
    if (viewMode === "today" && !isRedisConfigured()) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Расписание недоступно: Redis не настроен." });
      return res.status(200).json({ ok: true, schedule: false, sent: Boolean(sent.ok) });
    }
    const sent = await sendTournamentSchedule(
      chatId,
      message.message_id,
      publicScheduleChat ? ANTIREG_REPORT_CHAT_ID : chatId,
      viewMode,
      null,
      false,
      publicScheduleChat,
    );
    return res.status(200).json({ ok: true, schedule: true, sent });
  }
  if (isEditScheduleCommand(message.text)) {
    if (!await isTelegramChatAdmin(chatId, message.from?.id)) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Менять расписание может только администратор группы." });
      return res.status(200).json({ ok: true, scheduleEdit: false, forbidden: true, sent: Boolean(sent.ok) });
    }
    if (!isRedisConfigured()) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Расписание недоступно: Redis не настроен." });
      return res.status(200).json({ ok: true, scheduleEdit: false, sent: Boolean(sent.ok) });
    }
    const sent = await telegram("sendMessage", {
      chat_id: chatId,
      text: "Управление расписанием турниров:",
      reply_to_message_id: message.message_id,
      reply_markup: scheduleMenuKeyboard(),
    });
    return res.status(200).json({ ok: true, scheduleEdit: true, sent: Boolean(sent.ok) });
  }
  const cabinetLinkCommand=/^\/привязать(?:@[A-Za-z0-9_]+)?\s+кабинет\s+(\d+)(?:\s+(подтвердить))?\s*$/iu.exec(String(message.text||''));
  if(cabinetLinkCommand){
    const actor=String(message.from?.id||'');
    if(!['388008256','5053253480'].includes(actor)||!/^-[1-9]\d*$/u.test(chatId)||isMainReportChat(chatId)
      ||!await isTelegramChatAdmin(chatId,actor)){
      return res.status(200).json({ok:true,cabinetLinked:false});
    }
    if(cabinetMainLedgers.has(cabinetLinkCommand[1])||ledgerPeer(chatId)?.startsWith('club-')){
      const text='Кабинет или группа уже использует общий счёт.';
      const sent=await telegram('sendMessage',{chat_id:chatId,text,reply_to_message_id:message.message_id});
      return res.status(200).json({ok:true,sent:Boolean(sent.ok)});
    }
    const service=require('../cabinet-telegram-link');
    const text=await service.handle({chatId,actor,clubId:cabinetLinkCommand[1],confirm:Boolean(cabinetLinkCommand[2]),
      accounts:async id=>(await cabinetAccountIds([id],async commands=>
        (await redisPipeline(commands,{context:'cabinet.telegram-link.accounts',throwOnError:true})).map(row=>row.result))).get(id),
      name:id=>require('../club-team').cabinetClubName(id)});
    const sent=await telegram('sendMessage',{chat_id:chatId,text,reply_to_message_id:message.message_id});
    return res.status(200).json({ok:true,sent:Boolean(sent.ok)});
  }
  if(require('../club-ledger-account').ledgerPeer(chatId)?.startsWith('club-')
    && (parseManualClubCommand(message.text)!==null||parseClubBindingCommand(message.text)||isClubUnbindCommand(message.text))){
    await telegram('sendMessage',{chat_id:chatId,text:'Группа уже использует общий счёт кабинета.'});
    return res.status(200).json({ok:true,binding:false});
  }

  const manualClubName = parseManualClubCommand(message.text);
  if (manualClubName !== null) {
    if (!String(chatId).startsWith("-")) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Создать ручной клуб можно только в группе клуба." });
      return res.status(200).json({ ok: true, manualClub: false, sent: Boolean(sent.ok) });
    }
    if (!manualClubName) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Укажите название клуба длиной от 2 до 80 символов: /создать клуб Название" });
      return res.status(200).json({ ok: true, manualClub: false, invalid: true, sent: Boolean(sent.ok) });
    }
    if (!await isTelegramChatAdmin(chatId, message.from?.id)) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Создать ручной клуб может только администратор этой группы." });
      return res.status(200).json({ ok: true, manualClub: false, forbidden: true, sent: Boolean(sent.ok) });
    }
    const reportClub = (latestUnionData.directory?.clubs || []).find((row) => normalizeLookup(row.name) === normalizeLookup(manualClubName));
    if (reportClub) {
      const sent = await telegram("sendMessage", {
        chat_id: chatId,
        text: `Клуб «${escapeTelegramHtml(reportClub.name)}» уже есть в актуальном отчёте. Привяжите его командой <code>/привязать клуб ${reportClub.id}</code>.`,
        parse_mode: "HTML",
      });
      return res.status(200).json({ ok: true, manualClub: false, reportClub: true, sent: Boolean(sent.ok) });
    }
    const binding = {
      type: "club",
      clubId: `manual-${String(chatId).replace(/\D/g, "")}`,
      club: manualClubName,
      manual: true,
      autoReport: false,
      boundBy: String(message.from.id),
      boundAt: new Date().toISOString(),
    };
    const saved = await setClubBinding(chatId, binding);
    const sent = await telegram("sendMessage", {
      chat_id: chatId,
      text: saved
        ? `Создан ручной клуб «${escapeTelegramHtml(manualClubName)}». Теперь можно использовать /баланс, а клуб появится в /балансы.\n\nАвтоотчёт недоступен, пока группа не будет привязана к клубу из Excel командой /привязать клуб ID.`
        : "Не удалось создать ручной клуб: Redis недоступен или не настроен.",
      parse_mode: "HTML",
    });
    return res.status(200).json({ ok: true, manualClub: saved, clubId: binding.clubId, sent: Boolean(sent.ok) });
  }
  const bindingRequest = parseClubBindingCommand(message.text);
  if (bindingRequest) {
    if (isMainReportChat(chatId)) {
      const sent = await telegram("sendMessage", {
        chat_id: chatId,
        text: "Это главная отчётная группа. Её нельзя привязать к отдельному клубу или союзу.",
      });
      return res.status(200).json({ ok: true, binding: false, mainChat: true, sent: Boolean(sent.ok) });
    }
    if (!String(chatId).startsWith("-")) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Привязка клуба или союза доступна только в группах." });
      return res.status(200).json({ ok: true, binding: false, sent: Boolean(sent.ok) });
    }
    if (!await isTelegramChatAdmin(chatId, message.from?.id)) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Привязать клуб или союз может только администратор этой группы." });
      return res.status(200).json({ ok: true, binding: false, forbidden: true, sent: Boolean(sent.ok) });
    }
    const unionCandidates = (latestUnionData.jackpot?.leagues || []).map((row) => ({ id: String(row.leagueId), name: row.league, type: "union" }));
    const clubCandidates = (latestUnionData.directory?.clubs || []).map((row) => ({ ...row, type: "club" }));
    const candidates = bindingRequest.type === "union" ? unionCandidates : bindingRequest.type === "club" ? clubCandidates : [...unionCandidates, ...clubCandidates];
    const exactMatches = candidates.filter((row) => String(row.id) === bindingRequest.query || normalizeLookup(row.name) === normalizeLookup(bindingRequest.query));
    const matches = exactMatches.length ? exactMatches : candidates
      .map((row) => ({ ...row, score: lookupScore(row.name, bindingRequest.query) }))
      .filter((row) => row.score !== null)
      .sort((a, b) => a.score - b.score || (a.type === "union" ? -1 : 1))
      .slice(0, 10);
    const entity = matches.length === 1 ? matches[0] : null;
    const isUnion = entity ? entity.type === "union" : bindingRequest.type === "union";
    if (!entity && matches.length > 1) {
      const sent = await telegram("sendMessage", {
        chat_id: chatId,
        text: [
          `Найдено несколько вариантов по запросу «${escapeTelegramHtml(bindingRequest.query)}»:`,
          "",
          ...matches.map((row) => `${row.type === "union" ? "Союз" : "Клуб"}: ${escapeTelegramHtml(row.name)} — <code>${row.id}</code>`),
          "",
          "Повторите команду с типом и точным ID, например: <code>/привязать союз 184691</code> или <code>/привязать клуб 758417</code>",
        ].join("\n"),
        parse_mode: "HTML",
      });
      return res.status(200).json({ ok: true, binding: false, ambiguous: true, sent: Boolean(sent.ok) });
    }
    if (!entity) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: `${bindingRequest.type === "union" ? "Союз" : bindingRequest.type === "club" ? "Клуб" : "Клуб или союз"} «${bindingRequest.query}» не найден в актуальном отчёте.` });
      return res.status(200).json({ ok: true, binding: false, found: false, sent: Boolean(sent.ok) });
    }
    if(!isUnion&&require('../club-ledger-account').linkedGroup(entity.id)){
      const sent=await telegram('sendMessage',{chat_id:chatId,text:'У кабинета уже есть привязанная группа.'});
      return res.status(200).json({ok:true,sent:Boolean(sent.ok)});
    }
    const binding = isUnion
      ? { type: "union", leagueId: String(entity.id), league: entity.name, boundBy: String(message.from.id), boundAt: new Date().toISOString() }
      : { type: "club", clubId: String(entity.id), club: entity.name, boundBy: String(message.from.id), boundAt: new Date().toISOString() };
    const saved = await setClubBinding(chatId, binding);
    const sent = await telegram("sendMessage", {
      chat_id: chatId,
      text: saved
        ? `Группа привязана к ${isUnion ? "союзу" : "клубу"} «${escapeTelegramHtml(entity.name)}» (${entity.id}). Теперь бот показывает здесь только его данные. Отправьте /команды.`
        : "Не удалось сохранить постоянную привязку: Redis недоступен или не настроен. Попробуйте ещё раз позже.",
      parse_mode: "HTML",
    });
    return res.status(200).json({ ok: true, binding: saved, type: binding.type, ...(isUnion ? { leagueId: String(entity.id) } : { clubId: String(entity.id) }), sent: Boolean(sent.ok) });
  }

  const rakeCommand = isAntiregReportChat(chatId) &&
    /^\/рейк(?:@poker21app_bot)?[ _]+(клубов|союзов)(?:@poker21app_bot)?$/iu.exec(message.text.trim());
  if (rakeCommand) {
    const clubs = rakeCommand[1].toLowerCase() === "клубов";
    const binding = await getPulseBinding(chatId);
    const sent = clubs
      ? await sendPulseUnionClubStats(chatId, binding, "rake",
          availableBoundReportPeriods(binding).filter(period => period.leaguePlayerTops).slice(0, 1),
          1n, null, message.message_id)
      : await sendPulseUnionRake(chatId, null, 1n, 0, message.message_id);
    return res.status(200).json({ ok: true, rake: clubs ? "clubs" : "unions", sent });
  }

  if (isAntiregReportChat(chatId) && isPulseCommand(message.text)) {
    const binding = await getPulseBinding(chatId);
    const sent = await sendPulseMainMenu(chatId, binding, message.message_id);
    return res.status(200).json({ ok: true, antiregPulse: true, pulse: true, sent });
  }

  let clubBinding = await getClubBinding(chatId);
  if (clubBinding?.type === "club" && ["group", "supergroup"].includes(message.chat.type)) {
    const quote = usdCalculator.calculateUsd(message.text);
    if (quote) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: quote, reply_to_message_id: message.message_id });
      return res.status(200).json({ ok: true, usdCalculator: true, sent: Boolean(sent.ok) });
    }
  }
  const requisiteLimit = parseRequisiteLimit(message.text);
  if (requisiteLimit) {
    if (!clubBinding || !isRedisConfigured()) {
      await telegram("sendMessage", { chat_id: chatId, text: "❗ Нужна группа, привязанная к клубу или союзу, и доступное хранилище." });
      return res.status(200).json({ ok: true, requisiteLimit: false });
    }
    if (!await isTelegramChatAdmin(chatId, message.from?.id)) {
      await telegram("sendMessage", { chat_id: chatId, text: "❗ Лимит реквизитов может устанавливать только администратор группы." });
      return res.status(200).json({ ok: true, forbidden: true });
    }
    if (requisiteLimit.action === "invalid") {
      await telegram("sendMessage", { chat_id: chatId, text: "❗ Введите неотрицательную сумму: /лимит реквизиты 10000" });
      return res.status(200).json({ ok: true, invalid: true });
    }
    if(clubBinding.type==='club'){
      const configured=await redisPipeline([['GET',clubCredit.key(clubBinding.clubId)]],{context:'requisites.club-credit.command'});
      if(configured?.[0]?.result!=null){
        await telegram("sendMessage",{chat_id:chatId,text:"Кредитный лимит клуба: "+formatRake(Number(configured[0].result)/100)+" ₽. Владелец редактирует его в списке клубов."});
        return res.status(200).json({ok:true});
      }
    }
    const key = requisiteLimitKey(chatId, requisiteLimit.currency);
    const rows = await redisPipeline([requisiteLimit.action === "set" ? ["SET", key, String(requisiteLimit.cents)] : ["GET", key]], { context: "requisite-limit.command", timeoutMs: 2000 });
    const ok = Array.isArray(rows) && !rows[0]?.error && (requisiteLimit.action !== "set" || rows[0]?.result === "OK");
    if (ok && requisiteLimit.action === "set") markRequisitesChanged();
    const cents = requisiteLimit.action === "set" ? requisiteLimit.cents : Number(rows?.[0]?.result || 0);
    await telegram("sendMessage", { chat_id: chatId, text: ok ? `Лимит по реквизитам: ${formatPaymentAmount({ amountCents: cents, currency: requisiteLimit.currency })}. При размещении учитываются незавершённые заявки.` : "❗ Не удалось прочитать или сохранить лимит. Попробуйте ещё раз." });
    return res.status(200).json({ ok: true, requisiteLimit: ok });
  }
  if (clubBinding && isMainReportChat(chatId) && !clubBinding.balanceOnly) {
    await deleteClubBinding(chatId);
    clubBinding = null;
  }
  if (isBindingStatusCommand(message.text)) {
    const boundName = clubBinding && (clubBinding.type === "union" ? clubBinding.league : clubBinding.club);
    const boundId = clubBinding && (clubBinding.type === "union" ? clubBinding.leagueId : clubBinding.clubId);
    const text = clubBinding
      ? `Группа привязана к ${clubBinding.type === "union" ? "союзу" : "клубу"} «${boundName}» (${boundId}). Хранилище: ${isRedisConfigured() ? "Redis" : "временная локальная память"}. Автоотчёт: ${clubBinding.autoReport ? "включён" : "выключен"}.`
      : isRedisConfigured()
        ? "Эта группа не привязана к клубу или союзу."
        : "Эта группа не привязана. Redis не настроен, поэтому постоянная привязка сейчас невозможна.";
    const sent = await telegram("sendMessage", { chat_id: chatId, text });
    return res.status(200).json({ ok: true, bindingStatus: true, bound: Boolean(clubBinding), sent: Boolean(sent.ok) });
  }
  if (isClubUnbindCommand(message.text)) {
    if (!clubBinding) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Эта группа не привязана к клубу или союзу." });
      return res.status(200).json({ ok: true, unbound: false, sent: Boolean(sent.ok) });
    }
    if (!await isTelegramChatAdmin(chatId, message.from?.id)) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Отвязать клуб или союз может только администратор этой группы." });
      return res.status(200).json({ ok: true, unbound: false, forbidden: true, sent: Boolean(sent.ok) });
    }
    const deleted = await deleteClubBinding(chatId);
    const boundName = clubBinding.type === "union" ? clubBinding.league : clubBinding.club;
    const sent = await telegram("sendMessage", { chat_id: chatId, text: deleted ? `Привязка к «${boundName}» удалена.` : "Не удалось удалить привязку." });
    return res.status(200).json({ ok: true, unbound: deleted, sent: Boolean(sent.ok) });
  }

  // Handle before the bound-chat /баланс parser, including balance-only bindings.
  if (isRequisiteBalancesCommand(message.text)) {
    if (!canViewRequisiteBalances(chatId)) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Общая сводка по реквизитам доступна только в настроенной группе балансов.", reply_to_message_id: message.message_id });
      return res.status(200).json({ ok: true, requisiteBalances: false, forbidden: true, sent: Boolean(sent.ok) });
    }
    const sent = await sendAllPaymentBalances(chatId, message.message_id, true);
    return res.status(200).json({ ok: true, requisiteBalances: true, sent });
  }

  const mainPaymentDetailsCommand = parsePaymentDetailsCommand(message.text);
  if (isMainReportChat(chatId) && mainPaymentDetailsCommand) {
    if (mainPaymentDetailsCommand.action !== "list") {
      const sent = await telegram("sendMessage", {
        chat_id: chatId,
        text: "В главной группе доступен только просмотр реестра. Размещайте реквизиты в привязанной группе клуба или союза.",
      });
      return res.status(200).json({ ok: true, paymentDetails: false, mainChat: true, sent: Boolean(sent.ok) });
    }
    const sent = await sendPaymentDetailsRegistry(chatId, false);
    return res.status(200).json({ ok: true, paymentDetails: true, mainChat: true, sent });
  }

  // Главные отчётные группы могут иметь привязку для баланса и рассылок,
  // но эта привязка не должна скрывать общую сводку и админские команды.
  const mainBalanceOnlyCommand = Boolean(clubBinding?.balanceOnly && isMainReportChat(chatId)
    && (isBalanceHistoryCommand(message.text) || parseBalanceCommand(message.text)));
  if (clubBinding && (!isMainReportChat(chatId) || mainBalanceOnlyCommand)) {
    const imageGenerationCommand = parseImageGenerationCommand(message.text);
    if (imageGenerationCommand) {
      if (!await isTelegramChatAdmin(chatId, message.from?.id)) {
        const sent = await telegram("sendMessage", { chat_id: chatId, text: "Генерировать картинки может только администратор этой группы." });
        return res.status(200).json({ ok: true, clubMode: true, imageGeneration: false, forbidden: true, sent: Boolean(sent.ok) });
      }
      if (!imageGenerationCommand.valid) {
        const sent = await telegram("sendMessage", {
          chat_id: chatId,
          text: "Добавьте описание длиной от 3 до 700 символов. Например:\n/сделать Афиша вечернего турнира в неоновом стиле",
        });
        return res.status(200).json({ ok: true, clubMode: true, imageGeneration: false, invalid: true, sent: Boolean(sent.ok) });
      }
      if (!OPENAI_API_KEY) {
        const sent = await telegram("sendMessage", { chat_id: chatId, text: "Генерация изображений пока не настроена: отсутствует OPENAI_API_KEY." });
        return res.status(200).json({ ok: true, clubMode: true, imageGeneration: false, unconfigured: true, sent: Boolean(sent.ok) });
      }
      const lock = await redisPipeline(
        [["SET", imageGenerationLockKey(chatId), "1", "NX", "EX", "60"]],
        { context: "telegram-report.image-generation.lock", timeoutMs: 2000 },
      );
      if (lock?.[0]?.result !== "OK") {
        const sent = await telegram("sendMessage", { chat_id: chatId, text: "Предыдущая генерация ещё выполняется. Попробуйте снова через минуту." });
        return res.status(200).json({ ok: true, clubMode: true, imageGeneration: false, busy: true, sent: Boolean(sent.ok) });
      }
      const entityName = clubBinding.type === "union" ? clubBinding.league : clubBinding.club;
      const progress = await telegram("sendMessage", { chat_id: chatId, text: `Создаю картинку для «${entityName}»…` });
      try {
        const image = await generateBoundEntityImage(imageGenerationCommand.description, entityName);
        const sent = await sendGeneratedTelegramPhoto(chatId, image, `Создано для «${entityName}»`);
        if (progress.result?.message_id) await telegram("deleteMessage", { chat_id: chatId, message_id: progress.result.message_id });
        if (!sent.ok) throw new Error(sent.description || "Telegram sendPhoto failed");
        return res.status(200).json({ ok: true, clubMode: true, imageGeneration: true, sent: true });
      } catch (error) {
        await redisPipeline([["DEL", imageGenerationLockKey(chatId)]], { context: "telegram-report.image-generation.unlock", timeoutMs: 2000 });
        console.error("telegram-report-webhook: image generation failed", error?.message || error);
        const errorText = "Не удалось создать картинку. Попробуйте ещё раз позже.";
        if (progress.result?.message_id) {
          await telegram("editMessageText", { chat_id: chatId, message_id: progress.result.message_id, text: errorText });
        } else {
          await telegram("sendMessage", { chat_id: chatId, text: errorText });
        }
        return res.status(200).json({ ok: true, clubMode: true, imageGeneration: false, error: true });
      }
    }
    if (isPaymentDetailsRemoveCommand(message.text)) {
      if (!await mayManageClubPayment(chatId, message.from?.id,clubBinding)) {
        const sent = await telegram("sendMessage", { chat_id: chatId, text: "Для этой операции нужен доступ к оплатам клуба." });
        return res.status(200).json({ ok: true, clubMode: true, paymentDetails: false, forbidden: true, sent: Boolean(sent.ok) });
      }
      const ownOpen = (await listPaymentDetails()).filter((item) => item.status === "open" && String(item.owner?.chatId) === chatId);
      if (!ownOpen.length) {
        const sent = await telegram("sendMessage", { chat_id: chatId, text: "У этой группы нет открытых реквизитов, которые можно убрать." });
        return res.status(200).json({ ok: true, clubMode: true, paymentDetails: true, removable: 0, sent: Boolean(sent.ok) });
      }
      const lines = ["<b>Какие реквизиты убрать?</b>", ""];
      ownOpen.forEach((item, index) => {
        const bank = String(item.details || "").split(/\r?\n/u).map((part) => part.trim()).filter(Boolean)[1] || "—";
        lines.push(`${index + 1}. <b>${formatPaymentAmount(item)}</b> · ${escapeTelegramHtml(bank)}`);
      });
      const buttons = ownOpen.map((item, index) => [{
        text: `Убрать ${index + 1} · ${formatPaymentAmount(item)}`,
        callback_data: `payreq:remove:${item.id}`,
      }]);
      const sent = await telegram("sendMessage", {
        chat_id: chatId,
        text: lines.join("\n"),
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: buttons },
      });
      return res.status(200).json({ ok: true, clubMode: true, paymentDetails: true, removable: ownOpen.length, sent: Boolean(sent.ok) });
    }
    if (isPaymentNotificationsCommand(message.text)) {
      if (!await isTelegramChatAdmin(chatId, message.from?.id)) {
        const sent = await telegram("sendMessage", { chat_id: chatId, text: "Настраивать уведомления может только администратор этой группы." });
        return res.status(200).json({ ok: true, clubMode: true, paymentNotifications: false, forbidden: true, sent: Boolean(sent.ok) });
      }
      const sent = await telegram("sendMessage", {
        chat_id: chatId,
        text: "О каких новых реквизитах уведомлять эту группу?",
        reply_markup: {
          inline_keyboard: [
            [{ text: "До 5 000 ₽", callback_data: "paynotify:set:under5000" }],
            [{ text: "От 5 000 ₽", callback_data: "paynotify:set:from5000" }],
            [{ text: "И те и те", callback_data: "paynotify:set:all" }],
            [{ text: "Выключить", callback_data: "paynotify:set:off" }],
          ],
        },
      });
      return res.status(200).json({ ok: true, clubMode: true, paymentNotifications: true, sent: Boolean(sent.ok) });
    }
    let paymentDetailsCommand = parsePaymentDetailsCommand(message.text);
    let paymentDetailsFormReply = false;
    if (!paymentDetailsCommand && !String(message.text || "").trim().startsWith("/") && isRedisConfigured()) {
      const placement = await redisPipeline(
        [["GET", paymentDetailsPlacementKey(chatId)]],
        { context: "telegram-report.payment-details.placement.get", timeoutMs: 2000 },
      );
      const awaitingInput = Boolean(message.from?.id) && String(placement?.[0]?.result || "") === String(message.from.id);
      paymentDetailsCommand = parsePaymentDetailsMessage(message.text, awaitingInput);
      paymentDetailsFormReply = Boolean(paymentDetailsCommand);
    }
    if (paymentDetailsCommand) {
      if (paymentDetailsCommand.action === "list") {
        if (isBoundRequisitesGroup(message.chat, clubBinding) && /^\/реквизиты(?:@poker21app_bot)?$/iu.test(message.text.trim())) {
          const sent = await widget.send(chatId, telegram, require('../club-team'), redisPipeline,
            { group: true, threadId: message.message_thread_id });
          return res.status(200).json({ ok: true, clubMode: true, paymentDetails: true, sent: Boolean(sent.ok) });
        }
        const sent = await sendPaymentDetailsRegistry(chatId);
        return res.status(200).json({ ok: true, clubMode: true, paymentDetails: true, sent });
      }
      if (!await mayManageClubPayment(chatId, message.from?.id,clubBinding)) {
        const sent = await telegram("sendMessage", { chat_id: chatId, text: "Для этой операции нужен доступ к оплатам клуба." });
        return res.status(200).json({ ok: true, clubMode: true, paymentDetails: false, forbidden: true, sent: Boolean(sent.ok) });
      }
      if (paymentDetailsCommand.action === "prompt") {
        await redisPipeline(
          [["SET", paymentDetailsPlacementKey(chatId), String(message.from?.id || ""), "EX", "600"]],
          { context: "telegram-report.payment-details.placement.set", timeoutMs: 2000 },
        );
        const sent = await sendPaymentPlacementMessage(chatId, message.from?.id, paymentDetailsFormText());
        return res.status(200).json({ ok: true, clubMode: true, paymentDetails: true, prompt: true, sent });
      }
      if (paymentDetailsCommand.action === "invalid") {
        await redisPipeline(
          [["SET", paymentDetailsPlacementKey(chatId), String(message.from?.id || ""), "EX", "600"]],
          { context: "telegram-report.payment-details.placement.retry", timeoutMs: 2000 },
        );
        const sent = await sendPaymentPlacementMessage(chatId, message.from?.id, paymentDetailsFormText(true, paymentDetailsCommand.reason));
        if (sent) {
          await telegram("deleteMessage", { chat_id: chatId, message_id: message.message_id });
        }
        return res.status(200).json({ ok: true, clubMode: true, paymentDetails: false, invalid: true, sent });
      }
      if (paymentDetailsCommand.action === "remove") {
        const currentItems = await listPaymentDetails();
        const ownActive = currentItems.filter((item) => String(item.owner?.chatId) === chatId && ["open", "claimed", "awaiting_receipt", "paid"].includes(item.status));
        if (ownActive.some((item) => item.status !== "open")) {
          const sent = await telegram("sendMessage", { chat_id: chatId, text: "Нельзя удалить заявку, которую уже взяли в работу или отметили оплаченной." });
          return res.status(200).json({ ok: true, clubMode: true, paymentDetails: false, busy: true, sent: Boolean(sent.ok) });
        }
        await Promise.all(ownActive.map(async (item) => { item.status = "cancelled"; item.cancelledAt = new Date().toISOString(); await savePaymentDetails(item); }));
        const sent = await telegram("sendMessage", { chat_id: chatId, text: ownActive.length ? "Реквизиты сняты с публикации." : "У этой группы нет активных реквизитов." });
        return res.status(200).json({ ok: true, clubMode: true, paymentDetails: true, removed: ownActive.length, sent: Boolean(sent.ok) });
      }
      const owner = { ...paymentEntity(clubBinding), chatId };
      const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const item = {
        id,
        owner,
        amountCents: paymentDetailsCommand.amountCents,
        currency: paymentDetailsCommand.currency,
        details: paymentDetailsCommand.details,
        status: "open",
        createdAt: new Date().toISOString(),
        createdBy: String(message.from?.id || ""),
        publicationActor:{id:String(message.from?.id||""),username:message.from?.username},
      };
      const creditCheck = await savePaymentWithinLimit(item);
      if (!creditCheck.saved) {
        const sent = await sendPaymentPlacementMessage(chatId, message.from?.id, creditCheck.unavailable
          ? "❗ Не удалось проверить лимит реквизитов. Заявка не размещена. Попробуйте ещё раз."
          : `❗ <b>Недостаточно доступного лимита.</b> Лимит будет превышен с учётом незавершённых заявок.\nНе хватает: <b>${formatPaymentAmount({ ...item, amountCents: creditCheck.shortfall })}</b>.\nЗаявка не размещена.`);
        if (sent && !creditCheck.unavailable) await telegram("deleteMessage", { chat_id: chatId, message_id: message.message_id });
        return res.status(200).json({ ok: true, paymentDetails: false, creditLimit: true, sent });
      }
      const saved = true;
      if (saved) await redisPipeline([
        ["DEL", paymentDetailsPlacementKey(chatId)],
      ], { context: "telegram-report.payment-details.publish", timeoutMs: 2000 });
      if (saved) markRequisitesChanged();
      const notified = saved ? await broadcastPaymentDetailsNotification(item) : 0;
      const sent = await sendPaymentPlacementMessage(chatId, message.from?.id, saved
          ? `<b>Реквизиты опубликованы</b>\n\nСумма: <b>${formatPaymentAmount(item)}</b>\n${escapeTelegramHtml(item.details)}\n\nДругие клубы и союзы увидят заявку по /реквизиты.\n\nГрупп получили уведомление: <b>${notified}</b>.`
          : "Не удалось опубликовать реквизиты. Ваше сообщение сохранено в чате, попробуйте ещё раз.", [[{ text: "⬅️ Реквизиты", callback_data: "paymenu:list" }]]);
      if (saved && sent) {
        await telegram("deleteMessage", { chat_id: chatId, message_id: message.message_id });
        await redisPipeline([["DEL", paymentPlacementMessageKey(chatId, message.from?.id)]], { context: "payment-placement.message.done", timeoutMs: 2000 });
      }
      return res.status(200).json({ ok: true, clubMode: true, paymentDetails: saved, formReply: paymentDetailsFormReply, notified, sent });
    }
    if (isPaymentConfirmCommand(message.text)) {
      const pending = (await listPaymentDetails()).filter((item) => item.status === "paid" && String(item.owner?.chatId) === chatId);
      if (!pending.length) {
        const sent = await telegram("sendMessage", { chat_id: chatId, text: "Нет поступлений, ожидающих подтверждения." });
        return res.status(200).json({ ok: true, clubMode: true, paymentConfirm: true, pending: 0, sent: Boolean(sent.ok) });
      }
      for (const item of pending) {
        await notifyPaymentParty(chatId, `<b>${escapeTelegramHtml(item.payer?.name || "Плательщик")}</b> сообщил об оплате <b>${formatPaymentAmount(item)}</b>.`, [[
          { text: "Подтвердить", callback_data: `payreq:confirm:${item.id}` },
          { text: "Не поступило", callback_data: `payreq:reject:${item.id}` },
        ]]);
      }
      return res.status(200).json({ ok: true, clubMode: true, paymentConfirm: true, pending: pending.length, sent: true });
    }
    if (isBalanceHistoryCommand(message.text)) {
      const sent = await sendChatBalanceHistory(chatId, clubBinding);
      return res.status(200).json({ ok: true, clubMode: true, balanceHistory: true, sent });
    }
    const balanceCommand = parseBalanceCommand(message.text);
    if (balanceCommand) {
      if (balanceCommand.action === "show") {
        const sent = await sendChatBalance(chatId, clubBinding);
        return res.status(200).json({ ok: true, clubMode: true, balance: true, sent });
      }
      if (balanceCommand.action === "convert") {
        const allowed = await isTelegramChatAdmin(chatId, message.from?.id);
        const text = allowed ? await convertChatBalance(chatId, message, clubBinding, balanceCommand)
          : "Изменять баланс может только администратор этой группы.";
        const sent = await telegram("sendMessage", { chat_id: chatId, text });
        return res.status(200).json({ ok: true, sent: Boolean(sent.ok) });
      }
      if (balanceCommand.action === "reduce") {
        if (!await isTelegramChatAdmin(chatId, message.from?.id)) {
          const sent = await telegram("sendMessage", { chat_id: chatId, text: "Изменять баланс может только администратор этой группы." });
          return res.status(200).json({ ok: true, clubMode: true, balance: false, forbidden: true, sent: Boolean(sent.ok) });
        }
        const current = await getChatBalance(chatId);
        const reduced = reducedBalanceValues(current, balanceCommand.rate);
        if (!reduced) {
          const sent = await telegram("sendMessage", {
            chat_id: chatId,
            text: "Сокращение возможно, только когда рублёвый и долларовый балансы ненулевые и имеют разные знаки.",
          });
          return res.status(200).json({ ok: true, clubMode: true, balance: false, reduced: false, sent: Boolean(sent.ok) });
        }
        const changed = await changeChatBalance(chatId, {
          action: "change",
          rub: { action: "set", cents: reduced.cents },
          usd: { action: "set", cents: reduced.usdCents },
          comment: `Сокращение по курсу ${balanceCommand.rate}`,
        }, message.from, clubBinding);
        const sent = await telegram("sendMessage", {
          chat_id: chatId,
          text: changed ? [
            `<b>Баланс сокращён по курсу ${formatRake(balanceCommand.rate)} ₽/$</b>`,
            "",
            `Было: ${formatBalanceAmount(current.cents, "₽")} · ${formatBalanceAmount(current.usdCents, "$")}`,
            "",
            `<b>Стало: ${formatBalanceAmount(changed.cents, "₽")} · ${formatBalanceAmount(changed.usdCents, "$")}</b>`,
          ].join("\n") : "Не удалось сохранить баланс: Redis недоступен или не настроен.",
          parse_mode: "HTML",
        });
        return res.status(200).json({ ok: true, clubMode: true, balance: Boolean(changed), reduced: Boolean(changed), sent: Boolean(sent.ok) });
      }
      if (balanceCommand.action === "ambiguous") {
        if (!await isTelegramChatAdmin(chatId, message.from?.id)) {
          const sent = await telegram("sendMessage", { chat_id: chatId, text: "Изменять баланс может только администратор этой группы." });
          return res.status(200).json({ ok: true, clubMode: true, balance: false, forbidden: true, sent: Boolean(sent.ok) });
        }
        const current = await getChatBalance(chatId);
        if (current.cents == null && current.usdCents == null) {
          const sent = await telegram("sendMessage", { chat_id: chatId, text: "Сначала укажите валюту: /баланс 50р или /баланс 50$" });
          return res.status(200).json({ ok: true, clubMode: true, balance: false, currencyRequired: true, sent: Boolean(sent.ok) });
        }
        const sent = await telegram("sendMessage", {
          chat_id: chatId,
          text: `Что сделать с суммой ${formatRake(balanceCommand.cents / 100)}?`,
          reply_markup: {
            inline_keyboard: [[
              { text: "➕ Добавить", callback_data: `balance:op:add:${balanceCommand.cents}` },
              { text: "➖ Отнять", callback_data: `balance:op:subtract:${balanceCommand.cents}` },
            ]],
          },
        });
        return res.status(200).json({ ok: true, clubMode: true, balance: true, choice: "operation", sent: Boolean(sent.ok) });
      }
      if (balanceCommand.action === "invalid") {
        const sent = await telegram("sendMessage", { chat_id: chatId, text: "Укажите валюту: /баланс 300р, 40$, /баланс +50$ или /баланс -100р.\nПеревести весь остаток, включая долг (курс в ₽ за $)\n/перевести доллары в рубли курс 87,2\n/перевести рубли в доллары курс 87,2\nВзаимозачёт валют\n/баланс сократить курс 87,2" });
        return res.status(200).json({ ok: true, clubMode: true, balance: false, invalid: true, sent: Boolean(sent.ok) });
      }
      if (!await isTelegramChatAdmin(chatId, message.from?.id)) {
        const sent = await telegram("sendMessage", { chat_id: chatId, text: "Изменять баланс может только администратор этой группы." });
        return res.status(200).json({ ok: true, clubMode: true, balance: false, forbidden: true, sent: Boolean(sent.ok) });
      }
      const changed = await changeChatBalance(chatId, balanceCommand, message.from, clubBinding);
      const formatChange = (change, symbol) => !change ? null : change.action === "adjust"
        ? `${change.cents >= 0 ? "+" : ""}${formatRake(change.cents / 100)} ${symbol}`
        : `установлен ${formatRake(change.cents / 100)} ${symbol}`;
      const operations = [formatChange(balanceCommand.rub, "₽"), formatChange(balanceCommand.usd, "$")].filter(Boolean).join(", ");
      const balances = changed ? [
        changed.cents == null ? null : formatBalanceAmount(changed.cents, "₽"),
        changed.usdCents == null ? null : formatBalanceAmount(changed.usdCents, "$"),
      ].filter(Boolean).join("\n") : "";
      const paymentBalanceLine = changed && isAntiregReportChat(chatId) && String(clubBinding.clubId) === "680649"
        ? `\n\n<b>Баланс по реквизитам:</b>\n${formatBalanceAmount(changed.paymentCents, "₽", true)}`
        : "";
      const balanceOwner = formatBalanceOwner(clubBinding);
      const commentLine = changed?.comment ? `\nКомментарий: ${escapeTelegramHtml(changed.comment)}` : "";
      const sent = await telegram("sendMessage", {
        chat_id: chatId,
        text: changed
          ? `${operations} — изменение баланса\nДата и время: ${formatBalanceTimestamp(changed.timestamp)}${commentLine}\n\n<b>Текущий ${balanceOwner}:</b>\n${balances}${paymentBalanceLine}`
          : "Не удалось сохранить баланс: Redis недоступен или не настроен.",
        parse_mode: "HTML",
      });
      return res.status(200).json({ ok: true, clubMode: true, balance: Boolean(changed), sent: Boolean(sent.ok) });
    }
    const autoReportCommand = parseAutoReportCommand(message.text);
    if (autoReportCommand) {
      if (["964699", "577707", "190714"].includes(String(clubBinding.clubId)) && autoReportCommand === "вкл") {
        const sent = await telegram("sendMessage", { chat_id: chatId, text: "Автоотчёт для этого клуба отключён в настройках главной бухгалтерии." });
        return res.status(200).json({ ok: true, clubMode: true, autoReport: false, blocked: true, sent: Boolean(sent.ok) });
      }
      if (clubBinding.manual && autoReportCommand === "вкл") {
        const sent = await telegram("sendMessage", {
          chat_id: chatId,
          text: "Автоотчёт нельзя включить для ручного клуба. Сначала привяжите группу к клубу из Excel: /привязать клуб ID",
        });
        return res.status(200).json({ ok: true, clubMode: true, autoReport: false, manualClub: true, sent: Boolean(sent.ok) });
      }
      if (autoReportCommand !== "статус" && !await isTelegramChatAdmin(chatId, message.from?.id)) {
        const sent = await telegram("sendMessage", { chat_id: chatId, text: "Менять автоотчёт может только администратор этой группы." });
        return res.status(200).json({ ok: true, clubMode: true, autoReport: false, forbidden: true, sent: Boolean(sent.ok) });
      }
      if (autoReportCommand !== "статус") {
        clubBinding = { ...clubBinding, autoReport: autoReportCommand === "вкл" };
        const saved = await setClubBinding(chatId, clubBinding);
        if (!saved) {
          const sent = await telegram("sendMessage", { chat_id: chatId, text: "Не удалось сохранить настройку автоотчёта." });
          return res.status(200).json({ ok: true, clubMode: true, autoReport: false, saved: false, sent: Boolean(sent.ok) });
        }
      }
      const sent = await telegram("sendMessage", { chat_id: chatId, text: `Автоотчёт: ${clubBinding.autoReport ? "включён" : "выключен"}.` });
      return res.status(200).json({ ok: true, clubMode: true, autoReport: Boolean(clubBinding.autoReport), sent: Boolean(sent.ok) });
    }
    if (clubBinding.type === 'club' && cabinetCommand) {
      const sent = await sendCabinetLink(message);
      return res.status(200).json({ok:true,cabinet:true,sent:Boolean(sent.ok)});
    }
    if (isCommandsCommand(message.text)) {
      const sent = await sendBoundClubCommands(chatId, clubBinding);
      return res.status(200).json({ ok: true, clubMode: true, commands: true, sent });
    }
    if (isPulseCommand(message.text)) {
      const sent = await sendPulseMainMenu(chatId, clubBinding, message.message_id);
      return res.status(200).json({ ok: true, clubMode: true, pulse: true, sent });
    }
    if (isClubAnalysisCommand(message.text)) {
      const unionScope = clubBinding.type === "union";
      const sent = await telegram("sendMessage", {
        chat_id: chatId,
        text: unionScope
          ? `🧠 <b>Разбор союза — ${escapeTelegramHtml(clubBinding.league)}</b>\n\nЧто проанализировать?`
          : `🧠 <b>Разбор клуба — ${escapeTelegramHtml(clubBinding.club)}</b>\n\nОткрываю всю доступную историю игроков.`,
        parse_mode: "HTML",
        reply_to_message_id: message.message_id,
        reply_markup: unionScope ? { inline_keyboard: [
          [{ text: "🌐 Весь союз", callback_data: "pulse:analysis:scope:union" }],
          [{ text: "🏢 Выбрать конкретный клуб", callback_data: "pulse:analysis:clubs" }],
          [{ text: "↩️ Главное меню", callback_data: "pulse:menu", style: "danger" }],
        ] } : clubAnalysisKeyboard(clubBinding),
      });
      return res.status(200).json({ ok: true, clubMode: true, clubAnalysis: true, sent: Boolean(sent.ok) });
    }
    if (isClubPlayersMenuCommand(message.text)) {
      const sent = await sendInsightPlayersMenu(chatId, clubBinding, message.message_id);
      return res.status(200).json({ ok: true, clubMode: true, clubInsightMenu: true, sent });
    }
    if (isClubRaceCommand(message.text)) {
      const sent = await sendClubRace(chatId, clubBinding, message.message_id);
      return res.status(200).json({ ok: true, clubMode: true, clubRace: true, sent });
    }
    if (isReportsMenuCommand(message.text)) {
      const owner = clubBinding.type === "union" ? clubBinding.league : clubBinding.club;
      const sent = await telegram("sendMessage", {
        chat_id: chatId,
        text: `📊 <b>Отчёты — ${escapeTelegramHtml(owner)}</b>\n\nКакой период показать?`,
        parse_mode: "HTML",
        reply_to_message_id: message.message_id,
        reply_markup: pulseTotalsKeyboard(clubBinding),
      });
      return res.status(200).json({ ok: true, clubMode: true, reports: true, sent: Boolean(sent.ok) });
    }
    if (isCurrentClubCommand(message.text)) {
      const sent = await sendCurrentBoundClub(chatId, clubBinding);
      return res.status(200).json({ ok: true, clubMode: true, report: true, sent });
    }
    if (isActivityCommand(message.text)) {
      const sent = await sendBoundActivity(chatId, clubBinding, message.message_id);
      return res.status(200).json({ ok: true, clubMode: true, boundActivity: true, sent });
    }
    if (clubBinding.type === "union" && isBoundUnionTotalCommand(message.text)) {
      const sent = await sendBoundUnionTotal(chatId, clubBinding);
      return res.status(200).json({ ok: true, clubMode: true, unionTotal: true, sent });
    }
    const boundClubTop = clubBinding.type === "union" ? parseClubTopCommand(message.text) : null;
    if (boundClubTop) {
      const sent = await sendBoundUnionClubTop(chatId, clubBinding, boundClubTop);
      return res.status(200).json({ ok: true, clubMode: true, unionClubTop: boundClubTop, sent });
    }
    const boundUnionClubInfo = clubBinding.type === "union" ? parseUnionClubInfoCommand(message.text) : null;
    if (boundUnionClubInfo) {
      const sent = await sendBoundUnionClubInfo(chatId, message.message_id, clubBinding, boundUnionClubInfo);
      return res.status(200).json({ ok: true, clubMode: true, unionClubInfo: boundUnionClubInfo, sent });
    }
    const boundUnionSelection = clubBinding.type === "union" ? parseUnionPeriodSuffix(message.text) : null;
    if (boundUnionSelection && isBoundUnionClubsCommand(boundUnionSelection.text)) {
      if (!boundUnionSelection.data?.leaguePlayerTops) {
        const sent = await telegram("sendMessage", {
          chat_id: chatId,
          text: boundUnionSelection.requested
            ? `Детализация клубов за период ${boundUnionSelection.label} не найдена.`
            : "Детализация клубов за последнюю неделю не найдена.",
        });
        return res.status(200).json({ ok: true, clubMode: true, unionClubs: true, found: false, sent: Boolean(sent.ok) });
      }
      const sent = await sendBoundUnionClubs(chatId, clubBinding, boundUnionSelection.data);
      return res.status(200).json({ ok: true, clubMode: true, unionClubs: true, found: true, sent });
    }
    const boundPlayersCommand = parsePlayersCommand(message.text);
    if (boundPlayersCommand) {
      const sent = clubBinding.type === "union"
        ? await sendBoundUnionPlayerTops(chatId, clubBinding, boundPlayersCommand)
        : await sendBoundClubPlayerTops(chatId, clubBinding, boundPlayersCommand);
      return res.status(200).json({ ok: true, clubMode: true, [clubBinding.type === "union" ? "unionPlayers" : "clubPlayers"]: boundPlayersCommand, sent });
    }
    const boundPlayerQuery = parseEntityCommand(message.text, "игрок");
    if (boundPlayerQuery) {
      const sent = clubBinding.type === "union"
        ? await sendBoundUnionPlayerProfile(chatId, clubBinding, boundPlayerQuery)
        : await sendBoundClubPlayerProfile(chatId, clubBinding, boundPlayerQuery);
      return res.status(200).json({ ok: true, clubMode: true, [clubBinding.type === "union" ? "unionPlayer" : "clubPlayer"]: boundPlayerQuery, sent });
    }
    if (!String(message.text || "").trim().startsWith("/")) {
      return res.status(200).json({ ok: true, clubMode: true, ignored: true });
    }
    if ((String(chatId) === "-4859067732" || String(chatId) === process.env.TELEGRAM_ALL_FRIENDS_CHAT_ID || message.chat.title === "2 Туза | ALL FRIENDS X-Poker") &&
        /^\/выводы(?:@[a-z0-9_]+)?$/iu.test(String(message.text || "").trim())) {
      return res.status(200).json({ ok: true, skipped: true });
    }
    if (clubBinding.type === "union" || !parseReportPeriod(message.text)) {
      const boundName = clubBinding.type === "union" ? clubBinding.league : clubBinding.club;
      const sent = await telegram("sendMessage", {
        chat_id: chatId,
        text: `В этой группе доступна только статистика ${clubBinding.type === "union" ? "союза" : "клуба"} «${boundName}». Отправьте /команды.`,
      });
      return res.status(200).json({ ok: true, clubMode: true, restricted: true, sent: Boolean(sent.ok) });
    }
  }

  if (isRecordBalancesCommand(message.text)) {
    if (isAntiregReportChat(chatId)) {
      return res.status(200).json({ ok: true, balancesRecorded: false, disabled: true });
    }
    if (!isMainReportChat(chatId)) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Команда /записать доступна только в главной группе «Отчёты Два Туза»." });
      return res.status(200).json({ ok: true, balancesRecorded: false, forbidden: true, sent: Boolean(sent.ok) });
    }
    if (!await isTelegramChatAdmin(chatId, message.from?.id)) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Отметить операции записанными может только администратор группы." });
      return res.status(200).json({ ok: true, balancesRecorded: false, forbidden: true, sent: Boolean(sent.ok) });
    }
    if (!isRedisConfigured()) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Операции недоступны: Redis не настроен." });
      return res.status(200).json({ ok: true, balancesRecorded: false, sent: Boolean(sent.ok) });
    }
    const recorded = await redisPipeline([
      ["LLEN", UNRECORDED_BALANCE_OPERATIONS_KEY],
      ["DEL", UNRECORDED_BALANCE_OPERATIONS_KEY],
    ], { context: "telegram-report.balances.record", timeoutMs: 2000 });
    const count = Number(recorded?.[0]?.result || 0);
    const sent = await telegram("sendMessage", {
      chat_id: chatId,
      text: count
        ? `Записано операций: ${count}. Новые операции будут отображаться в разделе «Не записано».`
        : "Незаписанных операций нет. Новые операции будут отображаться в разделе «Не записано».",
      reply_to_message_id: message.message_id,
    });
    return res.status(200).json({ ok: true, balancesRecorded: true, count, sent: Boolean(sent.ok) });
  }

  if (isBalancesCommand(message.text)) {
    if (isAntiregReportChat(chatId)) {
      return res.status(200).json({ ok: true, balances: false, disabled: true });
    }
    if (message.chat?.type === "private" && String(message.from?.id) === chatId) {
      try {
        const clubs = await require("../club-team").ownerBalanceClubs(message.from.id);
        if (clubs) {
          const sent = await sendPrivateClubBalances(chatId, message.message_id, clubs);
          return res.status(200).json({ok:true,balances:true,sent});
        }
      } catch (error) {
        console.error("private-club-balances", error.message);
        const sent = await telegram("sendMessage", {chat_id:chatId,text:"Не удалось загрузить балансы клубов."});
        return res.status(200).json({ok:true,balances:false,sent:Boolean(sent.ok)});
      }
    }
    if (!isMainReportChat(chatId)) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Команда /балансы доступна владельцу в личке и в главной группе «Отчёты Два Туза»." });
      return res.status(200).json({ ok: true, balances: false, forbidden: true, sent: Boolean(sent.ok) });
    }
    const sent = await sendAllChatBalances(chatId, message.message_id);
    return res.status(200).json({ ok: true, balances: true, sent });
  }

  if (isDiamondSalesCommand(message.text)) {
    if (!isMainReportChat(chatId)) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Команда /алмазы доступна только в главной группе." });
      return res.status(200).json({ ok: true, diamondSales: false, forbidden: true, sent: Boolean(sent.ok) });
    }
    if (!await isTelegramChatAdmin(chatId, message.from?.id)) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Указать сумму продажи алмазов может только администратор группы." });
      return res.status(200).json({ ok: true, diamondSales: false, forbidden: true, sent: Boolean(sent.ok) });
    }
    if (!isRedisConfigured()) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Учёт продажи алмазов недоступен: Redis не настроен." });
      return res.status(200).json({ ok: true, diamondSales: false, sent: Boolean(sent.ok) });
    }
    await redisPipeline(
      [["SET", diamondSalesPendingKey(chatId, message.from?.id), "1", "EX", "600"]],
      { context: "telegram-report.diamond-sales.pending.set", timeoutMs: 2000 },
    );
    const prompt = await telegram("sendMessage", {
      chat_id: chatId,
      text: "На какую сумму продано алмазов?\n\nВведите только сумму, например: 50000. Если продаж не было — 0. Новая сумма заменит ранее указанную за текущую отчётную неделю.\n\nДля отмены: /отмена",
      reply_to_message_id: message.message_id,
      reply_markup: { force_reply: true, selective: true, input_field_placeholder: "0" },
    });
    return res.status(200).json({ ok: true, diamondSales: true, sent: Boolean(prompt.ok) });
  }

  if (isRomanTotalCommand(message.text)) {
    if (!isMainReportChat(chatId)) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Команда /итого Роман доступна только в главной группе." });
      return res.status(200).json({ ok: true, romanTotal: false, forbidden: true, sent: Boolean(sent.ok) });
    }
    if (!await isTelegramChatAdmin(chatId, message.from?.id)) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Фиксировать итог Романа может только администратор группы." });
      return res.status(200).json({ ok: true, romanTotal: false, forbidden: true, sent: Boolean(sent.ok) });
    }
    if (!isRedisConfigured()) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Итог Романа недоступен: Redis не настроен." });
      return res.status(200).json({ ok: true, romanTotal: false, sent: Boolean(sent.ok) });
    }
    await redisPipeline(
      [["SET", romanTotalPendingKey(chatId, message.from?.id), JSON.stringify({ stage: "managers" }), "EX", "600"]],
      { context: "telegram-report.roman-total.pending.set", timeoutMs: 2000 },
    );
    const prompt = await telegram("sendMessage", {
      chat_id: chatId,
      text: "Сколько отправили менеджеры в общей сумме?\n\nВведите только сумму, например: 50000. Если ничего не отправили — 0.\n\nДля отмены: /отмена",
      reply_to_message_id: message.message_id,
      reply_markup: { force_reply: true, selective: true, input_field_placeholder: "0" },
    });
    const sent = Boolean(prompt.ok);
    return res.status(200).json({ ok: true, romanTotal: true, sent });
  }

  if (isTransferBalancesCommand(message.text)) {
    if (!isMainReportChat(chatId)) {
      const sent = await telegram("sendMessage", { chat_id: chatId, text: "Команда /переводы доступна только в главной группе «Отчёты Два Туза»." });
      return res.status(200).json({ ok: true, transferBalances: false, forbidden: true, sent: Boolean(sent.ok) });
    }
    const sent = await sendAllPaymentBalances(chatId, message.message_id);
    return res.status(200).json({ ok: true, transferBalances: true, sent });
  }


  const unionSelection = parseUnionPeriodSuffix(message.text);
  const unionText = unionSelection.text;
  const unionData = unionSelection.data;

  if (isPeriodCommand(unionText)) {
    if (unionSelection.requested && !unionData) {
      const sent = await telegram("sendMessage", {
        chat_id: chatId,
        text: `Статистика за период ${unionSelection.label} не найдена. Отправьте /период, чтобы увидеть доступные недели.`,
        reply_to_message_id: message.message_id,
      });
      return res.status(200).json({ ok: true, period: true, found: false, sent: Boolean(sent.ok) });
    }
    const sent = await sendPeriod(chatId, message.message_id, unionSelection);
    return res.status(200).json({ ok: true, period: true, found: true, sent });
  }

  const isUnionCommand = isActivityCommand(unionText) || isRakeSummaryCommand(unionText) || isGamesCommand(unionText) ||
    isCalculationsCommand(unionText) || isUnionsCommand(unionText) || isUnionTotalsCommand(unionText) ||
    isClubsCommand(unionText) || isClubTotalsCommand(unionText) ||
    isChineseCommand(unionText) ||
    isShareCommand(unionText) ||
    isOverviewCommand(unionText) || isLeaderboardsCommand(unionText) ||
    isKickbacksCommand(unionText) ||
    isJackpotCommand(unionText) || isOverlaysCommand(unionText) || Boolean(parsePlayersCommand(unionText)) ||
    Boolean(parseEntityCommand(unionText, "клуб")) || Boolean(parseEntityCommand(unionText, "игрок"));
  if (unionSelection.requested && isUnionCommand && !unionData) {
    const sent = await telegram("sendMessage", {
      chat_id: chatId,
      text: `Статистика за период ${unionSelection.label} не найдена. Отправьте /период, чтобы увидеть доступные недели.`,
      reply_to_message_id: message.message_id,
    });
    return res.status(200).json({ ok: true, found: false, sent: Boolean(sent.ok) });
  }

  if (isActivityCommand(unionText)) {
    const sent = await sendActivity(chatId, message.message_id, unionData);
    return res.status(200).json({ ok: true, activity: true, sent });
  }

  const clubQuery = parseEntityCommand(unionText, "клуб");
  if (clubQuery) {
    const sent = isAntiregReportChat(chatId) && !unionSelection.requested
      ? await sendGlobalClubProfile(chatId, message.message_id, clubQuery)
      : await sendClubProfile(chatId, message.message_id, clubQuery, unionData);
    return res.status(200).json({ ok: true, club: true, sent });
  }

  const playerQuery = parseEntityCommand(unionText, "игрок");
  if (playerQuery) {
    const sent = await sendPlayerProfile(chatId, message.message_id, playerQuery, unionData);
    return res.status(200).json({ ok: true, player: true, sent });
  }

  const playersCommand = parsePlayersCommand(unionText);
  if (playersCommand) {
    const sent = await sendPlayerTops(chatId, message.message_id, playersCommand, unionData);
    return res.status(200).json({ ok: true, players: playersCommand, sent });
  }

  if (isJackpotCommand(unionText)) {
    const sent = await sendJackpot(chatId, message.message_id, unionData);
    return res.status(200).json({ ok: true, jackpot: true, sent });
  }

  if (isCalculationsCommand(unionText)) {
    const sent = await sendCalculations(chatId, message.message_id, unionData);
    return res.status(200).json({ ok: true, calculations: true, sent });
  }

  if (isUnionsCommand(unionText)) {
    const stopGeneration = await getChatStopGeneration(chatId);
    await markChatCommandActive(chatId);
    let sent;
    try {
      sent = await sendUnionReports(chatId, message.message_id, unionData, stopGeneration);
    } finally {
      await clearChatCommandActive(chatId);
    }
    return res.status(200).json({ ok: true, unions: true, sent });
  }

  if (isUnionTotalsCommand(unionText)) {
    const sent = await sendUnionTotals(chatId, message.message_id, unionData);
    return res.status(200).json({ ok: true, unionTotals: true, sent });
  }

  if (isClubsCommand(unionText)) {
    if (!await claimClubBroadcast(update, message)) {
      return res.status(200).json({ ok: true, clubs: true, duplicate: true });
    }
    const stopGeneration = await getChatStopGeneration(chatId);
    await markChatCommandActive(chatId);
    let sent;
    try {
      sent = await sendClubReports(chatId, message.message_id, unionData, stopGeneration);
    } finally {
      await clearChatCommandActive(chatId);
    }
    return res.status(200).json({ ok: true, clubs: true, sent });
  }

  if (isClubTotalsCommand(unionText)) {
    const sent = await sendClubTotals(chatId, message.message_id, unionData);
    return res.status(200).json({ ok: true, clubTotals: true, sent });
  }

  if (isChineseCommand(unionText)) {
    const sent = await sendChineseRake(chatId, unionData);
    return res.status(200).json({ ok: true, chinese: true, sent });
  }

  if (isShareCommand(unionText)) {
    const sent = await sendShareDistribution(chatId, unionData);
    return res.status(200).json({ ok: true, share: true, sent });
  }

  if (isLeaderboardsCommand(unionText)) {
    if (!isMainReportChat(chatId)) return res.status(200).json({ ok: true, leaderboards: false, forbidden: true });
    const sent = await sendLeaderboardRewards(chatId, message.message_id, unionData);
    return res.status(200).json({ ok: true, leaderboards: true, sent });
  }

  if (isOverviewCommand(unionText)) {
    const sent = await sendOverview(chatId, unionData);
    return res.status(200).json({ ok: true, summary: true, sent });
  }

  if (isKickbacksCommand(unionText)) {
    const sent = await sendKickbacks(chatId, unionData);
    return res.status(200).json({ ok: true, kickbacks: true, sent });
  }

  if (isGamesCommand(unionText)) {
    const sent = await sendGames(chatId, message.message_id, unionData);
    return res.status(200).json({ ok: true, games: true, sent });
  }

  if (isOverlaysCommand(unionText)) {
    const sent = await sendOverlays(chatId, message.message_id, unionData);
    return res.status(200).json({ ok: true, overlays: true, sent });
  }

  if (isCommandsCommand(message.text)) {
    const sent = await sendCommands(chatId, message.message_id);
    return res.status(200).json({ ok: true, commands: true, sent });
  }

  if (isRakeSummaryCommand(unionText)) {
    const sent = await sendRakeSummary(chatId, message.message_id, unionData);
    return res.status(200).json({ ok: true, summary: true, sent });
  }

  const period = parseReportPeriod(message.text);
  if (!period) return res.status(200).json({ ok: true });

  const storedReport = findReport(chatId, period, clubBinding?.clubId || null);
  const servicePercent = DEFAULT_SERVICE_PERCENT;
  const report = storedReport ? reportWithServicePercent(storedReport, servicePercent) : null;
  if (!report) {
    await telegram("sendMessage", {
      chat_id: chatId,
      text: "Отчёт за этот период не найден. Используйте /отчет 27.07-02.08, /отчет прошлая неделя или /отчет позапрошлая.",
      reply_to_message_id: message.message_id,
    });
    return res.status(200).json({ ok: true, found: false });
  }

  const start = dateParts(report.startDate);
  const end = dateParts(report.endDate);
  const periodText = `${String(start.day).padStart(2, "0")}.${String(start.month).padStart(2, "0")}.${start.year}–${String(end.day).padStart(2, "0")}.${String(end.month).padStart(2, "0")}.${end.year}`;
  const sent = await telegram("sendPhoto", {
    chat_id: chatId,
    photo: `${APP_ORIGIN}${report.imagePath}`,
    caption: `Отчёт клуба «${report.club}»\nПериод: ${periodText}\n\nИтого к расчёту: ${formatRub(report.total)}`,
    reply_to_message_id: message.message_id,
  });
  if (!sent.ok) {
    console.error("telegram-report-webhook: sendPhoto failed", sent.description || "unknown error");
  }
  const excelUrl = report.excelPath ? encodeURI(`${REPORT_FILES_ORIGIN}${report.excelPath}`) : "";
  const excelFilename = report.excelPath ? decodeURIComponent(report.excelPath.split("/").at(-1)) : "report.xlsx";
  const documentSent = report.excelPath
    ? await telegramDocument({
        chat_id: chatId,
        caption: `Excel-отчёт клуба «${report.club}»\nПериод: ${periodText}`,
        reply_to_message_id: message.message_id,
      }, excelUrl, excelFilename)
    : { ok: false, description: "Excel path is missing" };
  if (!documentSent.ok) {
    console.error("telegram-report-webhook: sendDocument failed", documentSent.description || "unknown error");
  }
  return res.status(200).json({
    ok: true,
    found: true,
    sent: Boolean(sent.ok && documentSent.ok),
    photoSent: Boolean(sent.ok),
    documentSent: Boolean(documentSent.ok),
  });
};

module.exports = async (req, res) => {
  if (req.method !== "POST" || !BOT_TOKEN || !WEBHOOK_SECRET || req.headers["x-telegram-bot-api-secret-token"] !== WEBHOOK_SECRET) return handler(req, res);
  const update=typeof req.body==='string'?JSON.parse(req.body):req.body||{};
  const event=update.callback_query||update.widget_query||update.message||update.edited_message||update.inline_query;
  if(event && isRedisConfigured()){
    const chat=event.chat||event.message?.chat;
    const binding=chat && await getClubBinding(chat.id);
    if(await require('../club-team').botAccessBlocked(event.from?.id,binding?.clubId)){
      return res.status(200).json({ok:true});
    }
  }
  return interaction.run(req, res, (request, response) => withRequisiteUpdates(() => handler(request, response), telegram, paymentRegistryRenderer()), telegram);
};
module.exports.enqueueWeeklySummaries = enqueueWeeklySummaries;
module.exports.weeklySummary = weeklySummary;
module.exports.scheduleBannerView = scheduleBannerView;
module.exports.scheduleBannerTodayPage = scheduleBannerTodayPage;
module.exports.sendScheduleBannerDay = sendScheduleBannerDay;
module.exports.scheduleBannerCallbackSelection = scheduleBannerCallbackSelection;
module.exports.isBannerChat = isBannerChat;

module.exports.clubCabinet = async function clubCabinet(req, res) {
  if (req.method !== "GET") return res.status(405).end();
  const schedule = isRedisConfigured() ? await getTournamentSchedule(ANTIREG_REPORT_CHAT_ID) : DEFAULT_TOURNAMENT_SCHEDULE;
  const date = moscowDateParts();
  const day = SCHEDULE_BANNER_DAYS.find(([, label]) => label.toLowerCase() === date.weekday)?.[0];
  const rows = expandScheduleRows(schedule).map(row => ({
    text: row.text, category: row.category, today: scheduleIsToday(row, date),
  }));
  res.setHeader("Cache-Control", "public, max-age=30");
  return res.status(200).json({ day, rows, days: SCHEDULE_BANNER_DAYS, banners: SCHEDULE_BANNERS });
};

module.exports.clubDashboard = async function clubDashboard(clubId,includeBalances=true,week) {
  const periods=insightPeriods().filter(p=>boundClubData({clubId},p));
  if(!periods.some(p=>p.endDate===unionDirectory.endDate)&&boundClubData({clubId},latestUnionData))
    periods.unshift({...latestUnionData,startDate:unionDirectory.startDate,endDate:unionDirectory.endDate});
  const selected=week===undefined?periods[0]:periods.find(p=>p.endDate===week);
  if(!selected)throw Object.assign(Error('За эту неделю нет отчёта клуба.'),{status:404});
  const club=boundClubData({clubId},selected);
  if (!club) throw Error("Unknown club");
  const binding = {type:"club", clubId, club:club.name};
  const activity = playerHistoryForBinding(binding,selected.endDate);
  const reportMap = new Map();
  for (const row of [...historicalClubReports(clubId), ...reportIndex.reports.filter(r => String(r.clubId) === clubId)]) {
    const key = row.startDate + "/" + row.endDate;
    const old = reportMap.get(key) || {};
    reportMap.set(key,{start:row.startDate,end:row.endDate,image:row.imagePath || old.image,excel:row.excelPath || old.excel});
  }
  const groups = {};
  for (const [key,label] of Object.entries({key:"Ключевые игроки",new:"Новые",returned:"Вернувшиеся",inactive:"Не играли",growth:"Рост рейка",decline:"Снижение рейка",attention:"Обратить внимание"})) {
    groups[label] = (activity[key] || []).map(p => ({nick:p.nick,id:p.id,value:key==="key"?p.totalRake:key==="growth"||key==="decline"?p.delta:p.currentRake,lastDate:key==="inactive"?p.lastDate:undefined,reason:key==="attention"?p.attentionReason:undefined}));
  }
  const weeklyActivity=selected.activity?.clubs?.find(row=>String(row.clubId)===clubId);
  const activeIds=new Set(selected.activity?.activeIdsByClub?.[clubId]?.map(String)||
    insightRowsForBinding(selected,binding).filter(row=>row.active).map(row=>row.id));
  const withRake=(club.playerRows || []).filter(player=>player.rake>0).length;
  const activePlayers={total:weeklyActivity?.activePlayers ?? null,withRake,
    withoutRake:weeklyActivity ? weeklyActivity.activePlayers-withRake : null};
  const rake={total:club.rake,cash:club.cashRake,mtt:club.mttRake,sng:club.sngRake};
  const result = {activePlayers,rake,name:club.name,clubId,period:[selected.startDate,selected.endDate],weeks:periods.map(p=>p.endDate),
    rakeHistory:periods.slice().reverse().map(p=>({start:p.startDate,end:p.endDate,total:boundClubData(binding,p).rake??null})),metrics:{
    'Активные игроки за неделю':weeklyActivity?.activePlayers, 'Общий рейк, ₽':club.rake,
    'Рейк с кеш-столов, ₽':club.cashRake, 'Рейк с многостоловых турниров, ₽':club.mttRake,
    'Рейк с турниров Sit & Go, ₽':club.sngRake},

    players:(club.playerRows || []).map(p=>({nick:p.nick,id:p.id,rake:p.rake,winnings:p.winnings,active:activeIds.has(String(p.id))})).sort((a,b)=>b.rake-a.rake),
    groups,activityPeriod:activity.periods[0]?.endDate,conclusion:activity.currentMissing || !activity.periods.length ? "" : weeklyActivityConclusion(activity).conclusion,
    reports:[...reportMap.values()].sort((a,b)=>b.end.localeCompare(a.end)),accounts:[]};
  if(includeBalances)Object.assign(result,await module.exports.clubBalances(clubId,true));
  return result;
};

// A ledger identifier can predate the club's cabinet. Both interfaces read the original ledger.
const directClubAccounts=clubCredit.directAccounts;
// ALL FRIENDS PLUS displays the AF UNION main ledger in its cabinet.
const cabinetMainLedgers=clubCredit.cabinetMainLedgers;
async function linkedMainBalance(clubId,run){
  const ledger=cabinetMainLedgers.get(clubId);
  if(!ledger)return null;
  const [[rub,usd]]=await run([['MGET',chatBalanceKey(ledger),chatBalanceUsdKey(ledger)]]);
  if(rub==null||![Number(rub),Number(usd??0)].every(Number.isSafeInteger))throw Error('Основной баланс недоступен');
  return {rub:Number(rub),usd:Number(usd??0)};
}

async function cabinetAccountIds(ids,run){
  const accounts=new Map();
  const legacy=new Set();
  for(const id of ids){
    const linked=require('../club-ledger-account').linkedGroup(id);
    const direct=linked?[linked]:directClubAccounts.get(id);
    if(direct)accounts.set(id,new Set(direct));
    else legacy.add(id);
  }
  if(!legacy.size)return accounts;
  const prefix=clubBindingKey('');
  const assigned=new Set([...directClubAccounts.values()].flat());
  let cursor='0';
  do{
    const [page]=await run([['SCAN',cursor,'MATCH',prefix+'*','COUNT',200]]);
    cursor=String(page[0]);
    const keys=page[1].filter(key=>!assigned.has(key.slice(prefix.length))&&!isMainReportChat(key.slice(prefix.length)));
    if(!keys.length)continue;
    const [bindings]=await run([['MGET',...keys]]);
    bindings.forEach((raw,i)=>{
      const binding=JSON.parse(raw),id=String(binding?.clubId);
      if(binding?.type!=='club'||!legacy.has(id))return;
      if(!accounts.has(id))accounts.set(id,new Set());
      accounts.get(id).add(keys[i].slice(prefix.length));
    });
  }while(cursor!=='0');
  const idsWithoutDirect=[...legacy];
  const [markers]=await run([['MGET',...idsWithoutDirect.map(id=>'poker21:club-cabinet:standalone:'+id)]]);
  for(const [index,id] of idsWithoutDirect.entries()){
    if(!accounts.has(id)||markers[index]==='1'){
      if(!accounts.has(id))accounts.set(id,new Set());
      accounts.get(id).add('club-'+id);
    }
  }
  return accounts;
}

module.exports.mergeCabinetRequisiteBalances = async function (operationId, actor, clubs, run) {
  const ids = Object.keys(clubs);
  if (!ids.length) return { count: 0, clubCount: 0, cents: 0, usdCents: 0 };
  const accounts = await cabinetAccountIds(ids, run);
  const prefix = clubBindingKey('');
  const keys = await scanRedisKeys(prefix + '*', 'requisite-merge.bindings', { strict: true });
  const groupsByClub = new Map(ids.map(id => [id, new Set()]));
  const boundGroups = new Set();
  for (let offset = 0; offset < keys.length; offset += 100) {
    const batch = keys.slice(offset, offset + 100);
    const [bindings] = await run([['MGET', ...batch]]);
    bindings.forEach((raw, index) => {
      const group = batch[index].slice(prefix.length);
      if (!/^-[1-9]\d*$/.test(group) || !raw || isMainReportChat(group)) return;
      boundGroups.add(group);
      const binding = JSON.parse(raw);
      if (binding.type === 'club') groupsByClub.get(String(binding.clubId))?.add(group);
    });
  }

  const sources = new Map();
  for (const id of ids) {
    const groupIds = groupsByClub.get(id);
    const chats = new Set(['club-' + id, ...(accounts.get(id) || []), ...groupIds]);
    // A linked union receives the notice without becoming another payment source.
    const mainGroup = cabinetMainLedgers.get(id);
    if (mainGroup && boundGroups.has(mainGroup)) groupIds.add(mainGroup);
    for (const chat of chats) {
      const canonical = ledgerAccount(chat);
      if (boundGroups.has(canonical)) groupIds.add(canonical);
    }
    for (const chat of chats) {
      const canonical = ledgerAccount(chat);
      const target = chat === 'club-' + id ? cabinetMainLedgers.get(id) || mainLedgerAccount(chat) : mainLedgerAccount(chat);
      for (const [currency, kind, targetKey] of [
        ['rub', 'payment-balance', chatBalanceKey(target)],
        ['usd', 'payment-balance-usd', chatBalanceUsdKey(target)],
      ]) {
        for (const sourceAccount of new Set([chat, canonical])) {
          const source = `poker21:telegram-report:${kind}:${sourceAccount}`;
          const previous = sources.get(source);
          if (previous && (previous.clubId !== id || previous.target !== targetKey)) {
            throw Object.assign(Error('Один баланс привязан к нескольким клубам. Проверьте привязки.'), {status:409});
          }
          sources.set(source, {source, target:targetKey, chatId:target, history:chatBalanceHistoryKey(target),
            paymentHistory:paymentMergeHistoryKey(canonical), currency, clubId:id,
            clubName:clubs[id], groupIds:[...groupIds]});
        }
      }
    }
  }
  return mergeRequisiteBalances(operationId, actor, [...sources.values()]);
};

async function dealClubGroups(ids,run=async commands=>
  (await redisPipeline(commands,{context:"deal.club-groups",throwOnError:true})).map(row=>row.result)){
  const accounts=await cabinetAccountIds([...new Set(ids.filter(Boolean).map(String))],run);
  return new Map([...accounts].map(([id,chats])=>[
    id,[...new Set([...chats,...(cabinetMainLedgers.has(id)?[cabinetMainLedgers.get(id)]:[])].map(ledgerAccount).filter(chat=>/^-[1-9]\d*$/u.test(chat)))],
  ]));
}
module.exports.dealClubGroups=dealClubGroups;

module.exports.cabinetAccountIds=cabinetAccountIds;
async function personalBalanceChanges(ids,actor,range,read){
  const accounts=await cabinetAccountIds(ids,read);
  const keys=new Set();
  for(const [club,chats] of accounts){
    for(const chat of new Set([...chats,'club-'+club])){
      keys.add(paymentMergeHistoryKey(chat));
      keys.add(chatBalanceHistoryKey(chat));
    }
    if(cabinetMainLedgers.has(club))keys.add(chatBalanceHistoryKey(cabinetMainLedgers.get(club)));
  }
  const operations=new Set();
  let pages=[...keys];
  for(let offset=0;pages.length;offset+=100){
    const next=[];
    for(let i=0;i<pages.length;i+=40){
      const batch=pages.slice(i,i+40);
      const results=await read(batch.map(key=>['LRANGE',key,offset,offset+99]));
      results.forEach((rows,index)=>{
        for(const raw of rows){
          const row=JSON.parse(raw),at=Date.parse(row.timestamp);
          if(row.actor==='Владелец · '+actor&&['Ручное списание','Ручное начисление'].includes(row.comment)&&
            (!range||(at>=range.start&&at<range.end)))operations.add(row.operationId);
        }
        if(rows.length===100)next.push(batch[index]);
      });
    }
    pages=next;
  }
  const emptyAmounts=()=>({rub:{debit:0,credit:0},usd:{debit:0,credit:0}});
  const totals=new Map(ids.map(id=>[id,{...emptyAmounts(),payment:emptyAmounts()}]));
  const list=[...operations];
  for(let i=0;i<list.length;i+=100){
    const [values]=await read([['MGET',...list.slice(i,i+100).map(id=>'poker21:club-cabinet:adjustment:'+id)]]);
    for(const raw of values){
      if(!raw)throw Error('Не найдена запись ручной операции');
      const [club,owner,ledger,currency,delta]=JSON.parse(raw);
      const amounts=totals.get(club);
      if(owner!==actor||!amounts)continue;
      const direction=delta<0?'debit':'credit';
      amounts[currency][direction]+=delta;
      if(ledger==='payment')amounts.payment[currency][direction]+=delta;
    }
  }
  return totals;
}
module.exports.personalBalanceChanges=personalBalanceChanges;
module.exports.adjustCabinetBalance=async function(body,id,run){
  const {clubId,ledger,currency,direction,requestId}=body;
  const amount=clubCredit.parse(body.amount);
  if(!['main','payment'].includes(ledger)||!['rub','usd'].includes(currency)||!['credit','debit'].includes(direction)||
    !amount||amount>900000000000000||!/^[-a-f0-9]{36}$/i.test(requestId))throw Object.assign(Error('Проверьте счёт, валюту и сумму.'),{status:400});
  const accounts=(await cabinetAccountIds([clubId],run)).get(clubId);
  const linked=ledger==='main'&&cabinetMainLedgers.get(clubId);
  const chat=linked||[...accounts].sort()[0];
  const standalone=chat==='club-'+clubId;
  const checkBinding=!linked&&!standalone&&!directClubAccounts.has(clubId);
  const balanceKey=ledger==='main'?(currency==='rub'?chatBalanceKey:chatBalanceUsdKey):(currency==='rub'?paymentBalanceKey:paymentBalanceUsdKey);
  const delta=direction==='credit'?amount:-amount;
  const entry={timestamp:new Date().toISOString(),operationId:requestId,actor:'Владелец · '+id,comment:direction==='credit'?'Ручное начисление':'Ручное списание',[currency]:{action:'adjust',cents:delta}};
  const [status]=await run([['EVAL',`
    local prior=redis.call('GET',KEYS[3])
    if prior then return prior==ARGV[1] and 'ok' or 'duplicate' end
    if ARGV[4]=='1' then
      local binding=cjson.decode(redis.call('GET',KEYS[4]) or '{}')
      if binding.type~='club' or tostring(binding.clubId)~=ARGV[5] then return 'binding' end
    end
    local kind=redis.call('TYPE',KEYS[2]).ok
    if kind~='none' and kind~='list' then return 'history' end
    local n=tonumber(redis.call('GET',KEYS[1]) or '0')
    if not n or math.abs(n+tonumber(ARGV[2]))>900000000000000 then return 'limit' end
    redis.call('INCRBY',KEYS[1],ARGV[2])
    redis.call('LPUSH',KEYS[2],ARGV[3])
    redis.call('SET',KEYS[3],ARGV[1])
    if ARGV[6]=='1' then redis.call('SET',KEYS[5],'1') end
    return 'ok'`,5,balanceKey(chat),(ledger==='main'?chatBalanceHistoryKey:paymentMergeHistoryKey)(chat),
    'poker21:club-cabinet:adjustment:'+requestId,clubBindingKey(chat),'poker21:club-cabinet:standalone:'+clubId,
    JSON.stringify([clubId,id,ledger,currency,delta]),delta,JSON.stringify(entry),checkBinding?'1':'0',clubId,standalone?'1':'0']]);
  if(status!=='ok')throw Object.assign(Error('Не удалось изменить баланс. Обновите карточку.'),{status:409});
  return {ok:true};
};
module.exports.clubBalanceTotals=async function clubBalanceTotals(ids,run){
  const accounts=await cabinetAccountIds(ids,run),totals=new Map();
  const groups=Array.from(accounts,([id,chats])=>Array.from(chats,chat=>({id,chat}))).flat();
  const sharedLedgers=new Set(groups.filter(g=>ledgerPeer(g.chat)).map(g=>ledgerAccount(g.chat)));
  await Promise.all([...sharedLedgers].map(chat=>mergeSharedLedger(chat,redisPipeline)));
  for(let start=0;start<groups.length;start+=100){
    const batch=groups.slice(start,start+100);
    const [values]=await run([['MGET',...batch.flatMap(g=>[chatBalanceKey(g.chat),chatBalanceUsdKey(g.chat),paymentBalanceKey(g.chat),paymentBalanceUsdKey(g.chat)])]]);
    batch.forEach((g,i)=>{
      const total=totals.get(g.id)||{rub:0,usd:0,paymentRub:0,paymentUsd:0};
      ['rub','usd','paymentRub','paymentUsd'].forEach((key,j)=>{total[key]+=Number(values[i*4+j]??0);});
      if(!Object.values(total).every(Number.isSafeInteger))throw Error('Некорректный баланс');
      totals.set(g.id,total);
    });
  }
  for(const [id,total] of totals){
    if(cabinetMainLedgers.has(id))Object.assign(total,await linkedMainBalance(id,run));
  }
  return totals;
};
async function withdrawalAccount(clubId,requested,run){
  const accounts=(await cabinetAccountIds([clubId],run)).get(clubId);
  const account=requested?cabinetAccount(requested):(accounts?.size===1 && [...accounts][0]);
  if(!account||!accounts?.has(account))throw Object.assign(Error('Выберите привязанный счёт клуба.'),{status:409});
  return account;
}
module.exports.withdrawalAccount=withdrawalAccount;
// These exact reservations were included in the house's 23–29 November reconciliation.
const reconciledHouseWithdrawals=new Set([
  'ef9b8d75-acf9-41cc-bd85-7535d5f51960',
  'eca7b4ea-becf-434d-acae-46ed7a7b60f3',
  'ebbf64d1-0c00-4029-8483-b7972ea23ced',
  '3eb0c21b-48de-4cbb-954d-17554014acb4',
  '43f1d51c-41c8-4963-bc17-5c89cd91f9a9',
  'f9a3664e-fcb9-4cf9-8185-7a7dd2a7b612',
  '97ec8c0f-a280-449c-abb4-7241c6e55f4d',
  'f6971395-80b4-41e7-9d3d-9a54ae2e1d5b',
  '63ddc653-daa5-4f61-976d-86822aadd288',
  '52cb7986-d167-4a7f-8207-779431383d79',
]);
async function postDepositWithdrawal(credit,run,confirmationActor){
  if(reconciledHouseWithdrawals.has(credit.id))return {status:'legacy',id:'deposit-'+credit.id};
  const ownerId='758417',payerId=String(credit.clubId);
  if(ownerId===payerId||!Number.isSafeInteger(credit.amountCents)||credit.amountCents<=0||credit.amountCents>10000000000)throw Error('Некорректная бронь');
  const owner=await withdrawalAccount(ownerId,null,run),payer=await withdrawalAccount(payerId,credit.account,run);
  if(ledgerAccount(owner)===ledgerAccount(payer))throw Error('Счета клубов совпадают');
  await Promise.all([owner,payer].map(chat=>mergeSharedLedger(chat,redisPipeline)));
  const id='deposit-'+credit.id, confirmedAt=new Date(credit.confirmedAt).toISOString();
  const feeBps=await settlementFeeBps(payerId,credit.takingFeeBps);
  const delta=paymentBalanceDeltas(credit.amountCents,feeBps);
  const item={id,reservationId:credit.id,takingFeeBps:feeBps,currency:'rub',amountCents:credit.amountCents,status:'confirmed',confirmedAt,
    ...(confirmationActor?{manualPostedAt:new Date().toISOString(),confirmationActor}:{}),balanceOperation:delta,
    owner:{type:'club',id:ownerId,name:'Два Туза',chatId:owner},
    payer:{type:'club',id:payerId,name:await require('../club-team').cabinetClubName(payerId)||payerId,chatId:payer}};
  const day=new Date(Number(credit.confirmedAt)+10800000).toISOString().slice(0,10).replace(/-/g,'');
  const groupChats=await settlementGroups(item,run);
  const legacyId='deposit-'+day+'-'+ownerId+'-'+payerId+'-'+String(credit.amountCents/100);
  const [result]=await run([['EVAL',`
    if redis.call('EXISTS',KEYS[1])==1 then return 'already' end
    if ARGV[7]=='legacy' and redis.call('EXISTS',KEYS[7])==1 then return 'legacy' end
    local prior=redis.call('GET',KEYS[2])
    if prior and string.sub(prior,1,11)=='processing:' then return redis.error_reply('Withdrawal requires reconciliation') end
    local function valid(key,kind)
      local t=redis.call('TYPE',key).ok
      return t=='none' or t==kind
    end
    if not valid('poker21:financial-outbox:due','zset') or not valid(KEYS[5],'list') or not valid(KEYS[6],'list') then return redis.error_reply('Invalid history') end
    local balances={}
    for i=3,4 do
      local v=redis.call('GET',KEYS[i]) or '0'
      if not string.match(v,'^%-?[1-9]%d*$') and v~='0' or math.abs(tonumber(v))>900000000000000 then return redis.error_reply('Invalid balance') end
      balances[i]=tonumber(v)
    end
    local saved=cjson.decode(ARGV[1])
    if prior then
      local old=cjson.decode(prior)
      if old.operationId~=ARGV[5] or old.rub.cents~=tonumber(ARGV[3]) or not redis.call('LPOS',KEYS[6],prior) then return redis.error_reply('Previous credit requires reconciliation') end
    else
      saved.payerAfter=balances[4]+tonumber(ARGV[3])
    end
    saved.ownerAfter=balances[3]+tonumber(ARGV[2])
    local commit={KEYS[1],cjson.encode(saved),KEYS[2],ARGV[4],KEYS[3],string.format('%.0f',saved.ownerAfter)}
    if not prior then
      table.insert(commit,KEYS[4])
      table.insert(commit,string.format('%.0f',saved.payerAfter))
    end
    -- Redis does not roll back earlier writes on a Lua error. Block re-entry
    -- before side effects; commit both balances and the receipt in one command.
    redis.call('SET',KEYS[2],'processing:'..ARGV[4])
    local referral
    if prior then
      redis.call('LREM',KEYS[6],1,prior)
    else
      ${require('../club-referrals').lua}
      referral=creditReferral(saved.payer.id,saved.amountCents,saved.currency,saved.confirmedAt,saved.id,saved.balanceOperation.feeCents,saved.payer.name)
    end
    saved.referral=referral
    if prior then saved.takingFeeBps=nil end
    commit[2]=cjson.encode(saved)
    local eventId='withdrawal-group:'..saved.reservationId
    local event={kind='withdrawal-group',groupChats=cjson.decode(ARGV[6]),item=saved,ownerAfter=saved.ownerAfter,payerAfter=saved.payerAfter}
    redis.call('SET','poker21:financial-outbox:'..eventId,cjson.encode(event))
    redis.call('ZADD','poker21:financial-outbox:due',0,eventId)
    redis.call('LPUSH',KEYS[5],ARGV[4])
    redis.call('MSET',unpack(commit))
    if referral and referral.credit>0 then return 'posted-referral' end
    return 'posted'
  `,7,paymentDetailsKey(id),'poker21:withdrawal-credit:'+credit.id,paymentBalanceKey(owner),paymentBalanceKey(payer),
    PAYMENT_DETAILS_INDEX_KEY,paymentMergeHistoryKey(payer),paymentDetailsKey(legacyId),
    JSON.stringify(item),delta.ownerDeltaCents,delta.payerDeltaCents,id,'withdrawal:'+credit.id,JSON.stringify(groupChats),credit.takingFeeBps==null?'legacy':'booked']]);
  if(result==='posted-referral'){
    await drainFinancialOutbox({eventId:'referral-credit:'+id}).catch(error=>console.error('referral-credit',error.message));
    return {status:'posted',id};
  }
  return {status:result,id};
}
module.exports.postManualWithdrawal=(credit,actor,username,run)=>postDepositWithdrawal(credit,run,{id:actor,username});
module.exports.creditDepositWithdrawal=async function(credit,run){
  if(!Number.isSafeInteger(credit.amountCents)||credit.amountCents<=0||!credit.id)throw Error('Некорректная сумма или бронь');
  if(!reconciledHouseWithdrawals.has(credit.id))return postDepositWithdrawal(credit,run);
  // This reconciled reservation was already posted on both sides under the old deal ID.
  if(credit.id==='63ddc653-daa5-4f61-976d-86822aadd288'){
    const [posted]=await run([['EXISTS',paymentDetailsKey('deposit-20261126-758417-333880-9500')]]);
    if(Number(posted))return;
  }
  // Reconciliation covered only the house side. Preserve payer settlement and its idempotency.
  const chat=await withdrawalAccount(credit.clubId,credit.account,run);
  const {payerDeltaCents,feeCents,feePercent}=paymentBalanceDeltas(credit.amountCents,await settlementFeeBps(credit.clubId));
  const history={operationId:'withdrawal:'+credit.id,rub:{action:'adjust',cents:payerDeltaCents},
    timestamp:new Date(credit.confirmedAt).toISOString(),actor:'Депозиты',commission:'Комиссия '+feePercent+'% · '+formatRake(feeCents/100)+' ₽'};
  await run([['EVAL',`
    local prior=redis.call('GET',KEYS[1])
    if prior then
      if string.sub(prior,1,11)=='processing:' then return redis.error_reply('Withdrawal requires reconciliation') end
      return 0
    end
    local kind=redis.call('TYPE',KEYS[3]).ok
    if kind~='none' and kind~='list' then return redis.error_reply('Invalid history') end
    local raw=redis.call('GET',KEYS[2]) or '0'
    if raw~='0' and not string.match(raw,'^%-?[1-9]%d*$') or math.abs(tonumber(raw))>900000000000000 then return redis.error_reply('Invalid balance') end
    local amount=string.format('%.0f',tonumber(raw)+tonumber(ARGV[1]))
    redis.call('SET',KEYS[1],'processing:'..KEYS[1])
    redis.call('LPUSH',KEYS[3],ARGV[2])
    redis.call('MSET',KEYS[2],amount,KEYS[1],ARGV[2])
    return 1
  `,3,'poker21:withdrawal-credit:'+credit.id,paymentBalanceKey(chat),paymentMergeHistoryKey(chat),
    payerDeltaCents,JSON.stringify(history)]]);
};
module.exports.transferMainToRequisites=async function(clubId,name,chat,amount,requestId,actor,run){
  if(cabinetMainLedgers.has(clubId))throw Object.assign(Error('Основной баланс ведётся на отдельном счёте.'),{status:409});
  await withdrawalAccount(clubId,chat,run);
  await mergeSharedLedger(chat,redisPipeline);
  const operationId='main-to-requisites:'+requestId;
  const entry={operationId,type:'club',chatId:chat,name,actor:'Telegram ID '+actor,timestamp:new Date().toISOString()};
  const [result]=await run([['EVAL',`
    local completed=redis.call('GET',KEYS[1])
    if completed then
      if completed==ARGV[1] then return 'ok' end
      return 'conflict'
    end
    for i=4,6 do
      local kind=redis.call('TYPE',KEYS[i]).ok
      if kind~='none' and kind~='list' then return 'invalid' end
    end
    local function balance(key)
      local raw=redis.call('GET',key) or '0'
      if not string.match(raw,'^%-?%d+$') then return nil end
      local value=tonumber(raw)
      if math.abs(value)>9007199254740991 then return nil end
      return value
    end
    local main=balance(KEYS[2])
    local requisites=balance(KEYS[3])
    local amount=tonumber(ARGV[2])
    if not main or not requisites or requisites+amount>9007199254740991 then return 'invalid' end
    if main<amount then return 'insufficient' end
    local entry=cjson.decode(ARGV[3])
    entry.comment='Перенос в баланс реквизитов'
    entry.rub={action='adjust',cents=-amount}
    entry.cents=main-amount
    local mainRow=cjson.encode(entry)
    entry.comment='Перенос из основного баланса'
    entry.rub.cents=amount
    entry.cents=requisites+amount
    local requisitesRow=cjson.encode(entry)
    redis.call('DECRBY',KEYS[2],ARGV[2])
    redis.call('INCRBY',KEYS[3],ARGV[2])
    redis.call('LPUSH',KEYS[4],mainRow)
    redis.call('LPUSH',KEYS[5],requisitesRow)
    redis.call('LPUSH',KEYS[6],mainRow)
    redis.call('SET',KEYS[1],ARGV[1])
    return 'ok'
  `,6,'poker21:telegram-report:'+operationId,chatBalanceKey(chat),paymentBalanceKey(chat),chatBalanceHistoryKey(chat),
    paymentMergeHistoryKey(chat),UNRECORDED_BALANCE_OPERATIONS_KEY,
    JSON.stringify([clubId,chat,amount,actor]),String(amount),JSON.stringify(entry)]]);
  if(result!=='ok')throw Object.assign(Error(result==='insufficient'?'На основном балансе недостаточно средств.':'Перенос не выполнен. Проверьте баланс и обновите кабинет.'),{status:409});
  markRequisitesChanged();
  return {ok:true};
};

module.exports.clubBalances=async function clubBalances(clubId,includeHistory,includeTransferAccount=false,{settle=true}={}){
  const result={accounts:[]};
  if (!isRedisConfigured()) {result.balanceError=true;return result;}
  try {
    if(settle)await require('../club-team').settleWithdrawalCredits(clubId);
    const read=async commands=>{
      const rows=await redisPipeline(commands,{context:'cabinet.club-accounts'});
      if(!Array.isArray(rows)||rows.some(row=>row.error))throw Error('Счета недоступны');
      return rows.map(row=>row.result);
    };
    const accounts=await cabinetAccountIds([clubId],read);
    const main=await linkedMainBalance(clubId,read);
    for(const chat of accounts.get(clubId)||[]){
      const balance=await getChatBalance(chat,10);
      const account={...(includeTransferAccount&&!main?{transferAccount:chat}:{}),rub:main?(result.accounts.length?0:main.rub):balance.cents,usd:main?(result.accounts.length?0:main.usd):balance.usdCents,paymentRub:balance.paymentCents,paymentUsd:balance.paymentUsdCents};
      result.accounts.push(account);
      if(includeHistory){
        try{
          const payments=await getPaymentBalanceHistory(chat,10);
          // A club can fund one transfer from several accounts. Show it once.
          const transferRows=result.accounts.length===1
            ? await require('../club-transfers').recentHistory(clubId,read)
            : [];
          const history=[...transferRows,...(main?(result.accounts.length===1?(await getChatBalance(cabinetMainLedgers.get(clubId),10)).history:[]):balance.history).map(entry=>({entry,label:"Баланс"})),...payments.map(entry=>({entry,label:"Реквизиты"}))]
            .sort((a,b)=>String(b.entry.timestamp).localeCompare(String(a.entry.timestamp))).slice(0,10);
          await require("../club-operation-balances").fillDealBalances(history.map(row=>row.entry),read);
          account.operationRows=history.map(({label,entry})=>({
            before:entry.before,after:entry.after,mainRubAfter:label==="Баланс"?entry.cents:undefined,mainUsdAfter:label==="Баланс"?entry.usdCents:undefined,
            label,dealId:entry.dealId,at:entry.timestamp,actor:entry.actor,dealActors:entry.dealActors,comment:entry.comment,commission:entry.commission,
            id:entry.operationId,rub:entry.rub||(!entry.usd&&entry.action?{action:entry.action,cents:entry.action==='adjust'?entry.delta:entry.cents}:null),usd:entry.usd
          }));
          if(accounts.get(clubId).length===1){
            const remaining={main:{rub:account.rub,usd:account.usd},payment:{rub:account.paymentRub,usd:account.paymentUsd}};
            for(const row of account.operationRows){
              const ledger=row.label==='Реквизиты'||row.comment==='Реквизиты'?remaining.payment:remaining.main;
              for(const currency of ['rub','usd']){
                const change=row[currency];
                if(!change)continue;
                const key=currency==='rub'?'mainRubAfter':'mainUsdAfter';
                const after=row.after??row[key]??ledger[currency];
                if(Number.isSafeInteger(after))row[key]=after;
                ledger[currency]=row.before??(Number.isSafeInteger(after)&&change.action==='adjust'?after-change.cents:null);
              }
            }
          }
          account.operations=history.map(({label,entry})=>label+" · "+formatBalanceHistoryEntry(entry).replace(/<\/?b>/g,"").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&amp;/g,"&"));
        }catch{account.historyError=true;}
      }
    }
  } catch {result.balanceError=true;}
  return result;
};

function selectReceiptRequest(items, chatId, replyId) {
  const pending = items.filter(item => item.status === "awaiting_receipt" && String(item.payer?.chatId) === chatId);
  const matches = replyId == null ? pending : pending.filter(item => String(item.receiptPromptMessageId) === String(replyId));
  return matches.length === 1 ? matches[0] : null;
}

async function settlementGroups(item,run){
    const parties=[item.payer,item.owner];
    const clubGroups=await dealClubGroups(parties.filter(party=>party.type!=='union').map(party=>party.id),run);
    return Object.fromEntries(['payer','owner'].map((side,index)=>{
      const party=parties[index];
      const account=ledgerAccount(party.chatId);
      return [side,/^-[1-9]\d*$/u.test(account)?[account]:clubGroups.get(String(party.id))||[]];
    }));
}
async function confirmRegisteredPayment(item,messageId){
    const id=item.id;
    item.status = "confirmed";
    if(!item.paidAt&&item.paymentReportedAt)item.paidAt=item.paymentReportedAt;
    item.confirmedAt = new Date().toISOString();
    const feeBps = await settlementFeeBps(item.payer?.type === 'club' ? item.payer.id : null, item.takingFeeBps);
    const deltas = paymentBalanceDeltas(Number(item.amountCents || 0),feeBps);
    item.balanceOperation = deltas;
    const ownerBalanceKey = item.currency === "usd" ? paymentBalanceUsdKey(item.owner.chatId) : paymentBalanceKey(item.owner.chatId);
    const payerBalanceKey = item.currency === "usd" ? paymentBalanceUsdKey(item.payer.chatId) : paymentBalanceKey(item.payer.chatId);
    const groupChats=await settlementGroups(item);
    const confirmedBalances = await redisPipeline([["EVAL", `
      local current = cjson.decode(redis.call('GET', KEYS[3]) or '{}')
      if redis.call('GET',KEYS[3])~=ARGV[5] or (current.status ~= 'paid' and not (current.status=='awaiting_receipt' and current.paymentReportedAt)) then return {0, 0, 0} end
      local queueType = redis.call('TYPE', 'poker21:financial-outbox:due').ok
      if queueType ~= 'none' and queueType ~= 'zset' then return redis.error_reply('Invalid outbox') end
      for _, key in ipairs({KEYS[1], KEYS[2]}) do
        local value = redis.call('GET', key)
        if value and ((value~='0' and not string.match(value, '^%-?[1-9]%d*$')) or math.abs(tonumber(value))>900000000000000) then return redis.error_reply('Invalid balance') end
      end
      ${require('../club-referrals').lua}
      local deal=cjson.decode(ARGV[3])
      if deal.payer.type=='club' then deal.referral=creditReferral(deal.payer.id,deal.amountCents,deal.currency,deal.confirmedAt,deal.id,deal.balanceOperation.feeCents,deal.payer.name) end
      local owner = redis.call('INCRBY', KEYS[1], ARGV[1])
      local payer = redis.call('INCRBY', KEYS[2], ARGV[2])
      deal.ownerAfter=owner
      deal.payerAfter=payer
      redis.call('SET', KEYS[3], cjson.encode(deal))
      redis.call('DEL', KEYS[4])
      local item = cjson.decode(ARGV[3])
      local eventId = 'deal:' .. item.id
      redis.call('SET', 'poker21:financial-outbox:' .. eventId, cjson.encode({kind='deal', groupChats=cjson.decode(ARGV[6]), item=item, ownerAfter=owner, payerAfter=payer, ownerMessageId=tonumber(ARGV[4])}))
      redis.call('ZADD', 'poker21:financial-outbox:due', 0, eventId)
    ${require('../published-offer-status').enqueueLua("item")}
      return {owner, payer, 1, deal.referral and deal.referral.credit or 0}
    `, "4", ownerBalanceKey, payerBalanceKey, paymentDetailsKey(id), paymentDetailsClaimKey(id),
    String(deltas.ownerDeltaCents), String(deltas.payerDeltaCents), JSON.stringify(item), String(messageId||""),originalPayment.get(item),JSON.stringify(groupChats)]], { context: "telegram-report.payment-details.confirm", timeoutMs: 2000 });
    if (!Array.isArray(confirmedBalances?.[0]?.result)) {
      throw Error('Не удалось подтвердить оплату');
    }
    if(Number(confirmedBalances[0].result[2])!==1)throw Object.assign(Error('Заявка уже обработана'),{status:409});
    markRequisitesChanged();
    if(Number(confirmedBalances[0].result[3])>0)await drainFinancialOutbox({eventId:'referral-credit:'+id}).catch(error=>console.error('referral-credit',error.message));
    const affected=new Set([item.owner.chatId,item.payer.chatId]);
    for(const chat of affected)if(ledgerPeer(chat))affected.add(ledgerAccount(chat));
    await Promise.all([...affected].filter(chat=>ledgerAccount(chat)===String(chat)).map(chat=>refreshMenu(chat,telegram)));
    await drainFinancialOutbox({eventId:'deal:'+id}).catch(error => console.error('financial-outbox', error.message));
}

async function dispatchOfferStatus(root){
  await require('../published-offer').dispatch('offer-status:'+root);
}

async function removeOpenPayment(id,chatId,adminId=null){
  const rows=await redisPipeline([['EVAL',`
    local raw=redis.call('GET',KEYS[1])
    if not raw then return 0 end
    local row=cjson.decode(raw)
    if row.paymentReportedAt then return 0 end
    if ARGV[3]=='' then
      if row.status~='open' or tostring(row.owner.chatId)~=ARGV[1] then return 0 end
    else
      if row.status~='open' and row.status~='claimed' and row.status~='awaiting_receipt' and row.status~='paid' then return 0 end
      row.removedByAdmin=ARGV[3]
      row.statusBeforeRemoval=row.status
    end
    row.status='cancelled'
    row.cancelledAt=ARGV[2]
    redis.call('SET',KEYS[1],cjson.encode(row))
    ${require('../published-offer-status').enqueueLua("row")}
    return row.publicationId or row.id
  `,1,paymentDetailsKey(id),String(chatId),new Date().toISOString(),adminId||'']],{context:'payment-details.remove'});
  const root=rows?.[0]?.result;
  const removed=typeof root==='string'&&!!root;
  if(removed){markRequisitesChanged();await dispatchOfferStatus(root); }
  return removed;
}

async function originalBookingAmount(item,readItems){
  if(item.bookingOriginalCents)return item.bookingOriginalCents;
  if(!item.publicationId&&!item.reopenedAt&&!item.expiredBookingAt)return item.amountCents;
  const group=item.publicationId||item.id;
  const parts=(await readItems()).filter(row=>(row.publicationId||row.id)===group);
  return parts.reduce((sum,row)=>sum+row.amountCents,0)||item.amountCents;
}

async function takeRegisteredPayment(item, binding, actorChatId, messageId, takeCents, bookingActor) {
  const id=item.id;
  if(String(item.owner?.id)==='758417'&&require('../house-booking-pause')(Date.now(),item.resumeUntil))throw Object.assign(Error('Бронирование на паузе до 06:00 МСК.'),{status:409});
  if(editLocked(item)||item.status!=="open" || ledgerAccount(item.owner.chatId)===ledgerAccount(actorChatId))return false;
  const minimum=Math.min(item.minimumCents||item.amountCents,item.amountCents);
  const amount=takeCents??(minimum===item.amountCents?item.amountCents:null);
  if(!Number.isSafeInteger(amount)||amount<minimum||amount>item.amountCents)throw Object.assign(Error('Укажите сумму от '+(minimum/100)+' до '+(item.amountCents/100)+' ₽.'),{status:409});
  const bookingOriginalCents=await originalBookingAmount(item,()=>allRequisiteItems({strict:true}));
  const step=item.currency==='usd'?1:require('../booking-step')(bookingOriginalCents);
  if(amount<item.amountCents&&amount%step)throw Object.assign(Error('Сумма частичной брони должна быть кратна '+step/100+' ₽.'),{status:400});
  const remaining=item.amountCents-amount;
  const rest=remaining?{...item,bookingOriginalCents,publicationId:item.publicationId||id,id:require('crypto').randomBytes(16).toString('hex'),amountCents:remaining,minimumCents:remaining<=minimum?0:item.minimumCents}:null;
  const claimed={...item,bookingOriginalCents,amountCents:amount,dialogSession:require("crypto").randomUUID(),status:"claimed",payer:{...paymentEntity(binding),chatId:actorChatId},claimedAt:new Date().toISOString()};
  claimed.bookingActor=bookingActor;
  claimed.takingFeeBps=binding?.type==='club'
    ?await require('../club-team').clubTakingFeeBps(binding.clubId)
    :requisiteOverview.defaultTakingFeeBps;
  claimed.claimExpiresAt=Date.parse(claimed.claimedAt)+PAYMENT_CLAIM_TTL_MS;
  delete claimed.expiredBookingAt;
  delete claimed.claimExtendedAt;
  delete claimed.rejectedAt;
  delete claimed.cabinetReceipt;
  delete claimed.telegramReceiptFile;
  delete claimed.paidAt;
  delete claimed.paymentActor;
  const bookingNotice=require('../club-deal-owner-updates').serialize(item,claimed,null,formatPaymentAmount(claimed));
  const rows=await redisPipeline([["EVAL", `
    local raw=redis.call('GET',KEYS[1])
    if not raw or cjson.decode(raw).status~='open' or raw~=ARGV[4] then return 0 end
    if not redis.call('SET',KEYS[2],ARGV[1],'NX','EX',ARGV[2]) then return 0 end
    if KEYS[3] then
      redis.call('SET',KEYS[3],ARGV[5])
      redis.call('LPUSH',KEYS[4],ARGV[6])
      ${require('../published-offer-status').enqueueLua('cjson.decode(ARGV[5])')}
    end
    ${require('../club-deal-owner-updates').enqueueLua}
    redis.call('SET',KEYS[1],ARGV[3])
    ${require('../published-offer-status').enqueueLua("cjson.decode(ARGV[3])")}
    return 1
  `,rest?4:2,paymentDetailsKey(id),paymentDetailsClaimKey(id),...(rest?[paymentDetailsKey(rest.id),PAYMENT_DETAILS_INDEX_KEY]:[]),actorChatId,String(PAYMENT_CLAIM_TTL_SECONDS),JSON.stringify(claimed),originalPayment.get(item),...(rest?[JSON.stringify(rest),rest.id]:[]),bookingNotice]],{context:"telegram-report.payment-details.claim"});
  if(Number(rows?.[0]?.result)!==1)return false;
  item=claimed;
  markRequisitesChanged();
  await drainFinancialOutbox({eventId:JSON.parse(bookingNotice).id}).catch(error=>console.error('booking notification',error.message));
  await dispatchOfferStatus(item.publicationId||id);
      if(messageId)await sendOrEditPaymentMessage(actorChatId, `<b>Вы взяли оплату в работу</b>\n\n${escapeTelegramHtml(item.owner.name)} — <b>${formatPaymentAmount(item)}</b>\n${escapeTelegramHtml(item.details)}\n\n⏱ На оплату 15 минут. Если не отметить оплату, заявка снова станет доступна другим.`, [[
        { text: "Я оплатил", callback_data: `payreq:paid:${id}` },
        { text: "Отменить", callback_data: `payreq:cancel:${id}` },
      ], [{ text: "Назад к списку", callback_data: `payreq:list:${id}` }]], messageId);
      await notifyPaymentAdmin(item.owner, `<b>${escapeTelegramHtml(item.payer.name)}</b> взял оплату <b>${formatPaymentAmount(item)}</b> в работу.\n\nОжидайте оплату, чтобы подтвердить поступление. Срок оплаты — 15 минут.`).catch(error=>console.error('booking notification failed',error.message));
  return true;
}

module.exports.resumeHouseOffer=async function(id){
  const item=await getPaymentDetails(id);
  const pause=require('../house-booking-pause'),now=Date.now();
  if(item?.status!=='open'||String(item.owner?.id)!=='758417'||!pause(now,item.resumeUntil))
    throw Object.assign(Error('Заявка не находится на ночной паузе.'),{status:409});
  item.resumeUntil=pause.pauseEnd(now);
  await savePaymentDetails(item);
};

module.exports.pendingClubConfirmations = async function pendingClubConfirmations() {
  return (await allRequisiteItems({ strict: true }))
    .filter(item => item.status === "paid")
    .sort((a, b) => String(a.paidAt || "").localeCompare(String(b.paidAt || "")))
    .map(item => ({
      id: item.id,
      recipient: item.owner?.name || "—",
      payer: item.payer?.name || "—",
      amountCents: item.amountCents,
      currency: item.currency === "usd" ? "USD" : "RUB",
      paidAt: item.paidAt || null,
    }));
};

module.exports.refreshDueBookings=refreshDueBookings;
module.exports.openRequisites=async function(){
  return (await listPaymentDetails()).filter(item=>item.status==='open'&&!editLocked(item)).map(item=>{
    const [number,bank]=String(item.details||'').split(/\r?\n/);
    return {id:item.id,bookingPaused:String(item.owner?.id)==='758417'&&require('../house-booking-pause')(Date.now(),item.resumeUntil),number,bank,amount:item.amountCents/100,minimumCents:item.minimumCents||0,currency:item.currency};
  });
};

module.exports.cabinetRequisites=async function(clubId,userId,body,replyRoute=null,adminRemoval=false) {
  const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
  const name=unionDirectory.clubs.find(c=>String(c.id)===clubId)?.name||await require('../club-team').cabinetClubName(clubId);
  if(!name)fail('Клуб не найден.',404);
  const run=async commands=>{
    const rows=await redisPipeline(commands,{context:'cabinet.requisites.accounts',throwOnError:true});
    if(!rows||rows.length!==commands.length||rows.some(r=>r.error))throw Error('Счета недоступны');
    return rows.map(r=>r.result);
  };
  const accounts=await cabinetAccountIds([clubId],run);
  const groups=Array.from(accounts.get(clubId)||[],chatId=>({chatId,binding:{type:'club',clubId,club:name}}));
  if(groups.some(g=>g.chatId==='club-'+clubId)){
    await run([['SET','poker21:club-cabinet:standalone:'+clubId,'1','NX']]);
  }
  const group=groups.find(g=>g.chatId===cabinetAccount(body.chatId)) || (!body.chatId && groups.length===1?groups[0]:null);
  if(!group && body.action!=="list")fail("Выберите привязанную группу клуба.");
  const dialogKey=(id,owner,payer)=>'poker21:deal-dialog:'+JSON.stringify([id,String(owner),String(payer)]);
  const draftIndex='poker21:requisite-drafts:'+clubId+':'+userId;
  const sameAccount=(chatId)=>cabinetAccount(chatId)===group?.chatId;
  if(body.action==="list"){
    const dialogs=[];
    const records=group?await listPaymentDetails():[];
    const confirmedIds=records.filter(x=>x.status==='confirmed'&&[x.owner?.chatId,x.payer?.chatId].some(sameAccount)).map(x=>x.id);
    const steps=new Map();
    let history;
    for(const x of records.filter(row=>row.status==='open'&&row.minimumCents&&row.currency!=='usd')){
      const original=await originalBookingAmount(x,()=>history||=allRequisiteItems({strict:true}));
      steps.set(x.id,require('../booking-step')(original));
    }
    const items=group?visiblePaymentDetails(records,group.chatId).map((x,index)=>{
      const mine=sameAccount(x.owner.chatId),payer=sameAccount(x.payer?.chatId),taker=x.status!=='open';
      if(x.payer&&(mine||payer)){
        const account=String(mine?x.owner.chatId:x.payer.chatId);
        dialogs.push({index,key:dialogKey(x.id,x.owner.chatId,x.payer.chatId),account});
      }
      const [number,bank]=String(x.details||'').split(/\r?\n/);
      const timed=!x.paymentReportedAt&&["claimed","awaiting_receipt"].includes(x.status)&&Number.isFinite(Date.parse(x.claimedAt));
      const rejected=timed&&!mine&&x.rejectedAt&&x.rejectedAt===x.claimedAt;
      const status=rejected?'Клуб «'+(x.owner.name||'Получатель')+'» сообщил, что платёж не поступил. Проверьте перевод.':timed?(x.status==="claimed"?"В работе у «":"Ожидает чек от «")+(x.payer?.name||"—")+"»":paymentDetailsStatusText(x);
      return {canEdit:mine&&x.status==="open"&&String(x.createdBy)===String(userId),bookingStepCents:steps.get(x.id)||1,offerGroup:x.publicationId||x.id,paymentStage:x.status,rejected,publisherClub:x.owner?.name||x.owner?.id,peer:x.payer&&(mine||payer)?(mine?x.payer.name:x.owner.name):null,id:x.id,amount:x.amountCents/100,minimumCents:x.minimumCents||0,bank,mine,taker,status,bookingPaused:!taker&&String(x.owner?.id)==='758417'&&require('../house-booking-pause')(Date.now(),x.resumeUntil),canExtend:timed&&!mine&&payer&&!x.claimExtendedAt,expiresAt:timed?(x.claimExpiresAt||Date.parse(x.claimedAt)+PAYMENT_CLAIM_TTL_MS):null,canRecheck:!!(rejected&&x.status==="claimed"&&(x.cabinetReceipt||x.telegramReceiptFile)),receiptRequired:!!x.receiptRequiredAt,paymentReported:!!x.paymentReportedAt,paymentDisputed:!!x.paymentDisputedAt,canReportPaid:payer&&!mine&&!x.paymentReportedAt&&["claimed","awaiting_receipt"].includes(x.status),canSendReceipt:payer&&!mine&&["claimed","awaiting_receipt"].includes(x.status),waitSince:x.status==="paid"?Date.parse(x.paidAt):null,canRemind:!mine&&payer&&x.status==="paid",canDecide:mine&&(x.status==="paid"||(x.status==="awaiting_receipt"&&!!x.paymentReportedAt)),hasReceipt:x.status==="paid"&&!!(x.cabinetReceipt||x.telegramReceiptFile),...(x.comment?{comment:x.comment}:{}),...(mine||taker?{number,details:x.details}:{})};
    }):[];
    if(dialogs.length){
      const counts=await redisPipeline(dialogs.map(d=>['HMGET',d.key+':counts',d.account,'read:'+d.account+':'+userId]),{context:'cabinet.dialog.unread'});
      dialogs.forEach((d,i)=>{
        const [received,read]=counts[i].result;
        items[d.index].unread=Math.max(0,Number(received)-Number(read));
      });
    }
    const availability=group?await placementAvailability(group.chatId,undefined,group.binding):null;
    const [ids]=group?await run([['SMEMBERS',draftIndex]]):[[]];
    const seen=new Set(records.map(x=>x.id));
    const missing=Array.isArray(ids)?ids.filter(id=>typeof id==='string'&&!seen.has(id)):[];
    const older=await Promise.all(missing.map(id=>getPaymentDetails(id)));
    const drafts=records.concat(older.filter(Boolean)).filter(x=>x.status==='open'&&x.editLease?.persistent&&sameAccount(x.owner?.chatId)&&String(x.createdBy)===String(userId))
      .map(x=>({id:x.id,token:x.editLease.token,amount:x.amountCents,bank:String(x.details||'').split('\n')[1]}));
    return {drafts,availability,confirmedIds,groups:groups.map(g=>({id:g.chatId,name:g.chatId==='club-'+clubId?g.binding.club+" (кабинет)":g.binding.club+" · "+g.chatId})),chatId:group?.chatId,items};
  }
  if(['dialog','message'].includes(body.action)){
    const item=await getPaymentDetails(String(body.item));
    const chats=[item?.owner?.chatId,item?.payer?.chatId].filter(Boolean).map(String);
    if(chats.length!==2||!chats.some(sameAccount)||!['claimed','awaiting_receipt','paid','confirmed'].includes(item.status))
      fail('Диалог доступен участникам сделки.',403);
    const account=chats.find(sameAccount);
    const readField='read:'+account+':'+userId;
    const key=dialogKey(item.id,...chats);
    const writing=body.action==='message';
    const peer=sameAccount(item.owner.chatId)?item.payer:item.owner;
    if(writing&&(item.status==='confirmed'||(replyRoute&&(replyRoute.peer!==String(peer.chatId)||replyRoute.session!==(item.dialogSession||'')))))
      fail('Эта сделка завершена или бронь изменилась.',409);
    const text=String(body.text||'').trim();
    if(writing&&(!text||text.length>2000||!/^[a-f0-9-]{36}$/.test(body.requestId||'')))fail('Введите сообщение до 2000 символов.');
    const message={club:group.binding.club,author:body.author,text,at:new Date().toISOString()};
    const id=key+':'+userId+':'+body.requestId;
    const route={item:item.id,clubId:String(peer.id),chatId:String(peer.chatId),peer:account,session:item.dialogSession||''};
    const event={kind:'club-dialog',route,message,item:item.id};
    const rows=await redisPipeline([['EVAL',`
      if redis.call('GET',KEYS[1])~=ARGV[1] then return false end
      if ARGV[2]=='message' and not redis.call('GET',KEYS[3]) then
        redis.call('RPUSH',KEYS[2],ARGV[3])
        redis.call('HINCRBY',KEYS[4],ARGV[6],1)
        redis.call('SET',KEYS[3],'1')
        redis.call('SET','poker21:financial-outbox:'..ARGV[4],ARGV[5])
        redis.call('ZADD','poker21:financial-outbox:due',0,ARGV[4])
      end
      redis.call('HSET',KEYS[4],ARGV[8],redis.call('HGET',KEYS[4],ARGV[7]) or '0')
      return redis.call('LRANGE',KEYS[2],-100,-1)
    `,4,paymentDetailsKey(item.id),key,id,key+':counts',originalPayment.get(item),body.action,JSON.stringify(message),id,JSON.stringify(event),chats.find(chat=>chat!==account),account,readField]],{context:'cabinet.deal-dialog'});
    if(!Array.isArray(rows?.[0]?.result))fail('Заявка изменилась. Обновите диалог.',409);
    if(writing)await drainFinancialOutbox().catch(error=>console.error('club-dialog',error.message));
    return {messages:rows[0].result.map(value=>JSON.parse(value))};
  }
  // The cabinet handler has already verified active membership in this club.
  if(['extend','paid','cancel','confirm','reject','receipt','remind','recheck','report-paid'].includes(body.action)){
    const item=await getPaymentDetails(String(body.item));
    if(!item)fail('Заявка не найдена.',404);
    const owner=sameAccount(item.owner?.chatId),payer=sameAccount(item.payer?.chatId);
    if(body.action==='report-paid'){
      if(!payer||owner||!['claimed','awaiting_receipt'].includes(item.status))fail('Отметка доступна плательщику активной брони.',409);
      if(!item.paymentReportedAt){
        item.paymentReportedAt=new Date().toISOString();
        item.paymentActor={id:userId,username:body.actorUsername};
        item.status='awaiting_receipt';
        delete item.claimExpiresAt;
        await savePaymentDetails(item);
      }
      return {ok:true};
    }
    if(body.action==='extend'){
      const deadline=Date.parse(item.claimedAt)+PAYMENT_CLAIM_TTL_MS;
      if(item.paymentReportedAt||!payer||owner||!['claimed','awaiting_receipt'].includes(item.status)||item.claimExtendedAt||!(deadline>Date.now()))
        fail('Продление этой брони недоступно.',409);
      item.claimExtendedAt=Date.now();
      item.claimExpiresAt=deadline+3600000;
      await savePaymentDetails(item);
      return {ok:true};
    }
    if(body.action==='recheck'){
      if(!payer||owner||item.status!=='claimed'||!item.rejectedAt||!(item.cabinetReceipt||item.telegramReceiptFile))
        fail('Повторная проверка доступна плательщику после сообщения о непоступлении.',409);
      if(item.cabinetReceipt){
        const rows=await redisPipeline([['EXISTS',cabinetReceiptKey(item.id)]],{context:'cabinet.receipt.exists'});
        if(Number(rows?.[0]?.result)!==1)fail('Прежний чек недоступен. Прикрепите его ещё раз.',409);
      }
      const rejectedAt=item.rejectedAt;
      item.paymentActor={id:userId,username:body.actorUsername};
      item.status='paid';item.paidAt=new Date().toISOString();delete item.rejectedAt;
      const notice={kind:'payment-recheck',id:'payment-recheck:'+item.id+':'+rejectedAt,clubId:item.owner.id,
        payer:item.payer.name||group.binding.club,amount:formatPaymentAmount(item)};
      await savePaymentDetails(item,item,'',notice);
      await drainFinancialOutbox().catch(error=>console.error('financial-outbox',error.message));
      return {ok:true};
    }
    if(body.action==='remind'){
      if(!payer||owner||item.status!=='paid')fail('Напоминание доступно плательщику, пока ожидается подтверждение.',409);
      const key='poker21:payment-reminder:'+item.id+':'+item.paidAt;
      const rows=await redisPipeline([['EVAL',`
        if redis.call('GET',KEYS[1])~=ARGV[1] then return -1 end
        if redis.call('SET',KEYS[2],'1','EX',30,'NX') then return 1 end
        return 0
      `,2,paymentDetailsKey(item.id),key,originalPayment.get(item)]],{context:'cabinet.payment-reminder'});
      const result=rows?.[0]?.result;
      if(result===0)fail('Напоминание уже отправляется. Повторите через 30 секунд.',429);
      if(result!==1)fail('Не удалось подтвердить статус заявки. Обновите список.',409);
      const buttons=[[{text:'Открыть заявку',url:require('../requisite-widget').dealUrl(item.id)}]];
      const sent=await notifyPaymentAdmin(item.owner,'Клуб «'+(item.payer.name||group.binding.club)+'» напоминает об оплате '+formatPaymentAmount(item)+'. Проверьте поступление и подтвердите оплату в кабинете.',buttons);
      if(!sent)fail('Не удалось отправить напоминание. Попробуйте ещё раз.',503);
      return {ok:true};
    }
    if(body.action==='receipt'){
      if(!(owner||payer)||item.status!=='paid')fail('Чек недоступен.',403);
      if(!item.cabinetReceipt&&item.telegramReceiptFile){
        const metadata=await telegram('getFile',{file_id:item.telegramReceiptFile});
        const f=metadata.result;
        if(!metadata.ok||!f?.file_path||!(f.file_size>0&&f.file_size<=2097152))fail('Чек недоступен для просмотра в кабинете.');
        const response=await fetch('https://api.telegram.org/file/bot'+BOT_TOKEN+'/'+f.file_path,{signal:AbortSignal.timeout(8000),redirect:'error'});
        if(!response.ok)fail('Не удалось загрузить чек.',503);
        const bytes=Buffer.from(await response.arrayBuffer());
        const mime=bytes[0]===255?'image/jpeg':bytes[0]===137?'image/png':'application/pdf';
        const receipt='data:'+mime+';base64,'+bytes.toString('base64');
        if(!require('../cabinet-receipt')(receipt))fail('Для просмотра нужен JPEG, PNG или PDF.');
        return {receipt};
      }
      if(!item.cabinetReceipt)fail('Чек не найден.',404);
      const rows=await redisPipeline([['GET',cabinetReceiptKey(item.id)]],{context:'cabinet.receipt.read'});
      if(!rows?.[0]?.result)fail('Чек не найден.',404);
      return {receipt:rows[0].result};
    }
    const now=new Date().toISOString();
    if(['confirm','reject'].includes(body.action)){
      if(!owner||!(item.status==='paid'||(item.status==='awaiting_receipt'&&item.paymentReportedAt)))fail('Решение доступно получателю после оплаты.',409);
      if(body.action==='confirm'){
        item.confirmationActor={id:userId,username:body.actorUsername};
        await confirmRegisteredPayment(item);
      }
      else if(item.paymentReportedAt){
        item.paymentDisputedAt=now;
        await savePaymentDetails(item);
      }else{
        item.status='claimed';item.claimedAt=now;item.rejectedAt=now;delete item.claimExpiresAt;
        const notice={kind:'payment-rejected',id:'payment-rejected:'+item.id+':'+item.paidAt,clubId:item.payer.id,
          owner:item.owner.name||group.binding.club,amount:formatPaymentAmount(item)};
        await savePaymentDetails(item,item,'',notice);
        await drainFinancialOutbox().catch(error=>console.error('financial-outbox',error.message));
      }
    }else{
      if(!payer||!['claimed','awaiting_receipt'].includes(item.status))fail('Бронь больше недоступна.',409);
      if(body.action==='cancel'){
        if(item.paymentReportedAt)fail('Плательщик уже сообщил об оплате.',409);
        item.status='open';item.reopenedAt=now;delete item.payer;delete item.bookingActor;delete item.claimedAt;delete item.cabinetReceipt;
        await savePaymentDetails(item);
      }else{
        if(!require('../cabinet-receipt')(body.receipt))fail('Выберите JPEG, PNG или PDF до 2 МБ.');
        item.paymentActor={id:userId,username:body.actorUsername};
        item.status='paid';item.paidAt=now;item.cabinetReceipt=true;
        await savePaymentDetails(item,item,body.receipt);
      }
    }
    return {ok:true};
  }
  let editing;
  if(['edit-start','edit-resume','edit-draft','edit-renew','edit-cancel','edit-save'].includes(body.action)){
    editing=await getPaymentDetails(String(body.item));
    if(!editing||!sameAccount(editing.owner?.chatId)||String(editing.createdBy)!==String(userId))fail('Редактирование доступно автору.',403);
    if(editing.status!=='open'||!/^[-a-f0-9]{36}$/.test(body.editToken||''))fail('Заявка недоступна.',409);
    const ownLease=editing.editLease?.token===body.editToken;
    if(body.action==='edit-start'?editLocked(editing)&&!ownLease:!ownLease||!editLocked(editing))fail('Заявка изменилась. Откройте её заново.',409);
    const lease=editing.editLease||{};
    if(body.action==='edit-resume'){
      if(!lease.persistent||!/^[-a-f0-9]{36}$/.test(body.newToken||''))fail('Черновик недоступен.',409);
      lease.token=body.newToken;
    }else lease.token=body.editToken;
    if(body.action==='edit-start'&&body.keepDraft===true)lease.persistent=true;
    if(body.action==='edit-draft'){
      if(!lease.persistent||!body.fields||typeof body.fields!=='object')fail('Проверьте черновик.');
      const fields={};
      for(const key of ['method','phone','card','bank','recipient','amount','splitMinimum','comment']){
        const value=body.fields[key];
        if(typeof value!=='string'||value.length>500)fail('Поле черновика слишком длинное.');
        fields[key]=value;
      }
      lease.fields=fields;
    }
    delete editing.editLease;
    if(body.action!=='edit-save'){
      if(body.action!=='edit-cancel')editing.editLease={...lease,until:Date.now()+300000};
      const [updated]=await run([['EVAL',`
        if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end
        if ARGV[3]=='keep' then redis.call('SADD',KEYS[2],ARGV[4]) end
        if ARGV[3]=='release' then
          redis.call('SREM',KEYS[2],ARGV[4])
          redis.call('LREM',KEYS[3],0,ARGV[4])
          redis.call('LPUSH',KEYS[3],ARGV[4])
          redis.call('LTRIM',KEYS[3],0,199)
        end
        redis.call('SET',KEYS[1],ARGV[2])
        return 1
      `,3,paymentDetailsKey(editing.id),draftIndex,PAYMENT_DETAILS_INDEX_KEY,originalPayment.get(editing),JSON.stringify(editing),
        lease.persistent?(editing.editLease?'keep':'release'):'',editing.id]]);
      if(!Number(updated))fail('Заявка изменилась. Откройте её заново.',409);
      if(body.action!=='edit-draft')markRequisitesChanged();
      return {ok:true,fields:lease.fields,details:editing.details,amount:editing.amountCents,minimumCents:editing.minimumCents,comment:editing.comment};
    }
  }
  if(body.action==="remove"){
    const item=await getPaymentDetails(String(body.item));
    const account=sameAccount(item?.owner?.chatId)?String(item.owner.chatId):group.chatId;
    if(!await removeOpenPayment(String(body.item),account,adminRemoval?userId:null))fail(adminRemoval?"Заявка уже закрыта.":"Можно снять только свою свободную заявку.",409);
    return {ok:true};
  }
  if(body.action==="take"){
    const item=await getPaymentDetails(String(body.item));
    if(!item || (item.owner?.type==="club"&&String(item.owner.id)===clubId) || !await takeRegisteredPayment(item,group.binding,group.chatId,undefined,body.takeCents,{id:userId,username:body.actorUsername}))fail("Заявка недоступна.",409);
    return {ok:true};
  }
  if(body.comment!==undefined&&typeof body.comment!=='string')fail('Комментарий должен быть текстом.');
  const comment=body.comment?.trim()||'';
  if(comment.length>300)fail('Комментарий должен занимать не более 300 символов.');
  const card=body.card!==undefined;
  if(card && body.phone!==undefined)fail('Выберите телефон или карту.');
  const fields=[body.amount,card?body.card:body.phone,body.bank,body.recipient];
  if(fields.some(v=>typeof v!=="string" || !v.trim() || /[|\r\n]/.test(v)))fail("Проверьте сумму, телефон, банк и получателя.");
  const minimumCents=body.minimumCents??0;
  if(!Number.isSafeInteger(minimumCents)||minimumCents<0)fail('Введите корректный минимум.');
  const parsed=parsePaymentDetailsCommand("/разместить "+fields.join("|"),minimumCents>0,card);
  if(minimumCents>parsed.amountCents)fail('Минимум превышает сумму заявки.');
  if(parsed.action!=="publish")fail(paymentDetailsFormText(parsed.reason,parsed.reason).split("\n")[0].replace(/<[^>]+>/g,""));
  if(editing){
    Object.assign(editing,{details:parsed.details,amountCents:parsed.amountCents,minimumCents,comment});
    const result=await savePaymentWithinLimit(editing,originalPayment.get(editing),draftIndex);
    if(!result.saved)fail(result.conflict?'Заявка изменилась. Откройте её заново.':result.unavailable?'Не удалось проверить лимит.':'Недостаточно доступного лимита.',result.unavailable?503:409);
    markRequisitesChanged();
    return {ok:true};
  }
  if(!/^[a-f0-9-]{36}$/.test(body.requestId||""))fail("Обновите форму размещения.");
  const id=require("node:crypto").createHash("sha256").update([group.chatId,userId,body.requestId].join(":")).digest("hex").slice(0,32);
  const item={id,owner:{...paymentEntity(group.binding),chatId:group.chatId},
    amountCents:parsed.amountCents,...(minimumCents?{minimumCents}:{}),currency:parsed.currency,details:parsed.details,...(comment?{comment}:{}),status:"open",createdAt:new Date().toISOString(),createdBy:userId,publicationActor:{id:userId,username:body.actorUsername}};
  const credit=await savePaymentWithinLimit(item);
  if(credit.duplicate)return {ok:true};
  if(credit.conflict)fail("Эта форма уже была отправлена. Откройте новую заявку.",409);
  if(!credit.saved)fail(credit.unavailable?"Не удалось проверить лимит.":"Недостаточно доступного лимита.",credit.unavailable?503:409);
  markRequisitesChanged();
  await broadcastPaymentDetailsNotification(item);
  return {ok:true};
};
