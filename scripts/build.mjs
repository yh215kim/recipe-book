// 레시피 검증·빌드 스크립트
//   node scripts/build.mjs            검증 후 dist/ 생성
//   node scripts/build.mjs --check    검증만 수행(파일을 쓰지 않음)
//   node scripts/build.mjs --release  배포 기준 검증(demoCode·기본 예시 해시·예시 author 차단)
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chooseFallback, validateImage } from './lib/images.mjs';
import { parseRecipe } from './lib/parse.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DEMO_GATE_HASH = 'ed946f65d2c785d90e827c5ffd879ce3b49c68d4c88013074176a7e73bc58bcf';
const EXAMPLE_AUTHOR = '000000+example-owner@users.noreply.github.com';

function createReport(file, problems) {
  const add = (level) => (message, line) => problems.push({ level, file, line, message });
  return { error: add('error'), warn: add('warn') };
}

async function loadRecipe(root, file, slug, catalog, problems) {
  const report = createReport(file, problems);
  const parsed = parseRecipe(await readFile(path.join(root, file), 'utf8'), report);
  if (!parsed) return null;
  const { meta, ...content } = parsed;

  let image;
  let imageSource = meta.image_source;
  let imageAlt = meta.image_alt;
  if (typeof meta.image === 'string' && meta.image) {
    image = await validateImage(root, slug, meta.image, report);
  } else {
    const fallback = chooseFallback(catalog, meta);
    image = await validateImage(root, slug, `images/fallback/${fallback.file}`, report);
    imageSource = { type: 'fallback', credit: fallback.credit, license: fallback.license, url: fallback.url };
    imageAlt = fallback.alt;
  }
  for (const step of content.steps) {
    for (const item of step.images) {
      item.src = await validateImage(root, slug, item.src, report, item.line);
      delete item.line;
    }
  }

  return {
    slug,
    title: meta.title,
    summary: meta.summary ?? '',
    category: meta.category,
    servings: meta.servings,
    time: meta.time,
    difficulty: meta.difficulty,
    tags: meta.tags,
    source: meta.source,
    updated: meta.updated,
    draft: meta.draft,
    author: meta.author,
    image,
    imageAlt: imageAlt ?? `${meta.title} 이미지`,
    imageSource,
    ...content,
  };
}

/** 목록·검색·장보기에 필요한 값만 담습니다. 본문은 data/recipes/<slug>.json에 있습니다. */
function toManifestEntry(recipe) {
  const { slug, title, summary, category, servings, time, difficulty, tags, updated } = recipe;
  return {
    slug, title, summary, category, servings, time, difficulty, tags, updated,
    image: recipe.image,
    imageAlt: recipe.imageAlt,
    imageType: recipe.imageSource.type,
    ingredients: recipe.ingredients,
  };
}

/** 배포물 전체를 target에 씁니다. */
async function writeOutput(root, target, published) {
  await cp(path.join(root, 'src'), target, { recursive: true });
  await mkdir(path.join(target, 'data/recipes'), { recursive: true });
  await writeFile(path.join(target, '.nojekyll'), '');
  await writeFile(
    path.join(target, 'data/manifest.json'),
    `${JSON.stringify({ version: 1, recipes: published.map(toManifestEntry) }, null, 2)}\n`,
  );
  const images = new Set();
  for (const { draft, ...recipe } of published) {
    await writeFile(path.join(target, `data/recipes/${recipe.slug}.json`), `${JSON.stringify(recipe)}\n`);
    images.add(recipe.image);
    for (const step of recipe.steps) for (const { src } of step.images) images.add(src);
  }
  // 공개 레시피가 실제로 쓰는 이미지만 복사해 초안 이미지가 배포되지 않게 합니다.
  for (const image of images) await cp(path.join(root, image), path.join(target, image));
}

/** 임시 폴더에 완성한 뒤 바꿔 넣습니다. 도중에 실패하면 기존 outDir을 그대로 둡니다. */
async function replaceOutput(root, outDir, published) {
  const next = `${outDir}.next`;
  const previous = `${outDir}.previous`;
  const remove = (folder) => rm(folder, { recursive: true, force: true });
  await remove(next);
  try {
    await writeOutput(root, next, published);
    await remove(previous);
    const existed = await rename(outDir, previous).then(() => true, (error) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    try {
      await rename(next, outDir);
    } catch (error) {
      if (existed) await rename(previous, outDir);
      throw error;
    }
  } catch (error) {
    await remove(next);
    throw error;
  }
  await remove(previous);
}

export async function build({ root = ROOT, outDir = path.join(root, 'dist'), check = false, release = false } = {}) {
  const problems = [];
  const catalog = JSON.parse(await readFile(path.join(root, 'images/fallback/catalog.json'), 'utf8'));
  const recipes = [];

  const files = (await readdir(path.join(root, 'recipes'))).filter((name) => name.endsWith('.md')).sort();
  for (const name of files) {
    const slug = name.slice(0, -3);
    const file = `recipes/${name}`;
    if (!SLUG.test(slug) || slug === 'fallback') {
      createReport(file, problems).error('파일명은 영문 소문자·숫자·하이픈만 쓸 수 있습니다(fallback 제외).');
      continue;
    }
    const recipe = await loadRecipe(root, file, slug, catalog, problems);
    if (recipe) {
      if (String(recipe.author).toLowerCase() === EXAMPLE_AUTHOR) {
        const report = createReport(file, problems);
        const msg = 'author가 템플릿 예시 주소입니다. 본인의 GitHub 노리플라이 주소로 바꾸세요.';
        if (release && !recipe.draft) report.error(msg);
        else report.warn(msg);
      }
      recipes.push(recipe);
    }
  }
  // 템플릿도 항상 검증을 통과하는 상태로 유지합니다(배포에는 포함하지 않음).
  await loadRecipe(root, 'templates/recipe-template.md', 'recipe-template', catalog, problems);

  const { CONFIG } = await import(`${pathToFileURL(path.join(root, 'src/config.js')).href}?t=${Date.now()}-${Math.random()}`);
  const configReport = createReport('src/config.js', problems);
  if (!/^[a-f\d]{64}$/.test(CONFIG.gateHash)) {
    configReport.error('gateHash는 SHA-256 해시(소문자 16진수 64자)여야 합니다.');
  }
  if (CONFIG.demoCode) {
    if (createHash('sha256').update(CONFIG.demoCode.normalize('NFC').trim()).digest('hex') !== CONFIG.gateHash) {
      configReport.error('demoCode와 gateHash가 맞지 않습니다. 코드를 바꿨다면 demoCode를 비우세요.');
    } else if (release) {
      configReport.error("배포 빌드에서는 demoCode를 빈 문자열('')로 비워야 합니다.");
    } else {
      configReport.warn("demoCode가 설정되어 있어 진입 화면에 예시 코드가 노출됩니다. 배포 전에는 ''로 비우세요.");
    }
  }
  if (release && CONFIG.gateHash === DEMO_GATE_HASH) {
    configReport.warn('기본 예시 코드(2580)의 gateHash가 사용 중입니다. 실제 사용 시 npm run hash로 새 해시를 설정하세요.');
  }

  const published = recipes
    .filter((recipe) => recipe.draft === false)
    .sort((a, b) => String(b.updated).localeCompare(String(a.updated)) || a.slug.localeCompare(b.slug));
  const drafts = recipes.filter((recipe) => recipe.draft === true);
  const result = { problems, published, drafts, ok: !problems.some(({ level }) => level === 'error') };
  if (check || !result.ok) return result;

  await replaceOutput(root, outDir, published);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = process.argv.includes('--check');
  const release = process.argv.includes('--release') || process.env.GITHUB_ACTIONS === 'true';
  const { problems, published, drafts, ok } = await build({ check, release });
  for (const { level, file, line, message } of problems) {
    const log = level === 'error' ? console.error : console.warn;
    log(`[${level === 'error' ? '오류' : '경고'}] ${file}${line ? `:${line}` : ''} ${message}`);
  }
  const errors = problems.filter(({ level }) => level === 'error').length;
  console.log(`공개 ${published.length}개, 초안 ${drafts.length}개, 오류 ${errors}개, 경고 ${problems.length - errors}개`);
  if (!ok) {
    console.error('검증에 실패했습니다. dist/는 변경하지 않았습니다.');
    process.exitCode = 1;
  } else {
    console.log(check ? '검증을 통과했습니다.' : '빌드를 마쳤습니다: dist/');
  }
}
