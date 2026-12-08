const path = require('path');
const http = require('http');
const express = require('express');
const compression = require('compression');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { GameManager } = require('./gameManager');
const { getTopicSummaries, getTopicById, buildMixedQuiz } = require('./topics');

function createAppServer(options = {}) {
  const app = express();
  app.set('trust proxy', true);
  app.use(compression());
  app.use(express.json({ limit: '1mb' }));

  const publicDir = path.join(__dirname, '..', 'public');
  app.use(express.static(publicDir, { maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0 }));

  const server = http.createServer(app);

  // Tuned for 200+ concurrent Socket.IO clients on cloud/Render instances:
  // Disable perMessageDeflate to dramatically reduce CPU and RAM overhead per socket.
  const io = new Server(server, {
    cors: { origin: '*' },
    perMessageDeflate: false,
    pingTimeout: 25000,
    pingInterval: 15000,
    maxHttpBufferSize: 1e6,
    transports: ['websocket', 'polling'],
  });

  const gameManager = new GameManager(io, options);

  // --- REST API ---
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      app: 'QuizPulse',
      uptimeSeconds: Math.round(process.uptime()),
      ...gameManager.getStats(),
    });
  });

  app.get('/api/topics', (_req, res) => {
    res.json({ topics: getTopicSummaries() });
  });

  app.get('/api/topics/:id', (req, res) => {
    const topic = getTopicById(req.params.id);
    if (!topic) {
      return res.status(404).json({ error: 'Topic not found.' });
    }
    return res.json({ topic });
  });

  app.post('/api/topics/mix', (req, res) => {
    const { topicIds, count, timeLimit } = req.body || {};
    const quiz = buildMixedQuiz({
      topicIds: Array.isArray(topicIds) ? topicIds : [],
      count: Number(count) || 10,
      timeLimit: timeLimit ? Number(timeLimit) : null,
    });
    res.json(quiz);
  });

  app.get('/api/rooms/:pin', (req, res) => {
    const room = gameManager.getRoom(req.params.pin);
    if (!room) {
      return res.status(404).json({ exists: false, error: 'Game PIN not found.' });
    }
    return res.json({
      exists: true,
      pin: room.pin,
      title: room.title,
      phase: room.phase,
      locked: room.locked,
      playerCount: room.players.size,
      maxPlayers: room.maxPlayers,
    });
  });

  async function generateQrData(pin, baseUrl) {
    const cleanPin = String(pin || '').replace(/\D/g, '').slice(0, 6);
    const cleanBase =
      typeof baseUrl === 'string' && /^https?:\/\//i.test(baseUrl)
        ? baseUrl.replace(/\/+$/, '')
        : '';
    const joinUrl = cleanPin
      ? cleanBase
        ? `${cleanBase}/?pin=${cleanPin}`
        : `/?pin=${cleanPin}`
      : cleanBase || '/';

    const svg = await QRCode.toString(joinUrl, {
      type: 'svg',
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#14171F',
        light: '#FFFFFF',
      },
    });

    return { pin: cleanPin, joinUrl, svg };
  }

  // Real scannable QR code endpoint (SVG)
  app.get('/api/qr', async (req, res) => {
    try {
      const customBase =
        typeof req.query.base === 'string' && /^https?:\/\//i.test(req.query.base)
          ? req.query.base
          : `${req.protocol}://${req.get('host')}`;
      const qr = await generateQrData(req.query.pin, customBase);
      res.json(qr);
    } catch (_err) {
      res.status(500).json({ error: 'Failed to generate QR code.' });
    }
  });

  // SPA fallback
  app.get('*', (_req, res) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  // --- Socket.IO Events ---
  io.on('connection', (socket) => {
    socket.on('topics:list', (_payload, ack) => {
      if (typeof ack === 'function') ack({ ok: true, topics: getTopicSummaries() });
    });

    socket.on('topics:get', ({ id } = {}, ack) => {
      const topic = getTopicById(id);
      if (!topic) {
        if (typeof ack === 'function') ack({ ok: false, error: 'Topic not found.' });
        return;
      }
      if (typeof ack === 'function') ack({ ok: true, topic });
    });

    socket.on('topics:mix', ({ topicIds, count, timeLimit } = {}, ack) => {
      const quiz = buildMixedQuiz({
        topicIds: Array.isArray(topicIds) ? topicIds : [],
        count: Number(count) || 10,
        timeLimit: timeLimit ? Number(timeLimit) : null,
      });
      if (typeof ack === 'function') ack({ ok: true, ...quiz });
    });

    socket.on('host:create', async (payload, ack) => {
      try {
        const result = gameManager.createRoom(socket, payload);
        const origin =
          (payload && typeof payload.origin === 'string' && /^https?:\/\//i.test(payload.origin)
            ? payload.origin
            : null) ||
          socket.handshake.headers.origin ||
          `http://${socket.handshake.headers.host || 'localhost:3000'}`;
        const qr = await generateQrData(result.pin, origin);
        if (typeof ack === 'function') {
          ack({ ok: true, ...result, joinUrl: qr.joinUrl, qrSvg: qr.svg });
        }
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, error: err.message });
      }
    });

    socket.on('host:reconnect', (payload, ack) => {
      try {
        const snapshot = gameManager.reconnectHost(socket, payload || {});
        if (typeof ack === 'function') ack({ ok: true, ...snapshot });
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, error: err.message });
      }
    });

    socket.on('host:lock', ({ locked } = {}, ack) => {
      try {
        const res = gameManager.toggleLock(socket, locked);
        if (typeof ack === 'function') ack({ ok: true, ...res });
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, error: err.message });
      }
    });

    socket.on('host:kick', ({ playerId } = {}, ack) => {
      try {
        const res = gameManager.kickPlayer(socket, playerId);
        if (typeof ack === 'function') ack({ ok: true, ...res });
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, error: err.message });
      }
    });

    socket.on('host:start', (_payload, ack) => {
      try {
        const res = gameManager.startGame(socket);
        if (typeof ack === 'function') ack({ ok: true, ...res });
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, error: err.message });
      }
    });

    socket.on('host:next', (_payload, ack) => {
      try {
        const res = gameManager.nextStep(socket);
        if (typeof ack === 'function') ack({ ok: true, ...res });
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, error: err.message });
      }
    });

    socket.on('host:play-again', (_payload, ack) => {
      try {
        const res = gameManager.playAgain(socket);
        if (typeof ack === 'function') ack({ ok: true, ...res });
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, error: err.message });
      }
    });

    socket.on('host:close', (_payload, ack) => {
      try {
        const entry = gameManager.socketIndex.get(socket.id);
        if (entry && entry.role === 'host') {
          gameManager.closeRoom(entry.pin, 'The host ended the quiz session.');
        }
        if (typeof ack === 'function') ack({ ok: true });
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, error: err.message });
      }
    });

    socket.on('player:join', (payload, ack) => {
      try {
        const res = gameManager.joinPlayer(socket, payload || {});
        if (typeof ack === 'function') ack({ ok: true, ...res });
      } catch (err) {
        if (typeof ack === 'function') ack({ ok: false, error: err.message });
      }
    });

    socket.on('player:answer', ({ optionIndex } = {}, ack) => {
      const res = gameManager.submitAnswer(socket, optionIndex);
      if (typeof ack === 'function') ack(res);
    });

    socket.on('disconnect', () => {
      gameManager.handleDisconnect(socket);
    });
  });

  return { app, server, io, gameManager };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3000;
  const { server, gameManager } = createAppServer();

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`QuizPulse server listening on http://localhost:${PORT}`);
  });

  const shutdown = () => {
    console.log('Shutting down QuizPulse...');
    gameManager.destroy();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createAppServer };
