// 이미지 경로·메타데이터 검증과 유사 이미지 폴백 선택
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const EXTENSIONS = ['.svg', '.webp', '.avif', '.png', '.jpg', '.jpeg'];
const SIZE_LIMIT = 500 * 1024;

export function normalizeImagePath(src) {
  return src.replace(/^(?:\.\.?\/)+(?=images\/)/, '');
}

/** GitHub Pages처럼 대소문자를 구분해 파일이 있는지 확인합니다(Windows는 구분하지 않음). */
async function existsExact(root, relative) {
  let directory = root;
  const parts = relative.split('/');
  for (const [index, part] of parts.entries()) {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    const entry = entries.find((candidate) => candidate.name === part);
    if (!entry || (index === parts.length - 1 ? !entry.isFile() : !entry.isDirectory())) return false;
    directory = path.join(directory, part);
  }
  return true;
}

const XMP_UUID = 'be7acfcb97a942e89c71999491e3afac';
const ISO_CONTAINERS = new Set(['moov', 'trak', 'edts', 'mdia', 'minf', 'stbl', 'udta', 'iprp', 'ipco']);

function scanIsoBoxes(buffer, start, end, found) {
  let offset = start;
  while (offset + 8 <= end) {
    let boxSize = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    let headerSize = 8;
    if (boxSize === 1) {
      if (offset + 16 > end) break;
      boxSize = Number(buffer.readBigUInt64BE(offset + 8));
      headerSize = 16;
    } else if (boxSize === 0) {
      boxSize = end - offset;
    }
    if (boxSize < headerSize || offset + boxSize > end) break;
    const payloadStart = offset + headerSize;
    const boxEnd = offset + boxSize;

    if (type === 'uuid' && boxEnd - payloadStart >= 16) {
      if (buffer.subarray(payloadStart, payloadStart + 16).toString('hex') === XMP_UUID) {
        found.add('XMP');
      }
    } else if (type === 'xml ') {
      const xml = buffer.toString('latin1', payloadStart, boxEnd);
      if (xml.includes('xmpmeta') || xml.includes('http://ns.adobe.com/xap/1.0/')) {
        found.add('XMP');
      }
    } else if (type === 'infe' && boxEnd - payloadStart >= 12) {
      const version = buffer[payloadStart];
      const typeOffset = version === 2 ? payloadStart + 8 : version === 3 ? payloadStart + 10 : -1;
      if (typeOffset > 0 && typeOffset + 4 <= boxEnd) {
        const itemType = buffer.toString('latin1', typeOffset, typeOffset + 4);
        if (itemType === 'Exif') found.add('EXIF');
        if (itemType === 'mime') {
          const rest = buffer.toString('latin1', typeOffset + 4, boxEnd).toLowerCase();
          if (rest.includes('application/rdf+xml') || rest.includes('xmp')) found.add('XMP');
        }
      }
    } else if (type === 'meta' && payloadStart + 4 <= boxEnd) {
      scanIsoBoxes(buffer, payloadStart + 4, boxEnd, found);
    } else if (type === 'iinf' && payloadStart + 6 <= boxEnd) {
      const countSize = buffer[payloadStart] === 0 ? 2 : 4;
      if (payloadStart + 4 + countSize <= boxEnd) {
        scanIsoBoxes(buffer, payloadStart + 4 + countSize, boxEnd, found);
      }
    } else if (ISO_CONTAINERS.has(type)) {
      scanIsoBoxes(buffer, payloadStart, boxEnd, found);
    }
    offset = boxEnd;
  }
}

/** JPEG·PNG·WebP·AVIF 안에 포함된 EXIF·XMP 메타데이터 종류를 찾아 돌려줍니다. */
export function findImageMetadata(buffer) {
  const found = new Set();

  if (buffer.length > 4 && buffer.readUInt16BE(0) === 0xffd8) {
    let offset = 2;
    while (offset + 4 <= buffer.length && buffer[offset] === 0xff) {
      while (offset + 1 < buffer.length && buffer[offset + 1] === 0xff) offset += 1;
      const marker = buffer[offset + 1];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        offset += 2;
        continue;
      }
      const length = buffer.readUInt16BE(offset + 2);
      if (length < 2 || offset + 2 + length > buffer.length) break;
      if (marker === 0xe1) {
        const payload = buffer.subarray(offset + 4, offset + 2 + length);
        if (payload.subarray(0, 4).toString('latin1') === 'Exif') found.add('EXIF');
        if (payload.subarray(0, 29).toString('latin1') === 'http://ns.adobe.com/xap/1.0/\0'
          || payload.subarray(0, 35).toString('latin1') === 'http://ns.adobe.com/xmp/extension/\0') {
          found.add('XMP');
        }
      }
      offset += 2 + length;
    }
  } else if (buffer.length >= 8 && buffer[0] === 0x89 && buffer.toString('latin1', 1, 4) === 'PNG') {
    let offset = 8;
    while (offset + 12 <= buffer.length) {
      const length = buffer.readUInt32BE(offset);
      const type = buffer.toString('latin1', offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd + 4 > buffer.length) break;
      if (type === 'eXIf') found.add('EXIF');
      if (type === 'iTXt' || type === 'tEXt' || type === 'zTXt') {
        const prefix = buffer.toString('latin1', dataStart, Math.min(dataEnd, dataStart + 40));
        if (prefix.startsWith('XML:com.adobe.xmp\0') || prefix.startsWith('Raw profile type xmp\0')) {
          found.add('XMP');
        }
        if (prefix.startsWith('Raw profile type exif\0')) {
          found.add('EXIF');
        }
      }
      offset = dataEnd + 4;
    }
  } else if (buffer.length >= 12 && buffer.toString('latin1', 0, 4) === 'RIFF'
    && buffer.toString('latin1', 8, 12) === 'WEBP') {
    let offset = 12;
    while (offset + 8 <= buffer.length) {
      const type = buffer.toString('latin1', offset, offset + 4);
      const size = buffer.readUInt32LE(offset + 4);
      if (type === 'EXIF') found.add('EXIF');
      if (type === 'XMP ') found.add('XMP');
      const step = 8 + size + (size % 2);
      if (step <= 0) break;
      offset += step;
    }
  } else if (buffer.length >= 12 && buffer.toString('latin1', 4, 8) === 'ftyp') {
    scanIsoBoxes(buffer, 0, buffer.length, found);
  }

  return ['EXIF', 'XMP'].filter((kind) => found.has(kind));
}

/** JPEG·PNG·WebP·AVIF 안에 EXIF 블록이 있는지 확인합니다. */
export function hasExif(buffer) {
  return findImageMetadata(buffer).includes('EXIF');
}

export async function validateImage(root, slug, src, report, line) {
  const image = normalizeImagePath(src);
  const folder = image.split('/')[1];
  if (!/^images\/[^/]+\/[\w./-]+$/.test(image) || image.split('/').includes('..')
    || ![slug, 'fallback'].includes(folder)) {
    report.error(`이미지는 images/${slug}/ 또는 images/fallback/ 안에 있어야 합니다(파일명은 영문·숫자): ${src}`, line);
    return image;
  }
  const extension = path.extname(image);
  if (!EXTENSIONS.includes(extension)) {
    report.error(`지원하지 않는 이미지 형식입니다: ${src}`, line);
    return image;
  }
  if (!(await existsExact(root, image))) {
    report.error(`이미지 파일을 찾을 수 없습니다(대소문자 구분): ${image}`, line);
    return image;
  }
  const buffer = await readFile(path.join(root, image));
  if (extension === '.svg') {
    const svg = buffer.toString('utf8');
    if (/<script|<foreignObject|\son\w+\s*=|(?:href|src)\s*=\s*["'](?!#)/i.test(svg)) {
      report.error(`SVG에 스크립트나 외부 참조가 있습니다: ${image}`, line);
    }
    if (/<(?:[\w-]+:)?(?:metadata|xmpmeta|RDF)[\s>]|<\?xpacket/i.test(svg)) {
      report.error(`SVG에 메타데이터(<metadata>·XMP)가 있습니다. 제거한 뒤 다시 넣으세요: ${image}`, line);
    }
    return image;
  }
  const metadata = findImageMetadata(buffer);
  if (metadata.length) {
    report.error(`이미지에 ${metadata.join('·')} 메타데이터가 있습니다. 제거한 뒤 다시 넣으세요: ${image}`, line);
  }
  if (['.png', '.jpg', '.jpeg'].includes(extension)) {
    report.warn(`WebP로 변환하면 용량을 줄일 수 있습니다(README 참고): ${image}`, line);
  }
  if (buffer.length > SIZE_LIMIT) {
    report.warn(`이미지가 500KB보다 큽니다(${Math.round(buffer.length / 1024)}KB): ${image}`, line);
  }
  return image;
}

/** 분류·태그·제목이 가장 비슷한 저장소 내 폴백 이미지를 고릅니다. */
export function chooseFallback(catalog, meta) {
  const tags = Array.isArray(meta.tags) ? meta.tags : [];
  const score = (item) => (item.categories.includes(meta.category) ? 1 : 0)
    + item.keywords.reduce((sum, word) => sum
      + (tags.includes(word) ? 2 : 0) + (String(meta.title).includes(word) ? 3 : 0), 0);
  const best = catalog
    .map((item) => ({ item, score: score(item) }))
    .sort((a, b) => b.score - a.score)[0];
  return best.score > 0 ? best.item : catalog.find((item) => item.default);
}
