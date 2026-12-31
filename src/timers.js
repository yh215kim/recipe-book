// 단계 타이머. 화면을 옮기거나 잠가도 종료 시각을 기준으로 계속 흐릅니다.
import { h } from './dom.js';

const timers = new Map();
const views = new Map();
let audio = null;
let onDone = () => {};

export function setTimerDoneHandler(handler) { onDone = handler; }
export function clearTimerViews() { views.clear(); }
export function hasRunningTimer() {
  return [...timers.values()].some(({ endAt }) => endAt !== null);
}

export function formatClock(seconds) {
  const total = Math.max(0, Math.ceil(seconds));
  const pad = (value) => String(value).padStart(2, '0');
  const hours = Math.floor(total / 3600);
  const rest = `${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
  return hours ? `${hours}:${rest}` : rest;
}

async function beep() {
  if (!audio) return;
  if (audio.state !== 'running') {
    // 멈춘 상태에서 예약하면 한참 뒤 재개될 때 울리므로, 바로 재개된 경우에만 소리를 냅니다.
    const doneAt = Date.now();
    await audio.resume().catch(() => {});
    if (audio.state !== 'running' || Date.now() - doneAt > 3000) return;
  }
  for (let i = 0; i < 4; i += 1) {
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    const start = audio.currentTime + i * 0.45;
    oscillator.frequency.value = 880;
    gain.gain.setValueAtTime(0.25, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + 0.35);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(start);
    oscillator.stop(start + 0.36);
  }
}

export function tickTimers() {
  const now = Date.now();
  for (const [key, timer] of timers) {
    if (timer.endAt === null) continue;
    timer.remaining = Math.max(0, (timer.endAt - now) / 1000);
    if (timer.remaining === 0) {
      timer.endAt = null;
      beep();
      onDone(timer);
    }
    views.get(key)?.();
  }
}

/** 시작/일시정지/초기화가 있는 인라인 타이머. name은 "3단계"처럼 타이머를 구분하는 이름입니다. */
export function timerView(key, seconds, title, name) {
  if (!timers.has(key)) timers.set(key, { total: seconds, remaining: seconds, endAt: null, title, name });
  const timer = timers.get(key);
  const clock = h('span', { class: 'timer-clock', role: 'timer', 'aria-label': `${name} 남은 시간` });
  const toggle = h('button', {
    type: 'button',
    class: 'button small primary',
    onclick: () => {
      if (timer.endAt !== null) {
        timer.remaining = Math.max(0, (timer.endAt - Date.now()) / 1000);
        timer.endAt = null;
      } else {
        // 브라우저 정책상 소리는 사용자의 클릭 안에서 준비해야 합니다.
        const AudioContext = window.AudioContext ?? window.webkitAudioContext;
        if (AudioContext) {
          audio ??= new AudioContext();
          audio.resume().catch(() => {});
        }
        if (timer.remaining === 0) timer.remaining = timer.total;
        timer.endAt = Date.now() + timer.remaining * 1000;
      }
      update();
    },
  });
  const reset = h('button', {
    type: 'button',
    class: 'button small',
    'aria-label': `${name} 타이머 초기화`,
    onclick: () => {
      timer.remaining = timer.total;
      timer.endAt = null;
      update();
    },
  }, '초기화');
  const root = h('div', { class: 'timer' }, clock, toggle, reset);

  function update() {
    const running = timer.endAt !== null;
    const done = timer.remaining === 0;
    const label = running ? '일시정지' : done ? '다시 시작' : timer.remaining < timer.total ? '계속' : '시작';
    clock.textContent = formatClock(timer.remaining);
    if (toggle.textContent !== label) {
      toggle.textContent = label;
      toggle.setAttribute('aria-label', `${name} 타이머 ${label}`);
    }
    root.dataset.state = running ? 'running' : done ? 'done' : 'idle';
  }
  update();
  views.set(key, update);
  return root;
}
