// DOM 생성 도우미. 문자열은 항상 텍스트 노드로 넣으므로 HTML로 해석되지 않습니다.

export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else if (['value', 'checked', 'selected', 'open'].includes(key)) element[key] = value;
    else element.setAttribute(key, value === true ? '' : value);
  }
  element.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

/** 빌드가 만든 인라인 토큰을 안전한 요소로 바꿉니다. */
export function inline(tokens, options = {}) {
  return tokens.map(({ type, text, href, ref, number }) => {
    if (['strong', 'em', 'code'].includes(type)) return h(type, {}, text);
    if (type === 'link' && /^https?:\/\//i.test(href)) {
      return h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
    }
    if (type === 'footnote') {
      const label = [text, h('sup', { class: 'footnote-num' }, String(number))];
      if (options.onFootnote) {
        const entry = options.footnoteMap?.get(ref);
        const tooltipId = entry ? `fn-tip-${options.scopeId ?? 'view'}-${ref}` : null;
        const button = h('button', {
          type: 'button',
          class: 'footnote-ref',
          'data-footnote-ref': ref,
          'aria-label': `${text} 설명 ${number}번 보기`,
          'aria-describedby': tooltipId,
          onclick: (event) => {
            event.preventDefault();
            event.stopPropagation();
            options.onFootnote(ref, event.currentTarget);
          },
        }, label);
        if (!entry) return button;
        const tipLabel = options.calloutLabels?.[entry.type] ?? entry.type;
        const tipText = entry.content.map((part) => part.text).join('');
        return h('span', { class: 'footnote-wrap' },
          button,
          h('span', {
            id: tooltipId,
            class: `footnote-tooltip ${entry.type.toLowerCase()}`,
            role: 'tooltip',
          }, h('strong', {}, tipLabel), h('span', {}, tipText)));
      }
      return h('span', { class: 'footnote-ref-text' }, label);
    }
    return text;
  });
}

let toastTimer;
export function toast(message) {
  const box = document.getElementById('toast');
  clearTimeout(toastTimer);
  // 다시 띄워야 장보기 모달보다 위에 표시됩니다.
  if (box.matches(':popover-open')) box.hidePopover();
  box.textContent = message;
  if (!message) return;
  box.showPopover();
  toastTimer = setTimeout(() => { box.hidePopover(); box.textContent = ''; }, 6000);
}

export async function copyText(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    toast(message);
  } catch {
    // Clipboard API를 쓸 수 없는 환경을 위한 대체 방법
    const area = h('textarea', { class: 'visually-hidden', value: text, 'aria-hidden': 'true' });
    const previous = document.activeElement;
    // 모달이 열려 있으면 바깥 요소는 선택할 수 없으므로 모달 안에 넣습니다.
    (document.querySelector('dialog[open]') ?? document.body).append(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    previous?.focus();
    toast(copied ? message : '복사하지 못했습니다. 브라우저의 클립보드 권한을 확인하세요.');
  }
}
