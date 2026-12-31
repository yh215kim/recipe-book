// localStorage에 화면 설정과 레시피 식별자(slug)만 저장합니다. 진입 코드는 저장하지 않습니다.
const PREFIX = 'recipebook.';

function read(key, fallback, valid) {
  try {
    const value = JSON.parse(localStorage.getItem(PREFIX + key));
    return value !== null && valid(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

const isSlugList = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');
const isCart = (value) => typeof value === 'object' && !Array.isArray(value)
  && Object.values(value).every((scale) => typeof scale === 'number' && scale > 0);

export const store = {
  favorites: read('favorites', [], isSlugList),
  recents: read('recents', [], isSlugList),
  /** 장보기에 담은 레시피: { slug: 배율 } */
  cart: read('cart', {}, isCart),
  units: read('units', 'original', (value) => ['original', 'metric', 'spoon'].includes(value)),
  showAuthor: read('showAuthor', false, (value) => typeof value === 'boolean'),
};

export function save(key, value) {
  if (key in store) store[key] = value;
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch { /* 저장할 수 없으면 현재 화면에서만 유지합니다. */ }
}
