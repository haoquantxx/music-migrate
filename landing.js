/* Marketing copy lives in this file. Edit strings here; the page reads them on load.
   Routes for the other agent's auth work are COPY.routes.signup and COPY.routes.signin. */
const COPY = {
  brand: 'migrate',
  routes: {
    signup: '/signup',
    signin: '/signin',
    privacy: '/privacy.html',
    terms: '/terms.html',
    youtube: 'https://www.youtube.com/t/terms',
  },
  nav: { signIn: 'Sign in', signUp: 'Sign up' },
  hero: {
    eyebrow: 'Music library transfer',
    title1: 'Fewer songs left behind.',
    title2: 'Playlists that stay one mood.',
    lede: 'migrate looks up a recording by ISRC first, then offers an alternate version when the exact track is missing, and lists anything it still cannot match. It also groups your library by genre, mood, country, and language. You review both before a playlist is written.',
    signUp: 'Sign up',
    tryIt: 'Try it',
    fine: 'The animation is a sample. No account is connected.',
  },
  how: {
    eyebrow: 'How it works',
    title: 'Three steps, then you decide.',
    steps: [
      { n: '1', title: 'Connect both sides', body: 'Pick where the playlists are and where they should go. Sign-in stays on Google, Spotify, and Apple. A file or a pasted list works too.' },
      { n: '2', title: 'Review matches and groups', body: 'Each track shows a match, a possible alternate, or no match. Suggested playlists keep one genre, one mood, and one language.' },
      { n: '3', title: 'Move only what you accept', body: 'Nothing is written until you confirm. A Spotify transfer from this session can be undone after you confirm that too.' },
    ],
  },
  match: {
    eyebrow: 'Fewer missing songs',
    title: 'Search in order. Show what failed.',
    lede: 'A title search alone drops live versions, remixes, and tracks the destination has greyed out. migrate tries the recording code first, then an alternate, and keeps the misses on screen.',
    steps: [
      { k: '1', title: 'ISRC first', body: 'When the source and the destination both carry a recording code, that lookup comes before a text search.' },
      { k: '2', title: 'Then an alternate', body: 'If the exact recording is missing, a live version, remix, or other edition can be offered. It is marked for review, not added in silence.' },
      { k: '3', title: 'Unmatched stays visible', body: 'A song the catalog cannot place is listed as unmatched. It is not removed from the report.' },
    ],
  },
  group: {
    eyebrow: 'Smart song grouping',
    title: 'One genre, one mood, one language.',
    lede: 'A liked list mixes countries and moods. migrate tags each track and proposes playlists you can accept, edit, or ignore. The source library is not changed by the suggestion.',
    trackTitle: '밤양갱',
    trackArtist: '비비',
    tags: [
      { k: 'Genre', v: 'K-pop' },
      { k: 'Mood', v: 'Bright' },
      { k: 'Language', v: 'Korean' },
    ],
    playlist: 'Korean · bright',
    playlistMeta: 'Suggested playlist · not written yet',
  },
  compare: {
    eyebrow: 'Compared with a typical transfer',
    title: 'What you can see before anything changes.',
    lede: 'This is a description of migrate next to a generic transfer, not a scoreboard of named products. Where a typical tool varies, the cell says so.',
    caption: 'migrate compared with a typical transfer tool',
    colTopic: 'Question',
    colUs: 'migrate',
    colTypical: 'Typical transfer tool',
    rows: [
      ['What is tried before a title search?', 'ISRC, when both catalogs have the code', 'Usually a title and artist search'],
      ['A live, remix, or other edition of a missing song', 'Offered and marked for you to review', 'Varies: skipped, or added without a separate review'],
      ['A song that cannot be matched', 'Listed as unmatched', 'Left off the new playlist. A missing list is not always shown'],
      ['Grouping by genre, mood, country, and language', 'Yes, and you review it before anything is written', 'Not part of the transfer'],
      ['When is a destination playlist written?', 'After you confirm the tracks', 'Often as soon as the transfer starts'],
      ['Undo a Spotify transfer from this session', 'Yes, after a second confirmation', 'Varies by product'],
      ['What happens to the source library?', 'It is read. It is not edited by the transfer', 'Usually read-only, but check that product'],
    ],
  },
  services: {
    eyebrow: 'Services',
    title: 'Where a library can start, and where it can land.',
    lede: 'Marks on this page are drawn for migrate. They are not the official logos.',
    items: [
      { id: 'yt', name: 'YouTube Music', role: 'Source' },
      { id: 'sp', name: 'Spotify', role: 'Source and destination' },
      { id: 'file', name: 'CSV or JSON', role: 'Source' },
      { id: 'qq', name: 'QQ Music', role: 'Source' },
      { id: 'ne', name: 'NetEase', role: 'Pasted list' },
      { id: 'am', name: 'Apple Music', role: 'Destination' },
    ],
  },
  trust: {
    eyebrow: 'Privacy',
    title: 'You see the change before it happens.',
    items: [
      { title: 'Review comes first', body: 'Matches and suggested groups are proposals. A destination playlist is written only after you confirm.' },
      { title: 'The source is read', body: 'Transfer does not delete or rewrite the playlist you copied from.' },
      { title: 'Undo asks', body: 'Rolling back a Spotify transfer from this session asks you to confirm, then removes what that transfer added.' },
      { title: 'Tokens stay on the server', body: 'In this build, account tokens stay in server memory. They are not written into the page.' },
    ],
  },
  faq: {
    eyebrow: 'Questions',
    title: 'Before you connect an account',
    items: [
      { q: 'Will this delete my source playlists?', a: 'No. The transfer reads the source. It does not delete or rewrite those playlists.' },
      { q: 'What if a song cannot be found?', a: 'It stays in the result as unmatched, with the title and artist you started from. It is not dropped from the report.' },
      { q: 'Does grouping change my library immediately?', a: 'No. Genre, mood, and language groups are suggestions. You review them before anything is saved or transferred.' },
      { q: 'Can I undo a transfer?', a: 'A Spotify transfer made in this session can be undone after you confirm. Apple Music undo is not available in this build, because the public API used here does not remove playlists.' },
      { q: 'Where do sign-in tokens live?', a: 'On the server, in memory, for this session. The page does not ask for your music-service password.' },
    ],
  },
  close: {
    title: 'Review the list. Then move it.',
    lede: 'Sign up to connect a library, or sign in if you already have an account.',
    signUp: 'Sign up',
    tryIt: 'Try it',
  },
  footer: {
    privacy: 'Privacy',
    terms: 'Terms',
    youtube: 'YouTube Terms',
    note: 'YouTube content is shown with attribution. Catalog matches are for the transfer you review. They are not used to train a model by this app.',
  },
  demo: {
    label: 'Sample',
    scenes: [
      { id: 'mess', label: 'Liked songs' },
      { id: 'group', label: 'Grouped' },
      { id: 'move', label: 'Migration' },
    ],
    messyTitle: 'Liked songs',
    messyNote: 'Mixed genres, languages, and a set that is not a song.',
    songs: [
      { title: 'Last Last', artist: 'Burna Boy' },
      { title: 'Garota de Ipanema', artist: 'Tom Jobim' },
      { title: '밤양갱', artist: '비비' },
      { title: '晴天', artist: '周杰倫' },
      { title: 'Boiler Room DJ set', artist: 'Resident DJ' },
    ],
    groupsTitle: 'Suggested playlists',
    groups: [
      { name: 'Afrobeats', meta: 'Genre · bright', tone: 'a' },
      { name: 'Bossa Nova', meta: 'Genre · calm', tone: 'b' },
      { name: 'Korean & Mandarin', meta: 'Language', tone: 'c' },
    ],
    moveTitle: 'Spotify · private playlist',
    counts: [
      { n: '3', label: 'Matched', kind: 'matched' },
      { n: '1', label: 'Needs review', kind: 'review' },
      { n: '1', label: 'Unmatched', kind: 'unmatched' },
    ],
    rows: [
      { title: 'Last Last', detail: 'ISRC match', kind: 'matched' },
      { title: '밤양갱', detail: 'ISRC match', kind: 'matched' },
      { title: '晴天', detail: 'ISRC match', kind: 'matched' },
      { title: 'Garota de Ipanema', detail: 'Live version · review', kind: 'review' },
      { title: 'Boiler Room DJ set', detail: 'No catalog result', kind: 'unmatched' },
    ],
  },
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function read(path) {
  return path.split('.').reduce((obj, key) => (obj == null ? obj : obj[key]), COPY);
}

function fillCopy() {
  $$('[data-copy]').forEach((el) => {
    const value = read(el.dataset.copy);
    if (typeof value === 'string') el.textContent = value;
  });
  $$('[data-href]').forEach((el) => {
    const href = read(el.dataset.href);
    if (typeof href === 'string') el.setAttribute('href', href);
  });
  document.title = `${COPY.hero.title1} ${COPY.hero.title2} — ${COPY.brand}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function renderSteps() {
  const list = $('#how-steps');
  COPY.how.steps.forEach((step) => {
    const item = el('li', 'step');
    item.append(el('span', 'step-n', step.n), el('h3', null, step.title), el('p', null, step.body));
    list.append(item);
  });
}

function renderLadder() {
  const list = $('#match-ladder');
  COPY.match.steps.forEach((step) => {
    const item = el('li', 'ladder-step');
    item.append(el('span', 'step-n', step.k), el('h3', null, step.title), el('p', null, step.body));
    list.append(item);
  });
}

function renderGroup() {
  const host = $('#group-visual');
  const track = el('article', 'track-card');
  track.append(el('b', null, COPY.group.trackTitle), el('small', null, COPY.group.trackArtist));
  const tags = el('ul', 'tag-row');
  COPY.group.tags.forEach((tag) => {
    const li = el('li');
    li.append(el('span', null, tag.k), el('b', null, tag.v));
    tags.append(li);
  });
  track.append(tags);
  const arrow = el('div', 'group-arrow', '→');
  arrow.setAttribute('aria-hidden', 'true');
  const playlist = el('article', 'playlist-card');
  playlist.append(el('span', 'mini-art', '♫'), el('b', null, COPY.group.playlist), el('small', null, COPY.group.playlistMeta));
  host.append(track, arrow, playlist);
}

function renderTable() {
  const body = $('#compare-body');
  COPY.compare.rows.forEach((row) => {
    const tr = document.createElement('tr');
    const topic = el('th', null, row[0]);
    topic.scope = 'row';
    tr.append(topic, el('td', null, row[1]), el('td', null, row[2]));
    body.append(tr);
  });
}

const LOGOS = {
  yt: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect width="48" height="48" rx="14" fill="#ff2d2d"/><path d="M20 15.5v17l15-8.5z" fill="#fff"/></svg>',
  sp: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect width="48" height="48" rx="14" fill="#1db954"/><path d="M15 32V22M24 32V16M33 32V24" stroke="#06210f" stroke-width="3.2" stroke-linecap="round"/></svg>',
  file: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect width="48" height="48" rx="14" fill="#2c2c2e"/><path d="M16 18h7l3 3h6v13H16z" fill="none" stroke="#fff" stroke-width="2"/></svg>',
  qq: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect width="48" height="48" rx="14" fill="#ffc400"/><text x="24" y="32" text-anchor="middle" font-size="22" font-family="ui-sans-serif,system-ui" font-weight="700" fill="#1d1d1f">Q</text></svg>',
  ne: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect width="48" height="48" rx="14" fill="#e10600"/><text x="24" y="32" text-anchor="middle" font-size="20" font-family="ui-sans-serif,system-ui" font-weight="700" fill="#fff">云</text></svg>',
  am: '<svg viewBox="0 0 48 48" aria-hidden="true"><defs><linearGradient id="landing-am" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fb5c74"/><stop offset="1" stop-color="#6b4dff"/></linearGradient></defs><rect width="48" height="48" rx="14" fill="url(#landing-am)"/><path d="M22 14v14.5a4.2 4.2 0 1 1-2.2-3.7V14H30" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

function renderServices() {
  const list = $('#service-grid');
  COPY.services.items.forEach((item) => {
    const li = el('li', 'service-tile');
    const mark = el('span', 'service-logo');
    mark.innerHTML = LOGOS[item.id] || '';
    const copy = el('span', 'service-copy');
    copy.append(el('b', null, item.name), el('small', null, item.role));
    li.append(mark, copy);
    list.append(li);
  });
}

function renderTrust() {
  const list = $('#trust-grid');
  COPY.trust.items.forEach((item) => {
    const li = el('li');
    li.append(el('h3', null, item.title), el('p', null, item.body));
    list.append(li);
  });
}

function renderFaq() {
  const list = $('#faq-list');
  COPY.faq.items.forEach((item) => {
    const details = document.createElement('details');
    const summary = el('summary', null, item.q);
    details.append(summary, el('p', null, item.a));
    list.append(details);
  });
}

function songRow(song) {
  const row = el('div', 'song-row');
  row.append(el('b', null, song.title), el('small', null, song.artist));
  return row;
}

function renderDemo() {
  const demo = COPY.demo;
  const host = $('#demo');
  host.innerHTML = '';
  const bar = el('div', 'demo-bar');
  bar.append(el('span', 'demo-kicker', demo.label));
  const tabs = el('div', 'demo-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Sample');
  demo.scenes.forEach((scene, index) => {
    const btn = el('button', 'demo-tab', scene.label);
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.dataset.scene = String(index);
    btn.addEventListener('click', () => showScene(index, true));
    tabs.append(btn);
  });
  bar.append(tabs);

  const messy = el('div', 'demo-scene');
  messy.append(el('h3', null, demo.messyTitle), el('p', 'demo-note', demo.messyNote));
  demo.songs.forEach((song) => messy.append(songRow(song)));

  const grouped = el('div', 'demo-scene');
  grouped.append(el('h3', null, demo.groupsTitle));
  const grid = el('div', 'group-grid');
  demo.groups.forEach((group) => {
    const card = el('article', `mini-playlist tone-${group.tone}`);
    card.append(el('b', null, group.name), el('small', null, group.meta));
    grid.append(card);
  });
  grouped.append(grid);

  const moved = el('div', 'demo-scene');
  moved.append(el('h3', null, demo.moveTitle));
  const counts = el('div', 'count-row');
  demo.counts.forEach((count) => {
    const cell = el('div', `count count-${count.kind}`);
    cell.append(el('b', null, count.n), el('span', null, count.label));
    counts.append(cell);
  });
  moved.append(counts);
  demo.rows.forEach((row) => {
    const line = el('div', `result-row is-${row.kind}`);
    line.append(el('b', null, row.title), el('small', null, row.detail));
    moved.append(line);
  });

  host.append(bar, messy, grouped, moved);
  host._scenes = [messy, grouped, moved];
}

let sceneIndex = 0;
let sceneTimer = 0;

function showScene(index, pause) {
  const host = $('#demo');
  const scenes = host._scenes || [];
  sceneIndex = index % scenes.length;
  scenes.forEach((scene, i) => scene.classList.toggle('is-on', i === sceneIndex));
  $$('.demo-tab').forEach((tab, i) => {
    const on = i === sceneIndex;
    tab.classList.toggle('is-on', on);
    tab.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  if (pause) restartTimer();
}

function restartTimer() {
  clearInterval(sceneTimer);
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce) return;
  sceneTimer = setInterval(() => showScene(sceneIndex + 1, false), 4200);
}

function forwardAuthReturn() {
  const params = new URLSearchParams(location.search);
  if (params.has('connected') || params.has('auth')) {
    location.replace(`/app${location.search}`);
  }
}

forwardAuthReturn();
fillCopy();
renderSteps();
renderLadder();
renderGroup();
renderTable();
renderServices();
renderTrust();
renderFaq();
renderDemo();
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
showScene(reduceMotion ? 2 : 0, false);
if (!reduceMotion) restartTimer();
