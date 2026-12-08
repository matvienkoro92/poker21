(() => {
const SCHEDULE_BANNER_DAYS = [
  ["mon", "Понедельник"], ["tue", "Вторник"], ["wed", "Среда"], ["thu", "Четверг"],
  ["fri", "Пятница"], ["sat", "Суббота"], ["sun", "Воскресенье"],
  ["leaderboard", "Лидерборд"],
  ["highhand", "Хайхенд джекпот"],
];
const SCHEDULE_BANNERS = {
  square: {
    mon: [...Array.from({ length: 4 }, (_, index) => `square/monday/monday-${index + 1}.jpg`), ...Array.from({ length: 7 }, (_, index) => `square/monday/monday-magic-${index + 1}.png`)],
    tue: Array.from({ length: 7 }, (_, index) => `square/tuesday/tuesday-${index + 1}.jpg`),
    wed: Array.from({ length: 9 }, (_, index) => `square/wednesday/pko-${index + 1}.jpg`),
    thu: Array.from({ length: 5 }, (_, index) => `square/thursday/thursday-${index + 1}-info.jpg`),
    fri: ["ram", "press", "fuel", "saturn", "rocket", "fishing"].map(name => `square/friday/friday-knockout-${name}.jpg`),
    sat: Array.from({ length: 8 }, (_, index) => `square/saturday/saturday-fast-track-${index + 1}.jpg`),
    sun: ["sunday/progressive-poster.jpg", ...["pixel", "vault", "ring"].map(name => `square/month3000/sunday-battle-${name}.jpg`)],
    leaderboard: Array.from({ length: 4 }, (_, index) => `square/leaderboard/leaderboard-${index + 1}.png`),
    highhand: Array.from({ length: 5 }, (_, index) => `square/highhand/highhand-${index + 1}.png`),
  },
  story: {
    mon: [...Array.from({ length: 4 }, (_, index) => `story/monday/monday-${index + 1}.jpg`), ...Array.from({ length: 7 }, (_, index) => `story/monday/monday-magic-${index + 1}.png`)],
    tue: Array.from({ length: 7 }, (_, index) => `story/tuesday/tuesday-${index + 1}.jpg`),
    wed: Array.from({ length: 9 }, (_, index) => `story/wednesday/pko-${index + 1}.jpg`),
    thu: Array.from({ length: 5 }, (_, index) => `story/thursday/thursday-${index + 1}-info.jpg`),
    fri: ["saturn", "fuel", "fishing", "rocket"].map(name => `story/friday/friday-knockout-${name}.jpg`),
    sat: Array.from({ length: 7 }, (_, index) => `story/saturday/saturday-fast-track-${index + 1}.jpg`),
    sun: ["sunday/progressive-poster.jpg", ...["pixel", "vault", "ring"].map(name => `story/month3000/sunday-battle-${name}.jpg`)],
    leaderboard: Array.from({ length: 2 }, (_, index) => `story/leaderboard/leaderboard-${index + 1}.png`),
    highhand: Array.from({ length: 5 }, (_, index) => `story/highhand/highhand-${index + 1}.png`),
  },
};

const evening = {
  mon: { title: 'Мэджик', buyIn: 500, guarantee: 220000 },
  tue: { title: 'Турнир тракториста', buyIn: 300, guarantee: 170000, rebuy: 300, addon: 500, comboMinimum: 'каре' },
  wed: { title: 'Боевой касарь', format: 'ПКО', buyIn: 1000, guarantee: 275000 },
  thu: { title: 'Мэджик за 300 ₽', buyIn: 300, guarantee: 130000 },
  fri: { title: 'Нокаут', buyIn: 500, guarantee: 220000 },
  sat: { title: 'Фаст-трек', format: 'Прогрессивный нокаут', buyIn: 1000, guarantee: 175000 },
  sun: { title: 'Волшебный пятак', format: 'KO Progressive', buyIn: 5000, guarantee: 500000 },
};
for (const [day, tournament] of Object.entries(evening)) {
  tournament.time = '18:00 МСК';
  tournament.banner = SCHEDULE_BANNERS.square[day][0];
}
const catalog = { days: SCHEDULE_BANNER_DAYS, banners: SCHEDULE_BANNERS, evening };
if (typeof module !== 'undefined' && module.exports) module.exports = catalog;
else window.poker21BannerCatalog = catalog;
})();
