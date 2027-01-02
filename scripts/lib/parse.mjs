// 레시피 Markdown 파서. 외부 의존성 없이 이 프로젝트가 정한 문법만 엄격하게 해석합니다.
import { LOOSE_UNITS, UNITS, UNIT_ALIASES, parseAmount } from '../../src/units.js';

export const REQUIRED_FIELDS = [
  'title', 'category', 'servings', 'time', 'difficulty', 'tags',
  'source', 'updated', 'draft', 'image_source', 'author',
];
const OPTIONAL_FIELDS = ['summary', 'image', 'image_alt'];
const DIFFICULTIES = ['쉬움', '보통', '어려움'];
const NOREPLY = /^(?:\d+\+)?[a-z\d](?:[a-z\d-]*[a-z\d])?@users\.noreply\.github\.com$/i;
const CALLOUT_TYPES = ['CAUTION', 'WARNING', 'TIP', 'NOTE'];
const SECTIONS = {
  재료: 'ingredients',
  '조리 단계': 'steps',
  '대체재·주의': 'callouts',
  '회차 기록': 'trials',
  변형: 'variations',
};

/* ---------- Frontmatter ---------- */

function stripComment(text) {
  // 따옴표 밖의 " #" 뒤만 주석으로 봅니다.
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === quote) quote = null;
    } else if ((char === '"' || char === "'") && /^$|[\s[,]$/.test(text.slice(0, i))) {
      quote = char;
    } else if (char === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i).trim();
    }
  }
  return text.trim();
}

function parseScalar(text) {
  const quoted = /^(["'])(.*)\1$/.exec(text);
  if (quoted) return quoted[2];
  if (/^["'[{|>&*!]/.test(text)) throw new Error(`지원하지 않는 YAML 값입니다: ${text}`);
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === '' || text === 'null' || text === '~') return null;
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return Number(text);
  return text;
}

function parseValue(text) {
  if (!text.startsWith('[')) return parseScalar(text);
  if (!text.endsWith(']')) throw new Error('목록은 한 줄 안에서 ]로 닫아야 합니다.');
  const inner = text.slice(1, -1).trim();
  if (!inner) return [];
  const parts = inner.match(/"[^"]*"|'[^']*'|[^,]+/g) ?? [];
  return parts.map((part) => part.trim()).filter(Boolean).map(parseScalar);
}

/** 단순 값, 한 줄/여러 줄 목록, 1단계 중첩 맵만 지원하는 작은 YAML 해석기 */
export function parseFrontmatter(lines, report) {
  const data = {};
  let parent = null;
  lines.forEach((raw, index) => {
    const line = index + 2;
    const text = stripComment(raw);
    if (!text) return;
    try {
      const nested = /^\s/.test(raw);
      const item = /^-\s+(.*)$/.exec(text);
      if (item) {
        if (!parent) throw new Error('목록 항목의 상위 키가 없습니다.');
        data[parent] ??= [];
        if (!Array.isArray(data[parent])) throw new Error('목록과 맵을 섞을 수 없습니다.');
        data[parent].push(parseScalar(item[1]));
        return;
      }
      const pair = /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/.exec(text);
      if (!pair) throw new Error(`해석할 수 없는 줄입니다: ${text}`);
      const [, key, value = ''] = pair;
      let target = data;
      if (nested) {
        if (!parent) throw new Error('들여쓴 항목의 상위 키가 없습니다.');
        data[parent] ??= {};
        target = data[parent];
        if (typeof target !== 'object' || Array.isArray(target)) {
          throw new Error('목록과 맵을 섞을 수 없습니다.');
        }
      }
      if (Object.hasOwn(target, key)) throw new Error(`키가 중복되었습니다: ${key}`);
      target[key] = parseValue(value);
      if (!nested) parent = value === '' ? key : null;
    } catch (error) {
      report.error(error.message, line);
    }
  });
  return data;
}

const isText = (value) => typeof value === 'string' && value.trim() !== '';

export function validateMeta(meta, report) {
  for (const field of REQUIRED_FIELDS) {
    if (meta[field] === undefined || meta[field] === null || meta[field] === '') {
      report.error(`필수 Frontmatter가 없습니다: ${field}`);
    }
  }
  for (const key of Object.keys(meta)) {
    if (![...REQUIRED_FIELDS, ...OPTIONAL_FIELDS].includes(key)) {
      report.warn(`알 수 없는 Frontmatter입니다(오타 확인): ${key}`);
    }
  }
  const has = (field) => meta[field] !== undefined && meta[field] !== null && meta[field] !== '';

  for (const field of ['title', 'category', 'source', ...OPTIONAL_FIELDS]) {
    if (has(field) && !isText(meta[field])) {
      report.error(`${field}은(는) 문자열이어야 합니다. 숫자라면 따옴표로 감싸세요.`);
    }
  }
  if (has('servings') && !(typeof meta.servings === 'number' && meta.servings > 0)) {
    report.error('servings는 0보다 큰 숫자여야 합니다.');
  }
  if (has('time') && !(Number.isInteger(meta.time) && meta.time > 0)) {
    report.error('time은 분 단위의 양의 정수여야 합니다.');
  }
  if (has('difficulty') && !DIFFICULTIES.includes(meta.difficulty)) {
    report.error(`difficulty는 ${DIFFICULTIES.join('/')} 중 하나여야 합니다.`);
  }
  if (has('tags') && !(Array.isArray(meta.tags) && meta.tags.length && meta.tags.every(isText))) {
    report.error('tags는 문자열이 1개 이상 있는 목록이어야 합니다.');
  }
  if (has('updated')) {
    const date = new Date(`${meta.updated}T00:00:00Z`);
    const valid = /^\d{4}-\d{2}-\d{2}$/.test(meta.updated)
      && !Number.isNaN(date.getTime())
      && date.toISOString().slice(0, 10) === meta.updated;
    if (!valid) report.error('updated는 실제 날짜인 YYYY-MM-DD 형식이어야 합니다.');
  }
  if (has('draft') && typeof meta.draft !== 'boolean') {
    report.error('draft는 true 또는 false여야 합니다.');
  }
  if (has('author') && !NOREPLY.test(meta.author)) {
    report.error('author는 <ID>+<username>@users.noreply.github.com 형식이어야 합니다.');
  }
  if (has('image_source')) {
    const source = meta.image_source;
    if (typeof source !== 'object' || Array.isArray(source)
      || !['original', 'fallback'].includes(source.type)) {
      report.error('image_source.type은 original 또는 fallback이어야 합니다.');
    } else {
      if (!has('image') && source.type === 'original') {
        report.error('image_source.type이 original이면 image 경로가 필요합니다.');
      }
      if (has('image') && !(isText(source.credit) && isText(source.license))) {
        report.error('image_source에 credit과 license를 적어 주세요.');
      }
      if (source.url && !/^https:\/\//.test(source.url)) {
        report.error('image_source.url은 https:// 주소여야 합니다.');
      }
    }
  }
}

/* ---------- 본문 ---------- */

/** 인라인 문법을 토큰으로 바꿉니다. HTML은 해석하지 않고 글자 그대로 둡니다. */
export function parseInline(text, report, line) {
  const tokens = [];
  const pattern = /\*\*(.+?)\*\*|\*([^*\s](?:[^*]*[^*\s])?)\*|`([^`]+)`|\[([^\]]+)\]\[\^([A-Za-z0-9_-]+)\]|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) tokens.push({ type: 'text', text: text.slice(last, match.index) });
    if (match[1] !== undefined) tokens.push({ type: 'strong', text: match[1] });
    else if (match[2] !== undefined) tokens.push({ type: 'em', text: match[2] });
    else if (match[3] !== undefined) tokens.push({ type: 'code', text: match[3] });
    else if (match[4] !== undefined) tokens.push({ type: 'footnote', text: match[4], ref: match[5], line });
    else if (/^https?:\/\//i.test(match[7])) {
      tokens.push({ type: 'link', text: match[6], href: match[7] });
    } else {
      report.error(`본문 링크는 http(s) 주소만 쓸 수 있습니다: ${match[7]}`, line);
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) tokens.push({ type: 'text', text: text.slice(last) });
  return tokens;
}

function parseIngredients(lines, report) {
  const ingredients = [];
  let group = '';
  let columns = null;
  for (const { text, line } of lines) {
    const heading = /^###\s+(.+)$/.exec(text);
    if (heading) {
      group = heading[1].trim();
      columns = null;
      continue;
    }
    if (!/^\|.*\|$/.test(text)) {
      report.error(`재료는 표로 작성해야 합니다: ${text}`, line);
      continue;
    }
    const cells = text.slice(1, -1).split(/(?<!\\)\|/).map((cell) => cell.replaceAll('\\|', '|').trim());
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    if (!columns) {
      columns = cells;
      const expected = ['재료', '수량', '단위', '비고'];
      if (!expected.every((name, i) => cells[i] === name)
        || cells.length > 5 || (cells.length === 5 && cells[4] !== '밀도')) {
        report.error('재료 표의 머리글은 "재료 | 수량 | 단위 | 비고"(선택: "밀도") 순서여야 합니다.', line);
      }
      continue;
    }
    if (cells.length !== columns.length) {
      report.error(`재료 표의 칸 수가 머리글과 다릅니다: ${text}`, line);
      continue;
    }
    const [name, amountText, unit, note, densityText = ''] = cells;
    if (!name) report.error('재료 이름이 비어 있습니다.', line);

    let amount = null;
    if (LOOSE_UNITS.includes(unit)) {
      if (amountText) report.error(`"${unit}"에는 수량을 적지 않습니다: ${name}`, line);
    } else if (!Object.hasOwn(UNITS, unit)) {
      const hint = Object.hasOwn(UNIT_ALIASES, unit)
        ? ` "${UNIT_ALIASES[unit]}"(으)로 바꾸세요.`
        : ` 사용 가능: ${[...Object.keys(UNITS), ...LOOSE_UNITS].join(', ')}`;
      report.error(`잘못된 단위 "${unit}"입니다(${name}).${hint}`, line);
    } else {
      amount = parseAmount(amountText);
      if (amount === null) {
        report.error(`수량은 0보다 큰 숫자나 분수여야 합니다(${name}): "${amountText}"`, line);
      } else if (UNITS[unit].dim !== 'count' && amount * UNITS[unit].factor > 5000) {
        report.warn(`수량이 매우 큽니다. 단위를 확인하세요: ${name} ${amountText}${unit}`, line);
      }
    }

    const ingredient = { name, amount, unit, note, group };
    if (densityText) {
      const density = parseAmount(densityText);
      if (density === null) report.error(`밀도는 0보다 큰 숫자(g/ml)여야 합니다: ${name}`, line);
      else if (UNITS[unit]?.dim !== 'mass') report.warn(`밀도는 g·kg 재료에만 쓰입니다: ${name}`, line);
      else ingredient.density = density;
    }
    ingredients.push(ingredient);
  }
  if (!ingredients.length) report.error('재료가 1개 이상 필요합니다.');
  return ingredients;
}

/** index 위치의 인용 블록을 콜아웃으로 읽고 다음 위치를 돌려줍니다. */
function readCallout(lines, start, report) {
  const { text, line } = lines[start];
  const head = /^>\s*\[!([A-Za-z]+)\]\s*(.*)$/.exec(text);
  const type = head?.[1].toUpperCase();
  if (!CALLOUT_TYPES.includes(type)) {
    report.error(`콜아웃은 > [!${CALLOUT_TYPES.join('|')}] 로 시작해야 합니다.`, line);
  }
  const parts = [head ? head[2] : ''];
  let index = start + 1;
  while (index < lines.length && lines[index].text.startsWith('>') && !/^>\s*\[!/.test(lines[index].text)) {
    parts.push(lines[index].text.replace(/^>\s*/, ''));
    index += 1;
  }
  const content = parts.filter(Boolean).join(' ');
  if (!content) report.error('콜아웃 내용이 비어 있습니다.', line);
  return { callout: { type, content: parseInline(content, report, line) }, next: index };
}

function parseDuration(text) {
  const match = /^(?:(\d+)\s*시간)?\s*(?:(\d+)\s*분)?\s*(?:(\d+)\s*초)?$/.exec(text.trim());
  if (!match) return 0;
  return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
}

function parseSteps(lines, report) {
  const steps = [];
  let current = null;
  for (let i = 0; i < lines.length;) {
    const { text, raw, line } = lines[i];
    const start = /^\d+\.\s+(.+)$/.exec(raw);
    const image = /^!\[([^\]]*)\]\(([^)\s]+)\)$/.exec(text);
    if (start) {
      current = { text: start[1], line, callouts: [], images: [] };
      steps.push(current);
    } else if (!current || !/^\s{2,}/.test(raw)) {
      report.error(`조리 단계는 "1. 내용"으로 시작하고 이어지는 줄은 들여써야 합니다: ${text}`, line);
    } else if (text.startsWith('>')) {
      const { callout, next } = readCallout(lines, i, report);
      current.callouts.push(callout);
      i = next;
      continue;
    } else if (image) {
      if (!image[1]) report.error('단계 이미지에 대체 텍스트가 필요합니다.', line);
      current.images.push({ alt: image[1], src: image[2], line });
    } else {
      current.text += ` ${text}`;
    }
    i += 1;
  }
  if (!steps.length) report.error('조리 단계가 1개 이상 필요합니다.');

  return steps.map(({ text, line, callouts, images }) => {
    const timers = [];
    const body = text.replace(/\s*\[타이머([^\]]*)\]/g, (_, value) => {
      const seconds = parseDuration(value.replace(/^\s*:/, ''));
      if (!seconds) report.error(`타이머는 [타이머: 1분 30초] 형식이어야 합니다:${value}`, line);
      else timers.push(seconds);
      return '';
    });
    return { content: parseInline(body.trim(), report, line), timers, callouts, images };
  });
}

function readFootnote(lines, start, report) {
  const { text, line } = lines[start];
  const head = /^\[\^([A-Za-z0-9_-]+)\]:\s*(.*)$/.exec(text);
  const id = head[1];
  const bodyHead = /^\[!([A-Za-z]+)\]\s*(.*)$/.exec(head[2]);
  const type = bodyHead?.[1].toUpperCase();
  if (!CALLOUT_TYPES.includes(type)) {
    report.error(`설명 각주는 [^id]: [!${CALLOUT_TYPES.join('|')}] 내용 형식이어야 합니다.`, line);
  }
  const parts = [bodyHead ? bodyHead[2] : head[2]];
  let index = start + 1;
  while (index < lines.length && /^\s{2,}/.test(lines[index].raw) && !/^\[\^[A-Za-z0-9_-]+\]:/.test(lines[index].text)) {
    parts.push(lines[index].text);
    index += 1;
  }
  const content = parts.filter(Boolean).join(' ');
  if (!content) report.error(`설명 각주 내용이 비어 있습니다: ${id}`, line);
  return { footnote: { id, type, content: parseInline(content, report, line), line }, next: index };
}

function parseCalloutsAndFootnotes(lines, report) {
  const callouts = [];
  const footnotes = new Map();
  for (let i = 0; i < lines.length;) {
    const { text, line } = lines[i];
    if (text.startsWith('>')) {
      const { callout, next } = readCallout(lines, i, report);
      callouts.push(callout);
      i = next;
    } else if (/^\[\^[A-Za-z0-9_-]+\]:/.test(text)) {
      const { footnote, next } = readFootnote(lines, i, report);
      if (footnotes.has(footnote.id)) {
        report.error(`설명 각주 ID가 중복되었습니다: ${footnote.id}`, line);
      } else {
        footnotes.set(footnote.id, footnote);
      }
      i = next;
    } else {
      report.error(`이 섹션에는 콜아웃이나 설명 각주만 쓸 수 있습니다: ${text}`, line);
      i += 1;
    }
  }
  return { callouts, footnotes };
}

function resolveFootnotes(steps, footnoteDefs, report) {
  const ordered = [];
  const seen = new Map();
  steps.forEach((step, stepIndex) => {
    step.content = step.content.map((token) => {
      if (token.type !== 'footnote') return token;
      const def = footnoteDefs.get(token.ref);
      if (!def) {
        report.error(`정의되지 않은 설명 각주입니다: [^${token.ref}]`, token.line);
        return { type: 'text', text: token.text };
      }
      let entry = seen.get(token.ref);
      if (!entry) {
        entry = {
          id: def.id,
          number: ordered.length + 1,
          type: def.type,
          content: def.content,
          stepIndex,
        };
        seen.set(token.ref, entry);
        ordered.push(entry);
      }
      return { type: 'footnote', text: token.text, ref: token.ref, number: entry.number };
    });
  });
  for (const [id, def] of footnoteDefs) {
    if (!seen.has(id)) {
      report.warn(`조리 단계에서 참조하지 않은 설명 각주입니다: [^${id}]`, def.line);
    }
  }
  return ordered;
}

function parseNotes(lines, report) {
  const notes = [];
  let previousLine = 0;
  for (const { text, line } of lines) {
    const heading = /^###\s+(.+)$/.exec(text);
    const item = /^[-*]\s+(.+)$/.exec(text);
    const note = notes.at(-1);
    if (heading) {
      notes.push({ title: heading[1].trim(), blocks: [] });
    } else if (!note) {
      report.error('회차 기록과 변형은 "### 제목" 아래에 작성해야 합니다.', line);
    } else if (item) {
      const content = parseInline(item[1], report, line);
      if (note.blocks.at(-1)?.type === 'list') note.blocks.at(-1).items.push(content);
      else note.blocks.push({ type: 'list', items: [content] });
    } else {
      const content = parseInline(text, report, line);
      const last = note.blocks.at(-1);
      const adjacent = previousLine === line - 1;
      if (adjacent && last?.type === 'paragraph') last.content.push({ type: 'text', text: ' ' }, ...content);
      else if (adjacent && last?.type === 'list') last.items.at(-1).push({ type: 'text', text: ' ' }, ...content);
      else note.blocks.push({ type: 'paragraph', content });
    }
    previousLine = line;
  }
  return notes;
}

/** 공개 저장소에 올리면 안 되는 값이 섞였는지 원문 전체에서 찾습니다. */
export function scanSensitive(source, report) {
  source.split('\n').forEach((text, index) => {
    const line = index + 1;
    for (const [email] of text.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)) {
      if (!/@users\.noreply\.github\.com$/i.test(email)) {
        report.error('개인 이메일로 보이는 값이 있습니다. 노리플라이 주소만 쓸 수 있습니다.', line);
      }
    }
    if (/(?<!\d)01[016-9][- ]?\d{3,4}[- ]?\d{4}(?!\d)/.test(text)) {
      report.error('휴대전화 번호로 보이는 값이 있습니다.', line);
    }
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}|\bAKIA[A-Z0-9]{16}\b|\bsk-[\w-]{20,}/.test(text)) {
      report.error('비밀키나 토큰으로 보이는 값이 있습니다.', line);
    }
  });
}

/** 레시피 한 개를 해석합니다. report는 { error(message, line), warn(message, line) } 입니다. */
export function parseRecipe(input, report) {
  const source = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  scanSensitive(source, report);

  const front = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(source);
  if (!front) {
    report.error('파일은 ---로 감싼 YAML Frontmatter로 시작해야 합니다.', 1);
    return null;
  }
  const meta = parseFrontmatter(front[1].split('\n'), report);
  validateMeta(meta, report);

  const offset = front[0].split('\n').length;
  const comments = /<!--[\s\S]*?-->/g;
  const bodySource = source.slice(front[0].length);
  for (const [comment] of bodySource.matchAll(comments)) {
    const author = /^<!--\s*author:\s*(\S+)\s*-->$/.exec(comment);
    if (author && author[1] !== meta.author) {
      report.error('본문 주석의 author가 Frontmatter의 author와 다릅니다.');
    }
  }
  // 주석을 지워도 줄 번호가 유지되도록 줄바꿈은 남깁니다.
  const body = bodySource.replace(comments, (comment) => comment.replace(/[^\n]/g, ''));

  const sections = {};
  let current = null;
  body.split('\n').forEach((raw, index) => {
    const text = raw.trim();
    const line = offset + index;
    if (!text) return;
    const heading = /^##?\s+(.+)$/.exec(raw);
    if (heading) {
      const key = SECTIONS[heading[1].trim()];
      if (!key) {
        report.error(`알 수 없는 섹션입니다: ${heading[1]} (사용 가능: ${Object.keys(SECTIONS).join(', ')})`, line);
      } else if (sections[key]) {
        report.error(`섹션이 중복되었습니다: ${heading[1]}`, line);
      }
      current = [];
      if (key) sections[key] ??= current;
    } else if (!current) {
      report.error(`섹션 제목(##) 앞에 본문을 쓸 수 없습니다: ${text}`, line);
    } else {
      current.push({ text, raw, line });
    }
  });

  const steps = parseSteps(sections.steps ?? [], report);
  const { callouts, footnotes: footnoteDefs } = parseCalloutsAndFootnotes(sections.callouts ?? [], report);
  const footnotes = resolveFootnotes(steps, footnoteDefs, report);

  return {
    meta,
    ingredients: parseIngredients(sections.ingredients ?? [], report),
    steps,
    callouts,
    footnotes,
    trials: parseNotes(sections.trials ?? [], report),
    variations: parseNotes(sections.variations ?? [], report),
  };
}
