#!/usr/bin/env node
// 실측 기록 파일을 표로 바꾼다.  node sim/report.mjs runs/experiment-<...>.json
import fs from 'node:fs';
import { SETUP_LABELS, FAULT_LABELS } from './labels.mjs';

const file = process.argv[2];
const e = JSON.parse(fs.readFileSync(file, 'utf8'));
const setups = Object.keys(e.setups);
const faults = Object.keys(e.faults);
const cell = (s, f) => e.cells.find((c) => c.setup === s && c.fault === f);
const lines = [];
lines.push(`측정: ${e.cluster}, 칸마다 입고 ${e.n}건(건당 ${e.amountPerLock}좌), ${e.startedAt} ~ ${e.finishedAt}`);
lines.push('');
lines.push(`| 넣은 고장 | ${setups.map((s) => SETUP_LABELS[s] ?? e.setups[s].label).join(' | ')} |`);
lines.push(`|---|${setups.map(() => '---').join('|')}|`);
for (const f of faults) {
  lines.push(`| ${FAULT_LABELS[f] ?? e.faults[f].label} | ${setups.map((s) => { const c = cell(s, f); return c ? `${c.overIssuedTrials}/${c.trials}` : '미측정'; }).join(' | ')} |`);
}
lines.push('');
lines.push('| 구성 | 고장 | 입고 수량 | 체인 발행량 | 초과 발행 건 | 서로 다른 둘째 트랜잭션이 체인에 닿은 건 | 똑같은 트랜잭션을 다시 낸 건 | 체인이 거부한 트랜잭션 | 모자라게 발행된 건 | 결과 모르는 트랜잭션 | 거부 사유 |');
lines.push('|---|---|---|---|---|---|---|---|---|---|---|');
for (const c of e.cells) {
  lines.push(`| ${c.setup} | ${c.fault} | ${c.lockedTotal} | ${c.supply} | ${c.overIssuedTrials}/${c.trials} | ${c.secondSubmissionReachedChain} | ${c.identicalResendTrials} | ${c.refusedTx} | ${c.underIssuedTrials} | ${c.unknownTx} | ${Object.entries(c.refusedReasons ?? {}).map(([k, v]) => `${k} ${v}`).join(', ')} |`);
}
console.log(lines.join('\n'));
