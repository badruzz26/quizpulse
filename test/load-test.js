/**
 * QuizPulse Automated Integration & 200-Player Concurrent Load Test
 * Runs a real local server, verifies REST endpoints + QR code generation,
 * connects 200 concurrent Socket.IO players, verifies 201st rejection,
 * and plays a complete multi-question game through to the final podium.
 */

const assert = require('assert');
const { io: createClient } = require('socket.io-client');
const { createAppServer } = require('../server/index');

const PLAYER_COUNT = 200;

function waitForEvent(socket, eventName, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for event "${eventName}" after ${timeoutMs}ms`));
    }, timeoutMs);
    socket.once(eventName, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

async function runTests() {
  const { server, gameManager } = createAppServer({
    maxPlayers: PLAYER_COUNT,
    introDurationMs: 200,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`[Test] QuizPulse test server running on ${baseUrl}`);

  const playerSockets = [];
  let hostSocket = null;
  let overflowSocket = null;

  try {
    // 1. Verify REST API endpoints
    const healthRes = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
    assert.strictEqual(healthRes.status, 'ok');
    assert.strictEqual(healthRes.maxPlayersPerRoom, PLAYER_COUNT);

    const topicsRes = await fetch(`${baseUrl}/api/topics`).then((r) => r.json());
    assert.strictEqual(topicsRes.topics.length, 8, 'Expected 8 curated topics');

    const mixRes = await fetch(`${baseUrl}/api/topics/mix`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topicIds: ['science-space', 'tech-coding'], count: 12, timeLimit: 15 }),
    }).then((r) => r.json());
    assert.strictEqual(mixRes.questions.length, 12, 'Expected 12 mixed questions');

    const qrRes = await fetch(`${baseUrl}/api/qr?pin=482915`).then((r) => r.json());
    assert.ok(qrRes.svg.includes('<svg'), 'Expected valid SVG QR code');
    assert.ok(qrRes.joinUrl.includes('?pin=482915'), 'Expected joinUrl with PIN');
    console.log('[Pass] REST API & QR Code endpoint verified.');

    // 2. Host creates a room with a 4-choice + True/False 2x quiz
    hostSocket = createClient(baseUrl, { transports: ['websocket'] });
    await waitForEvent(hostSocket, 'connect');

    const createRes = await new Promise((resolve) => {
      hostSocket.emit(
        'host:create',
        {
          title: '200-Player Stress Test',
          questions: [
            {
              text: 'What is 6 x 7?',
              type: 'multiple',
              options: ['36', '42', '48', '54'],
              correctIndices: [1],
              timeLimit: 15,
              pointsMultiplier: 1,
            },
            {
              text: 'WebSockets support full-duplex communication.',
              type: 'boolean',
              options: ['True', 'False'],
              correctIndices: [0],
              timeLimit: 15,
              pointsMultiplier: 2,
            },
          ],
        },
        resolve
      );
    });

    assert.strictEqual(createRes.ok, true, `Host create failed: ${createRes.error}`);
    assert.ok(createRes.qrSvg && createRes.qrSvg.includes('<svg'), 'Expected inline SVG QR in host:create ack');
    assert.ok(createRes.joinUrl && createRes.joinUrl.includes(`?pin=${createRes.pin}`), 'Expected joinUrl in host:create ack');
    const pin = createRes.pin;
    console.log(`[Pass] Host room created with PIN ${pin} and inline SVG QR.`);

    // 3. Connect 200 concurrent players in batches
    const startJoinTime = Date.now();
    const joinPromises = [];
    for (let i = 0; i < PLAYER_COUNT; i++) {
      const sock = createClient(baseUrl, { transports: ['websocket'], reconnection: false });
      playerSockets.push(sock);
      joinPromises.push(
        waitForEvent(sock, 'connect').then(
          () =>
            new Promise((resolve, reject) => {
              sock.emit(
                'player:join',
                { pin, name: `Player_${i + 1}`, avatar: '⚡' },
                (res) => {
                  if (!res?.ok) return reject(new Error(`Player ${i + 1} join failed: ${res?.error}`));
                  resolve(res);
                }
              );
            })
        )
      );
    }

    const joinedPlayers = await Promise.all(joinPromises);
    assert.strictEqual(joinedPlayers.length, PLAYER_COUNT);
    console.log(`[Pass] All ${PLAYER_COUNT} concurrent players joined in ${Date.now() - startJoinTime}ms.`);

    // 4. Verify 201st player is cleanly rejected
    overflowSocket = createClient(baseUrl, { transports: ['websocket'], reconnection: false });
    await waitForEvent(overflowSocket, 'connect');
    const overflowRes = await new Promise((resolve) => {
      overflowSocket.emit('player:join', { pin, name: 'OverflowPlayer', avatar: '🔥' }, resolve);
    });
    assert.strictEqual(overflowRes.ok, false, '201st player should be rejected when room is full');
    assert.ok(overflowRes.error.includes('full'), `Expected room full error, got: ${overflowRes.error}`);
    console.log('[Pass] 201st player rejected cleanly with room-full error.');

    // 5. Start game & play Question 1 with all 200 players answering concurrently
    const q1StartPromise = waitForEvent(hostSocket, 'question:start');
    const q1RevealPromise = waitForEvent(hostSocket, 'question:reveal');

    const startRes = await new Promise((resolve) => hostSocket.emit('host:start', {}, resolve));
    assert.strictEqual(startRes.ok, true);

    const q1Data = await q1StartPromise;
    assert.strictEqual(q1Data.index, 0);

    const answerStart = Date.now();
    await Promise.all(
      playerSockets.map(
        (sock, idx) =>
          new Promise((resolve) => {
            // Half choose correct (1), half choose other options
            const optionIndex = idx % 2 === 0 ? 1 : idx % 4;
            sock.emit('player:answer', { optionIndex }, resolve);
          })
      )
    );

    const q1Reveal = await q1RevealPromise;
    const totalVotesQ1 = q1Reveal.distribution.reduce((sum, n) => sum + n, 0);
    assert.strictEqual(totalVotesQ1, PLAYER_COUNT, `Expected ${PLAYER_COUNT} votes on Q1, got ${totalVotesQ1}`);
    assert.strictEqual(q1Reveal.answeredCount, PLAYER_COUNT);
    console.log(
      `[Pass] Question 1: All ${PLAYER_COUNT} answers processed & revealed in ${Date.now() - answerStart}ms. Distribution: [${q1Reveal.distribution.join(', ')}]`
    );

    // 6. Advance to Leaderboard, then Question 2
    const lbPromise = waitForEvent(hostSocket, 'game:leaderboard');
    hostSocket.emit('host:next');
    const lbData = await lbPromise;
    assert.strictEqual(lbData.leaderboard.length, 10, 'Leaderboard should return Top 10');
    assert.ok(lbData.leaderboard[0].score > 0, 'Top player should have positive score');

    const q2StartPromise = waitForEvent(hostSocket, 'question:start');
    const q2RevealPromise = waitForEvent(hostSocket, 'question:reveal');
    hostSocket.emit('host:next');
    const q2Data = await q2StartPromise;
    assert.strictEqual(q2Data.index, 1);

    await Promise.all(
      playerSockets.map(
        (sock, idx) =>
          new Promise((resolve) => {
            const optionIndex = idx < 150 ? 0 : 1;
            sock.emit('player:answer', { optionIndex }, resolve);
          })
      )
    );

    const q2Reveal = await q2RevealPromise;
    assert.strictEqual(q2Reveal.distribution[0], 150);
    assert.strictEqual(q2Reveal.distribution[1], 50);
    assert.strictEqual(q2Reveal.isLastQuestion, true);
    console.log('[Pass] Question 2 (True/False 2x) revealed accurately.');

    // 7. Advance to Final Podium
    const podiumPromise = waitForEvent(hostSocket, 'game:podium');
    hostSocket.emit('host:next');
    const podiumData = await podiumPromise;
    assert.strictEqual(podiumData.totalPlayers, PLAYER_COUNT);
    assert.strictEqual(podiumData.podium.length, 3);
    assert.strictEqual(podiumData.fullResults.length, PLAYER_COUNT);
    assert.ok(podiumData.podium[0].score >= podiumData.podium[1].score);
    console.log(
      `[Pass] Final Podium verified! Winner: ${podiumData.podium[0].name} (${podiumData.podium[0].score} pts), Full CSV rows: ${podiumData.fullResults.length}`
    );

    console.log('\nALL TESTS PASSED SUCCESSFULLY!');
  } finally {
    playerSockets.forEach((s) => s.close());
    if (overflowSocket) overflowSocket.close();
    if (hostSocket) hostSocket.close();
    gameManager.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

runTests().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
