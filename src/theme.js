// 첫 화면이 그려지기 전에 테마를 정해 깜빡임을 막습니다.
(() => {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('recipebook.theme')); } catch { /* 저장소를 쓸 수 없으면 시스템 설정을 따릅니다. */ }
  const system = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = ['dark', 'light'].includes(saved) ? saved : system;
})();
