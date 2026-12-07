#!/usr/bin/env node
// 실측 기록 여러 개를 표 하나로 합친다. 같은 칸이 여러 파일에 있으면 뒤에 적은 파일의 것을 쓴다.
// 칸마다 어느 파일에서 왔는지 source에 남긴다. 원본 파일은 그대로 둔다.
//
//   node sim/combine.mjs runs/A.json runs/B.json > runs/experiment-devnet-combined.json
import fs from 'node:fs';
import path from 'node:path';

const files = process.argv.slice(2);
const runs = files.map((f) => ({ file: path.basename(f), ...JSON.parse(fs.readFileSync(f, 'utf8')) }));
const [first] = runs;
for (const r of runs) {
  if (r.cluster !== first.cluster || r.program !== first.program || r.programSha256 !== first.programSha256 || r.n !== first.n) {
    throw new Error(`${r.file}은 클러스터, 프로그램, 빌드, 회차 수 가운데 하나가 달라 합칠 수 없다`);
  }
}
const picked = new Map();
for (const r of runs) for (const c of r.cells) picked.set(`${c.setup}:${c.fault}`, { ...c, source: r.file });
const order = Object.keys(first.setups).flatMap((s) => Object.keys(first.faults).map((f) => `${s}:${f}`));
const cells = order.filter((k) => picked.has(k)).map((k) => picked.get(k));
const out = {
  cluster: first.cluster, program: first.program, programSha256: first.programSha256, n: first.n, amountPerLock: first.amountPerLock,
  startedAt: first.startedAt, finishedAt: runs.at(-1).finishedAt,
  combinedFrom: runs.map((r) => ({
    file: r.file, startedAt: r.startedAt, finishedAt: r.finishedAt, params: r.params, restartedCells: r.restartedCells ?? [],
    cellsUsed: cells.filter((c) => c.source === r.file).map((c) => `${c.setup}:${c.fault}`),
  })),
  params: first.params, setups: first.setups, faults: first.faults, cells,
};
process.stdout.write(JSON.stringify(out, null, 2));
