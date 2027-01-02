// 레시피 북 화면: 인증 → 목록 → 상세 → 조리 모드
import { CONFIG } from './config.js';
import { copyText, h, inline, toast } from './dom.js';
import { save, store } from './store.js';
import {
  clearTimerViews, formatClock, hasRunningTimer, setTimerDoneHandler, tickTimers, timerView,
} from './timers.js';
import { formatMinutes, formatNumber, formatQuantity, mergeIngredients } from './units.js';

const app = document.getElementById('app');
const APP_TITLE = '유환의 식탁';
const UNIT_MODES = [['original', '원본'], ['metric', 'g·ml'], ['spoon', '컵·스푼']];
const CALLOUT_LABELS = { TIP: '대체재', CAUTION: '불·온도', WARNING: '주의', NOTE: '참고' };
const DEFAULT_FILTERS = { query: '', category: '', tag: '', time: '', sort: 'recent' };

// 레시피 데이터는 인증된 동안에만 메모리에 있습니다. 잠그면 null로 비웁니다.
let data = null;
// 잠금·이동 뒤에 늦게 도착한 응답이 화면을 그리지 못하게 하는 번호입니다.
let session = 0;
let renderId = 0;
let lastActivity = Date.now();
let printing = false;

// 잠갔다 풀어도 이어서 볼 수 있도록 진행 상태(재료 이름 없이 순번만)를 남깁니다.
let filters = { ...DEFAULT_FILTERS };
const progress = new Map();
const checkedShopping = new Set();

function progressOf(slug) {
  if (!progress.has(slug)) {
    progress.set(slug, { scale: 1, checked: new Set(), steps: new Set(), tab: 'steps' });
  }
  return progress.get(slug);
}

/* ---------- 인증과 잠금 ---------- */

async function sha256(text) {
  const bytes = new TextEncoder().encode(text.normalize('NFC').trim());
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function fetchJson(path) {
  const response = await fetch(path, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

async function unlock(code) {
  if (!code.trim()) return '코드를 입력하세요.';
  if (!globalThis.crypto?.subtle) {
    return '이 주소에서는 인증을 처리할 수 없습니다. HTTPS 또는 localhost로 접속하세요.';
  }
  const current = session;
  if (await sha256(code) !== CONFIG.gateHash) return '코드가 맞지 않습니다. 다시 입력하세요.';
  let manifest;
  try {
    manifest = await fetchJson('data/manifest.json');
  } catch {
    return '레시피를 불러오지 못했습니다. 연결을 확인하고 다시 시도하세요.';
  }
  if (current !== session) return '여는 중에 다른 화면으로 이동해 잠금을 유지했습니다. 다시 입력하세요.';
  data = { recipes: manifest.recipes, details: new Map() };
  lastActivity = Date.now();
  toast('');
  render();
  return '';
}

function lock(reason = '') {
  // 인증을 처리하는 중이면 data가 아직 없으므로, 번호부터 올려 늦은 응답을 무효로 만듭니다.
  session += 1;
  if (!data) return;
  data = null;
  toast('');
  renderGate(reason);
}

function renderGate(reason = '') {
  renderId += 1;
  clearTimerViews();
  syncWakeLock();
  document.title = APP_TITLE;

  const error = h('p', { class: 'gate-error', id: 'gate-error', role: 'alert' });
  const input = h('input', {
    id: 'gate-code', type: 'password', autocomplete: 'off', 'aria-describedby': 'gate-error',
  });
  const submit = h('button', { type: 'submit', class: 'button primary' }, '열기');
  const form = h('form', {
    class: 'gate-form',
    onsubmit: async (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      error.textContent = '';
      const message = await unlock(input.value);
      submit.disabled = false;
      if (!message) return;
      error.textContent = message;
      input.setAttribute('aria-invalid', 'true');
      input.select();
    },
  }, h('label', { for: 'gate-code' }, '진입 코드'), h('div', { class: 'gate-row' }, input, submit), error);

  app.replaceChildren(h('main', { class: 'gate' },
    h('div', { class: 'gate-box' },
      h('h1', {}, APP_TITLE),
      reason && h('p', { class: 'gate-reason' }, reason),
      form,
      CONFIG.demoCode && h('p', { class: 'gate-demo' }, '예시 코드는 ', h('strong', {}, CONFIG.demoCode), '입니다.'),
    )));
  input.focus();
}

/* ---------- 라우팅 ---------- */

function route() {
  const [, slug, mode] = /^#\/r\/([a-z0-9-]+)(\/cook)?$/.exec(location.hash) ?? [];
  return { slug, cook: Boolean(mode) };
}

function show(title, ...content) {
  document.title = title === APP_TITLE ? title : `${title} - ${APP_TITLE}`;
  app.replaceChildren(renderHeader(), h('main', { id: 'main', tabindex: '-1' }, content));
  syncWakeLock();
}

async function render({ focus = true } = {}) {
  if (!data) return;
  renderId += 1;
  const id = renderId;
  clearTimerViews();
  const { slug, cook } = route();

  if (!slug) {
    renderList();
  } else if (!data.recipes.some((recipe) => recipe.slug === slug)) {
    show('레시피 없음', h('h1', { tabindex: '-1' }, '레시피를 찾을 수 없습니다'),
      h('p', {}, '주소가 바뀌었거나 공개 목록에서 빠진 레시피입니다.'),
      h('a', { class: 'button', href: '#/' }, '목록으로'));
  } else {
    let recipe = data.details.get(slug);
    if (!recipe) {
      show('불러오는 중', h('p', { class: 'loading' }, '레시피를 불러오는 중입니다.'));
      try {
        recipe = await fetchJson(`data/recipes/${slug}.json`);
      } catch {
        recipe = null;
      }
      // 기다리는 동안 잠겼거나 다른 화면으로 옮겼으면 그리지 않습니다.
      if (id !== renderId || !data) return;
      if (recipe) data.details.set(slug, recipe);
    }
    if (!recipe) {
      show('불러오기 실패', h('h1', { tabindex: '-1' }, '레시피를 불러오지 못했습니다'),
        h('p', {}, '연결을 확인하고 다시 시도하세요.'),
        h('button', { type: 'button', class: 'button', onclick: () => render() }, '다시 시도'));
    } else {
      save('recents', [slug, ...store.recents.filter((item) => item !== slug)].slice(0, 6));
      if (cook) renderCook(recipe);
      else renderDetail(recipe);
    }
  }
  if (focus) {
    window.scrollTo(0, 0);
    app.querySelector('h1')?.focus({ preventScroll: true });
  }
}

/* ---------- 공통 요소 ---------- */

const cartRecipes = () => data.recipes.filter(({ slug }) => Object.hasOwn(store.cart, slug));

function updateCartCount() {
  const label = document.getElementById('cart-count');
  if (label) label.textContent = String(cartRecipes().length);
}

function renderHeader() {
  const themeLabel = () => (document.documentElement.dataset.theme === 'dark' ? '밝게' : '어둡게');
  const theme = h('button', {
    type: 'button',
    class: 'button small',
    'aria-label': `화면 ${themeLabel()} 바꾸기`,
    onclick: () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      save('theme', next);
      theme.textContent = themeLabel();
      theme.setAttribute('aria-label', `화면 ${themeLabel()} 바꾸기`);
    },
  }, themeLabel());

  return h('header', { class: 'site-header' },
    // 해시 라우팅과 충돌하지 않도록 링크 대신 버튼으로 본문 이동을 제공합니다.
    h('button', { type: 'button', class: 'skip', onclick: () => document.getElementById('main').focus() }, '본문으로 건너뛰기'),
    h('a', { class: 'brand', href: '#/' }, APP_TITLE),
    h('div', { class: 'header-actions' },
      h('button', { type: 'button', class: 'button small', onclick: openShopping },
        '장보기 ', h('span', { id: 'cart-count', class: 'count' }, String(cartRecipes().length))),
      theme,
      h('button', { type: 'button', class: 'button small', onclick: () => lock('화면을 잠갔습니다.') }, '잠금')));
}

/** label이 있으면 이름을 고정하고 눌림 상태를 알립니다. 없으면 글자가 다음 동작을 알리므로 눌림 상태를 붙이지 않습니다. */
function toggleButton({ on, off, label, isOn, toggle, className = 'button' }) {
  const button = h('button', { type: 'button', class: className, onclick: () => { toggle(); update(); } });
  function update() {
    button.textContent = isOn() ? on : off;
    button.classList.toggle('on', isOn());
    if (label) {
      button.setAttribute('aria-pressed', String(isOn()));
      button.setAttribute('aria-label', label);
    }
  }
  update();
  return button;
}

function favoriteButton(recipe, { compact = false, onchange } = {}) {
  return toggleButton({
    on: compact ? '★' : '★ 즐겨찾기',
    off: compact ? '☆' : '☆ 즐겨찾기',
    label: `${recipe.title} 즐겨찾기`,
    className: compact ? 'icon-button' : 'button',
    isOn: () => store.favorites.includes(recipe.slug),
    toggle: () => {
      const { favorites } = store;
      save('favorites', favorites.includes(recipe.slug)
        ? favorites.filter((slug) => slug !== recipe.slug)
        : [recipe.slug, ...favorites]);
      onchange?.();
    },
  });
}

function setCart(slug, scale) {
  const cart = { ...store.cart };
  if (scale) cart[slug] = scale;
  else delete cart[slug];
  save('cart', cart);
  updateCartCount();
}

function cartButton(recipe, { getScale = () => 1, compact = false } = {}) {
  return toggleButton({
    on: compact ? '담김' : '장보기에서 빼기',
    off: compact ? '담기' : '장보기에 담기',
    label: compact ? `${recipe.title} 장보기 담기` : null,
    className: compact ? 'button small' : 'button',
    isOn: () => Object.hasOwn(store.cart, recipe.slug),
    toggle: () => {
      const inCart = Object.hasOwn(store.cart, recipe.slug);
      setCart(recipe.slug, inCart ? 0 : getScale());
      toast(inCart ? '장보기에서 뺐습니다.' : `${recipe.title}을(를) ${formatNumber(getScale())}배로 담았습니다.`);
    },
  });
}

function unitSwitch(name, onchange) {
  return h('fieldset', { class: 'segmented' },
    h('legend', {}, '표시 단위'),
    UNIT_MODES.map(([value, label]) => h('label', {},
      h('input', {
        type: 'radio', name, value, checked: store.units === value,
        onchange: () => { save('units', value); onchange(); },
      }), h('span', {}, label))));
}

const UNIT_NOTE = '1컵 200ml, 1큰술 15ml, 1작은술 5ml 기준입니다. g은 밀도가 적힌 재료만 컵·스푼으로 어림해 바꿉니다.';

function calloutView({ type, content }) {
  return h('div', { class: `callout ${type.toLowerCase()}`, role: 'note' },
    h('strong', {}, CALLOUT_LABELS[type]), h('p', {}, inline(content)));
}

function imageView(src, alt, className) {
  return h('img', { src, alt, class: className, loading: 'lazy', decoding: 'async', width: '800', height: '600' });
}

const badge = () => h('span', { class: 'badge' }, '대체 이미지');

/* ---------- 목록 ---------- */

const normalize = (text) => text.normalize('NFC').toLowerCase().replace(/\s+/g, '');

function filterRecipes() {
  const words = filters.query.split(/\s+/).map(normalize).filter(Boolean);
  const inTime = {
    '': () => true,
    20: (time) => time <= 20,
    40: (time) => time <= 40,
    60: (time) => time <= 60,
    over: (time) => time > 60,
  }[filters.time];
  const compare = {
    recent: (a, b) => b.updated.localeCompare(a.updated),
    name: (a, b) => a.title.localeCompare(b.title, 'ko'),
    time: (a, b) => a.time - b.time,
  }[filters.sort];
  return data.recipes.filter((recipe) => {
    const haystack = [recipe.title, ...recipe.ingredients.map(({ name }) => name)].map(normalize);
    return words.every((word) => haystack.some((text) => text.includes(word)))
      && (!filters.category || recipe.category === filters.category)
      && (!filters.tag || recipe.tags.includes(filters.tag))
      && inTime(recipe.time);
  }).sort((a, b) => compare(a, b) || a.title.localeCompare(b.title, 'ko'));
}

function renderList() {
  const unique = (values) => [...new Set(values)].sort((a, b) => a.localeCompare(b, 'ko'));
  const grid = h('ul', { class: 'grid' });
  const status = h('p', { class: 'result-count', role: 'status' });
  const quick = h('div', { class: 'quick' });

  function updateQuick() {
    const row = (title, slugs) => {
      const items = slugs.map((slug) => data.recipes.find((recipe) => recipe.slug === slug)).filter(Boolean);
      return items.length > 0 && h('section', { class: 'quick-row' }, h('h2', {}, title),
        h('ul', {}, items.map((recipe) => h('li', {}, h('a', { href: `#/r/${recipe.slug}` }, recipe.title)))));
    };
    quick.replaceChildren(...[row('즐겨찾기', store.favorites), row('최근 본 레시피', store.recents)].filter(Boolean));
  }

  function updateGrid() {
    const recipes = filterRecipes();
    status.textContent = `${recipes.length}개의 레시피`;
    grid.replaceChildren(...recipes.map((recipe) => h('li', { class: 'card' },
      h('div', { class: 'card-image' }, imageView(recipe.image, ''), recipe.imageType === 'fallback' && badge()),
      h('div', { class: 'card-body' },
        h('h2', {}, h('a', { href: `#/r/${recipe.slug}` }, recipe.title)),
        h('p', { class: 'meta' }, `${formatMinutes(recipe.time)}, ${formatNumber(recipe.servings)}인분`),
        h('ul', { class: 'tags', 'aria-label': '태그' }, recipe.tags.slice(0, 3).map((tag) => h('li', {}, tag))),
        h('div', { class: 'card-actions' },
          cartButton(recipe, { compact: true }),
          favoriteButton(recipe, { compact: true, onchange: updateQuick }))))));
    if (!recipes.length) {
      grid.append(h('li', { class: 'empty' }, h('p', {}, '조건에 맞는 레시피가 없습니다.'),
        h('button', {
          type: 'button', class: 'button',
          onclick: () => { filters = { ...DEFAULT_FILTERS }; render(); },
        }, '검색 조건 지우기')));
    }
  }

  const select = (key, label, options) => h('label', { class: 'field' }, h('span', {}, label),
    h('select', { onchange: (event) => { filters[key] = event.target.value; updateGrid(); } },
      options.map(([value, text]) => h('option', { value, selected: filters[key] === value }, text))));
  const all = (values) => [['', '전체'], ...values.map((value) => [value, value])];

  show(APP_TITLE,
    h('h1', { tabindex: '-1' }, '무엇을 만들까요?'),
    h('div', { class: 'toolbar', role: 'search' },
      h('label', { class: 'field search' }, h('span', {}, '제목·재료 검색'),
        h('input', {
          type: 'search', value: filters.query, placeholder: '예: 김치, 마늘',
          oninput: (event) => { filters.query = event.target.value; updateGrid(); },
        })),
      select('category', '분류', all(unique(data.recipes.map(({ category }) => category)))),
      select('tag', '태그', all(unique(data.recipes.flatMap(({ tags }) => tags)))),
      select('time', '조리시간', [['', '전체'], ['20', '20분 이하'], ['40', '40분 이하'], ['60', '60분 이하'], ['over', '60분 초과']]),
      select('sort', '정렬', [['recent', '최신순'], ['name', '이름순'], ['time', '조리시간순']])),
    quick, status, grid);
  updateQuick();
  updateGrid();
}

/* ---------- 상세 ---------- */

const noteOf = (ingredient) => (ingredient.note ? ` (${ingredient.note})` : '');
const lineOf = (ingredient, scale) => `${ingredient.name} ${formatQuantity(ingredient, scale, store.units)}${noteOf(ingredient)}`;

function summaryText(recipe, scale) {
  // 작성자, 출처, 회차 메모는 공유 요약에 넣지 않습니다.
  return [
    recipe.title,
    ...(recipe.summary ? [recipe.summary] : []),
    `${recipe.category}, ${formatMinutes(recipe.time)}, ${formatNumber(recipe.servings * scale)}인분, 난이도 ${recipe.difficulty}`,
    '',
    '재료',
    ...recipe.ingredients.map((ingredient) => `- ${lineOf(ingredient, scale)}`),
    '',
    '조리 순서',
    ...recipe.steps.map((step, i) => `${i + 1}. ${step.content.map(({ text }) => text).join('')}${
      step.timers.length ? ` (시간 ${step.timers.map(formatClock).join(', ')})` : ''}`),
  ].join('\n');
}

function ingredientPanel(recipe) {
  const state = progressOf(recipe.slug);
  const quantities = [];
  const servings = h('p', { class: 'servings', role: 'status' });
  const scaleNote = h('p', { class: 'hint' }, '단계 설명에 적힌 양과 조리 시간은 1배 기준입니다.');
  const scaleError = h('p', { class: 'field-error', id: 'scale-error', role: 'alert' });
  const custom = h('input', {
    id: 'scale-input', type: 'number', min: '0.1', max: '20', step: 'any', inputmode: 'decimal',
    value: String(state.scale), 'aria-describedby': 'scale-error',
    oninput: () => {
      const value = Number(custom.value);
      const valid = custom.value !== '' && value >= 0.1 && value <= 20;
      custom.setAttribute('aria-invalid', String(!valid));
      scaleError.textContent = valid ? '' : '0.1~20 사이의 배율을 입력하세요.';
      if (valid) { state.scale = value; update(); }
    },
  });
  const presets = [0.5, 1, 2].map((value) => h('button', {
    type: 'button', class: 'button small', 'data-scale': value,
    onclick: () => {
      state.scale = value;
      custom.value = String(value);
      custom.setAttribute('aria-invalid', 'false');
      scaleError.textContent = '';
      update();
    },
  }, `${value}x`));

  const rows = [];
  let group = '';
  let list = h('ul', { class: 'ingredients' });
  rows.push(list);
  recipe.ingredients.forEach((ingredient, index) => {
    if (ingredient.group !== group) {
      group = ingredient.group;
      list = h('ul', { class: 'ingredients' });
      rows.push(h('h3', {}, group), list);
    }
    const quantity = h('span', { class: 'quantity' });
    quantities.push([quantity, ingredient]);
    list.append(h('li', {}, h('label', {},
      h('input', {
        type: 'checkbox', checked: state.checked.has(index),
        onchange: (event) => {
          if (event.target.checked) state.checked.add(index);
          else state.checked.delete(index);
        },
      }),
      h('span', { class: 'ingredient-name' }, ingredient.name,
        ingredient.note && h('small', {}, ingredient.note)),
      quantity)));
  });

  const scope = h('select', { id: 'copy-scope' },
    h('option', { value: 'all' }, '전체 재료'),
    h('option', { value: 'checked' }, '체크한 재료'),
    h('option', { value: 'unchecked' }, '체크하지 않은 재료'));
  const copy = (markdown) => {
    const items = recipe.ingredients
      .map((ingredient, index) => ({ ingredient, checked: state.checked.has(index) }))
      .filter(({ checked }) => scope.value === 'all' || checked === (scope.value === 'checked'));
    if (!items.length) { toast('복사할 재료가 없습니다.'); return; }
    const title = `${recipe.title} ${formatNumber(recipe.servings * state.scale)}인분`;
    const lines = items.map(({ ingredient, checked }) => (markdown
      ? `- [${checked ? 'x' : ' '}] ${lineOf(ingredient, state.scale)}`
      : lineOf(ingredient, state.scale)));
    copyText([markdown ? `## ${title}` : title, ...(markdown ? [''] : []), ...lines].join('\n'),
      `재료 ${items.length}개를 복사했습니다.`);
  };

  function update() {
    for (const [element, ingredient] of quantities) {
      element.textContent = formatQuantity(ingredient, state.scale, store.units);
    }
    for (const button of presets) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.scale) === state.scale));
    }
    servings.textContent = `${formatNumber(recipe.servings * state.scale)}인분`;
    scaleNote.hidden = state.scale === 1;
  }
  update();

  return h('aside', { class: 'ingredient-panel', 'aria-label': '재료' },
    h('div', { class: 'panel-head' }, h('h2', {}, '재료'), servings),
    h('div', { class: 'panel-controls' },
      h('div', { class: 'scale', role: 'group', 'aria-label': '인분 배율' }, presets,
        h('label', { for: 'scale-input' }, '직접 입력'), custom),
      scaleError,
      unitSwitch('detail-units', update),
      h('details', { class: 'hint' }, h('summary', {}, '단위 기준'), h('p', {}, UNIT_NOTE))),
    scaleNote,
    rows,
    h('div', { class: 'copy-row' },
      h('label', { for: 'copy-scope' }, '복사 대상'), scope,
      h('button', { type: 'button', class: 'button small', onclick: () => copy(false) }, '텍스트 복사'),
      h('button', { type: 'button', class: 'button small', onclick: () => copy(true) }, '마크다운 복사')));
}

function stepExtras(recipe, step, index) {
  return [
    step.images.map(({ src, alt }) => imageView(src, alt, 'step-image')),
    step.timers.length > 0 && h('div', { class: 'timers' },
      step.timers.map((seconds, i) => timerView(`${recipe.slug}:${index}:${i}`, seconds, recipe.title,
        `${index + 1}단계${step.timers.length > 1 ? ` ${i + 1}번` : ''}`))),
    // 인쇄본에는 조작 버튼 대신 시간만 남깁니다.
    step.timers.length > 0 && h('p', { class: 'print-only' }, `시간 ${step.timers.map(formatClock).join(', ')}`),
    step.callouts.map(calloutView),
  ];
}

function notesView(notes, emptyText) {
  if (!notes.length) return h('p', { class: 'empty' }, emptyText);
  return notes.map(({ title, blocks }) => h('article', { class: 'note' }, h('h3', {}, title),
    blocks.map((block) => (block.type === 'list'
      ? h('ul', {}, block.items.map((item) => h('li', {}, inline(item))))
      : h('p', {}, inline(block.content))))));
}

function focusTarget(element) {
  if (!element) return;
  element.scrollIntoView({ behavior: 'smooth', block: 'center' });
  element.focus({ preventScroll: true });
  element.classList.remove('is-highlight');
  // 연속 클릭 시에도 강조 애니메이션이 다시 실행되도록 리플로우를 유도합니다.
  void element.offsetWidth;
  element.classList.add('is-highlight');
  setTimeout(() => element.classList.remove('is-highlight'), 1800);
}

function footnotesView(footnotes, scope) {
  if (!footnotes?.length) return null;
  const onBack = (id) => focusTarget(scope.querySelector(`[data-footnote-ref="${CSS.escape(id)}"]`));
  return h('section', { class: 'footnotes', 'aria-label': '설명·주의' },
    h('h3', {}, '설명·주의'),
    h('ol', { class: 'footnote-list' }, footnotes.map(({ id, number, type, content, stepIndex }) => (
      h('li', {
        class: `callout ${type.toLowerCase()} footnote-item`,
        role: 'note',
        tabindex: '-1',
        'data-footnote-id': id,
      },
      h('div', { class: 'footnote-head' },
        h('span', { class: 'footnote-index', 'aria-hidden': 'true' }, String(number)),
        h('strong', {}, CALLOUT_LABELS[type])),
      h('p', {}, inline(content)),
      h('button', {
        type: 'button',
        class: 'footnote-back',
        'aria-label': `${stepIndex + 1}단계로 돌아가기`,
        onclick: () => onBack(id),
      }, `↩ ${stepIndex + 1}단계로`))
    ))));
}

function tabsView(recipe) {
  const state = progressOf(recipe.slug);
  const stepsPanel = h('div', { class: 'steps-panel' });
  const footnoteMap = new Map((recipe.footnotes ?? []).map((item) => [item.id, item]));
  const onFootnote = (ref) => focusTarget(stepsPanel.querySelector(`[data-footnote-id="${CSS.escape(ref)}"]`));
  const inlineOptions = { onFootnote, footnoteMap, calloutLabels: CALLOUT_LABELS, scopeId: 'detail' };
  const footnotes = footnotesView(recipe.footnotes, stepsPanel);
  stepsPanel.append(
    ...recipe.callouts.map(calloutView),
    h('ol', { class: 'steps' }, recipe.steps.map((step, index) => h('li', {},
      h('p', {}, inline(step.content, inlineOptions)), stepExtras(recipe, step, index)))),
    ...(footnotes ? [footnotes] : []),
  );
  const tabs = [
    ['steps', '조리 단계', stepsPanel],
    ['trials', '회차 기록', notesView(recipe.trials, '아직 회차 기록이 없습니다.')],
    ['variations', '변형', notesView(recipe.variations, '아직 변형 기록이 없습니다.')],
  ];
  const buttons = tabs.map(([id, label], index) => h('button', {
    type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': `panel-${id}`,
    onclick: () => select(index),
    onkeydown: (event) => {
      const next = {
        ArrowRight: (index + 1) % tabs.length,
        ArrowLeft: (index + tabs.length - 1) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      select(next);
      buttons[next].focus();
    },
  }, label));
  const panels = tabs.map(([id, , content]) => h('div', {
    role: 'tabpanel', id: `panel-${id}`, 'aria-labelledby': `tab-${id}`, tabindex: '0',
  }, content));
  function select(active) {
    state.tab = tabs[active][0];
    buttons.forEach((button, i) => {
      button.setAttribute('aria-selected', String(i === active));
      button.tabIndex = i === active ? 0 : -1;
      panels[i].hidden = i !== active;
    });
  }
  select(Math.max(0, tabs.findIndex(([id]) => id === state.tab)));
  return h('div', { class: 'recipe-body' },
    h('div', { class: 'tabs', role: 'tablist', 'aria-label': '레시피 내용' }, buttons), panels);
}

function imageCredit({ type, credit, license, url }) {
  return h('figcaption', {},
    type === 'fallback' ? badge() : h('span', { class: 'badge original' }, '원본 이미지'),
    ' ', [credit, license].filter(Boolean).join(' / '),
    url && [' ', h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, '출처 보기')]);
}

function renderDetail(recipe) {
  const state = progressOf(recipe.slug);
  const author = h('p', { class: 'author', hidden: !store.showAuthor }, `작성자 ${recipe.author}`);

  show(recipe.title,
    h('a', { class: 'back', href: '#/' }, '← 목록'),
    h('div', { class: 'recipe-head' },
      h('div', { class: 'recipe-intro' },
        h('h1', { tabindex: '-1' }, recipe.title),
        recipe.summary && h('p', { class: 'summary' }, recipe.summary),
        h('dl', { class: 'facts' },
          [['시간', formatMinutes(recipe.time)], ['기준', `${formatNumber(recipe.servings)}인분`], ['난이도', recipe.difficulty], ['분류', recipe.category]]
            .map(([term, value]) => h('div', {}, h('dt', {}, term), h('dd', {}, value)))),
        h('ul', { class: 'tags', 'aria-label': '태그' }, recipe.tags.map((tag) => h('li', {}, tag))),
        h('div', { class: 'actions' },
          h('a', { class: 'button primary', href: `#/r/${recipe.slug}/cook` }, '조리 모드'),
          favoriteButton(recipe),
          cartButton(recipe, { getScale: () => state.scale }),
          h('button', {
            type: 'button', class: 'button',
            onclick: () => copyText(summaryText(recipe, state.scale), '레시피 요약을 복사했습니다.'),
          }, '요약 복사'),
          h('button', { type: 'button', class: 'button', onclick: () => window.print() }, '인쇄'))),
      h('figure', { class: 'cover' }, imageView(recipe.image, recipe.imageAlt), imageCredit(recipe.imageSource))),
    h('div', { class: 'recipe-layout' }, ingredientPanel(recipe), tabsView(recipe)),
    h('footer', { class: 'recipe-footer' },
      h('p', {}, `출처: ${recipe.source}`), h('p', {}, `마지막 수정 ${recipe.updated}`),
      h('label', { class: 'check' }, h('input', {
        type: 'checkbox', checked: store.showAuthor,
        onchange: (event) => { save('showAuthor', event.target.checked); author.hidden = !event.target.checked; },
      }), '작성자 표시'),
      author));
}

/* ---------- 조리 모드 ---------- */

let wakeLock = null;
let wakePending = false;

function setWakeStatus(text) {
  const element = document.getElementById('wake-status');
  if (element) element.textContent = text;
}

const wantsWakeLock = () => Boolean(data && document.querySelector('.cook')) && document.visibilityState === 'visible';

/** 조리 모드일 때만 화면 꺼짐 방지를 유지합니다. */
async function syncWakeLock() {
  if (!wantsWakeLock()) {
    wakeLock?.release().catch(() => {});
    wakeLock = null;
    return;
  }
  if (wakeLock || wakePending || !('wakeLock' in navigator)) return;
  wakePending = true;
  try {
    const sentinel = await navigator.wakeLock.request('screen');
    if (!wantsWakeLock()) {
      sentinel.release().catch(() => {});
      return;
    }
    wakeLock = sentinel;
    sentinel.addEventListener('release', () => {
      if (wakeLock !== sentinel) return;
      wakeLock = null;
      setWakeStatus('화면 꺼짐 방지가 해제되었습니다.');
    });
    setWakeStatus('화면이 꺼지지 않게 유지하고 있습니다.');
  } catch {
    setWakeStatus('화면 꺼짐 방지를 켜지 못했습니다. 절전 모드를 끄거나 기기의 화면 자동 꺼짐 시간을 늘리세요.');
  } finally {
    wakePending = false;
  }
}

function renderCook(recipe) {
  const state = progressOf(recipe.slug);
  const status = h('p', { class: 'cook-progress', role: 'status' });
  const cookRoot = h('div', { class: 'cook' });
  const footnoteMap = new Map((recipe.footnotes ?? []).map((item) => [item.id, item]));
  const onFootnote = (ref) => focusTarget(cookRoot.querySelector(`[data-footnote-id="${CSS.escape(ref)}"]`));
  const inlineOptions = { onFootnote, footnoteMap, calloutLabels: CALLOUT_LABELS, scopeId: 'cook' };
  const items = recipe.steps.map((step, index) => h('li', {},
    h('label', { class: 'cook-step' },
      h('input', {
        type: 'checkbox', checked: state.steps.has(index), 'aria-label': `${index + 1}단계 완료`,
        onchange: (event) => {
          if (event.target.checked) state.steps.add(index);
          else state.steps.delete(index);
          update();
        },
      }),
      h('span', { class: 'cook-number', 'aria-hidden': 'true' }, String(index + 1)),
      h('span', { class: 'cook-text' }, inline(step.content, inlineOptions))),
    h('div', { class: 'cook-extras' }, stepExtras(recipe, step, index))));

  function update() {
    const current = recipe.steps.findIndex((_, index) => !state.steps.has(index));
    items.forEach((item, index) => {
      item.classList.toggle('done', state.steps.has(index));
      if (index === current) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    });
    status.textContent = current === -1 ? '모든 단계를 마쳤습니다.' : `${recipe.steps.length}단계 중 ${state.steps.size}단계 완료`;
  }
  update();

  const wakeText = !('wakeLock' in navigator)
    ? '이 브라우저는 화면 꺼짐 방지를 지원하지 않습니다. 기기의 화면 자동 꺼짐 시간을 늘리세요.'
    : wakeLock ? '화면이 꺼지지 않게 유지하고 있습니다.' : '화면 꺼짐 방지를 켜는 중입니다.';

  const footnotes = footnotesView(recipe.footnotes, cookRoot);
  cookRoot.append(
    h('div', { class: 'cook-head' }, h('h1', { tabindex: '-1' }, recipe.title),
      h('a', { class: 'button', href: `#/r/${recipe.slug}` }, '조리 모드 끝내기')),
    status,
    h('p', { class: 'hint', id: 'wake-status' }, wakeText),
    h('details', { class: 'cook-ingredients' },
      h('summary', {}, `재료 보기 (${formatNumber(recipe.servings * state.scale)}인분)`),
      h('ul', {}, recipe.ingredients.map((ingredient) => h('li', {}, lineOf(ingredient, state.scale))))),
    ...recipe.callouts.map(calloutView),
    h('ol', { class: 'cook-steps' }, items),
    ...(footnotes ? [footnotes] : []),
    h('button', {
      type: 'button', class: 'button',
      onclick: () => { state.steps.clear(); render(); },
    }, '단계 체크 모두 지우기'));
  show(`${recipe.title} 조리 모드`, cookRoot);
}

/* ---------- 장보기 합산 ---------- */

function openShopping() {
  const list = h('ul', { class: 'shopping-list' });
  const mergedItems = () => mergeIngredients(cartRecipes().flatMap((recipe) => recipe.ingredients
    .map((ingredient) => ({ ingredient, scale: store.cart[recipe.slug], recipe: recipe.title }))));

  function updateList() {
    const items = mergedItems();
    list.replaceChildren(...items.map((item) => h('li', {}, h('label', {},
      h('input', {
        type: 'checkbox', checked: checkedShopping.has(item.key),
        onchange: (event) => {
          if (event.target.checked) checkedShopping.add(item.key);
          else checkedShopping.delete(item.key);
        },
      }),
      h('span', { class: 'ingredient-name' }, item.name, h('small', {}, item.recipes.join(', '))),
      h('span', { class: 'quantity' }, formatQuantity(item, 1, store.units))))));
    if (!items.length) list.append(h('li', { class: 'empty' }, '위에서 레시피를 선택하면 재료를 합쳐 보여 줍니다.'));
  }

  const copy = (markdown) => {
    const items = mergedItems();
    if (!items.length) { toast('먼저 레시피를 선택하세요.'); return; }
    const lines = items.map((item) => {
      const text = `${item.name} ${formatQuantity(item, 1, store.units)}`;
      return markdown ? `- [${checkedShopping.has(item.key) ? 'x' : ' '}] ${text}` : text;
    });
    copyText([markdown ? '## 장보기 목록\n' : '장보기 목록', ...lines].join('\n'), `재료 ${items.length}개를 복사했습니다.`);
  };

  const scaleError = h('p', { class: 'field-error', id: 'shopping-scale-error', role: 'alert' });
  const scales = [];
  const setValid = (input, valid) => {
    input.setAttribute('aria-invalid', String(!valid));
    const failed = scales.some((item) => item.getAttribute('aria-invalid') === 'true');
    scaleError.textContent = failed ? '0.1~20 사이의 배율을 입력하세요. 고칠 때까지 이전 배율로 계산합니다.' : '';
  };

  const choices = data.recipes.map((recipe) => {
    const selected = Object.hasOwn(store.cart, recipe.slug);
    const scale = h('input', {
      type: 'number', min: '0.1', max: '20', step: 'any', inputmode: 'decimal',
      value: String(store.cart[recipe.slug] ?? 1), 'aria-label': `${recipe.title} 배율`, disabled: !selected,
      'aria-describedby': 'shopping-scale-error',
      oninput: () => {
        const value = Number(scale.value);
        const valid = value >= 0.1 && value <= 20;
        setValid(scale, valid);
        if (valid) { setCart(recipe.slug, value); updateList(); }
      },
    });
    scales.push(scale);
    return h('li', {},
      h('label', {}, h('input', {
        type: 'checkbox', checked: selected,
        onchange: (event) => {
          scale.disabled = !event.target.checked;
          if (event.target.checked) scale.value = '1';
          setValid(scale, true);
          setCart(recipe.slug, event.target.checked ? 1 : 0);
          updateList();
        },
      }), recipe.title), scale, h('span', { 'aria-hidden': 'true' }, '배'));
  });

  const dialog = h('dialog', {
    class: 'shopping', 'aria-labelledby': 'shopping-title',
    // 닫은 뒤에는 담기 버튼과 표시 단위가 바뀐 내용에 맞도록 다시 그립니다.
    onclose: () => {
      dialog.remove();
      const top = window.scrollY;
      render({ focus: false }).then(() => {
        window.scrollTo(0, top);
        document.getElementById('cart-count')?.parentElement.focus({ preventScroll: true });
      });
    },
  },
  h('div', { class: 'dialog-head' }, h('h2', { id: 'shopping-title' }, '장보기 합산'),
    h('button', { type: 'button', class: 'button small', onclick: () => dialog.close() }, '닫기')),
  h('section', {}, h('h3', {}, '레시피와 배율'), h('ul', { class: 'shopping-recipes' }, choices), scaleError),
  h('section', {}, h('h3', {}, '살 재료'), unitSwitch('shopping-units', updateList), list),
  h('details', { class: 'hint' }, h('summary', {}, '합산 기준'),
    h('p', {}, `이름이 같은 재료를 무게는 무게끼리, 부피는 부피끼리 더합니다. ${UNIT_NOTE}`)),
  h('div', { class: 'dialog-actions' },
    h('button', { type: 'button', class: 'button', onclick: () => copy(false) }, '텍스트 복사'),
    h('button', { type: 'button', class: 'button', onclick: () => copy(true) }, '마크다운 복사')));
  updateList();
  app.append(dialog);
  dialog.showModal();
}

/* ---------- 전역 이벤트 ---------- */

setTimerDoneHandler(({ title, name }) => {
  // 긴 타이머가 끝나자마자 유휴 잠금이 걸려 알림이 사라지지 않게 합니다.
  lastActivity = Date.now();
  // 잠긴 화면에는 레시피 이름을 드러내지 않습니다.
  toast(data ? `${title} ${name} 타이머가 끝났습니다.` : '타이머가 끝났습니다.');
});

window.addEventListener('hashchange', () => render());

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    if (CONFIG.lockOnHidden && !printing) lock('다른 화면으로 이동해 잠갔습니다.');
  } else {
    printing = false;
    document.getElementById('gate-code')?.focus();
  }
  syncWakeLock();
});
window.addEventListener('beforeprint', () => {
  printing = true;
  // 조리 모드에서 접어 둔 재료도 인쇄본에는 펼쳐 넣습니다.
  const ingredients = document.querySelector('.cook-ingredients:not([open])');
  if (!ingredients) return;
  ingredients.open = true;
  window.addEventListener('afterprint', () => { ingredients.open = false; }, { once: true });
});
window.addEventListener('afterprint', () => { printing = false; });

for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchmove']) {
  window.addEventListener(type, () => { lastActivity = Date.now(); }, { passive: true });
}

setInterval(() => {
  tickTimers();
  const minutes = route().cook || hasRunningTimer() ? CONFIG.cookIdleMinutes : CONFIG.idleMinutes;
  if (data && Date.now() - lastActivity > minutes * 60_000) lock('한동안 사용하지 않아 잠갔습니다.');
}, 250);

renderGate();
