// 진입 코드의 SHA-256 해시를 만듭니다. 입력한 코드는 저장하지 않습니다.
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';

const prompt = createInterface({ input: process.stdin, output: process.stdout });
const code = (await prompt.question('새 진입 코드: ')).normalize('NFC').trim();
prompt.close();
if (code) {
  console.log(createHash('sha256').update(code).digest('hex'));
  console.log("src/config.js의 gateHash에 위 값을 넣고 demoCode는 ''로 비우세요.");
} else {
  console.error('코드가 비어 있습니다.');
  process.exitCode = 1;
}
