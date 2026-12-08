/**
 * QuizPulse Built-in Web Audio API Music & SFX Synthesizer
 * Zero external MP3 files required — works 100% offline with 3 distinct music themes,
 * dynamic countdown urgency ramp, and game-show sound effects.
 */

(function () {
  const THEMES = {
    funk: {
      name: 'Studio Funk',
      lobbyBpm: 112,
      questionBpm: 126,
      urgentBpm: 146,
      // Warm major pentatonic / Dorian funk bass & chords (MIDI notes)
      lobbyBass: [48, 0, 55, 0, 51, 53, 55, 0, 46, 0, 53, 0, 50, 51, 53, 0],
      lobbyLead: [72, 0, 75, 79, 0, 77, 75, 0, 70, 0, 74, 77, 0, 75, 74, 0],
      qBass: [45, 45, 52, 0, 48, 48, 55, 0, 50, 50, 57, 0, 52, 0, 55, 52],
      qLead: [69, 0, 72, 0, 76, 0, 72, 74, 76, 0, 79, 0, 81, 79, 76, 72],
      bassWave: 'triangle',
      leadWave: 'sine',
    },
    arcade: {
      name: 'Arcade Pulse',
      lobbyBpm: 122,
      questionBpm: 136,
      urgentBpm: 158,
      lobbyBass: [48, 48, 55, 55, 57, 57, 53, 53, 48, 48, 55, 55, 50, 53, 55, 0],
      lobbyLead: [72, 76, 79, 84, 79, 76, 77, 81, 72, 76, 79, 84, 83, 79, 74, 0],
      qBass: [50, 0, 50, 57, 53, 0, 53, 60, 55, 0, 55, 62, 57, 55, 53, 52],
      qLead: [74, 77, 81, 0, 77, 81, 84, 0, 79, 83, 86, 0, 81, 79, 77, 76],
      bassWave: 'square',
      leadWave: 'triangle',
    },
    chill: {
      name: 'Warm Lounge',
      lobbyBpm: 96,
      questionBpm: 112,
      urgentBpm: 132,
      lobbyBass: [48, 0, 0, 55, 53, 0, 0, 50, 45, 0, 0, 52, 50, 0, 55, 0],
      lobbyLead: [72, 0, 76, 0, 79, 0, 76, 0, 74, 0, 77, 0, 76, 0, 72, 0],
      qBass: [48, 0, 55, 0, 53, 0, 57, 0, 50, 0, 55, 0, 52, 0, 55, 0],
      qLead: [72, 74, 76, 0, 77, 76, 74, 0, 76, 79, 81, 0, 79, 76, 74, 0],
      bassWave: 'sine',
      leadWave: 'sine',
    },
  };

  function midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  class QuizAudioEngine {
    constructor() {
      this.ctx = null;
      this.masterGain = null;
      this.musicGain = null;
      this.sfxGain = null;

      this.enabled = true;
      this.volume = 0.55;
      this.themeKey = 'funk'; // funk | arcade | chill | off
      this.mode = 'idle'; // idle | lobby | question | urgent
      this.step = 0;
      this.schedulerTimer = null;
      this.lastJoinPopAt = 0;
    }

    ensureContext() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.enabled ? this.volume : 0;
        this.masterGain.connect(this.ctx.destination);

        this.musicGain = this.ctx.createGain();
        this.musicGain.gain.value = 0.48;
        this.musicGain.connect(this.masterGain);

        this.sfxGain = this.ctx.createGain();
        this.sfxGain.gain.value = 0.85;
        this.sfxGain.connect(this.masterGain);
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    unlock() {
      this.ensureContext();
      if (this.mode !== 'idle' && this.enabled && this.themeKey !== 'off' && !this.schedulerTimer) {
        this._startLoop();
      }
    }

    setEnabled(flag) {
      this.enabled = Boolean(flag);
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(this.enabled ? this.volume : 0, this.ctx.currentTime, 0.03);
      }
      if (this.enabled && this.mode !== 'idle' && this.themeKey !== 'off') {
        this.ensureContext();
        this._startLoop();
      } else if (!this.enabled) {
        this._stopLoop();
      }
    }

    setVolume(val) {
      this.volume = Math.max(0, Math.min(1, Number(val)));
      if (this.masterGain && this.ctx && this.enabled) {
        this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.03);
      }
    }

    setTheme(key) {
      this.themeKey = key;
      if (key === 'off') {
        this._stopLoop();
      } else if (this.enabled && this.mode !== 'idle') {
        this.ensureContext();
        this._startLoop();
      }
    }

    setMode(newMode) {
      if (this.mode === newMode && this.schedulerTimer) return;
      this.mode = newMode;
      if (newMode === 'idle' || this.themeKey === 'off' || !this.enabled) {
        this._stopLoop();
        return;
      }
      if (this.ctx && this.ctx.state === 'running') {
        this._startLoop();
      }
    }

    _stopLoop() {
      if (this.schedulerTimer) {
        clearInterval(this.schedulerTimer);
        this.schedulerTimer = null;
      }
    }

    _startLoop() {
      this._stopLoop();
      const theme = THEMES[this.themeKey];
      if (!theme || !this.enabled || this.mode === 'idle') return;

      const bpm =
        this.mode === 'urgent'
          ? theme.urgentBpm
          : this.mode === 'question'
          ? theme.questionBpm
          : theme.lobbyBpm;

      // 16th-note step interval (2 steps per beat = 8th-note groove)
      const stepMs = Math.round((60 / bpm / 2) * 1000);

      this.schedulerTimer = setInterval(() => {
        if (!this.ctx || this.ctx.state !== 'running' || !this.enabled || this.themeKey === 'off') {
          return;
        }
        this._playPatternStep(theme, stepMs / 1000);
        this.step = (this.step + 1) % 16;
      }, stepMs);
    }

    _playPatternStep(theme, durSec) {
      const now = this.ctx.currentTime;
      const isQuestion = this.mode === 'question' || this.mode === 'urgent';
      const bassArr = isQuestion ? theme.qBass : theme.lobbyBass;
      const leadArr = isQuestion ? theme.qLead : theme.lobbyLead;

      const bassNote = bassArr[this.step];
      const leadNote = leadArr[this.step];

      if (bassNote) {
        this._playTone({
          freq: midiToFreq(bassNote),
          type: theme.bassWave,
          duration: durSec * 0.85,
          gain: theme.bassWave === 'square' ? 0.14 : 0.28,
          dest: this.musicGain,
          time: now,
        });
      }

      if (leadNote) {
        this._playTone({
          freq: midiToFreq(leadNote),
          type: theme.leadWave,
          duration: durSec * 0.72,
          gain: 0.18,
          dest: this.musicGain,
          time: now,
        });
      }

      // Crisp kick on beats 0, 4, 8, 12
      if (this.step % 4 === 0) {
        this._playKick(now, isQuestion ? 0.32 : 0.22);
      }

      // Soft hi-hat on off-beats
      if (this.step % 2 === 1) {
        this._playHat(now, this.mode === 'urgent' ? 0.12 : 0.06);
      }
    }

    _playTone({ freq, type = 'sine', duration = 0.2, gain = 0.2, dest, time }) {
      const osc = this.ctx.createOscillator();
      const env = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, time);

      env.gain.setValueAtTime(0.0001, time);
      env.gain.exponentialRampToValueAtTime(gain, time + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, time + duration);

      osc.connect(env);
      env.connect(dest || this.sfxGain);
      osc.start(time);
      osc.stop(time + duration + 0.02);
    }

    _playKick(time, level = 0.28) {
      const osc = this.ctx.createOscillator();
      const env = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(135, time);
      osc.frequency.exponentialRampToValueAtTime(42, time + 0.09);

      env.gain.setValueAtTime(level, time);
      env.gain.exponentialRampToValueAtTime(0.001, time + 0.11);

      osc.connect(env);
      env.connect(this.musicGain);
      osc.start(time);
      osc.stop(time + 0.12);
    }

    _playHat(time, level = 0.07) {
      const bufferSize = Math.floor(this.ctx.sampleRate * 0.03);
      const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
      }

      const noise = this.ctx.createBufferSource();
      noise.buffer = buffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'highpass';
      filter.frequency.value = 6500;

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(level, time);
      env.gain.exponentialRampToValueAtTime(0.001, time + 0.03);

      noise.connect(filter);
      filter.connect(env);
      env.connect(this.musicGain);
      noise.start(time);
    }

    // --- Sound Effects ---
    playJoinPop() {
      if (!this.enabled) return;
      const nowMs = Date.now();
      if (nowMs - this.lastJoinPopAt < 180) return; // Throttle pops during 200-player rush
      this.lastJoinPopAt = nowMs;

      const ctx = this.ensureContext();
      if (!ctx || ctx.state !== 'running') return;
      const t = ctx.currentTime;
      this._playTone({ freq: 520, type: 'sine', duration: 0.08, gain: 0.16, time: t });
      this._playTone({ freq: 780, type: 'sine', duration: 0.1, gain: 0.14, time: t + 0.05 });
    }

    playTick(isFinal = false) {
      if (!this.enabled) return;
      const ctx = this.ensureContext();
      if (!ctx || ctx.state !== 'running') return;
      const t = ctx.currentTime;
      this._playTone({
        freq: isFinal ? 1100 : 880,
        type: 'triangle',
        duration: 0.07,
        gain: isFinal ? 0.28 : 0.18,
        time: t,
      });
    }

    playReveal() {
      if (!this.enabled) return;
      const ctx = this.ensureContext();
      if (!ctx || ctx.state !== 'running') return;
      const t = ctx.currentTime;
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
        this._playTone({ freq, type: 'triangle', duration: 0.28, gain: 0.2, time: t + i * 0.065 });
      });
    }

    playCorrect() {
      if (!this.enabled) return;
      const ctx = this.ensureContext();
      if (!ctx || ctx.state !== 'running') return;
      const t = ctx.currentTime;
      this._playTone({ freq: 587.33, type: 'triangle', duration: 0.14, gain: 0.25, time: t });
      this._playTone({ freq: 880, type: 'triangle', duration: 0.28, gain: 0.25, time: t + 0.09 });
    }

    playWrong() {
      if (!this.enabled) return;
      const ctx = this.ensureContext();
      if (!ctx || ctx.state !== 'running') return;
      const t = ctx.currentTime;
      this._playTone({ freq: 240, type: 'sawtooth', duration: 0.16, gain: 0.14, time: t });
      this._playTone({ freq: 185, type: 'sawtooth', duration: 0.26, gain: 0.14, time: t + 0.12 });
    }

    playLeaderboard() {
      if (!this.enabled) return;
      const ctx = this.ensureContext();
      if (!ctx || ctx.state !== 'running') return;
      const t = ctx.currentTime;
      [440, 554.37, 659.25].forEach((freq, i) => {
        this._playTone({ freq, type: 'triangle', duration: 0.22, gain: 0.2, time: t + i * 0.07 });
      });
    }

    playPodiumFanfare() {
      if (!this.enabled) return;
      const ctx = this.ensureContext();
      if (!ctx || ctx.state !== 'running') return;
      const t = ctx.currentTime;
      const notes = [
        [523.25, 0],
        [659.25, 0.11],
        [783.99, 0.22],
        [1046.5, 0.34],
        [783.99, 0.48],
        [1046.5, 0.62],
      ];
      notes.forEach(([freq, offset]) => {
        this._playTone({ freq, type: 'triangle', duration: 0.38, gain: 0.25, time: t + offset });
      });
    }
  }

  window.QuizAudio = new QuizAudioEngine();
})();
