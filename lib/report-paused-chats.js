"use strict";

const pausedReportChats = new Set();

module.exports = (chatId) => pausedReportChats.has(String(chatId));
