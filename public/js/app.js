/**
 * QuizPulse Main Client Controller
 * Coordinates Socket.IO real-time sync for Host and Player roles,
 * QR Code generation & fullscreen modal, countdown timers, audio triggers,
 * CSV results export, and seamless reconnection.
 */

(function () {
  const SHAPES = ['▲', '◆', '●', '■'];
  const AVATARS = ['⚡', '🦊', '🚀', '🦉', '🐼', '🔥', '🎯', '🦁', '🐙', '🌟', '🎸', '🧠'];

  function formatPin(pin) {
    const clean = String(pin || '').replace(/\D/g, '');
    if (clean.length === 6) {
      return `${clean.slice(0, 3)} ${clean.slice(3)}`;
    }
    return clean;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  class QuizPulseApp {
    constructor() {
      this.socket = null;
      this.role = null; // null | 'host' | 'player'
      this.pin = null;
      this.hostToken = null;
      this.playerId = null;
      this.playerName = '';
      this.playerAvatar = AVATARS[0];
      this.playerScore = 0;
      this.locked = false;
      this.joinUrl = '';
      this.currentQuestion = null;
      this.lastFullResults = [];
      this.currentQuizTitle = '';

      this.timerInterval = null;
      this.lastTickSecond = -1;
      this.toastTimer = null;
    }

    init() {
      this._cacheDom();
      this._renderAvatarPicker();
      this._bindUIEvents();
      this._connectSocket();
      window.QuizStudio.init();

      // Check ?pin=XXXXXX from QR code scan
      const params = new URLSearchParams(window.location.search);
      const urlPin = (params.get('pin') || '').replace(/\D/g, '').slice(0, 6);
      if (urlPin) {
        this.elJoinPin.value = formatPin(urlPin);
        this.elJoinName.focus();
        this.showToast(`Game PIN ${formatPin(urlPin)} loaded from QR code!`);
      }

      // Unlock Web Audio on first user interaction
      const unlockOnce = () => {
        window.QuizAudio.unlock();
        window.removeEventListener('pointerdown', unlockOnce);
        window.removeEventListener('keydown', unlockOnce);
      };
      window.addEventListener('pointerdown', unlockOnce);
      window.addEventListener('keydown', unlockOnce);
    }

    _cacheDom() {
      this.elViewHome = document.getElementById('view-home');
      this.elViewStudio = document.getElementById('view-studio');
      this.elViewHost = document.getElementById('view-host');
      this.elViewPlayer = document.getElementById('view-player');

      // Top bar
      this.elBrandHome = document.getElementById('btn-brand-home');
      this.elTopbarPinChip = document.getElementById('topbar-pin-chip');
      this.elTopbarPinValue = document.getElementById('topbar-pin-value');
      this.elExitSession = document.getElementById('btn-exit-session');

      // Audio widget
      this.elAudioToggle = document.getElementById('btn-audio-toggle');
      this.elAudioTheme = document.getElementById('select-audio-theme');
      this.elAudioVolume = document.getElementById('input-audio-volume');

      // Home
      this.elOpenStudio = document.getElementById('btn-open-studio');
      this.elOpenEditorDirect = document.getElementById('btn-open-editor-direct');
      this.elFormJoin = document.getElementById('form-join');
      this.elJoinPin = document.getElementById('input-join-pin');
      this.elJoinName = document.getElementById('input-join-name');
      this.elAvatarPicker = document.getElementById('avatar-picker');
      this.elJoinError = document.getElementById('join-error');
      this.elJoinSubmit = document.getElementById('btn-join-submit');

      // Host stages
      this.elHostLobby = document.getElementById('host-stage-lobby');
      this.elHostIntro = document.getElementById('host-stage-intro');
      this.elHostQuestion = document.getElementById('host-stage-question');
      this.elHostLeaderboard = document.getElementById('host-stage-leaderboard');
      this.elHostPodium = document.getElementById('host-stage-podium');

      this.elHostQuizTitle = document.getElementById('host-quiz-title');
      this.elHostJoinUrl = document.getElementById('host-join-url');
      this.elHostPinDisplay = document.getElementById('host-pin-display');
      this.elHostQrSvg = document.getElementById('host-qr-svg');
      this.elExpandQrBtn = document.getElementById('btn-expand-qr');
      this.elCopyLinkBtn = document.getElementById('btn-copy-link');
      this.elToggleLockBtn = document.getElementById('btn-toggle-lock');
      this.elStartGameBtn = document.getElementById('btn-start-game');
      this.elHostPlayerCount = document.getElementById('host-player-count');
      this.elHostMaxPlayers = document.getElementById('host-max-players');
      this.elHostPlayersGrid = document.getElementById('host-players-grid');

      this.elHostIntroCounter = document.getElementById('host-intro-counter');
      this.elHostIntroMult = document.getElementById('host-intro-multiplier');
      this.elHostIntroText = document.getElementById('host-intro-text');
      this.elHostIntroBar = document.getElementById('host-intro-bar');

      this.elHostQStep = document.getElementById('host-q-step');
      this.elHostQMult = document.getElementById('host-q-multiplier');
      this.elHostTimerCircle = document.getElementById('host-timer-circle');
      this.elHostAnsweredCount = document.getElementById('host-answered-count');
      this.elHostSkipBtn = document.getElementById('btn-host-skip');
      this.elHostNextRevealBtn = document.getElementById('btn-host-next-from-reveal');
      this.elHostQTimerBar = document.getElementById('host-q-timer-bar');
      this.elHostQText = document.getElementById('host-q-text');
      this.elHostRevealChart = document.getElementById('host-reveal-chart');
      this.elHostRevealSummary = document.getElementById('host-reveal-summary');
      this.elHostRevealBars = document.getElementById('host-reveal-bars');
      this.elHostAnswersGrid = document.getElementById('host-answers-grid');

      this.elHostLbSubtitle = document.getElementById('host-lb-subtitle');
      this.elHostNextLbBtn = document.getElementById('btn-host-next-from-lb');
      this.elHostLbList = document.getElementById('host-leaderboard-list');

      this.elHostPodiumTitle = document.getElementById('host-podium-title');
      this.elHostPodiumSubtitle = document.getElementById('host-podium-subtitle');
      this.elHostPodiumColumns = document.getElementById('host-podium-columns');
      this.elHostPodiumLb = document.getElementById('host-podium-leaderboard');
      this.elHostPlayAgainBtn = document.getElementById('btn-host-play-again');
      this.elExportCsvBtn = document.getElementById('btn-export-csv');
      this.elHostBackStudioBtn = document.getElementById('btn-host-back-studio');

      // Player stages
      this.elPlayerHudId = document.getElementById('player-hud-identity');
      this.elPlayerHudScore = document.getElementById('player-hud-score');
      this.elPlayerLobby = document.getElementById('player-stage-lobby');
      this.elPlayerIntro = document.getElementById('player-stage-intro');
      this.elPlayerQuestion = document.getElementById('player-stage-question');
      this.elPlayerResult = document.getElementById('player-stage-result');
      this.elPlayerPodium = document.getElementById('player-stage-podium');

      this.elPlayerLobbyAvatar = document.getElementById('player-lobby-avatar');
      this.elPlayerLobbyName = document.getElementById('player-lobby-name');
      this.elPlayerLobbyQuiz = document.getElementById('player-lobby-quiz');
      this.elPlayerLobbyCount = document.getElementById('player-lobby-count');

      this.elPlayerIntroCounter = document.getElementById('player-intro-counter');
      this.elPlayerIntroText = document.getElementById('player-intro-text');

      this.elPlayerQStep = document.getElementById('player-q-step');
      this.elPlayerQText = document.getElementById('player-q-text');
      this.elPlayerQTimerBar = document.getElementById('player-q-timer-bar');
      this.elPlayerAnswersPad = document.getElementById('player-answers-pad');
      this.elPlayerLockedBox = document.getElementById('player-locked-box');

      this.elPlayerResultCard = document.getElementById('player-result-card');
      this.elPlayerResultEmoji = document.getElementById('player-result-emoji');
      this.elPlayerResultHeading = document.getElementById('player-result-heading');
      this.elPlayerResultPoints = document.getElementById('player-result-points');
      this.elPlayerResultDetail = document.getElementById('player-result-detail');
      this.elPlayerResultRank = document.getElementById('player-result-rank');

      this.elPlayerPodiumRank = document.getElementById('player-podium-rank');
      this.elPlayerPodiumScore = document.getElementById('player-podium-score');
      this.elPlayerPodiumStats = document.getElementById('player-podium-stats');
      this.elPlayerPodiumWinners = document.getElementById('player-podium-winners');
      this.elPlayerLeaveBtn = document.getElementById('btn-player-leave');

      // QR Modal & Toast
      this.elQrModal = document.getElementById('qr-modal');
      this.elModalQrSvg = document.getElementById('modal-qr-svg');
      this.elModalQrPin = document.getElementById('modal-qr-pin');
      this.elModalQrUrl = document.getElementById('modal-qr-url');
      this.elCloseQrModal = document.getElementById('btn-close-qr-modal');
      this.elToast = document.getElementById('toast-banner');
    }

    _renderAvatarPicker() {
      this.elAvatarPicker.innerHTML = '';
      AVATARS.forEach((emoji, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `avatar-option${idx === 0 ? ' is-selected' : ''}`;
        btn.textContent = emoji;
        btn.setAttribute('aria-label', `Avatar ${emoji}`);
        btn.addEventListener('click', () => {
          this.playerAvatar = emoji;
          this.elAvatarPicker.querySelectorAll('.avatar-option').forEach((el) => el.classList.remove('is-selected'));
          btn.classList.add('is-selected');
        });
        this.elAvatarPicker.appendChild(btn);
      });
    }

    _bindUIEvents() {
      this.elBrandHome.addEventListener('click', () => {
        if (this.role === 'host' || this.role === 'player') {
          this._leaveSession();
        } else {
          this.showView('home');
        }
      });

      this.elOpenStudio.addEventListener('click', () => {
        window.QuizAudio.unlock();
        window.QuizStudio.switchTab('topics');
        this.showView('studio');
      });

      this.elOpenEditorDirect.addEventListener('click', () => {
        window.QuizAudio.unlock();
        window.QuizStudio.switchTab('editor');
        this.showView('studio');
      });

      this.elExitSession.addEventListener('click', () => this._leaveSession());

      // Audio controls
      this.elAudioToggle.addEventListener('click', () => {
        const next = !window.QuizAudio.enabled;
        window.QuizAudio.setEnabled(next);
        this.elAudioToggle.classList.toggle('is-playing', next);
        this.elAudioToggle.textContent = next ? '🔊' : '🔇';
        this.elAudioToggle.setAttribute('aria-pressed', String(next));
      });

      this.elAudioTheme.addEventListener('change', () => {
        window.QuizAudio.unlock();
        window.QuizAudio.setTheme(this.elAudioTheme.value);
      });

      this.elAudioVolume.addEventListener('input', () => {
        window.QuizAudio.setVolume(Number(this.elAudioVolume.value));
      });

      // PIN formatting on type
      this.elJoinPin.addEventListener('input', () => {
        const digits = this.elJoinPin.value.replace(/\D/g, '').slice(0, 6);
        this.elJoinPin.value = digits.length > 3 ? `${digits.slice(0, 3)} ${digits.slice(3)}` : digits;
      });

      // Player Join submit
      this.elFormJoin.addEventListener('submit', (e) => {
        e.preventDefault();
        this._handlePlayerJoin();
      });

      // Host controls
      this.elStartGameBtn.addEventListener('click', () => {
        window.QuizAudio.unlock();
        this.socket.emit('host:start', {}, (res) => {
          if (!res?.ok) this.showToast(res?.error || 'Could not start quiz.');
        });
      });

      this.elToggleLockBtn.addEventListener('click', () => {
        this.socket.emit('host:lock', { locked: !this.locked }, (res) => {
          if (res?.ok) {
            this.locked = res.locked;
            this.elToggleLockBtn.textContent = this.locked ? 'Unlock Room' : 'Lock Room';
            this.showToast(this.locked ? 'Room locked against new joins.' : 'Room unlocked.');
          }
        });
      });

      this.elCopyLinkBtn.addEventListener('click', async () => {
        if (!this.joinUrl) return;
        try {
          await navigator.clipboard.writeText(this.joinUrl);
          this.showToast('Join link copied to clipboard!');
        } catch (_err) {
          this.showToast(this.joinUrl);
        }
      });

      this.elExpandQrBtn.addEventListener('click', () => {
        this.elQrModal.hidden = false;
      });

      this.elCloseQrModal.addEventListener('click', () => {
        this.elQrModal.hidden = true;
      });

      this.elQrModal.addEventListener('click', (e) => {
        if (e.target === this.elQrModal) this.elQrModal.hidden = true;
      });

      this.elHostSkipBtn.addEventListener('click', () => {
        this.socket.emit('host:next');
      });

      this.elHostNextRevealBtn.addEventListener('click', () => {
        this.socket.emit('host:next');
      });

      this.elHostNextLbBtn.addEventListener('click', () => {
        this.socket.emit('host:next');
      });

      this.elHostPlayAgainBtn.addEventListener('click', () => {
        this.socket.emit('host:play-again', {}, (res) => {
          if (res?.ok) {
            this._showHostStage('lobby');
            window.QuizAudio.setMode('lobby');
            this.showToast('Scores reset! Ready for another round.');
          }
        });
      });

      this.elExportCsvBtn.addEventListener('click', () => this._exportResultsCsv());

      this.elHostBackStudioBtn.addEventListener('click', () => {
        this._leaveSession('studio');
      });

      this.elPlayerLeaveBtn.addEventListener('click', () => {
        this._leaveSession('home');
      });
    }

    _connectSocket() {
      this.socket = io({
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionDelay: 600,
      });

      this.socket.on('connect', () => {
        // Attempt graceful reconnect if we were mid-game
        if (this.role === 'host' && this.pin && this.hostToken) {
          this.socket.emit('host:reconnect', { pin: this.pin, hostToken: this.hostToken }, (res) => {
            if (res?.ok) {
              this._renderLobbyPlayers(res.players || [], res.playerCount, res.maxPlayers);
            }
          });
        } else if (this.role === 'player' && this.pin && this.playerId) {
          this.socket.emit(
            'player:join',
            { pin: this.pin, name: this.playerName, avatar: this.playerAvatar, playerId: this.playerId },
            () => {}
          );
        }
      });

      // --- Shared & Host Socket Listeners ---
      this.socket.on('lobby:update', (data) => {
        if (this.role !== 'host') return;
        this._renderLobbyPlayers(data.players || [], data.playerCount, data.maxPlayers);
        if (data.latestJoin) {
          window.QuizAudio.playJoinPop();
        }
      });

      this.socket.on('room:count', (data) => {
        if (this.role === 'player') {
          this.elPlayerLobbyCount.textContent = `${data.playerCount} / ${data.maxPlayers} players in lobby • Waiting for host...`;
        }
      });

      this.socket.on('question:intro', (data) => {
        this._clearTimer();
        if (this.role === 'host') {
          this._showHostStage('intro');
          this.elHostIntroCounter.textContent = `Question ${data.index + 1} of ${data.total}`;
          this.elHostIntroText.textContent = data.text;
          this.elHostIntroMult.hidden = data.pointsMultiplier !== 2;
          this.elHostIntroMult.textContent =
            data.pointsMultiplier === 2 ? '2x DOUBLE POINTS' : '';

          // Animate progress bar
          this.elHostIntroBar.style.transition = 'none';
          this.elHostIntroBar.style.transform = 'scaleX(1)';
          requestAnimationFrame(() => {
            this.elHostIntroBar.style.transition = `transform ${data.introDurationMs}ms linear`;
            this.elHostIntroBar.style.transform = 'scaleX(0)';
          });

          window.QuizAudio.setMode('lobby');
          window.QuizAudio.playTick(false);
        } else if (this.role === 'player') {
          this._showPlayerStage('intro');
          this.elPlayerIntroCounter.textContent = `Question ${data.index + 1} of ${data.total}`;
          this.elPlayerIntroText.textContent = data.text;
        }
      });

      this.socket.on('question:start', (data) => {
        this.currentQuestion = data;
        this._clearTimer();
        this.lastTickSecond = -1;

        if (this.role === 'host') {
          this._showHostStage('question');
          this.elHostRevealChart.hidden = true;
          this.elHostSkipBtn.hidden = false;
          this.elHostNextRevealBtn.hidden = true;

          this.elHostQStep.textContent = `Q${data.index + 1} / ${data.total}`;
          this.elHostQMult.hidden = data.pointsMultiplier !== 2;
          this.elHostQText.textContent = data.text;
          this.elHostAnsweredCount.textContent = `0 / ${data.totalPlayers || 0}`;

          this._renderHostAnswers(data.options, null);
          this._startCountdown(data.durationMs, true);
          window.QuizAudio.setMode('question');
        } else if (this.role === 'player') {
          this._showPlayerStage('question');
          this.elPlayerLockedBox.hidden = true;
          this.elPlayerAnswersPad.hidden = false;
          this.elPlayerQStep.textContent = `Question ${data.index + 1} of ${data.total}`;
          this.elPlayerQText.textContent = data.text;
          this._renderPlayerPad(data.options);
          this._startCountdown(data.durationMs, false);
        }
      });

      this.socket.on('question:progress', (data) => {
        if (this.role === 'host') {
          this.elHostAnsweredCount.textContent = `${data.answeredCount} / ${data.totalPlayers}`;
        }
      });

      this.socket.on('question:reveal', (data) => {
        this._clearTimer();
        if (this.role === 'host') {
          this.elHostTimerCircle.classList.remove('is-urgent');
          this.elHostTimerCircle.textContent = '0';
          this.elHostQTimerBar.style.width = '0%';
          this.elHostSkipBtn.hidden = true;
          this.elHostNextRevealBtn.hidden = false;
          this.elHostNextRevealBtn.textContent = data.isLastQuestion
            ? 'Reveal Final Podium →'
            : 'Next: Leaderboard →';

          const opts = this.currentQuestion?.options || [];
          this._renderHostAnswers(opts, data.correctIndices);
          this._renderRevealChart(opts, data.distribution, data.correctIndices, data.correctResponses, data.answeredCount);

          window.QuizAudio.setMode('idle');
          window.QuizAudio.playReveal();
        }
      });

      this.socket.on('player:result', (data) => {
        if (this.role !== 'player') return;
        this._clearTimer();
        this.playerScore = data.totalScore;
        this.elPlayerHudScore.textContent = `${data.totalScore.toLocaleString()} pts`;

        this._showPlayerStage('result');
        this.elPlayerResultCard.classList.remove('is-correct', 'is-wrong');

        if (data.correct) {
          this.elPlayerResultCard.classList.add('is-correct');
          this.elPlayerResultEmoji.textContent = data.streak >= 3 ? '🔥' : '🎉';
          this.elPlayerResultHeading.textContent =
            data.streak >= 2 ? `Correct! ${data.streak}x Streak` : 'Correct!';
          this.elPlayerResultPoints.textContent = `+${data.pointsEarned.toLocaleString()} pts`;
          this.elPlayerResultDetail.textContent = 'Lightning reflexes! Keep the momentum going.';
          window.QuizAudio.playCorrect();
        } else {
          this.elPlayerResultCard.classList.add('is-wrong');
          this.elPlayerResultEmoji.textContent = data.answered ? '😅' : '⏱️';
          this.elPlayerResultHeading.textContent = data.answered ? 'Not quite!' : "Time's up!";
          this.elPlayerResultPoints.textContent = '+0 pts';
          this.elPlayerResultDetail.textContent = 'Shake it off — the next question is up soon.';
          window.QuizAudio.playWrong();
        }

        const aheadText =
          data.aheadName && data.aheadGap > 0
            ? ` • ${data.aheadGap.toLocaleString()} pts behind ${data.aheadName}`
            : data.rank === 1
            ? ' • You are in 1st place!'
            : '';
        this.elPlayerResultRank.textContent = `Rank #${data.rank} of ${data.totalPlayers}${aheadText}`;
      });

      this.socket.on('game:leaderboard', (data) => {
        if (this.role === 'host') {
          this._showHostStage('leaderboard');
          this.elHostLbSubtitle.textContent = `After Question ${data.index + 1} of ${data.total} • ${data.totalPlayers} players`;
          this._renderLeaderboardList(this.elHostLbList, data.leaderboard || []);
          window.QuizAudio.playLeaderboard();
        }
      });

      this.socket.on('game:podium', (data) => {
        this._clearTimer();
        if (this.role === 'host') {
          this.lastFullResults = data.fullResults || [];
          this._showHostStage('podium');
          this.elHostPodiumTitle.textContent = data.title || 'Final Podium';
          this.elHostPodiumSubtitle.textContent = `${data.totalPlayers} players • ${data.totalQuestions} questions completed`;
          this._renderPodiumColumns(data.podium || []);
          this._renderLeaderboardList(this.elHostPodiumLb, data.leaderboard || []);
          window.QuizAudio.setMode('idle');
          window.QuizAudio.playPodiumFanfare();
          window.QuizConfetti.burst(160);
        } else if (this.role === 'player') {
          this._showPlayerStage('podium');
          this.elPlayerPodiumRank.textContent = `You finished #${data.myRank} of ${data.totalPlayers}!`;
          this.elPlayerPodiumScore.textContent = `${(data.myScore || 0).toLocaleString()} pts`;
          this.elPlayerPodiumStats.textContent = `${data.myCorrect || 0} / ${data.totalQuestions} correct • Best streak: ${data.myBestStreak || 0}`;
          this._renderLeaderboardList(this.elPlayerPodiumWinners, data.podium || []);
          if (data.myRank <= 3) {
            window.QuizConfetti.burst(120);
            window.QuizAudio.playPodiumFanfare();
          }
        }
      });

      this.socket.on('game:reset', (data) => {
        if (this.role === 'player') {
          this.playerScore = 0;
          this.elPlayerHudScore.textContent = '0 pts';
          this._showPlayerStage('lobby');
          this.elPlayerLobbyQuiz.textContent = data.title;
          this.elPlayerLobbyCount.textContent = `${data.playerCount} / ${data.maxPlayers} players in lobby • Ready for rematch!`;
        }
      });

      this.socket.on('player:kicked', (data) => {
        this.showToast(data.message || 'Removed from room.');
        this._leaveSession('home');
      });

      this.socket.on('room:closed', (data) => {
        this.showToast(data.reason || 'Room closed.');
        this._leaveSession('home');
      });
    }

    // =========================================================================
    // Host Actions
    // =========================================================================
    async launchHostedQuiz(quizPayload) {
      window.QuizAudio.unlock();
      const payloadWithOrigin = {
        ...quizPayload,
        origin: window.location.origin,
      };
      this.socket.emit('host:create', payloadWithOrigin, async (res) => {
        if (!res?.ok) {
          this.showToast(res?.error || 'Could not create game room.');
          return;
        }

        this.role = 'host';
        this.pin = res.pin;
        this.hostToken = res.hostToken;
        this.locked = false;
        this.currentQuizTitle = res.title;
        this.lastFullResults = [];

        const qLabel = res.questionCount === 1 ? 'Question' : 'Questions';
        this.elHostQuizTitle.textContent = `${res.title} (${res.questionCount} ${qLabel})`;
        this.elHostPinDisplay.textContent = formatPin(res.pin);
        this.elTopbarPinValue.textContent = formatPin(res.pin);
        this.elTopbarPinChip.hidden = false;
        this.elExitSession.hidden = false;
        this.elToggleLockBtn.textContent = 'Lock Room';

        // Always populate join URL & QR modal immediately
        this.joinUrl = res.joinUrl || `${window.location.origin}/?pin=${res.pin}`;
        this.elHostJoinUrl.textContent = this.joinUrl;
        this.elModalQrPin.textContent = formatPin(res.pin);
        this.elModalQrUrl.textContent = this.joinUrl;

        if (res.qrSvg) {
          this.elHostQrSvg.innerHTML = res.qrSvg;
          this.elModalQrSvg.innerHTML = res.qrSvg;
        } else {
          await this._loadQrCode(res.pin);
        }

        this._renderLobbyPlayers([], 0, res.maxPlayers);
        this.showView('host');
        this._showHostStage('lobby');
        window.QuizAudio.setMode('lobby');
      });
    }

    async _loadQrCode(pin) {
      try {
        const base = window.location.origin;
        const res = await fetch(`/api/qr?pin=${encodeURIComponent(pin)}&base=${encodeURIComponent(base)}`);
        if (!res.ok) throw new Error('QR fetch failed');
        const data = await res.json();
        this.joinUrl = data.joinUrl || `${base}/?pin=${pin}`;
        this.elHostJoinUrl.textContent = this.joinUrl;
        this.elHostQrSvg.innerHTML = data.svg || '';
        this.elModalQrSvg.innerHTML = data.svg || '';
        this.elModalQrPin.textContent = formatPin(pin);
        this.elModalQrUrl.textContent = this.joinUrl;
      } catch (_err) {
        this.joinUrl = `${window.location.origin}/?pin=${pin}`;
        this.elHostJoinUrl.textContent = this.joinUrl;
        this.elModalQrPin.textContent = formatPin(pin);
        this.elModalQrUrl.textContent = this.joinUrl;
      }
    }

    _renderLobbyPlayers(players, count, maxPlayers) {
      this.elHostPlayerCount.textContent = String(count);
      this.elHostMaxPlayers.textContent = `/ ${maxPlayers} Players Joined`;

      // Auto-compact grid nicely when 40-200 players fill the auditorium
      this.elHostPlayersGrid.classList.toggle('is-dense', count >= 40);

      if (!players || players.length === 0) {
        this.elHostPlayersGrid.innerHTML =
          '<div class="lobby-empty">Waiting for players to scan the QR code or enter the Game PIN...</div>';
        return;
      }

      const frag = document.createDocumentFragment();
      players.forEach((p) => {
        const chip = document.createElement('div');
        chip.className = 'player-chip';
        chip.innerHTML = `
          <span>${escapeHtml(p.avatar)}</span>
          <span>${escapeHtml(p.name)}</span>
          <button type="button" class="chip-kick-btn" title="Remove ${escapeHtml(p.name)}" aria-label="Remove ${escapeHtml(p.name)}">×</button>
        `;
        chip.querySelector('.chip-kick-btn').addEventListener('click', () => {
          this.socket.emit('host:kick', { playerId: p.id });
        });
        frag.appendChild(chip);
      });

      this.elHostPlayersGrid.innerHTML = '';
      this.elHostPlayersGrid.appendChild(frag);
    }

    _renderHostAnswers(options, correctIndices) {
      this.elHostAnswersGrid.innerHTML = '';
      const isReveal = Array.isArray(correctIndices);
      const correctSet = new Set(correctIndices || []);

      options.forEach((optText, idx) => {
        const tile = document.createElement('div');
        let stateClass = '';
        if (isReveal) {
          stateClass = correctSet.has(idx) ? ' is-correct-reveal' : ' is-dimmed';
        }
        tile.className = `answer-tile tile-${idx}${stateClass}`;
        tile.innerHTML = `
          <span class="tile-shape">${SHAPES[idx]}</span>
          <span class="tile-text">${escapeHtml(optText)}</span>
          ${isReveal && correctSet.has(idx) ? '<span class="tile-check">✓</span>' : ''}
        `;
        this.elHostAnswersGrid.appendChild(tile);
      });
    }

    _renderRevealChart(options, distribution, correctIndices, correctResponses, answeredCount) {
      this.elHostRevealChart.hidden = false;
      const pct = answeredCount > 0 ? Math.round((correctResponses / answeredCount) * 100) : 0;
      this.elHostRevealSummary.textContent = `${correctResponses} of ${answeredCount} answered correctly (${pct}%)`;

      const maxCount = Math.max(1, ...distribution);
      const correctSet = new Set(correctIndices);
      this.elHostRevealBars.innerHTML = '';

      options.forEach((_opt, idx) => {
        const count = distribution[idx] || 0;
        const heightPct = Math.max(10, Math.round((count / maxCount) * 100));
        const isCorrect = correctSet.has(idx);

        const col = document.createElement('div');
        col.className = 'reveal-bar-col';
        col.innerHTML = `
          <div class="reveal-bar-count">${count}</div>
          <div class="reveal-bar-fill bar-${idx}${isCorrect ? '' : ' is-dim'}" style="height:${heightPct}%"></div>
          <div class="reveal-bar-label">${SHAPES[idx]} ${isCorrect ? '✓' : ''}</div>
        `;
        this.elHostRevealBars.appendChild(col);
      });
    }

    _renderLeaderboardList(container, list) {
      container.innerHTML = '';
      if (!list || list.length === 0) {
        container.innerHTML = '<div class="lobby-empty">No scores recorded yet.</div>';
        return;
      }

      list.forEach((p) => {
        const row = document.createElement('div');
        row.className = `lb-row${p.rank === 1 ? ' rank-1' : ''}`;
        const medal = p.rank === 1 ? '🥇' : p.rank === 2 ? '🥈' : p.rank === 3 ? '🥉' : `#${p.rank}`;
        row.innerHTML = `
          <span class="lb-rank">${medal}</span>
          <span class="lb-avatar">${escapeHtml(p.avatar)}</span>
          <span class="lb-name">${escapeHtml(p.name)}</span>
          ${p.streak >= 2 ? `<span class="lb-streak">🔥 ${p.streak}</span>` : ''}
          ${p.lastPoints > 0 ? `<span class="lb-delta">+${p.lastPoints}</span>` : ''}
          <span class="lb-score">${p.score.toLocaleString()}</span>
        `;
        container.appendChild(row);
      });
    }

    _renderPodiumColumns(podium) {
      this.elHostPodiumColumns.innerHTML = '';
      // Display order: 2nd (left), 1st (center), 3rd (right)
      const order = [podium[1], podium[0], podium[2]];
      const labels = ['2nd', '1st', '3rd'];
      const classes = ['place-2', 'place-1', 'place-3'];

      order.forEach((winner, idx) => {
        const col = document.createElement('div');
        col.className = `podium-col ${classes[idx]}`;
        if (!winner) {
          col.innerHTML = `
            <div class="podium-avatar" style="opacity:0.25;">—</div>
            <div class="podium-name" style="opacity:0.4;">Open Spot</div>
            <div class="podium-pts">0 pts</div>
            <div class="podium-block">${labels[idx]}</div>
          `;
        } else {
          col.innerHTML = `
            <div class="podium-avatar">${escapeHtml(winner.avatar)}</div>
            <div class="podium-name">${escapeHtml(winner.name)}</div>
            <div class="podium-pts">${winner.score.toLocaleString()} pts</div>
            <div class="podium-block">
              <span>${labels[idx]}</span>
              <span class="podium-accuracy">${winner.correctCount}/${winner.totalQuestions} correct</span>
            </div>
          `;
        }
        this.elHostPodiumColumns.appendChild(col);
      });
    }

    _exportResultsCsv() {
      if (!this.lastFullResults || this.lastFullResults.length === 0) {
        this.showToast('No player results to export.');
        return;
      }
      const header = ['Rank', 'Player', 'Score', 'Correct', 'Total Questions', 'Accuracy %', 'Best Streak'];
      const rows = this.lastFullResults.map((r) => [
        r.rank,
        `"${String(r.name).replace(/"/g, '""')}"`,
        r.score,
        r.correctCount,
        r.totalQuestions,
        r.accuracy,
        r.bestStreak,
      ]);
      const csv = [header.join(','), ...rows.map((row) => row.join(','))].join('\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const slug = (this.currentQuizTitle || 'quizpulse').toLowerCase().replace(/[^a-z0-9]+/g, '-');
      a.download = `${slug}-results.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      this.showToast('Exported full player standings as CSV!');
    }

    // =========================================================================
    // Player Actions
    // =========================================================================
    _handlePlayerJoin() {
      window.QuizAudio.unlock();
      const pin = this.elJoinPin.value.replace(/\D/g, '');
      const name = this.elJoinName.value.trim();

      if (pin.length !== 6) {
        this._showJoinError('Please enter a valid 6-digit Game PIN.');
        return;
      }
      if (!name) {
        this._showJoinError('Please enter your nickname.');
        return;
      }

      this._showJoinError('');
      this.elJoinSubmit.disabled = true;

      const savedPlayerId = sessionStorage.getItem(`qp_player_${pin}`) || undefined;

      this.socket.emit(
        'player:join',
        { pin, name, avatar: this.playerAvatar, playerId: savedPlayerId },
        (res) => {
          this.elJoinSubmit.disabled = false;
          if (!res?.ok) {
            this._showJoinError(res?.error || 'Unable to join game.');
            return;
          }

          this.role = 'player';
          this.pin = res.pin;
          this.playerId = res.playerId;
          this.playerName = res.name;
          this.playerAvatar = res.avatar;
          this.playerScore = res.score || 0;
          sessionStorage.setItem(`qp_player_${res.pin}`, res.playerId);

          this.elTopbarPinValue.textContent = formatPin(res.pin);
          this.elTopbarPinChip.hidden = false;
          this.elExitSession.hidden = false;

          this.elPlayerHudId.textContent = `${res.avatar} ${res.name}`;
          this.elPlayerHudScore.textContent = `${this.playerScore.toLocaleString()} pts`;

          this.elPlayerLobbyAvatar.textContent = res.avatar;
          this.elPlayerLobbyName.textContent = `You're in, ${res.name}!`;
          this.elPlayerLobbyQuiz.textContent = res.title;
          this.elPlayerLobbyCount.textContent = `${res.playerCount} / ${res.maxPlayers} players in lobby • Waiting for host...`;

          this.showView('player');

          if (res.phase === 'question' && res.question && !res.hasAnswered) {
            this._showPlayerStage('question');
            this.elPlayerLockedBox.hidden = true;
            this.elPlayerAnswersPad.hidden = false;
            this.elPlayerQStep.textContent = `Question ${res.question.index + 1} of ${res.question.total}`;
            this.elPlayerQText.textContent = res.question.text;
            this._renderPlayerPad(res.question.options);
            this._startCountdown(res.remainingMs || res.question.timeLimit * 1000, false);
          } else if (res.phase === 'question' && res.hasAnswered) {
            this._showPlayerStage('question');
            this.elPlayerAnswersPad.hidden = true;
            this.elPlayerLockedBox.hidden = false;
          } else {
            this._showPlayerStage('lobby');
          }

          window.QuizAudio.playJoinPop();
        }
      );
    }

    _renderPlayerPad(options) {
      this.elPlayerAnswersPad.innerHTML = '';
      options.forEach((optText, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `answer-tile tile-${idx} is-clickable`;
        btn.innerHTML = `
          <span class="tile-shape">${SHAPES[idx]}</span>
          <span class="tile-text">${escapeHtml(optText)}</span>
        `;
        btn.addEventListener('click', () => {
          this._submitPlayerAnswer(idx);
        });
        this.elPlayerAnswersPad.appendChild(btn);
      });
    }

    _submitPlayerAnswer(optionIndex) {
      this.elPlayerAnswersPad.querySelectorAll('button').forEach((b) => (b.disabled = true));
      this.socket.emit('player:answer', { optionIndex }, (res) => {
        if (res?.accepted) {
          this.elPlayerAnswersPad.hidden = true;
          this.elPlayerLockedBox.hidden = false;
          window.QuizAudio.playTick(false);
        } else {
          this.showToast(res?.reason || 'Answer could not be submitted.');
        }
      });
    }

    // =========================================================================
    // Timers, View Switching & Utilities
    // =========================================================================
    _startCountdown(durationMs, isHost) {
      this._clearTimer();
      const start = Date.now();
      const end = start + durationMs;

      const tick = () => {
        const remaining = Math.max(0, end - Date.now());
        const pct = durationMs > 0 ? (remaining / durationMs) * 100 : 0;
        const sec = Math.ceil(remaining / 1000);

        if (isHost) {
          this.elHostQTimerBar.style.width = `${pct}%`;
          this.elHostTimerCircle.textContent = String(sec);
          const urgent = sec <= 5 && sec > 0;
          this.elHostTimerCircle.classList.toggle('is-urgent', urgent);

          if (urgent && sec !== this.lastTickSecond) {
            this.lastTickSecond = sec;
            window.QuizAudio.setMode('urgent');
            window.QuizAudio.playTick(sec === 1);
          }
        } else {
          this.elPlayerQTimerBar.style.width = `${pct}%`;
        }

        if (remaining <= 0) {
          this._clearTimer();
        }
      };

      tick();
      this.timerInterval = setInterval(tick, 100);
    }

    _clearTimer() {
      if (this.timerInterval) {
        clearInterval(this.timerInterval);
        this.timerInterval = null;
      }
    }

    _leaveSession(targetView = 'home') {
      this._clearTimer();
      window.QuizAudio.setMode('idle');

      if (this.role === 'host') {
        this.socket.emit('host:close');
      } else if (this.role === 'player') {
        if (this.pin) sessionStorage.removeItem(`qp_player_${this.pin}`);
        // Reconnect socket cleanly to leave server rooms
        this.socket.disconnect();
        this.socket.connect();
      }

      this.role = null;
      this.pin = null;
      this.hostToken = null;
      this.playerId = null;
      this.elTopbarPinChip.hidden = true;
      this.elExitSession.hidden = true;
      this.elQrModal.hidden = true;
      this.showView(targetView);
    }

    showView(name) {
      this.elViewHome.hidden = name !== 'home';
      this.elViewStudio.hidden = name !== 'studio';
      this.elViewHost.hidden = name !== 'host';
      this.elViewPlayer.hidden = name !== 'player';
      window.scrollTo({ top: 0, behavior: 'instant' });
    }

    _showHostStage(stage) {
      this.elHostLobby.hidden = stage !== 'lobby';
      this.elHostIntro.hidden = stage !== 'intro';
      this.elHostQuestion.hidden = stage !== 'question';
      this.elHostLeaderboard.hidden = stage !== 'leaderboard';
      this.elHostPodium.hidden = stage !== 'podium';
    }

    _showPlayerStage(stage) {
      this.elPlayerLobby.hidden = stage !== 'lobby';
      this.elPlayerIntro.hidden = stage !== 'intro';
      this.elPlayerQuestion.hidden = stage !== 'question';
      this.elPlayerResult.hidden = stage !== 'result';
      this.elPlayerPodium.hidden = stage !== 'podium';
    }

    _showJoinError(msg) {
      if (!msg) {
        this.elJoinError.hidden = true;
        this.elJoinError.textContent = '';
      } else {
        this.elJoinError.hidden = false;
        this.elJoinError.textContent = msg;
      }
    }

    showToast(msg) {
      clearTimeout(this.toastTimer);
      this.elToast.textContent = msg;
      this.elToast.hidden = false;
      this.toastTimer = setTimeout(() => {
        this.elToast.hidden = true;
      }, 3200);
    }
  }

  window.QuizApp = new QuizPulseApp();
  document.addEventListener('DOMContentLoaded', () => {
    window.QuizApp.init();
  });
})();
