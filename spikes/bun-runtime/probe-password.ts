// Bun.password against hashes made by @node-rs/bcrypt (what the server stores today), both ways.
import { hash, verify } from '@node-rs/bcrypt';

const ROUNDS = Number(process.argv[2] ?? 12);
const cases: Array<[string, string]> = [
  ['ascii', 'correct horse battery staple'],
  ['unicode', 'пароль-ключ-🔑-テスト'],
  ['72 bytes', 'a'.repeat(72)],
  ['100 bytes', 'b'.repeat(100)],
];
for (const [label, pw] of cases) {
  const oldHash = await hash(pw, ROUNDS);
  const bunHash = await Bun.password.hash(pw, { algorithm: 'bcrypt', cost: ROUNDS });
  console.log(JSON.stringify({
    label,
    bytes: new TextEncoder().encode(pw).length,
    oldPrefix: oldHash.slice(0, 7),
    bunVerifiesOld: await Bun.password.verify(pw, oldHash),
    bunRejectsWrongOld: !(await Bun.password.verify('x' + pw, oldHash)),
    bunPrefix: bunHash.slice(0, 7),
    nodeRsVerifiesBun: await verify(pw, bunHash),
  }));
}
