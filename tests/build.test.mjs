import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { build } from '../scripts/build.mjs';
import { findImageMetadata, hasExif } from '../scripts/lib/images.mjs';
import { convertUnit, formatMinutes, formatQuantity, mergeIngredients, parseAmount } from '../src/units.js';

let root;
let original;
const FILE = 'recipes/kimchi-jjigae.md';

before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'recipe-book-'));
  for (const folder of ['recipes', 'images', 'templates', 'src']) {
    await cp(new URL(`../${folder}`, import.meta.url), path.join(root, folder), { recursive: true });
  }
  original = await readFile(path.join(root, FILE), 'utf8');
});
after(() => rm(root, { recursive: true, force: true }));

async function errorsWith(from, to) {
  assert.ok(original.includes(from), `바꿀 문자열이 없습니다: ${from}`);
  await writeFile(path.join(root, FILE), original.replaceAll(from, to));
  const { problems } = await build({ root, check: true });
  await writeFile(path.join(root, FILE), original);
  return problems.filter(({ level }) => level === 'error').map(({ message }) => message).join('\n');
}

test('초안은 데이터와 이미지 모두 배포물에서 빠진다', async () => {
  const result = await build({ root });
  assert.ok(result.ok);
  assert.ok(result.drafts.length >= 1);
  const files = await readdir(path.join(root, 'dist'), { recursive: true });
  for (const { slug, title, image } of result.drafts) {
    assert.ok(!files.some((file) => file.includes(slug)));
    assert.ok(!(await readFile(path.join(root, 'dist/data/manifest.json'), 'utf8')).includes(title));
    if (!result.published.some((recipe) => recipe.image === image)) {
      assert.ok(!files.includes(path.normalize(image)));
    }
  }
});

test('잘못된 레시피는 빌드에서 차단한다', async () => {
  const cases = [
    ['category: 한식', '', /필수 Frontmatter가 없습니다: category/],
    ['35965688+yh215kim@users.noreply.github.com', 'someone@example.com', /author는/],
    ['| 300 | g |', '| 300 | 그램 |', /"g"\(으\)로 바꾸세요/],
    ['| 300 | g |', '| 많이 | g |', /수량은/],
    ['images/kimchi-jjigae/cover.svg', 'images/kimchi-jjigae/none.svg', /찾을 수 없습니다/],
    ['images/kimchi-jjigae/cover.svg', 'images/kimchi-jjigae/Cover.svg', /대소문자/],
    ['images/kimchi-jjigae/cover.svg', 'images/../src/favicon.svg', /안에 있어야/],
    ['updated: 2026-12-31', 'updated: 2026-02-30', /실제 날짜/],
    ['draft: false', 'draft: 아니오', /draft는/],
    ['[타이머: 3분]', '[타이머: 삼분]', /타이머는/],
    ['**더 진해졌습니다**', '[링크](javascript:alert)', /http\(s\)/],
    ['쌀뜨물도 가능', '010-1234-5678', /휴대전화/],
    ['[7~9단][^pork-heat]', '[7~9단][^missing-note]', /정의되지 않은 설명 각주/],
    ['[^pork-heat]: [!CAUTION]', '[^pork-heat]: [!BAD]', /설명 각주는/],
  ];
  for (const [from, to, pattern] of cases) assert.match(await errorsWith(from, to), pattern);
});

test('검증에 실패하면 기존 dist를 유지한다', async () => {
  await build({ root });
  const manifest = path.join(root, 'dist/data/manifest.json');
  const previous = await readFile(manifest, 'utf8');
  await writeFile(path.join(root, FILE), original.replace('title: ', 'title2: '));
  assert.equal((await build({ root })).ok, false);
  await writeFile(path.join(root, FILE), original);
  assert.equal(await readFile(manifest, 'utf8'), previous);
});

test('쓰는 도중 실패해도 기존 dist를 유지하고 임시 폴더를 남기지 않는다', async () => {
  await build({ root });
  const manifest = path.join(root, 'dist/data/manifest.json');
  const previous = await readFile(manifest, 'utf8');
  const blocker = path.join(root, 'src/data');
  await writeFile(blocker, '폴더가 필요한 자리를 막는 파일');
  await assert.rejects(build({ root }));
  await rm(blocker);
  assert.equal(await readFile(manifest, 'utf8'), previous);
  assert.deepEqual((await readdir(root)).filter((name) => name.startsWith('dist')), ['dist']);
});

test('SVG의 메타데이터를 차단한다', async () => {
  const file = path.join(root, 'images/kimchi-jjigae/cover.svg');
  const svg = await readFile(file, 'utf8');
  const metadata = '<metadata><x:xmpmeta><exif:GPSLatitude>0</exif:GPSLatitude></x:xmpmeta></metadata>';
  await writeFile(file, svg.replace('</svg>', `${metadata}</svg>`));
  const { problems } = await build({ root, check: true });
  await writeFile(file, svg);
  assert.ok(problems.some(({ level, message }) => level === 'error' && message.includes('SVG에 메타데이터')));
});

test('BOM과 Windows 줄바꿈도 읽는다', async () => {
  await writeFile(path.join(root, FILE), `\uFEFF${original.replaceAll('\n', '\r\n')}`);
  const result = await build({ root, check: true });
  await writeFile(path.join(root, FILE), original);
  assert.deepEqual(result.problems, []);
});

test('설명 각주는 참조 순서대로 번호와 단계를 연결해 JSON에 담긴다', async () => {
  const result = await build({ root });
  assert.ok(result.ok);
  const data = JSON.parse(await readFile(path.join(root, 'dist/data/recipes/samyangju.json'), 'utf8'));
  assert.equal(data.footnotes.length, 11);
  assert.deepEqual(data.footnotes.map((item) => item.number), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(data.footnotes[0].id, 'sanitize-heat');
  assert.equal(data.footnotes[0].stepIndex, 0);
  const stepToken = data.steps[0].content.find((token) => token.type === 'footnote');
  assert.deepEqual(stepToken, { type: 'footnote', text: '증기로 소독', ref: 'sanitize-heat', number: 1 });
  assert.ok(data.steps.every((step) => step.callouts.length === 0));
});

test('수량 해석과 배율·단위 변환', () => {
  assert.equal(parseAmount('1 1/2'), 1.5);
  for (const text of ['0', '1/0', '-1', '2~3', '']) assert.equal(parseAmount(text), null);
  assert.equal(formatQuantity({ amount: 300, unit: 'g' }, 0.5), '150g');
  assert.equal(formatQuantity({ amount: null, unit: '약간' }, 2), '약간');
  assert.equal(formatQuantity({ amount: 2, unit: '큰술' }, 1, 'metric'), '30ml');
  assert.equal(formatQuantity({ amount: 45, unit: 'ml' }, 1, 'spoon'), '3큰술');
  assert.equal(formatQuantity({ amount: 110, unit: 'g', density: 0.55 }, 1, 'spoon'), '약 1컵');
  assert.deepEqual(convertUnit({ amount: 300, unit: 'g' }, 'spoon'), { amount: 300, unit: 'g', approx: false });
});

test('하루가 넘는 조리 시간은 일 단위로 표시한다', () => {
  assert.deepEqual([75, 1439, 1440, 1560, 2879, 37440].map(formatMinutes),
    ['75분', '1439분', '1일', '1일 2시간', '2일', '26일']);
});

test('장보기는 같은 종류의 단위끼리만 합친다', () => {
  const entry = (name, amount, unit, scale = 1, recipe = 'A') => ({ ingredient: { name, amount, unit }, scale, recipe });
  const merged = mergeIngredients([
    entry('물', 500, 'ml'), entry('물', 1, 'L', 2, 'B'),
    entry('마늘', 6, '쪽'), entry('마늘', 2, '쪽', 0.5), entry('마늘', 1, '큰술'),
    entry('소금', null, '약간'), entry('소금', 10, 'g'),
  ]);
  const find = (name) => merged.filter((item) => item.name === name).map(({ amount, unit }) => `${amount}${unit}`).sort();
  assert.deepEqual(find('물'), ['2500ml']);
  assert.deepEqual(find('마늘'), ['1큰술', '7쪽']);
  assert.deepEqual(find('소금'), ['10g', 'null약간']);
});

test('JPEG·PNG·WebP·AVIF의 EXIF와 XMP 메타데이터를 찾아낸다', () => {
  const jpegExif = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 8, 0x45, 0x78, 0x69, 0x66, 0, 0, 0xff, 0xda]);
  const xmpHeader = Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>', 'latin1');
  const jpegXmpLen = Buffer.alloc(2);
  jpegXmpLen.writeUInt16BE(2 + xmpHeader.length);
  const jpegXmp = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), jpegXmpLen, xmpHeader, Buffer.from([0xff, 0xda])]);
  const jpegClean = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 8, 0x4a, 0x46, 0x49, 0x46, 0, 0, 0xff, 0xda]);
  assert.equal(hasExif(jpegExif), true);
  assert.deepEqual(findImageMetadata(jpegXmp), ['XMP']);
  assert.deepEqual(findImageMetadata(jpegClean), []);

  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const pngChunk = (type, payload) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(payload.length);
    return Buffer.concat([len, Buffer.from(type, 'latin1'), payload, Buffer.alloc(4)]);
  };
  const pngXmp = Buffer.concat([pngSig, pngChunk('iTXt', Buffer.from('XML:com.adobe.xmp\0\0\0\0\0<x/>', 'latin1'))]);
  const pngExif = Buffer.concat([pngSig, pngChunk('eXIf', Buffer.from('MM\0*', 'latin1'))]);
  assert.deepEqual(findImageMetadata(pngXmp), ['XMP']);
  assert.deepEqual(findImageMetadata(pngExif), ['EXIF']);

  const webpChunk = (type, payload) => {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(payload.length);
    return Buffer.concat([Buffer.from(type, 'latin1'), size, payload]);
  };
  const webpBoth = Buffer.concat([
    Buffer.from('RIFF\0\0\0\0WEBP', 'latin1'),
    webpChunk('EXIF', Buffer.from('Exif')),
    webpChunk('XMP ', Buffer.from('<xmp/>')),
  ]);
  assert.deepEqual(findImageMetadata(webpBoth), ['EXIF', 'XMP']);

  const isoBox = (type, payload) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(8 + payload.length);
    return Buffer.concat([size, Buffer.from(type, 'latin1'), payload]);
  };
  const ftyp = isoBox('ftyp', Buffer.from('avif\0\0\0\0avifmif1', 'latin1'));
  const infeExif = isoBox('infe', Buffer.from([2, 0, 0, 0, 0, 1, 0, 0, 0x45, 0x78, 0x69, 0x66, 0]));
  const infeXmp = isoBox('infe', Buffer.concat([
    Buffer.from([2, 0, 0, 0, 0, 2, 0, 0]),
    Buffer.from('mime\0application/rdf+xml\0', 'latin1'),
  ]));
  const iinf = isoBox('iinf', Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 2]), infeExif, infeXmp]));
  const meta = isoBox('meta', Buffer.concat([Buffer.from([0, 0, 0, 0]), iinf]));
  const avifMeta = Buffer.concat([ftyp, meta]);
  const avifClean = Buffer.concat([ftyp, isoBox('mdat', Buffer.from([1, 2, 3, 4]))]);
  assert.deepEqual(findImageMetadata(avifMeta), ['EXIF', 'XMP']);
  assert.deepEqual(findImageMetadata(avifClean), []);
});

test('배포 검증(release)은 demoCode·예시 author를 차단하고 기본 해시는 경고한다', async () => {
  const configPath = path.join(root, 'src/config.js');
  const originalConfig = await readFile(configPath, 'utf8');
  const customHash = 'a'.repeat(64);
  const demoHash = 'ed946f65d2c785d90e827c5ffd879ce3b49c68d4c88013074176a7e73bc58bcf';

  // 기본 해시(2580)는 첫 배포 테스트가 가능하도록 경고만 남기고 통과
  await writeFile(configPath, originalConfig.replace(/gateHash:\s*'[^']+'/, `gateHash: '${demoHash}'`));
  const defaultRelease = await build({ root, check: true, release: true });
  assert.equal(defaultRelease.ok, true);
  assert.ok(defaultRelease.problems.some((p) => p.level === 'warn' && p.message.includes('기본 예시 코드')));

  // demoCode가 화면에 노출되도록 설정된 상태는 release 모드에서 차단
  await writeFile(configPath, originalConfig
    .replace(/gateHash:\s*'[^']+'/, `gateHash: '${demoHash}'`)
    .replace("demoCode: ''", "demoCode: '2580'"));
  const demoCodeRelease = await build({ root, check: true, release: true });
  assert.equal(demoCodeRelease.ok, false);
  assert.ok(demoCodeRelease.problems.some((p) => p.level === 'error' && p.message.includes('demoCode')));

  // 예시 author가 남아 있으면 release 모드에서 차단
  await writeFile(configPath, originalConfig
    .replace(/gateHash:\s*'[^']+'/, `gateHash: '${customHash}'`));
  await writeFile(path.join(root, FILE), original.replaceAll(
    '35965688+yh215kim@users.noreply.github.com',
    '000000+example-owner@users.noreply.github.com',
  ));
  const exampleAuthorRelease = await build({ root, check: true, release: true });
  assert.equal(exampleAuthorRelease.ok, false);
  assert.ok(exampleAuthorRelease.problems.some((p) => p.level === 'error' && p.message.includes('템플릿 예시 주소')));

  // 새 해시 + 빈 demoCode + 실제 노리플라이 author면 경고 없이 release 통과
  await writeFile(path.join(root, FILE), original);
  const cleanRelease = await build({ root, check: true, release: true });
  assert.equal(cleanRelease.ok, true);
  assert.deepEqual(cleanRelease.problems, []);

  await writeFile(configPath, originalConfig);
});
