import { esc, state } from './api.js';

// Curated public-domain classical paintings & historic book plates (Wikimedia Commons thumbnails + archival fallbacks)
const GALLERY_WORKS = [
  {
    title: 'The School of Athens',
    zh: '雅典学院',
    artist: 'Raphael · 1509',
    plate: 'TAB. I',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/%22The_School_of_Athens%22_by_Raffaello_Sanzio_da_Urbino.jpg?width=420',
    tone: 'linear-gradient(145deg, #c9b492 0%, #8e6d4b 55%, #47372a 100%)',
    layout: 'spread',
  },
  {
    title: 'The Death of Socrates',
    zh: '苏格拉底之死',
    artist: 'J.-L. David · 1787',
    plate: 'TAB. II',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/David_-_The_Death_of_Socrates.jpg?width=420',
    tone: 'linear-gradient(145deg, #8b6a4d 0%, #523b2c 55%, #231a15 100%)',
    layout: 'full',
  },
  {
    title: 'Wanderer above the Sea of Fog',
    zh: '雾海上的旅人',
    artist: 'C. D. Friedrich · 1818',
    plate: 'TAB. III',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Caspar_David_Friedrich_-_Wanderer_above_the_sea_of_fog.jpg?width=420',
    tone: 'linear-gradient(145deg, #adb7bc 0%, #64717a 55%, #272d32 100%)',
    layout: 'full',
  },
  {
    title: 'The Birth of Venus',
    zh: '维纳斯的诞生',
    artist: 'S. Botticelli · 1485',
    plate: 'TAB. IV',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Sandro_Botticelli_-_La_nascita_di_Venere_-_Google_Art_Project_-_edited.jpg?width=420',
    tone: 'linear-gradient(145deg, #d7ccb8 0%, #98a399 52%, #5e665c 100%)',
    layout: 'spread',
  },
  {
    title: 'The Creation of Adam',
    zh: '创造亚当',
    artist: 'Michelangelo · 1512',
    plate: 'TAB. V',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Michelangelo_-_Creation_of_Adam_(cropped).jpg?width=420',
    tone: 'linear-gradient(145deg, #d5c5aa 0%, #9d7f63 55%, #514034 100%)',
    layout: 'full',
  },
  {
    title: 'Liberty Leading the People',
    zh: '自由引导人民',
    artist: 'E. Delacroix · 1830',
    plate: 'TAB. VI',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Eug%C3%A8ne_Delacroix_-_Le_28_Juillet._La_Libert%C3%A9_guidant_le_peuple.jpg?width=420',
    tone: 'linear-gradient(145deg, #b89f79 0%, #6c523b 55%, #29221d 100%)',
    layout: 'full',
  },
  {
    title: 'Vitruvian Man',
    zh: '维特鲁威人 · 手稿',
    artist: 'L. da Vinci · 1490',
    plate: 'FOL. VII',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Da_Vinci_Vitruve_Luc_Viatour.jpg?width=420',
    tone: 'linear-gradient(145deg, #dfd2b6 0%, #b59d76 55%, #6a5841 100%)',
    layout: 'spread',
  },
  {
    title: 'The Night Watch',
    zh: '夜巡',
    artist: 'Rembrandt · 1642',
    plate: 'TAB. VIII',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/The_Night_Watch_-_HD.jpg?width=420',
    tone: 'linear-gradient(145deg, #9a7c4b 0%, #4e3b23 55%, #1d1610 100%)',
    layout: 'full',
  },
  {
    title: 'The Raft of the Medusa',
    zh: '美杜莎之筏',
    artist: 'T. Géricault · 1819',
    plate: 'TAB. IX',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/JEAN_LOUIS_TH%C3%89ODORE_G%C3%89RICAULT_-_La_Balsa_de_la_Medusa_(Museo_del_Louvre%2C_1818-19).jpg?width=420',
    tone: 'linear-gradient(145deg, #a78e6d 0%, #5b4834 55%, #251e18 100%)',
    layout: 'full',
  },
  {
    title: 'A Philosopher on the Orrery',
    zh: '哲学家讲授太阳系仪',
    artist: 'J. Wright · 1766',
    plate: 'TAB. X',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Wright_of_Derby%2C_The_Orrery.jpg?width=420',
    tone: 'linear-gradient(145deg, #c19555 0%, #5a3c22 55%, #1a130e 100%)',
    layout: 'spread',
  },
  {
    title: 'The Tower of Babel',
    zh: '巴别塔',
    artist: 'P. Bruegel · 1563',
    plate: 'TAB. XI',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Pieter_Bruegel_the_Elder_-_The_Tower_of_Babel_(Vienna)_-_Google_Art_Project_-_edited.jpg?width=420',
    tone: 'linear-gradient(145deg, #cbb996 0%, #8c7a5c 55%, #484031 100%)',
    layout: 'full',
  },
  {
    title: 'The Oath of the Horatii',
    zh: '荷拉斯兄弟之誓',
    artist: 'J.-L. David · 1784',
    plate: 'TAB. XII',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Jacques-Louis_David%2C_Le_Serment_des_Horaces.jpg?width=420',
    tone: 'linear-gradient(145deg, #b58d72 0%, #6d473a 55%, #2b1e1a 100%)',
    layout: 'full',
  },
  {
    title: 'The Great Wave off Kanagawa',
    zh: '神奈川冲浪里',
    artist: 'K. Hokusai · 1831',
    plate: 'FOL. XIII',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Great_Wave_off_Kanagawa2.jpg?width=420',
    tone: 'linear-gradient(145deg, #d7ceb9 0%, #5c768d 55%, #1f334a 100%)',
    layout: 'spread',
  },
  {
    title: 'The Astronomer',
    zh: '天文学家',
    artist: 'J. Vermeer · 1668',
    plate: 'TAB. XIV',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Johannes_Vermeer_-_The_Astronomer_-_1668.jpg?width=420',
    tone: 'linear-gradient(145deg, #a79e89 0%, #575247 55%, #24211c 100%)',
    layout: 'full',
  },
  {
    title: 'Apotheosis of Homer',
    zh: '荷马的礼赞',
    artist: 'J.-A.-D. Ingres · 1827',
    plate: 'TAB. XV',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Jean_Auguste_Dominique_Ingres%2C_Apotheosis_of_Homer%2C_1827.jpg?width=420',
    tone: 'linear-gradient(145deg, #cab89c 0%, #866b52 55%, #3d3126 100%)',
    layout: 'full',
  },
  {
    title: 'Dante and Virgil',
    zh: '但丁与维吉尔',
    artist: 'W.-A. Bouguereau · 1850',
    plate: 'TAB. XVI',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/William-Adolphe_Bouguereau_(1825-1905)_-_Dante_And_Virgil_In_Hell_(1850).jpg?width=420',
    tone: 'linear-gradient(145deg, #9d634b 0%, #542d23 55%, #1f1210 100%)',
    layout: 'spread',
  },
  {
    title: 'The Starry Night',
    zh: '星月夜',
    artist: 'V. van Gogh · 1889',
    plate: 'TAB. XVII',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Van_Gogh_-_Starry_Night_-_Google_Art_Project.jpg?width=420',
    tone: 'linear-gradient(145deg, #8aa5bd 0%, #375377 55%, #172338 100%)',
    layout: 'full',
  },
  {
    title: 'Girl with a Pearl Earring',
    zh: '戴珍珠耳环的少女',
    artist: 'J. Vermeer · 1665',
    plate: 'TAB. XVIII',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Meisje_met_de_parel.jpg?width=420',
    tone: 'linear-gradient(145deg, #b89e6c 0%, #4d5f72 55%, #191a1c 100%)',
    layout: 'full',
  },
  {
    title: 'The Ambassadors',
    zh: '大使们',
    artist: 'H. Holbein · 1533',
    plate: 'TAB. XIX',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Hans_Holbein_the_Younger_-_The_Ambassadors_-_Google_Art_Project.jpg?width=420',
    tone: 'linear-gradient(145deg, #8d967c 0%, #504637 55%, #1e1a15 100%)',
    layout: 'spread',
  },
  {
    title: 'Las Meninas',
    zh: '宫娥',
    artist: 'D. Velázquez · 1656',
    plate: 'TAB. XX',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Las_Meninas%2C_by_Diego_Vel%C3%A1zquez%2C_from_Prado_in_Google_Earth.jpg?width=420',
    tone: 'linear-gradient(145deg, #a6957c 0%, #5c4f3e 55%, #231d17 100%)',
    layout: 'full',
  },
  {
    title: 'The Arnolfini Portrait',
    zh: '阿尔诺芬尼夫妇像',
    artist: 'J. van Eyck · 1434',
    plate: 'TAB. XXI',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Van_Eyck_-_Arnolfini_Portrait.jpg?width=420',
    tone: 'linear-gradient(145deg, #8d7458 0%, #4e4231 55%, #1e1913 100%)',
    layout: 'full',
  },
  {
    title: 'The Course of Empire',
    zh: '帝国的历程',
    artist: 'T. Cole · 1836',
    plate: 'FOL. XXII',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Cole_Thomas_The_Consummation_The_Course_of_the_Empire_1836.jpg?width=420',
    tone: 'linear-gradient(145deg, #d7c7a5 0%, #998566 55%, #4a4337 100%)',
    layout: 'spread',
  },
  {
    title: 'The Garden of Earthly Delights',
    zh: '人间乐园',
    artist: 'H. Bosch · 1505',
    plate: 'TAB. XXIII',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/The_Garden_of_Earthly_Delights_by_Bosch_High_Resolution.jpg?width=420',
    tone: 'linear-gradient(145deg, #b8b895 0%, #737b63 55%, #32362b 100%)',
    layout: 'full',
  },
  {
    title: 'Nuremberg Chronicle Folio',
    zh: '纽伦堡编年史 · 古籍插页',
    artist: 'H. Schedel · 1493',
    plate: 'FOL. XXIV',
    img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Nuremberg_chronicles_-_f_100v.png?width=420',
    tone: 'linear-gradient(145deg, #e5dac1 0%, #baa986 55%, #665840 100%)',
    layout: 'spread',
  },
];

let activeCleanup = null;

export function cleanupLanding() {
  if (typeof activeCleanup === 'function') {
    activeCleanup();
    activeCleanup = null;
  }
}

export function renderLanding(root, { onLogin, onRegister, onAccount, onGuest }) {
  cleanupLanding();

  const ROWS = 5;
  const COLS = 17;
  const RADIUS = 980;
  const STEP_DEG = 12.2;
  const ROW_STEP = 152;
  const halfCol = (COLS - 1) / 2;
  const halfRow = (ROWS - 1) / 2;

  const tilesHtml = [];
  for (let r = 0; r < ROWS; r++) {
    const rowY = (r - halfRow) * ROW_STEP;
    for (let c = 0; c < COLS; c++) {
      const idx = (r * 7 + c * 3 + Math.floor(c / 2)) % GALLERY_WORKS.length;
      const work = GALLERY_WORKS[idx];
      const angle = (c - halfCol) * STEP_DEG;
      const isSpread = work.layout === 'spread' || (r + c) % 4 === 0;

      if (isSpread) {
        tilesHtml.push(`
          <div class="lg-tile lg-tile-spread" style="transform:translate(-50%,-50%) rotateY(${angle.toFixed(2)}deg) translate3d(0,${rowY}px,${-RADIUS}px)">
            <div class="lg-spread-text">
              <div class="lg-spread-plate">${esc(work.plate)}</div>
              <div class="lg-spread-title">${esc(work.title)}</div>
              <div class="lg-spread-sub">${esc(work.artist)}</div>
            </div>
            <div class="lg-spread-art" style="background:${work.tone}">
              <img src="${esc(work.img)}" alt="${esc(work.zh)}" loading="eager" decoding="async" fetchpriority="low" referrerpolicy="no-referrer" />
            </div>
          </div>
        `);
      } else {
        tilesHtml.push(`
          <div class="lg-tile lg-tile-full" style="transform:translate(-50%,-50%) rotateY(${angle.toFixed(2)}deg) translate3d(0,${rowY}px,${-RADIUS}px)">
            <div class="lg-art-frame" style="background:${work.tone}">
              <img src="${esc(work.img)}" alt="${esc(work.zh)}" loading="eager" decoding="async" fetchpriority="low" referrerpolicy="no-referrer" />
            </div>
            <div class="lg-tile-cap">
              <span>${esc(work.plate)}</span>
              <span>${esc(work.zh)}</span>
            </div>
          </div>
        `);
      }
    }
  }

  const u = state.user;

  root.innerHTML = `
    <section class="landing-root" id="landing-root" aria-label="worldclassics 入口画廊">
      <div class="landing-stage" id="landing-stage">
        <div class="landing-camera" id="landing-camera">
          <div class="landing-floor" aria-hidden="true"></div>
          <div class="landing-wall" id="landing-wall">
            ${tilesHtml.join('')}
          </div>
        </div>
      </div>

      <div class="landing-vignette" aria-hidden="true"></div>
      <div class="landing-focus-scrim" aria-hidden="true"></div>

      <div class="landing-overlay" id="landing-overlay">
        <div class="landing-hero-box">
          <h1 class="landing-brand-title">worldclassics</h1>
          <p class="landing-brand-sub">世界名著校译工程</p>
          <div class="landing-actions">
            ${
              u
                ? `
                  <button type="button" class="lg-btn lg-btn-primary" id="landing-enter-btn">进入书库</button>
                  <button type="button" class="lg-btn lg-btn-glass" id="landing-account-btn">${esc(u.display_name.split('（')[0])} · 账号</button>
                `
                : `
                  <button type="button" class="lg-btn lg-btn-primary" id="landing-login-btn">登录</button>
                  <button type="button" class="lg-btn lg-btn-glass" id="landing-register-btn">注册</button>
                  <button type="button" class="lg-btn lg-btn-ghost" id="landing-guest-btn">访客浏览</button>
                `
            }
          </div>
        </div>
      </div>
    </section>
  `;

  const rootEl = document.getElementById('landing-root');
  const camEl = document.getElementById('landing-camera');

  // Graceful image reveal + fallback on error
  rootEl.querySelectorAll('.lg-tile img').forEach((img) => {
    const onLoad = () => img.classList.add('is-loaded');
    const onErr = () => { img.style.display = 'none'; };
    if (img.complete && img.naturalWidth > 0) {
      onLoad();
    } else {
      img.addEventListener('load', onLoad, { once: true });
      img.addEventListener('error', onErr, { once: true });
    }
  });

  // Smooth 60fps camera dolly-in (far -> near) + ambient drift + pointer parallax
  const DURATION = 2400; // ms
  const REVEAL_AT = 1520; // ms
  const startTime = performance.now();
  let revealed = false;
  let rafId = 0;

  let targetPx = 0;
  let targetPy = 0;
  let curPx = 0;
  let curPy = 0;

  const onPointerMove = (e) => {
    const nx = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2; // -1..1
    const ny = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2; // -1..1
    targetPx = nx;
    targetPy = ny;
  };
  window.addEventListener('pointermove', onPointerMove, { passive: true });

  const easeOutQuart = (t) => 1 - Math.pow(1 - t, 4);

  // Initial pose (far back, angled sweep matching reference gallery shot)
  const startZ = -620;
  const endZ = 210;
  const startY = -44;
  const endY = 6;
  const startRotX = -7.5;
  const endRotX = -0.5;
  const startRotY = 18;
  const endRotY = 0;

  function tick(now) {
    const elapsed = now - startTime;
    const rawT = Math.min(1, elapsed / DURATION);
    const p = easeOutQuart(rawT);

    if (!revealed && elapsed >= REVEAL_AT) {
      revealed = true;
      rootEl.classList.add('is-revealed');
    }

    // Smooth damped mouse parallax after camera begins settling
    const parallaxWeight = Math.max(0, (rawT - 0.45) / 0.55);
    curPx += (targetPx - curPx) * 0.055;
    curPy += (targetPy - curPy) * 0.055;

    // Gentle living gallery drift
    const drift = rawT >= 1 ? Math.sin((elapsed - DURATION) * 0.00028) * 3.6 : 0;

    const z = startZ + (endZ - startZ) * p;
    const y = startY + (endY - startY) * p;
    const rotX = startRotX + (endRotX - startRotX) * p + curPy * 2.8 * parallaxWeight;
    const rotY = startRotY + (endRotY - startRotY) * p - curPx * 7.5 * parallaxWeight + drift;

    camEl.style.transform = `translate3d(0px, ${y.toFixed(2)}px, ${z.toFixed(2)}px) rotateX(${rotX.toFixed(3)}deg) rotateY(${rotY.toFixed(3)}deg)`;
    rafId = document.hidden ? 0 : requestAnimationFrame(tick);
  }

  // Pause the gallery camera loop while the tab is in the background
  const onVisibility = () => {
    if (!document.hidden && !rafId) rafId = requestAnimationFrame(tick);
  };
  document.addEventListener('visibilitychange', onVisibility);

  rafId = requestAnimationFrame(tick);

  // Bind entry buttons
  const enterWithFade = (fn) => {
    rootEl.classList.add('is-leaving');
    setTimeout(() => fn(), 220);
  };

  const loginBtn = document.getElementById('landing-login-btn');
  const regBtn = document.getElementById('landing-register-btn');
  const guestBtn = document.getElementById('landing-guest-btn');
  const enterBtn = document.getElementById('landing-enter-btn');
  const accBtn = document.getElementById('landing-account-btn');

  if (loginBtn) loginBtn.onclick = () => onLogin();
  if (regBtn) regBtn.onclick = () => onRegister();
  if (guestBtn) guestBtn.onclick = () => enterWithFade(onGuest);
  if (enterBtn) enterBtn.onclick = () => enterWithFade(onGuest);
  if (accBtn) accBtn.onclick = () => onAccount();

  activeCleanup = () => {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    window.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
