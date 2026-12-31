# 레시피 북

Markdown으로 쓴 레시피를 GitHub Pages에서 보는 정적 웹페이지입니다. 서버와 데이터베이스가 없고, npm 외부 패키지도 쓰지 않습니다.

## 먼저 알아 둘 점: 잠금은 보안 기능이 아닙니다

- 진입 코드는 화면을 가리는 편의 기능(`gate-only`)입니다. 저장소의 `.md` 파일과 배포된 `data/*.json`은 주소를 알면 누구나 볼 수 있습니다.
- `src/config.js`의 해시도 공개되며, 짧은 코드는 쉽게 역산됩니다. 다른 곳에서 쓰는 비밀번호를 사용하지 마세요.
- `draft: true`는 웹페이지에서만 빠집니다. 공개 저장소에 올린 초안 원본은 그대로 보입니다.
- `noindex`는 검색엔진에 보내는 요청이며 접근을 막지 않습니다.
- 원가, 주소, 연락처, 계정, 비밀키, 내부 시스템 정보는 적지 마세요. 빌드가 이메일·휴대전화·토큰 형태를 일부 찾아 차단하지만 모두 걸러 내지는 못합니다.

## 로컬 실행

Node.js 20 이상이 필요하며 `npm install`은 하지 않아도 됩니다.

```
npm run dev
```

`http://localhost:4173/`을 열고 설정한 진입 코드를 입력합니다(초기 해시는 예시 코드 `2580` 기준이며, 화면에는 코드가 표시되지 않습니다). `index.html`을 파일로 직접 열면 동작하지 않습니다.

| 명령 | 하는 일 |
| --- | --- |
| `npm run check` | 레시피와 이미지 검증만 실행 |
| `npm run check:release` | 배포 기준 검증(`demoCode`·예시 `author` 차단, 기본 예시 해시 경고) |
| `npm run build` | 검증 후 `dist/` 생성. 오류가 있으면 기존 `dist/`를 유지 |
| `npm run build:release` | 배포 기준 검증 후 `dist/` 생성(GitHub Actions에서 사용) |
| `npm test` | 파서·검증·단위 계산 테스트 |
| `npm run serve` | 만들어 둔 `dist/` 미리보기 |
| `npm run hash` | 새 진입 코드의 해시 생성 |

## 진입 코드와 자동 잠금 바꾸기

1. `npm run hash`를 실행해 새 코드를 입력합니다.
2. 출력된 값을 `src/config.js`의 `gateHash`에 넣고 `demoCode`를 `''`로 비웁니다.

기본값은 다른 탭이나 앱으로 옮기는 즉시, 또는 10분 동안 조작이 없을 때 잠깁니다. 조리 모드이거나 타이머가 실행 중이면 90분입니다. 모두 `src/config.js`에서 바꿀 수 있습니다. 새로고침하지 않았다면 다시 열었을 때 배율, 체크, 타이머가 이어집니다.

## 레시피 추가

1. `templates/recipe-template.md`를 `recipes/<slug>.md`로 복사합니다. slug는 영문 소문자, 숫자, 하이픈만 씁니다.
2. `author`를 본인의 GitHub 노리플라이 주소로 바꿉니다. GitHub의 Settings > Emails에서 확인할 수 있습니다.
3. 내용을 쓰고 `npm run check`로 확인합니다. `time`은 분으로 적으며, 하루(1440분) 이상이면 화면에 일 단위로 표시됩니다.
4. 공개할 때 `draft: false`로 바꿉니다. 목록은 빌드가 만들므로 따로 편집하지 않습니다.

### 본문 문법

- 섹션: `재료`, `조리 단계`, `대체재·주의`, `회차 기록`, `변형`. 앞의 두 개는 필수입니다.
- 재료 표: `재료 | 수량 | 단위 | 비고`, 선택 열 `밀도`(g/ml). 밀도를 적은 g 재료만 컵·스푼으로 바꿔 보여 줍니다.
- 단위: `g kg ml L 컵 큰술 작은술 개 알 쪽 대 장 줄 모 봉 캔 줌 꼬집 마리 포기 조각`, 수량 없이 `약간 적당량`
- 계량 기준: 1컵 200ml, 1큰술 15ml, 1작은술 5ml
- 타이머: 단계 끝에 `[타이머: 1분 30초]`
- 콜아웃: `> [!TIP]` 대체재, `> [!CAUTION]` 불·온도, `> [!WARNING]` 주의, `> [!NOTE]` 참고
- 글자: `**굵게**`, `*기울임*`, `` `코드` ``, `[링크](https://...)`. HTML은 해석하지 않고 글자로 표시합니다.

YAML은 단순 값, 목록, 한 단계 중첩만 지원합니다.

## 이미지

- `images/<slug>/`에 넣고 Frontmatter의 `image`에 경로를 적습니다. 화면에서는 4:3(단계 이미지는 16:10)으로 잘립니다.
- 직접 준비한 이미지는 `image_source.type: original`, 유사 이미지는 `fallback`입니다. 어느 쪽이든 `credit`과 `license`를 적습니다.
- `image`를 생략하면 `images/fallback/catalog.json`에서 제목·태그·분류가 가장 비슷한 이미지를 고릅니다. 인터넷에서 찾지는 않습니다.

### 올리기 전 처리

빌드는 이미지를 변환하지 않습니다. EXIF·XMP 메타데이터가 있으면 차단하고, PNG·JPEG이거나 500KB를 넘으면 경고합니다. 사진은 다음 기준으로 준비하세요.

- 긴 변 1600px 이하의 WebP
- 위치, 기기, 촬영 시각 등 EXIF·XMP 메타데이터 제거(JPEG·PNG·WebP·AVIF의 EXIF·XMP 블록과 SVG의 `<metadata>`를 자동 검사합니다)
- 회전 정보도 EXIF에 있으므로 방향을 먼저 바로잡은 뒤 제거

[cwebp](https://developers.google.com/speed/webp/docs/cwebp)를 쓴다면 다음과 같습니다. `cwebp`는 기본적으로 메타데이터를 복사하지 않습니다.

```
cwebp -q 80 -resize 1600 0 -metadata none 원본.jpg -o images/<slug>/cover.webp
```

원본 사진을 한 번이라도 커밋하면 지워도 Git 이력에 남습니다.

## GitHub Pages 배포

1. GitHub 저장소의 Settings > Pages에서 Source를 **GitHub Actions**로 바꿉니다.
2. `main` 브랜치에 올리면 `.github/workflows/pages.yml`이 테스트와 빌드를 거쳐 `dist/`만 배포합니다.

모든 경로가 상대 경로라 `https://<사용자>.github.io/<저장소>/`에서도 동작합니다. 다른 정적 호스팅에는 `dist/` 내용을 그대로 올리면 됩니다.

되돌릴 때는 `git revert <커밋>` 후 다시 올리면 이전 목록으로 배포됩니다.

## 알려진 한계

- 타이머 알림은 페이지가 열려 있을 때만 울립니다. 화면이 꺼지거나 다른 앱을 쓰면 늦거나 울리지 않을 수 있습니다.
- 화면 꺼짐 방지는 HTTPS 또는 localhost에서 지원 브라우저로 열었을 때만 동작합니다.
- 배율은 재료 목록에만 적용됩니다. 단계 설명 속 양과 조리 시간은 바뀌지 않습니다.
- 즐겨찾기, 최근 본 레시피, 장보기 선택은 이 브라우저에만 저장됩니다.

## 폴더 구조

```
recipes/      레시피 원본
images/       이미지(<slug>/, fallback/)
templates/    작성 템플릿
scripts/      검증, 빌드, 미리보기
src/          화면 코드
tests/        자동 테스트
dist/         빌드 결과(Git에서 제외)
```
