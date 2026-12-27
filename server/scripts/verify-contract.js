import assert from 'node:assert/strict';
import WebSocket from 'ws';

const BASE_URL = process.argv[2] || 'http://localhost:5000';
const WS_URL = BASE_URL.replace(/^http/, 'ws');

async function req(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

function connectWs(since = 0) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_URL}/ws?matchId=demo&since=${since}`);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

async function run() {
  console.log(`Running contract verification against ${BASE_URL}...`);

  // 1. Health Check
  const health = await req('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.status, 'ok');
  console.log('✓ GET /api/health -> 200 { status: "ok" }');

  // 2. Auth: Signup fan + Login seeded admin
  const fanEmail = `fan_${Date.now()}@test.com`;
  const signup = await req('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email: fanEmail, password: 'Password@123', name: 'Test Fan' })
  });
  assert.equal(signup.status, 201);
  assert.ok(signup.data.token);
  assert.equal(signup.data.user.role, 'fan');
  const fanToken = signup.data.token;

  const adminLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@krikbuzz.com', password: 'Admin@123' })
  });
  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.data.user.role, 'admin');
  const adminToken = adminLogin.data.token;
  console.log('✓ Auth signup (fan) + login (seeded admin)');

  // 3. RBAC: Fan POST /simulate -> 403; Admin POST /simulate -> 200
  const fanSim = await req('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ action: 'step' })
  });
  assert.equal(fanSim.status, 403);

  const adminSim = await req('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ action: 'step' })
  });
  assert.equal(adminSim.status, 200);
  assert.ok(adminSim.data.ball);
  assert.ok(adminSim.data.match);
  console.log('✓ RBAC: Fan /simulate -> 403; Admin /simulate -> 200');

  // 4. GET /api/matches & GET /api/matches/demo/balls?since=0
  const matchesRes = await req('/api/matches');
  assert.equal(matchesRes.status, 200);
  const demoMatch = matchesRes.data.matches.find((m) => m.id === 'demo');
  assert.ok(demoMatch);

  const ballsRes = await req('/api/matches/demo/balls?since=0');
  assert.equal(ballsRes.status, 200);
  assert.ok(Array.isArray(ballsRes.data.balls));
  assert.ok(ballsRes.data.balls.length >= 1);
  console.log('✓ GET /api/matches & /api/matches/demo/balls?since=0');

  // 5. Realtime + Reconnect: 25 concurrent WS clients, <1000ms delivery, reconnect replay
  const lastSeqBefore = ballsRes.data.balls[ballsRes.data.balls.length - 1].seq;
  const clients = await Promise.all(Array.from({ length: 25 }, () => connectWs(lastSeqBefore)));

  const receivedPromises = clients.map(
    (ws) =>
      new Promise((resolve) => {
        const handler = (raw) => {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'ball' && msg.seq > lastSeqBefore) {
            ws.off('message', handler);
            resolve(msg.seq);
          }
        };
        ws.on('message', handler);
      })
  );

  const t0 = Date.now();
  await req('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ action: 'step' })
  });
  const seqs = await Promise.all(receivedPromises);
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 1000, `Delivery took ${elapsed}ms (>= 1000ms)`);

  // Disconnect 1 client, trigger 2 balls, reconnect with ?since=<lastSeq>
  const reconnectSince = seqs[0];
  clients[0].close();

  await req('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ action: 'step' })
  });
  await req('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ action: 'step' })
  });

  const reconnected = await connectWs(reconnectSince);
  const missed = await new Promise((resolve) => {
    const arr = [];
    reconnected.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'ball' && msg.seq > reconnectSince) {
        arr.push(msg.seq);
        if (arr.length >= 2) resolve(arr);
      }
    });
  });
  assert.ok(missed[0] < missed[1], 'Missed balls must arrive in strict ascending seq order');
  reconnected.close();
  clients.slice(1).forEach((c) => c.close());
  console.log(`✓ Realtime 25-client fanout (${elapsed}ms) + zero-gap reconnect replay`);

  // 6. Predictions
  const targetOver = demoMatch.currentOver + 1;
  const predOk = await req('/api/matches/demo/predictions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ innings: demoMatch.currentInnings, over: targetOver, bucket: '6-10' })
  });
  assert.equal(predOk.status, 201);

  const predDup = await req('/api/matches/demo/predictions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ innings: demoMatch.currentInnings, over: targetOver, bucket: '6-10' })
  });
  assert.equal(predDup.status, 409);

  const predLocked = await req('/api/matches/demo/predictions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ innings: demoMatch.currentInnings, over: demoMatch.currentOver, bucket: '0-5' })
  });
  assert.equal(predLocked.status, 400);

  const lb = await req('/api/matches/demo/leaderboard');
  assert.equal(lb.status, 200);
  assert.ok(Array.isArray(lb.data.leaderboard));
  console.log('✓ Predictions (201, 409 duplicate, 400 locked) + Leaderboard (200)');

  // 7. Chat: 5 messages succeed, 6th within 10s -> 429, abusive -> 422
  for (let i = 1; i <= 5; i++) {
    const c = await req('/api/matches/demo/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ text: `Go India! #${i}` })
    });
    assert.equal(c.status, 201);
  }
  const rateLimited = await req('/api/matches/demo/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ text: '6th message' })
  });
  assert.equal(rateLimited.status, 429);

  // Use admin token for moderation check (fresh rate limit bucket)
  const toxic = await req('/api/matches/demo/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ text: 'you are an idiot' })
  });
  assert.equal(toxic.status, 422);
  console.log('✓ Chat rate limit (429) + AI moderation (422)');

  // 8. AI Ask
  const askValid = await req('/api/matches/demo/ask', {
    method: 'POST',
    body: JSON.stringify({ question: 'What is the current run rate?' })
  });
  assert.equal(askValid.status, 200);
  assert.ok(askValid.data.answer.length > 0);

  const askRefusal = await req('/api/matches/demo/ask', {
    method: 'POST',
    body: JSON.stringify({ question: 'Who won the toss?' })
  });
  assert.equal(askRefusal.status, 200);
  assert.equal(askRefusal.data.answer, 'I cannot answer that from the available match data.');
  console.log('✓ AI Ask grounded stat + unanswerable refusal');

  console.log('\nALL CONTRACT CHECKS PASSED!');
  process.exit(0);
}

run().catch((err) => {
  console.error('Contract verification failed:', err);
  process.exit(1);
});
