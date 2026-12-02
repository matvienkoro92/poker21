(() => {
  const byId = id => document.getElementById(id);
  const desk = document.querySelector('.view[data-view="home"] .club-desk');
  if (!desk) return;
  const catalog = window.poker21BannerCatalog;
  const preview = byId('desk-preview');
  const fullImage = preview.querySelector('img');
  const download = preview.querySelector('.desk-preview-download');
  const browserDownload = preview.querySelector('.desk-download-browser');
  browserDownload.onclick = event => {
    const app = window.Telegram?.WebApp;
    if (app?.initData && typeof app.openLink === 'function') {
      try {
        app.openLink(browserDownload.href);
        event.preventDefault();
      } catch {}
    }
  };
  download.onclick = event => {
    const app = window.Telegram?.WebApp;
    if (!app?.initData) return;
    browserDownload.hidden = false;
    if (typeof app.downloadFile === 'function' && app.isVersionAtLeast?.('8.0') && download.protocol === 'https:') {
      try {
        app.downloadFile({ url: download.href, file_name: download.download });
        event.preventDefault();
        return;
      } catch {}
    }
    if (typeof app.openLink === 'function') {
      try {
        app.openLink(download.href);
        event.preventDefault();
      } catch {}
    }
  };
  preview.querySelector('button').onclick = () => preview.close();
  preview.onclick = event => { if (event.target === preview) preview.close(); };

  let currentView = 0;
  let activeThumbnail;
  const arrows = preview.querySelectorAll('[data-step]');
  arrows.forEach(arrow => {
    arrow.onclick = () => {
      const tiles = Array.from(activeThumbnail.parentElement.querySelectorAll('.desk-thumbnail'));
      const next = (tiles.indexOf(activeThumbnail) + Number(arrow.dataset.step) + tiles.length) % tiles.length;
      tiles[next].click();
    };
  });
  function thumbnail(src, alt, miniature, large = src) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'desk-thumbnail';
    const image = document.createElement('img');
    if (miniature !== src) image.addEventListener('error', () => { image.src = src; }, {once:true});
    image.src = miniature;
    image.alt = alt;

    button.append(image);
    button.onclick = () => {
      activeThumbnail = button;
      arrows.forEach(arrow => { arrow.hidden = button.parentElement.childElementCount < 2; });
      const view = ++currentView;
      fullImage.src = image.currentSrc || miniature;
      fullImage.alt = alt;
      const original = new URL(src, document.baseURI);
      const scheduleRoot = '/assets/schedule/';
      const filename = decodeURIComponent(original.pathname.split('/').at(-1));
      download.href = new URL('/banner-download/' + original.pathname.slice(scheduleRoot.length), original.origin).href;
      browserDownload.href = download.href;
      browserDownload.hidden = true;
      download.download = filename;
      download.textContent = 'Скачать баннер';
      if (!preview.open) preview.showModal();
      const detail = new Image();
      detail.onload = () => {
        if (preview.open && currentView === view) fullImage.src = detail.src;
      };
      if (large !== src) detail.onerror = () => {
        detail.onerror = null;
        if (preview.open && currentView === view) detail.src = src;
      };
      detail.src = large;
    };
    return button;
  }
  function renderSchedule() {
    const files = ['schedule-overview-v2-3.jpg', 'schedule-overview-v2-2.jpg'];
    byId('desk-rows').replaceChildren(...files.map((file, index) =>
      thumbnail('./assets/schedule/' + file, 'Расписание турниров · афиша ' + (index + 1), './assets/banner-previews/' + file + '.webp')
    ));
  }
  function renderGallery() {
    const day = byId('desk-day').value;
    const format = byId('desk-format').querySelector('[aria-pressed=true]').dataset.format;
    const label = byId('desk-day').selectedOptions[0].text;
    const files = catalog.banners[format][day] || [];
    byId('desk-gallery').replaceChildren(...files.map((file, index) =>
      thumbnail('./assets/schedule/banners/' + file, label + ' · баннер ' + (index + 1), './assets/banner-previews/' + file + '.webp', './assets/banner-previews/' + file + '.webp.view.webp')
    ));
  }
  const rubles = new Intl.NumberFormat('ru-RU');
  function renderEvening({title, time, format, buyIn, guarantee, banner}) {
    const heading = byId('desk-event');
    heading.textContent = title;
    heading.classList.toggle('desk-long-title', title.length > 12);
    const facts = [time, format, 'Бай-ин: ' + rubles.format(buyIn) + ' ₽', 'Гарантия: ' + rubles.format(guarantee) + ' ₽'].filter(Boolean);
    byId('desk-details').replaceChildren(...facts.map(text => {
      const span = document.createElement('span');
      span.textContent = text.replace(/ (₽|МСК)/g, '\u00a0$1');
      return span;
    }));
    const image = byId('desk-art');
    image.hidden = false;
    const miniature = './assets/banner-previews/' + banner + '.webp';
    if (image.getAttribute('src') !== miniature) {
      image.onerror = () => {
        image.onerror = null;
        image.src = './assets/schedule/banners/' + banner;
      };
      image.fetchPriority = 'high';
      image.src = miniature;
    }
  }
  let day = new Intl.DateTimeFormat('en-US', {weekday:'short',timeZone:'Europe/Moscow'}).format(new Date()).toLowerCase();
  renderEvening(catalog.evening[day]);
  async function load() {
    byId('desk-retry').hidden = true;
    try {
      const response = await fetch('./api/club-cabinet');
      if (!response.ok) throw Error();
      const data = await response.json();
      if (catalog.evening[data.day] && data.day !== day) {
        day = data.day;
        byId('desk-day').value = day;
        renderEvening(catalog.evening[day]);
        if (byId('desk-gallery').childElementCount) renderGallery();
      }
      byId('desk-status').textContent = '';
    } catch {
      byId('desk-status').textContent = 'Не удалось обновить расписание.';
      byId('desk-retry').hidden = false;
    }
  }
  byId('desk-day').replaceChildren(...catalog.days.map(([key,label]) => new Option(label,key)));
  byId('desk-day').value = day;
  const scheduleTab=document.querySelector('nav [data-view-target=club-schedule]');
  if(scheduleTab){
    byId('app').addEventListener('cabinet-view',({detail})=>{
      if(detail==='club-schedule' && !byId('desk-rows').childElementCount)renderSchedule();
      if(detail==='club-schedule' && !byId('desk-gallery').childElementCount)renderGallery();
    });
  }else{
    renderGallery();
    renderSchedule();
  }
  byId('desk-day').onchange = renderGallery;
  const formats = byId('desk-format').querySelectorAll('button');
  formats.forEach(button => {
    button.onclick = () => {
      if (button.getAttribute('aria-pressed') === 'true') return;
      formats.forEach(option => option.setAttribute('aria-pressed', String(option === button)));
      renderGallery();
    };
  });
  byId('desk-retry').onclick = load;
  desk.querySelector('[data-desk-open]').onclick = event => {
    const banners = byId(event.currentTarget.dataset.deskOpen);
    byId('desk-day').value = day;
    if(scheduleTab)scheduleTab.click();
    renderGallery();
    banners.scrollIntoView({block:'start'});
  };
  load();
})();
