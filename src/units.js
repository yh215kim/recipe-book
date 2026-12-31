// 단위·수량 계산 모듈. 빌드 스크립트와 브라우저가 같은 규칙을 공유합니다.

/** 계량 기준: 1컵 = 200ml(한국식), 1큰술 = 15ml, 1작은술 = 5ml */
export const UNITS = {
  g: { dim: 'mass', factor: 1 },
  kg: { dim: 'mass', factor: 1000 },
  ml: { dim: 'volume', factor: 1 },
  L: { dim: 'volume', factor: 1000 },
  컵: { dim: 'volume', factor: 200 },
  큰술: { dim: 'volume', factor: 15 },
  작은술: { dim: 'volume', factor: 5 },
  ...Object.fromEntries(
    ['개', '알', '쪽', '대', '장', '줄', '모', '봉', '캔', '줌', '꼬집', '마리', '포기', '조각'].map(
      (unit) => [unit, { dim: 'count', factor: 1 }],
    ),
  ),
};

/** 수량 없이 쓰는 단위 */
export const LOOSE_UNITS = ['약간', '적당량'];

/** 자주 틀리는 표기와 표준 단위 */
export const UNIT_ALIASES = {
  G: 'g', 그램: 'g', KG: 'kg', Kg: 'kg', 킬로그램: 'kg',
  mL: 'ml', ML: 'ml', cc: 'ml', 밀리리터: 'ml', l: 'L', 리터: 'L',
  cup: '컵', cups: '컵', T: '큰술', tbsp: '큰술', 스푼: '큰술', 숟갈: '큰술',
  t: '작은술', tsp: '작은술', 티스푼: '작은술', ea: '개',
};

const SPOON_UNITS = ['컵', '큰술', '작은술'];

/** "2", "0.5", "1/2", "1 1/2"를 숫자로 바꿉니다. 해석할 수 없으면 null입니다. */
export function parseAmount(text) {
  const match = /^(?:(\d+(?:\.\d+)?)|(?:(\d+)\s+)?(\d+)\/(\d+))$/.exec(text.trim());
  if (!match) return null;
  const value = match[1] !== undefined
    ? Number(match[1])
    : Number(match[2] ?? 0) + Number(match[3]) / Number(match[4]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function round(value, digits) {
  return Number(value.toFixed(digits));
}

export function formatNumber(value) {
  if (value < 0.01) return String(Number(value.toPrecision(1)));
  return String(round(value, value >= 100 ? 0 : 2));
}

/** 분을 표시 문구로 바꿉니다. 술처럼 하루 넘게 걸리는 레시피는 일 단위로 보여 줍니다. */
export function formatMinutes(minutes) {
  if (minutes < 1440) return `${minutes}분`;
  const days = Math.floor(minutes / 1440);
  const hours = Math.round((minutes % 1440) / 60);
  if (hours === 24) return `${days + 1}일`;
  return hours ? `${days}일 ${hours}시간` : `${days}일`;
}

/**
 * 표시 단위를 바꿉니다.
 * - original: 레시피에 적힌 단위 그대로
 * - metric: 컵·스푼을 ml로
 * - spoon: ml(또는 밀도가 있는 g)를 컵·큰술·작은술로
 */
export function convertUnit({ amount, unit, density }, mode) {
  const info = UNITS[unit];
  const same = { amount, unit, approx: false };
  if (amount === null || !info || mode === 'original') return same;

  if (mode === 'metric') {
    return SPOON_UNITS.includes(unit)
      ? { amount: amount * info.factor, unit: 'ml', approx: false }
      : same;
  }

  if (SPOON_UNITS.includes(unit)) return same;
  let ml = null;
  if (info.dim === 'volume') ml = amount * info.factor;
  else if (info.dim === 'mass' && density) ml = (amount * info.factor) / density;
  if (ml === null) return same;

  const target = ml >= 100 ? '컵' : ml >= 15 ? '큰술' : '작은술';
  const exact = ml / UNITS[target].factor;
  const rounded = round(exact, exact < 0.1 ? 2 : 1) || exact;
  return {
    amount: rounded,
    unit: target,
    approx: info.dim === 'mass' || Math.abs(rounded - exact) > 1e-9,
  };
}

/** 배율과 단위 모드를 적용한 수량 문구 */
export function formatQuantity(ingredient, scale = 1, mode = 'original') {
  if (ingredient.amount === null) return ingredient.unit;
  const result = convertUnit({ ...ingredient, amount: ingredient.amount * scale }, mode);
  return `${result.approx ? '약 ' : ''}${formatNumber(result.amount)}${result.unit}`;
}

/**
 * 여러 레시피의 재료를 합산합니다. entries: [{ ingredient, scale, recipe }]
 * 같은 이름의 무게끼리, 부피끼리만 합치며 무게와 부피는 섞지 않습니다.
 */
export function mergeIngredients(entries) {
  const groups = new Map();
  for (const { ingredient, scale, recipe } of entries) {
    const { name, unit, density = null } = ingredient;
    const info = UNITS[unit];
    const kind = info && info.dim !== 'count' ? info.dim : unit;
    const key = `${name.replace(/\s+/g, '')}|${kind}`;
    const amount = ingredient.amount === null ? null : ingredient.amount * scale;
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { key, name, amount, unit, density, recipes: [recipe] });
      continue;
    }
    if (amount !== null) {
      if (group.unit === unit) {
        group.amount += amount;
      } else {
        // 단위가 다르면 g 또는 ml로 통일해 더합니다.
        group.amount = group.amount * UNITS[group.unit].factor + amount * info.factor;
        group.unit = info.dim === 'mass' ? 'g' : 'ml';
      }
    }
    if (group.density !== density) group.density = null;
    if (!group.recipes.includes(recipe)) group.recipes.push(recipe);
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
}
