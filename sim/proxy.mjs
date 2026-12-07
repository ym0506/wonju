// 솔라나 RPC 앞에 두는 고장 주입 프록시. 받은 요청은 모두 진짜 노드로 넘긴다.
// 넣을 수 있는 고장은 하나다.
//
//  dropSendResponses: n   다음 n번의 sendTransaction은 노드로 넘어가 실제로 전파되지만
//                         보낸 쪽은 답을 받지 못하고 holdMs(기본 2.5초) 뒤 연결이 끊긴다.
//                         기다리는 동안 블록해시가 바뀌므로 그 뒤의 재시도는 늘 다른 거래가 된다.
//
// 운영 중인 RPC 공급자에서 생기는 일이다. 거래는 들어갔는데 보낸 쪽은 결과를 모른다.
import http from 'node:http';

export function startProxy({ port = 0, upstream, holdMs = 2500 }) {
  let plan = { dropSendResponses: 0 };
  const stats = { forwarded: 0, droppedSends: 0 };
  const forward = async (body) => {
    const r = await fetch(upstream, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    return { status: r.status, text: await r.text(), retryAfter: r.headers.get('retry-after') };
  };
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let msg = null;
    try { msg = JSON.parse(raw); } catch { res.statusCode = 400; return res.end(); }
    if (!Array.isArray(msg) && msg.method === 'sendTransaction' && plan.dropSendResponses > 0) {
      plan.dropSendResponses -= 1;
      stats.droppedSends += 1;
      try { await forward(raw); } catch { /* 노드까지 못 갔으면 그대로 답 없음 */ }
      setTimeout(() => res.destroy(), holdMs);
      return;
    }
    stats.forwarded += 1;
    try {
      const up = await forward(raw);
      res.statusCode = up.status; // 429 같은 답도 그대로 넘긴다
      if (up.retryAfter) res.setHeader('retry-after', up.retryAfter);
      res.setHeader('content-type', 'application/json');
      res.end(up.text);
    } catch (e) { res.statusCode = 502; res.end(String(e)); }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}`,
    holdMs,
    setPlan(p) { plan = { dropSendResponses: 0, ...p }; },
    stats: () => ({ ...stats }),
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  })));
}
