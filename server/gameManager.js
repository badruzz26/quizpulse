const crypto = require('crypto');

const DEFAULT_MAX_PLAYERS = Math.max(10, Number(process.env.MAX_PLAYERS) || 200);
const DEFAULT_MAX_ROOMS = Math.max(5, Number(process.env.MAX_ROOMS) || 25);
const INTRO_DURATION_MS = 3200;
const ROOM_IDLE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const LOBBY_THROTTLE_MS = 120;
const PROGRESS_THROTTLE_MS = 100;

function sanitizeText(str, maxLen = 280) {
  if (typeof str !== 'string') return '';
  return str.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function normalizeQuestions(rawQuestions) {
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    throw new Error('A quiz must have at least 1 question.');
  }
  if (rawQuestions.length > 100) {
    throw new Error('A quiz can contain at most 100 questions.');
  }

  return rawQuestions.map((q, idx) => {
    const text = sanitizeText(q.text, 280);
    if (!text) {
      throw new Error(`Question ${idx + 1} is missing its question text.`);
    }

    const type = q.type === 'boolean' ? 'boolean' : 'multiple';
    let options = Array.isArray(q.options)
      ? q.options.map((opt) => sanitizeText(String(opt ?? ''), 120)).filter((opt) => opt.length > 0)
      : [];

    if (type === 'boolean') {
      options = options.length >= 2 ? options.slice(0, 2) : ['True', 'False'];
    } else {
      if (options.length < 2) {
        throw new Error(`Question ${idx + 1} needs at least 2 answer options.`);
      }
      options = options.slice(0, 4);
    }

    let correctIndices = [];
    if (Array.isArray(q.correctIndices) && q.correctIndices.length > 0) {
      correctIndices = [...new Set(q.correctIndices.map(Number))].filter(
        (n) => Number.isInteger(n) && n >= 0 && n < options.length
      );
    } else if (Number.isInteger(Number(q.correctIndex))) {
      const ci = Number(q.correctIndex);
      if (ci >= 0 && ci < options.length) {
        correctIndices = [ci];
      }
    }

    if (correctIndices.length === 0) {
      throw new Error(`Question ${idx + 1} must have at least one valid correct answer.`);
    }

    const rawTime = Number(q.timeLimit);
    const timeLimit = Number.isFinite(rawTime)
      ? Math.max(5, Math.min(120, Math.round(rawTime)))
      : 20;

    const rawMult = Number(q.pointsMultiplier);
    const pointsMultiplier = [0, 1, 2].includes(rawMult) ? rawMult : 1;

    return {
      id: q.id || `q_${idx + 1}`,
      text,
      type,
      options,
      correctIndices,
      timeLimit,
      pointsMultiplier,
    };
  });
}

class GameManager {
  constructor(io, options = {}) {
    this.io = io;
    this.maxPlayers = options.maxPlayers || DEFAULT_MAX_PLAYERS;
    this.maxRooms = options.maxRooms || DEFAULT_MAX_ROOMS;
    this.introDurationMs = options.introDurationMs ?? INTRO_DURATION_MS;
    this.rooms = new Map(); // pin -> room
    this.socketIndex = new Map(); // socketId -> { role: 'host'|'player', pin, playerId? }

    this.cleanupInterval = setInterval(() => this.cleanupStaleRooms(), 5 * 60 * 1000);
    if (this.cleanupInterval.unref) this.cleanupInterval.unref();
  }

  destroy() {
    clearInterval(this.cleanupInterval);
    for (const room of this.rooms.values()) {
      this._clearRoomTimers(room);
    }
    this.rooms.clear();
    this.socketIndex.clear();
  }

  _clearRoomTimers(room) {
    if (room.phaseTimer) {
      clearTimeout(room.phaseTimer);
      room.phaseTimer = null;
    }
    if (room.lobbyThrottleTimer) {
      clearTimeout(room.lobbyThrottleTimer);
      room.lobbyThrottleTimer = null;
    }
    if (room.progressThrottleTimer) {
      clearTimeout(room.progressThrottleTimer);
      room.progressThrottleTimer = null;
    }
  }

  _generatePin() {
    for (let attempt = 0; attempt < 50; attempt++) {
      const pin = String(crypto.randomInt(100000, 1000000));
      if (!this.rooms.has(pin)) return pin;
    }
    throw new Error('Unable to allocate a unique game PIN. Please try again.');
  }

  getStats() {
    let totalPlayers = 0;
    for (const room of this.rooms.values()) {
      totalPlayers += room.players.size;
    }
    return {
      activeRooms: this.rooms.size,
      totalPlayers,
      maxPlayersPerRoom: this.maxPlayers,
    };
  }

  getRoom(pin) {
    if (!pin) return null;
    const normalized = String(pin).replace(/\s+/g, '');
    return this.rooms.get(normalized) || null;
  }

  createRoom(hostSocket, payload = {}) {
    if (this.rooms.size >= this.maxRooms) {
      throw new Error('Server room limit reached. Please try again shortly.');
    }

    // If this socket was already hosting another room, clean it up
    const existing = this.socketIndex.get(hostSocket.id);
    if (existing && existing.role === 'host') {
      this.closeRoom(existing.pin, 'Host started a new session.');
    }

    const title = sanitizeText(payload.title || 'Untitled QuizPulse', 100) || 'Untitled QuizPulse';
    const questions = normalizeQuestions(payload.questions);
    const pin = this._generatePin();
    const hostToken = crypto.randomBytes(16).toString('hex');

    const room = {
      pin,
      hostSocketId: hostSocket.id,
      hostToken,
      title,
      questions,
      maxPlayers: Math.min(this.maxPlayers, Number(payload.maxPlayers) || this.maxPlayers),
      locked: false,
      phase: 'lobby', // lobby | intro | question | reveal | leaderboard | podium
      currentQuestionIndex: -1,
      questionStartedAt: null,
      questionEndsAt: null,
      players: new Map(), // playerId -> player
      currentAnswers: new Map(), // playerId -> { optionIndex, elapsedMs }
      lastDistribution: [],
      createdAt: Date.now(),
      lastActivityAt: Date.now(),
      phaseTimer: null,
      lobbyThrottleTimer: null,
      lobbyDirty: false,
      progressThrottleTimer: null,
      progressDirty: false,
    };

    this.rooms.set(pin, room);
    this.socketIndex.set(hostSocket.id, { role: 'host', pin });
    hostSocket.join(`room:${pin}`);
    hostSocket.join(`host:${pin}`);

    return {
      pin,
      hostToken,
      title: room.title,
      questionCount: room.questions.length,
      maxPlayers: room.maxPlayers,
      phase: room.phase,
    };
  }

  reconnectHost(hostSocket, { pin, hostToken }) {
    const room = this.getRoom(pin);
    if (!room || room.hostToken !== hostToken) {
      throw new Error('Host session not found or expired.');
    }

    // Remove old host socket mapping
    if (room.hostSocketId && room.hostSocketId !== hostSocket.id) {
      this.socketIndex.delete(room.hostSocketId);
    }

    room.hostSocketId = hostSocket.id;
    room.lastActivityAt = Date.now();
    this.socketIndex.set(hostSocket.id, { role: 'host', pin: room.pin });
    hostSocket.join(`room:${room.pin}`);
    hostSocket.join(`host:${room.pin}`);

    return this._buildHostSnapshot(room);
  }

  _buildHostSnapshot(room) {
    const playersList = this._getLobbyPlayersList(room);
    const q = room.currentQuestionIndex >= 0 ? room.questions[room.currentQuestionIndex] : null;
    return {
      pin: room.pin,
      title: room.title,
      phase: room.phase,
      locked: room.locked,
      maxPlayers: room.maxPlayers,
      playerCount: room.players.size,
      players: playersList,
      questionCount: room.questions.length,
      currentQuestionIndex: room.currentQuestionIndex,
      question: q ? this._sanitizeQuestionForBroadcast(q, room.currentQuestionIndex, room.questions.length, room.phase === 'reveal') : null,
      questionEndsAt: room.questionEndsAt,
      answeredCount: room.currentAnswers.size,
      distribution: room.lastDistribution,
      leaderboard: this.getLeaderboard(room, 10),
    };
  }

  joinPlayer(socket, { pin, name, avatar, playerId }) {
    const room = this.getRoom(pin);
    if (!room) {
      throw new Error('Game PIN not found. Double-check the 6-digit code.');
    }

    room.lastActivityAt = Date.now();

    // Check reconnection first
    if (playerId && room.players.has(playerId)) {
      const existingPlayer = room.players.get(playerId);
      if (existingPlayer.socketId && existingPlayer.socketId !== socket.id) {
        this.socketIndex.delete(existingPlayer.socketId);
      }
      existingPlayer.socketId = socket.id;
      existingPlayer.connected = true;
      this.socketIndex.set(socket.id, { role: 'player', pin: room.pin, playerId: existingPlayer.id });
      socket.join(`room:${room.pin}`);
      this._scheduleLobbyBroadcast(room);
      return this._buildPlayerJoinResponse(room, existingPlayer, true);
    }

    if (room.locked) {
      throw new Error('This room is locked by the host.');
    }
    if (room.phase === 'podium') {
      throw new Error('This quiz has already finished.');
    }
    if (room.players.size >= room.maxPlayers) {
      throw new Error(`This room is full (${room.maxPlayers} / ${room.maxPlayers} players).`);
    }

    const cleanName = sanitizeText(name, 22);
    if (!cleanName || cleanName.length < 1) {
      throw new Error('Please enter a nickname to join.');
    }

    // Ensure case-insensitive unique nickname by appending suffix if duplicate
    const existingNames = new Set();
    for (const p of room.players.values()) {
      existingNames.add(p.name.toLowerCase());
    }
    let finalName = cleanName;
    if (existingNames.has(finalName.toLowerCase())) {
      let suffix = 2;
      while (existingNames.has(`${cleanName.slice(0, 18)} #${suffix}`.toLowerCase())) {
        suffix++;
      }
      finalName = `${cleanName.slice(0, 18)} #${suffix}`;
    }

    const cleanAvatar = sanitizeText(avatar || '⚡', 8) || '⚡';
    const newId = crypto.randomBytes(8).toString('hex');

    const player = {
      id: newId,
      socketId: socket.id,
      name: finalName,
      avatar: cleanAvatar,
      score: 0,
      streak: 0,
      bestStreak: 0,
      correctCount: 0,
      totalAnswered: 0,
      connected: true,
      lastAnswer: null,
      lastPoints: 0,
      lastCorrect: false,
      joinedAt: Date.now(),
    };

    room.players.set(newId, player);
    this.socketIndex.set(socket.id, { role: 'player', pin: room.pin, playerId: newId });
    socket.join(`room:${room.pin}`);

    this._scheduleLobbyBroadcast(room, { joinedPlayer: { id: player.id, name: player.name, avatar: player.avatar } });

    return this._buildPlayerJoinResponse(room, player, false);
  }

  _buildPlayerJoinResponse(room, player, reconnected) {
    const q = room.currentQuestionIndex >= 0 ? room.questions[room.currentQuestionIndex] : null;
    const hasAnswered = room.currentAnswers.has(player.id);
    return {
      reconnected,
      pin: room.pin,
      title: room.title,
      playerId: player.id,
      name: player.name,
      avatar: player.avatar,
      score: player.score,
      streak: player.streak,
      phase: room.phase,
      playerCount: room.players.size,
      maxPlayers: room.maxPlayers,
      questionCount: room.questions.length,
      currentQuestionIndex: room.currentQuestionIndex,
      hasAnswered,
      question:
        q && (room.phase === 'intro' || room.phase === 'question' || room.phase === 'reveal')
          ? this._sanitizeQuestionForBroadcast(q, room.currentQuestionIndex, room.questions.length, room.phase === 'reveal')
          : null,
      remainingMs: room.phase === 'question' && room.questionEndsAt ? Math.max(0, room.questionEndsAt - Date.now()) : 0,
    };
  }

  _getLobbyPlayersList(room) {
    const list = [];
    for (const p of room.players.values()) {
      list.push({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        connected: p.connected,
      });
    }
    return list;
  }

  _scheduleLobbyBroadcast(room, meta = {}) {
    room.lobbyDirty = true;
    if (meta.joinedPlayer) {
      room.lastJoinedPlayer = meta.joinedPlayer;
    }
    if (room.lobbyThrottleTimer) return;

    room.lobbyThrottleTimer = setTimeout(() => {
      room.lobbyThrottleTimer = null;
      if (!room.lobbyDirty || !this.rooms.has(room.pin)) return;
      room.lobbyDirty = false;

      const joinedPlayer = room.lastJoinedPlayer || null;
      room.lastJoinedPlayer = null;

      // Host receives full compact roster for lobby display
      this.io.to(`host:${room.pin}`).emit('lobby:update', {
        playerCount: room.players.size,
        maxPlayers: room.maxPlayers,
        locked: room.locked,
        players: this._getLobbyPlayersList(room),
        latestJoin: joinedPlayer,
      });

      // Players only receive lightweight count update (huge bandwidth win at 200 players!)
      this.io.to(`room:${room.pin}`).emit('room:count', {
        playerCount: room.players.size,
        maxPlayers: room.maxPlayers,
      });
    }, LOBBY_THROTTLE_MS);
  }

  _scheduleProgressBroadcast(room) {
    room.progressDirty = true;
    if (room.progressThrottleTimer) return;

    room.progressThrottleTimer = setTimeout(() => {
      room.progressThrottleTimer = null;
      if (!room.progressDirty || !this.rooms.has(room.pin) || room.phase !== 'question') return;
      room.progressDirty = false;

      const connectedCount = this._getConnectedPlayerCount(room);
      this.io.to(`host:${room.pin}`).emit('question:progress', {
        answeredCount: room.currentAnswers.size,
        totalPlayers: Math.max(connectedCount, room.currentAnswers.size),
      });
    }, PROGRESS_THROTTLE_MS);
  }

  _getConnectedPlayerCount(room) {
    let count = 0;
    for (const p of room.players.values()) {
      if (p.connected) count++;
    }
    return count;
  }

  toggleLock(hostSocket, locked) {
    const room = this._requireHostRoom(hostSocket);
    room.locked = Boolean(locked);
    room.lastActivityAt = Date.now();
    this._scheduleLobbyBroadcast(room);
    return { locked: room.locked };
  }

  kickPlayer(hostSocket, playerId) {
    const room = this._requireHostRoom(hostSocket);
    const player = room.players.get(playerId);
    if (!player) return { removed: false };

    room.players.delete(playerId);
    room.currentAnswers.delete(playerId);
    if (player.socketId) {
      this.socketIndex.delete(player.socketId);
      const targetSocket = this.io.sockets.sockets.get(player.socketId);
      if (targetSocket) {
        targetSocket.emit('player:kicked', { message: 'You were removed from the lobby by the host.' });
        targetSocket.leave(`room:${room.pin}`);
      }
    }

    this._scheduleLobbyBroadcast(room);
    return { removed: true, playerCount: room.players.size };
  }

  startGame(hostSocket) {
    const room = this._requireHostRoom(hostSocket);
    if (room.phase !== 'lobby') {
      throw new Error('Game has already started.');
    }
    room.currentQuestionIndex = -1;
    room.lastActivityAt = Date.now();
    this._advanceToQuestion(room, 0);
    return { started: true };
  }

  nextStep(hostSocket) {
    const room = this._requireHostRoom(hostSocket);
    room.lastActivityAt = Date.now();

    if (room.phase === 'question') {
      this.endQuestion(room.pin);
      return { phase: room.phase };
    }

    if (room.phase === 'reveal') {
      const isLast = room.currentQuestionIndex >= room.questions.length - 1;
      if (isLast) {
        this._showPodium(room);
      } else {
        this._showLeaderboard(room);
      }
      return { phase: room.phase };
    }

    if (room.phase === 'leaderboard') {
      const nextIdx = room.currentQuestionIndex + 1;
      if (nextIdx < room.questions.length) {
        this._advanceToQuestion(room, nextIdx);
      } else {
        this._showPodium(room);
      }
      return { phase: room.phase };
    }

    return { phase: room.phase };
  }

  playAgain(hostSocket) {
    const room = this._requireHostRoom(hostSocket);
    this._clearRoomTimers(room);
    room.phase = 'lobby';
    room.currentQuestionIndex = -1;
    room.questionStartedAt = null;
    room.questionEndsAt = null;
    room.currentAnswers.clear();
    room.lastDistribution = [];
    room.locked = false;
    room.lastActivityAt = Date.now();

    for (const p of room.players.values()) {
      p.score = 0;
      p.streak = 0;
      p.bestStreak = 0;
      p.correctCount = 0;
      p.totalAnswered = 0;
      p.lastAnswer = null;
      p.lastPoints = 0;
      p.lastCorrect = false;
    }

    this.io.to(`room:${room.pin}`).emit('game:reset', {
      pin: room.pin,
      title: room.title,
      playerCount: room.players.size,
      maxPlayers: room.maxPlayers,
    });
    this._scheduleLobbyBroadcast(room);
    return { phase: 'lobby' };
  }

  _sanitizeQuestionForBroadcast(q, index, total, includeCorrect = false) {
    const payload = {
      index,
      total,
      text: q.text,
      type: q.type,
      options: q.options,
      timeLimit: q.timeLimit,
      pointsMultiplier: q.pointsMultiplier,
    };
    if (includeCorrect) {
      payload.correctIndices = q.correctIndices;
    }
    return payload;
  }

  _advanceToQuestion(room, questionIndex) {
    this._clearRoomTimers(room);
    room.currentQuestionIndex = questionIndex;
    room.currentAnswers.clear();
    room.lastDistribution = [];
    room.phase = 'intro';
    room.lastActivityAt = Date.now();

    const q = room.questions[questionIndex];
    const introPayload = {
      index: questionIndex,
      total: room.questions.length,
      text: q.text,
      type: q.type,
      pointsMultiplier: q.pointsMultiplier,
      timeLimit: q.timeLimit,
      introDurationMs: this.introDurationMs,
    };

    this.io.to(`room:${room.pin}`).emit('question:intro', introPayload);

    room.phaseTimer = setTimeout(() => {
      this._startLiveQuestion(room);
    }, this.introDurationMs);
  }

  _startLiveQuestion(room) {
    if (!this.rooms.has(room.pin)) return;
    this._clearRoomTimers(room);

    const q = room.questions[room.currentQuestionIndex];
    const now = Date.now();
    const durationMs = q.timeLimit * 1000;

    room.phase = 'question';
    room.questionStartedAt = now;
    room.questionEndsAt = now + durationMs;

    this.io.to(`room:${room.pin}`).emit('question:start', {
      ...this._sanitizeQuestionForBroadcast(q, room.currentQuestionIndex, room.questions.length, false),
      durationMs,
      serverNow: now,
      endsAt: room.questionEndsAt,
      totalPlayers: this._getConnectedPlayerCount(room),
    });

    room.phaseTimer = setTimeout(() => {
      this.endQuestion(room.pin);
    }, durationMs + 150);
  }

  submitAnswer(socket, optionIndex) {
    const entry = this.socketIndex.get(socket.id);
    if (!entry || entry.role !== 'player') {
      return { accepted: false, reason: 'Not in an active game.' };
    }
    const room = this.rooms.get(entry.pin);
    if (!room || room.phase !== 'question') {
      return { accepted: false, reason: 'Question is not currently accepting answers.' };
    }

    const player = room.players.get(entry.playerId);
    if (!player) {
      return { accepted: false, reason: 'Player not found.' };
    }

    if (room.currentAnswers.has(player.id)) {
      return { accepted: false, reason: 'Answer already submitted.' };
    }

    const q = room.questions[room.currentQuestionIndex];
    const idx = Number(optionIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= q.options.length) {
      return { accepted: false, reason: 'Invalid option.' };
    }

    const now = Date.now();
    const elapsedMs = Math.max(0, Math.min(q.timeLimit * 1000, now - room.questionStartedAt));

    room.currentAnswers.set(player.id, {
      optionIndex: idx,
      elapsedMs,
    });
    room.lastActivityAt = now;

    // Check if all connected players have answered
    const connectedCount = this._getConnectedPlayerCount(room);
    if (connectedCount > 0 && room.currentAnswers.size >= connectedCount) {
      // Emit immediate final progress and wrap up question
      this.io.to(`host:${room.pin}`).emit('question:progress', {
        answeredCount: room.currentAnswers.size,
        totalPlayers: connectedCount,
      });
      setTimeout(() => {
        if (this.rooms.has(room.pin) && room.phase === 'question' && room.currentQuestionIndex === room.questions.indexOf(q)) {
          this.endQuestion(room.pin);
        }
      }, 250);
    } else {
      this._scheduleProgressBroadcast(room);
    }

    return { accepted: true, optionIndex: idx };
  }

  endQuestion(pin) {
    const room = this.rooms.get(pin);
    if (!room || room.phase !== 'question') return;
    this._clearRoomTimers(room);
    room.phase = 'reveal';
    room.lastActivityAt = Date.now();

    const q = room.questions[room.currentQuestionIndex];
    const distribution = new Array(q.options.length).fill(0);
    const totalMs = q.timeLimit * 1000;
    const correctSet = new Set(q.correctIndices);

    let correctResponses = 0;

    for (const player of room.players.values()) {
      const submission = room.currentAnswers.get(player.id);
      if (submission) {
        distribution[submission.optionIndex]++;
        player.totalAnswered++;
        player.lastAnswer = submission.optionIndex;

        const isCorrect = correctSet.has(submission.optionIndex);
        player.lastCorrect = isCorrect;

        if (isCorrect) {
          correctResponses++;
          player.correctCount++;
          player.streak++;
          if (player.streak > player.bestStreak) {
            player.bestStreak = player.streak;
          }

          if (q.pointsMultiplier === 0) {
            player.lastPoints = 0;
          } else {
            const speedRatio = Math.max(0, Math.min(1, 1 - submission.elapsedMs / totalMs));
            const basePoints = Math.round(1000 * (0.5 + 0.5 * speedRatio));
            const streakBonus = player.streak > 1 ? Math.min(player.streak - 1, 5) * 100 : 0;
            player.lastPoints = (basePoints + streakBonus) * q.pointsMultiplier;
            player.score += player.lastPoints;
          }
        } else {
          player.streak = 0;
          player.lastPoints = 0;
        }
      } else {
        player.lastAnswer = null;
        player.lastCorrect = false;
        player.lastPoints = 0;
        player.streak = 0;
      }
    }

    room.lastDistribution = distribution;

    // Rank everyone once (O(N log N) for 200 players = < 0.2ms)
    const ranked = this._getRankedPlayers(room);
    const rankMap = new Map();
    ranked.forEach((p, idx) => {
      rankMap.set(p.id, {
        rank: idx + 1,
        ahead: idx > 0 ? ranked[idx - 1] : null,
      });
    });

    const isLastQuestion = room.currentQuestionIndex >= room.questions.length - 1;

    // Broadcast shared reveal data to room (Host + Players)
    this.io.to(`room:${room.pin}`).emit('question:reveal', {
      index: room.currentQuestionIndex,
      total: room.questions.length,
      correctIndices: q.correctIndices,
      correctOptions: q.correctIndices.map((i) => q.options[i]),
      distribution,
      answeredCount: room.currentAnswers.size,
      correctResponses,
      totalPlayers: room.players.size,
      isLastQuestion,
    });

    // Send personalized compact score/rank summary to each connected player
    for (const player of room.players.values()) {
      if (!player.connected || !player.socketId) continue;
      const rInfo = rankMap.get(player.id);
      this.io.to(player.socketId).emit('player:result', {
        answered: player.lastAnswer !== null,
        selectedIndex: player.lastAnswer,
        correct: player.lastCorrect,
        pointsEarned: player.lastPoints,
        totalScore: player.score,
        streak: player.streak,
        rank: rInfo ? rInfo.rank : room.players.size,
        totalPlayers: room.players.size,
        aheadName: rInfo && rInfo.ahead ? rInfo.ahead.name : null,
        aheadGap: rInfo && rInfo.ahead ? Math.max(0, rInfo.ahead.score - player.score) : 0,
      });
    }
  }

  _getRankedPlayers(room) {
    return Array.from(room.players.values()).sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.correctCount !== a.correctCount) return b.correctCount - a.correctCount;
      return a.joinedAt - b.joinedAt;
    });
  }

  getLeaderboard(room, limit = 10) {
    const ranked = this._getRankedPlayers(room);
    return ranked.slice(0, limit).map((p, i) => ({
      rank: i + 1,
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      score: p.score,
      lastPoints: p.lastPoints,
      streak: p.streak,
      correctCount: p.correctCount,
      bestStreak: p.bestStreak,
    }));
  }

  _showLeaderboard(room) {
    room.phase = 'leaderboard';
    const top10 = this.getLeaderboard(room, 10);
    this.io.to(`room:${room.pin}`).emit('game:leaderboard', {
      index: room.currentQuestionIndex,
      total: room.questions.length,
      leaderboard: top10,
      totalPlayers: room.players.size,
    });
  }

  _showPodium(room) {
    this._clearRoomTimers(room);
    room.phase = 'podium';
    const ranked = this._getRankedPlayers(room);
    const podium = ranked.slice(0, 3).map((p, i) => ({
      rank: i + 1,
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      score: p.score,
      correctCount: p.correctCount,
      totalQuestions: room.questions.length,
      bestStreak: p.bestStreak,
    }));
    const top10 = this.getLeaderboard(room, 10);

    // Send host full summary including CSV-ready full standings
    this.io.to(`host:${room.pin}`).emit('game:podium', {
      title: room.title,
      totalQuestions: room.questions.length,
      totalPlayers: room.players.size,
      podium,
      leaderboard: top10,
      fullResults: ranked.map((p, i) => ({
        rank: i + 1,
        name: p.name,
        score: p.score,
        correctCount: p.correctCount,
        totalQuestions: room.questions.length,
        accuracy: room.questions.length > 0 ? Math.round((p.correctCount / room.questions.length) * 100) : 0,
        bestStreak: p.bestStreak,
      })),
    });

    // Send players podium + their final personal rank
    ranked.forEach((p, idx) => {
      if (!p.connected || !p.socketId) return;
      this.io.to(p.socketId).emit('game:podium', {
        title: room.title,
        totalQuestions: room.questions.length,
        totalPlayers: room.players.size,
        podium,
        myRank: idx + 1,
        myScore: p.score,
        myCorrect: p.correctCount,
        myBestStreak: p.bestStreak,
      });
    });
  }

  closeRoom(pin, reason = 'The host ended the quiz session.') {
    const room = this.rooms.get(pin);
    if (!room) return;
    this._clearRoomTimers(room);

    this.io.to(`room:${pin}`).emit('room:closed', { reason });
    this.socketIndex.delete(room.hostSocketId);
    for (const p of room.players.values()) {
      if (p.socketId) this.socketIndex.delete(p.socketId);
    }
    this.rooms.delete(pin);
  }

  handleDisconnect(socket) {
    const entry = this.socketIndex.get(socket.id);
    if (!entry) return;
    this.socketIndex.delete(socket.id);

    const room = this.rooms.get(entry.pin);
    if (!room) return;

    if (entry.role === 'player') {
      const player = room.players.get(entry.playerId);
      if (player) {
        if (room.phase === 'lobby') {
          // Remove from lobby if they leave before the game starts
          room.players.delete(entry.playerId);
        } else {
          // Keep their score in active game so they can reconnect
          player.connected = false;
          player.socketId = null;
        }
        this._scheduleLobbyBroadcast(room);
      }
    } else if (entry.role === 'host') {
      // Keep room briefly in case of transient host reconnect; notified via idle cleanup if never returns
      room.lastActivityAt = Date.now();
    }
  }

  _requireHostRoom(hostSocket) {
    const entry = this.socketIndex.get(hostSocket.id);
    if (!entry || entry.role !== 'host') {
      throw new Error('Only the room host can perform this action.');
    }
    const room = this.rooms.get(entry.pin);
    if (!room) {
      throw new Error('Room not found.');
    }
    return room;
  }

  cleanupStaleRooms() {
    const now = Date.now();
    for (const [pin, room] of this.rooms.entries()) {
      if (now - room.lastActivityAt > ROOM_IDLE_TTL_MS) {
        this.closeRoom(pin, 'Room expired due to inactivity.');
      }
    }
  }
}

module.exports = {
  GameManager,
  normalizeQuestions,
};
