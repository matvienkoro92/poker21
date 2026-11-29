'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;
// 06:00 Moscow is 03:00 UTC.
const START_OFFSET_MS = 3 * 60 * 60 * 1000;

function dealDayStart(timestamp) {
  return Math.floor((timestamp - START_OFFSET_MS) / DAY_MS) * DAY_MS + START_OFFSET_MS;
}

function dealWeekStart(timestamp) {
  const start = dealDayStart(timestamp);
  return start - ((new Date(start).getUTCDay() + 6) % 7) * DAY_MS;
}

module.exports = { DAY_MS, dealDayStart, dealWeekStart };
