# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Markdown 레시피를 검증·빌드해 GitHub Pages로 배포하는 정적 레시피 북. 백엔드, 프레임워크, npm 의존성이 모두 없다(Node 20 이상, `npm install` 불필요). 레시피 문법과 이미지 준비 방법은 `README.md`, 요구사항(FR/NFR 번호)은 `요구사항정리.md`에 있다. UI 문구, 오류 메시지, 주석, 테스트 이름은 한국어로 쓴다.

## 명령

```
npm run check    # 레시피·이미지·설정 검증만(파일을 쓰지 않음)
npm run build    # 검증 후 dist/ 생성
npm run dev      # 빌드 후 http://localhost:4173 미리보기(예시 진입 코드 2580)
npm run serve -- 4174                       # 기존 dist/를 다른 포트로 미리보기
npm test                                    # 전체 테스트(node:test)
node --test --test-name-pattern="수량 해석"   # 이름으로 테스트 하나만 실행
```

- 감시 모드가 없고 서버는 `dist/`만 제공한다. `src/`나 `recipes/`를 고치면 다시 빌드해야 화면에 반영된다.
- 린터와 포매터는 없다.
- `main`에 푸시하면 `.github/workflows/pages.yml`이 테스트와 빌드를 거쳐 `dist/`를 배포한다. `dist/`는 Git에서 제외되는 생성물이므로 직접 고치지 않는다.

## 구조

데이터 흐름: `recipes/<slug>.md` → `scripts/lib/parse.mjs`(파싱·검증) → `scripts/build.mjs` → `dist/data/manifest.json`(목록·검색·장보기용) + `dist/data/recipes/<slug>.json`(본문) → `src/app.js`가 fetch해 렌더링.

### 빌드(`scripts/`)

- `src/`는 번들링이나 변환 없이 `dist/`로 그대로 복사된다. 브라우저가 바로 실행할 수 있는 ES 모듈이어야 한다.
- `src/units.js`는 빌드 파서와 브라우저가 함께 쓴다. DOM이나 Node API를 넣지 않는다.
- 파서는 범용 Markdown/YAML 파서가 아니라 이 프로젝트의 문법만 받는 엄격한 파서다. 모르는 섹션, 단위, 구문은 오류가 된다. 문법을 바꾸면 `parse.mjs`, `templates/recipe-template.md`, `README.md`의 본문 문법, `app.js`의 렌더링을 함께 맞춘다.
- 문제는 예외로 던지지 않고 `report.error/warn(message, line)`으로 모은다. 오류가 하나라도 있으면 `dist/`를 건드리지 않고 끝낸다.
- 인라인 서식은 HTML이 아닌 토큰 배열(`{type, text, href}`)로 JSON에 저장되고 `src/dom.js`의 `inline()`이 요소로 바꾼다.
- 레시피에 새 필드를 더할 때 목록 화면에서도 쓰려면 `toManifestEntry()`에도 추가한다.
- 템플릿도 매 빌드에서 레시피처럼 검증된다. `src/config.js`의 `demoCode`가 비어 있지 않으면 해시가 `gateHash`와 일치해야 한다.
- 초안(`draft: true`)은 데이터뿐 아니라 이미지도 배포되면 안 된다. 그래서 공개 레시피가 참조하는 이미지만 골라 복사한다.

### 화면(`src/`)

- `app.js`가 해시 라우팅(`#/`, `#/r/<slug>`, `#/r/<slug>/cook`)과 모든 화면을 담당하며, 화면을 옮길 때마다 `#app`을 통째로 다시 그린다.
- 잠금은 보안 기능이 아니라 화면 가리개(`gate-only`)지만, 잠긴 동안 레시피 내용이 DOM과 `data`에 남지 않아야 한다. `lock()`이 `data`를 비우고 `session`과 `renderId`를 올린다. 비동기 작업 뒤에는 이 값들을 다시 확인해 늦게 도착한 응답이 잠긴 화면을 덮지 않게 한다. 잠긴 상태의 알림에도 레시피 이름을 넣지 않는다.
- 배율, 체크, 타이머는 잠금 후에도 이어지도록 메모리(`progress`, `timers.js`)에 남고 새로고침하면 사라진다. 즐겨찾기, 최근 본 레시피, 장보기, 단위, 테마, 작성자 표시는 `store.js`의 `save()`로 localStorage에 저장된다.
- 요소는 `dom.js`의 `h()`로 만든다. 문자열은 항상 텍스트 노드가 되므로 `innerHTML`을 쓰지 않는다.
- `index.html`의 CSP가 `default-src 'self'`라 인라인 스크립트, `style` 속성, 외부 리소스는 막힌다. 스타일은 `styles.css`에 둔다.
- 저장소 하위 경로에서도 동작해야 하므로 모든 URL은 상대 경로로 쓴다.

## 테스트

`tests/build.test.mjs`는 `recipes`, `images`, `templates`, `src`를 임시 폴더에 복사해 `build({ root })`를 실행한다. 잘못된 입력 테스트는 실제 `recipes/kimchi-jjigae.md`의 문자열을 바꿔치기하므로, 이 파일을 고치면 테스트도 함께 확인한다. 초안이 1개 이상 있어야 통과하는 테스트도 있다(현재 `perilla-kalguksu.md`). 화면 코드(`app.js`)에는 자동 테스트가 없다.

## Document & Search Efficiency

- Source documents stay in Markdown (`.md`).
- When indexing or packaging context for agents, separate metadata (YAML frontmatter / path index) from body content to minimize unnecessary context loading.
- Do not auto-convert `.md` files into `.adf` without explicit instruction and confirmed schema.
