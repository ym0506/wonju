// 국내 장부 모의. 원주보관기관이 가진 보관 계좌의 장부를 대신하는 작은 서버다.
// 하는 일은 세 가지: 원주 입고(잠금)를 기록한다, 입고를 확인하는 서명을 내준다, 해지(해제)를 기록한다.
// 서명 키는 여기에만 있다. 중계 서버는 서명을 받아 갈 뿐 키를 갖지 않는다.
// 서명에는 만료 시각이 들어간다(기본 10분). 지나면 새 서명을 받아야 한다.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { PublicKey } from '@solana/web3.js';
import { attestationMessage, configPda, lockIdOf, inSeconds } from '../scripts/lib.mjs';

const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');

export function startLedger({ port = 0, registrar, mint, registeredTotal, issueName = '예시 종목', file = null, datePart = null, attestTtlSeconds = 600 }) {
  const key = crypto.createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, Buffer.from(registrar.secretKey.slice(0, 32))]), format: 'der', type: 'pkcs8' });
  const config = configPda(mint);
  const day = datePart || new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const state = file && fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, 'utf8'))
    : { issue: { name: issueName, registeredTotal, mint: mint.toBase58() }, locks: [], releases: [] };
  const save = () => { if (file) fs.writeFileSync(file, JSON.stringify(state, null, 2)); };

  const api = {
    config,
    state,
    /** 투자자 몫 중 amount를 원주로 입고한다. 발행 한도를 넘는 입고는 받지 않는다. */
    createLock(investor, amount) {
      if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('입고 수량은 1 이상의 정수');
      new PublicKey(investor); // 주소 형식이 아니면 여기서 던진다
      const net = api.summary().lockedNet;
      if (net + amount > state.issue.registeredTotal) throw new Error('발행 한도를 넘는 입고');
      const lockNo = `LOCK-${day}-${String(state.locks.length + 1).padStart(6, '0')}`;
      const lock = { lockNo, investor, amount, createdAt: new Date().toISOString() };
      state.locks.push(lock);
      save();
      return lock;
    },
    /** 입고 한 건을 확인하는 서명. 장부에 적힌 수령인과 수량으로만 만든다. */
    attest(lockNo) {
      const lock = state.locks.find((l) => l.lockNo === lockNo);
      if (!lock) return null;
      const validUntil = inSeconds(attestTtlSeconds);
      const message = attestationMessage(config, lockIdOf(lockNo), new PublicKey(lock.investor), lock.amount, validUntil);
      return {
        validUntil,
        publicKey: registrar.publicKey.toBase58(),
        message: message.toString('hex'),
        signature: crypto.sign(null, message, key).toString('hex'),
      };
    },
    /** 체인의 해지 요청서 한 장을 보고 원주를 그만큼 돌려준다. 같은 요청서는 한 번만 받는다. */
    recordRelease(releaseNo, amount, holder) {
      if (state.releases.some((r) => r.releaseNo === releaseNo)) return false;
      state.releases.push({ releaseNo, amount, holder, at: new Date().toISOString() });
      save();
      return true;
    },
    summary() {
      const locked = state.locks.reduce((s, l) => s + l.amount, 0);
      const released = state.releases.reduce((s, r) => s + r.amount, 0);
      return { ...state.issue, locked, released, lockedNet: locked - released, lockCount: state.locks.length, releaseCount: state.releases.length };
    },
  };

  const server = http.createServer(async (req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const url = new URL(req.url, 'http://x');
    const parts = url.pathname.split('/').filter(Boolean);
    try {
      if (req.method === 'GET' && url.pathname === '/summary') return send(200, api.summary());
      if (req.method === 'GET' && url.pathname === '/locks') return send(200, state.locks);
      if (req.method === 'GET' && url.pathname === '/releases') return send(200, state.releases);
      if (req.method === 'GET' && parts[0] === 'locks' && parts[2] === 'attestation') {
        const a = api.attest(decodeURIComponent(parts[1]));
        return a ? send(200, a) : send(404, { error: '없는 입고 번호' });
      }
      if (req.method === 'POST' && url.pathname === '/locks') {
        let raw = ''; for await (const c of req) raw += c;
        const { investor, amount } = JSON.parse(raw);
        return send(200, api.createLock(investor, Number(amount)));
      }
      send(404, { error: 'not found' });
    } catch (e) { send(400, { error: String(e.message || e) }); }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => {
    api.url = `http://127.0.0.1:${server.address().port}`;
    api.close = () => new Promise((r) => server.close(r));
    resolve(api);
  }));
}
