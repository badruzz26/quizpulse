/**
 * QuizPulse Host Studio — Topic Picker & Full Manual Question Editor
 * Supports:
 * - 8 curated built-in topics + multi-topic quick shuffle mix
 * - Load any topic directly into the Manual Editor
 * - Full CRUD on questions: add, duplicate, delete, reorder (up/down)
 * - 4-Choice Multiple Choice & True/False modes, single or multiple correct answers
 * - Per-question timer (5s-60s) & points multiplier (1x / 2x / 0x)
 * - LocalStorage saved quizzes library + JSON Import / Export
 */

(function () {
  const STORAGE_KEY = 'quizpulse_saved_quizzes_v1';
  const SHAPES = ['▲', '◆', '●', '■'];

  function makeId(prefix = 'id') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function createBlankQuestion(type = 'multiple') {
    if (type === 'boolean') {
      return {
        id: makeId('q'),
        text: '',
        type: 'boolean',
        options: ['True', 'False'],
        correctIndices: [0],
        timeLimit: 15,
        pointsMultiplier: 1,
      };
    }
    return {
      id: makeId('q'),
      text: '',
      type: 'multiple',
      options: ['', '', '', ''],
      correctIndices: [0],
      timeLimit: 20,
      pointsMultiplier: 1,
    };
  }

  function createBlankQuiz(title = 'My Custom Quiz') {
    return {
      id: makeId('quiz'),
      title,
      updatedAt: Date.now(),
      questions: [createBlankQuestion('multiple')],
    };
  }

  function normalizeEditorQuestion(q) {
    const type = q.type === 'boolean' ? 'boolean' : 'multiple';
    const options =
      type === 'boolean'
        ? [q.options?.[0] || 'True', q.options?.[1] || 'False']
        : [
            q.options?.[0] ?? '',
            q.options?.[1] ?? '',
            q.options?.[2] ?? '',
            q.options?.[3] ?? '',
          ];
    let correctIndices = [];
    if (Array.isArray(q.correctIndices) && q.correctIndices.length > 0) {
      correctIndices = [...new Set(q.correctIndices.map(Number))].filter(
        (i) => Number.isInteger(i) && i >= 0 && i < options.length
      );
    } else if (Number.isInteger(Number(q.correctIndex))) {
      const idx = Number(q.correctIndex);
      if (idx >= 0 && idx < options.length) correctIndices = [idx];
    }
    if (correctIndices.length === 0) correctIndices = [0];

    return {
      id: q.id || makeId('q'),
      text: String(q.text || ''),
      type,
      options,
      correctIndices,
      timeLimit: Number(q.timeLimit) || 20,
      pointsMultiplier: [0, 1, 2].includes(Number(q.pointsMultiplier)) ? Number(q.pointsMultiplier) : 1,
    };
  }

  class QuizStudio {
    constructor() {
      this.topics = [];
      this.selectedTopicIds = new Set();
      this.savedQuizzes = this._loadSavedQuizzes();
      this.currentQuiz = this.savedQuizzes[0]
        ? JSON.parse(JSON.stringify(this.savedQuizzes[0]))
        : createBlankQuiz();
      this.activeQuestionIdx = 0;
      this.activeTab = 'topics'; // topics | editor
    }

    init() {
      this._bindElements();
      this._bindEvents();
      this.fetchTopics();
      this.renderSavedSelect();
      this.renderEditor();
    }

    _bindElements() {
      this.elTabTopics = document.getElementById('tab-btn-topics');
      this.elTabEditor = document.getElementById('tab-btn-editor');
      this.elPanelTopics = document.getElementById('studio-panel-topics');
      this.elPanelEditor = document.getElementById('studio-panel-editor');

      // Topic picker
      this.elTopicsGrid = document.getElementById('topics-grid');
      this.elMixCount = document.getElementById('mix-question-count');
      this.elMixTimer = document.getElementById('mix-timer-select');
      this.elMixSummary = document.getElementById('mix-selection-summary');
      this.elMixLaunchBtn = document.getElementById('btn-mix-launch');
      this.elMixEditBtn = document.getElementById('btn-mix-edit');

      // Editor
      this.elSavedSelect = document.getElementById('saved-quiz-select');
      this.elNewQuizBtn = document.getElementById('btn-new-quiz');
      this.elDeleteQuizBtn = document.getElementById('btn-delete-quiz');
      this.elQuestionNavList = document.getElementById('question-nav-list');
      this.elQuestionCountBadge = document.getElementById('editor-q-count');
      this.elAddQuestionBtn = document.getElementById('btn-add-question');

      this.elQuizTitleInput = document.getElementById('editor-quiz-title');
      this.elSaveQuizBtn = document.getElementById('btn-save-quiz');
      this.elExportJsonBtn = document.getElementById('btn-export-json');
      this.elImportJsonBtn = document.getElementById('btn-import-json');
      this.elImportFileInput = document.getElementById('input-import-json');
      this.elLaunchCustomBtn = document.getElementById('btn-launch-custom');

      this.elQIndexLabel = document.getElementById('editor-q-label');
      this.elQTypeSelect = document.getElementById('editor-q-type');
      this.elQTimerSelect = document.getElementById('editor-q-timer');
      this.elQPointsSelect = document.getElementById('editor-q-points');
      this.elQMoveUpBtn = document.getElementById('btn-q-up');
      this.elQMoveDownBtn = document.getElementById('btn-q-down');
      this.elQDuplicateBtn = document.getElementById('btn-q-duplicate');
      this.elQDeleteBtn = document.getElementById('btn-q-delete');

      this.elQTextInput = document.getElementById('editor-q-text');
      this.elQOptionsGrid = document.getElementById('editor-options-grid');
      this.elEditorStatus = document.getElementById('editor-status-msg');
    }

    _bindEvents() {
      this.elTabTopics.addEventListener('click', () => this.switchTab('topics'));
      this.elTabEditor.addEventListener('click', () => this.switchTab('editor'));

      this.elMixLaunchBtn.addEventListener('click', () => this._handleMixAction('launch'));
      this.elMixEditBtn.addEventListener('click', () => this._handleMixAction('edit'));

      this.elSavedSelect.addEventListener('change', () => {
        const chosen = this.savedQuizzes.find((q) => q.id === this.elSavedSelect.value);
        if (chosen) {
          this.currentQuiz = JSON.parse(JSON.stringify(chosen));
          this.activeQuestionIdx = 0;
          this.renderEditor();
          window.QuizApp.showToast(`Loaded "${chosen.title}"`);
        }
      });

      this.elNewQuizBtn.addEventListener('click', () => {
        this.currentQuiz = createBlankQuiz('Untitled Custom Quiz');
        this.activeQuestionIdx = 0;
        this.renderEditor();
        this.elQuizTitleInput.focus();
      });

      this.elDeleteQuizBtn.addEventListener('click', () => {
        const idx = this.savedQuizzes.findIndex((q) => q.id === this.currentQuiz.id);
        if (idx === -1) {
          window.QuizApp.showToast('This quiz is not saved yet.');
          return;
        }
        this.savedQuizzes.splice(idx, 1);
        this._persistSavedQuizzes();
        this.currentQuiz = this.savedQuizzes[0]
          ? JSON.parse(JSON.stringify(this.savedQuizzes[0]))
          : createBlankQuiz();
        this.activeQuestionIdx = 0;
        this.renderSavedSelect();
        this.renderEditor();
        window.QuizApp.showToast('Saved quiz deleted.');
      });

      this.elAddQuestionBtn.addEventListener('click', () => {
        if (this.currentQuiz.questions.length >= 100) {
          window.QuizApp.showToast('Maximum 100 questions per quiz.');
          return;
        }
        this.currentQuiz.questions.push(createBlankQuestion('multiple'));
        this.activeQuestionIdx = this.currentQuiz.questions.length - 1;
        this.renderEditor();
        this.elQTextInput.focus();
      });

      this.elQuizTitleInput.addEventListener('input', () => {
        this.currentQuiz.title = this.elQuizTitleInput.value;
      });

      this.elQTextInput.addEventListener('input', () => {
        const q = this._activeQuestion();
        if (!q) return;
        q.text = this.elQTextInput.value;
        this.renderQuestionNav();
        this._updateValidationStatus();
      });

      this.elQTypeSelect.addEventListener('change', () => {
        const q = this._activeQuestion();
        if (!q) return;
        const nextType = this.elQTypeSelect.value;
        q.type = nextType;
        if (nextType === 'boolean') {
          q.options = ['True', 'False'];
          q.correctIndices = [0];
        } else {
          q.options = [q.options[0] || '', q.options[1] || '', q.options[2] || '', q.options[3] || ''];
          if (q.options[0] === 'True' && q.options[1] === 'False') {
            q.options = ['', '', '', ''];
          }
          q.correctIndices = [0];
        }
        this.renderEditor();
      });

      this.elQTimerSelect.addEventListener('change', () => {
        const q = this._activeQuestion();
        if (!q) return;
        q.timeLimit = Number(this.elQTimerSelect.value) || 20;
        this.renderQuestionNav();
      });

      this.elQPointsSelect.addEventListener('change', () => {
        const q = this._activeQuestion();
        if (!q) return;
        q.pointsMultiplier = Number(this.elQPointsSelect.value);
        this.renderQuestionNav();
      });

      this.elQMoveUpBtn.addEventListener('click', () => {
        if (this.activeQuestionIdx <= 0) return;
        const arr = this.currentQuiz.questions;
        const i = this.activeQuestionIdx;
        [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
        this.activeQuestionIdx = i - 1;
        this.renderEditor();
      });

      this.elQMoveDownBtn.addEventListener('click', () => {
        const arr = this.currentQuiz.questions;
        const i = this.activeQuestionIdx;
        if (i >= arr.length - 1) return;
        [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
        this.activeQuestionIdx = i + 1;
        this.renderEditor();
      });

      this.elQDuplicateBtn.addEventListener('click', () => {
        const q = this._activeQuestion();
        if (!q || this.currentQuiz.questions.length >= 100) return;
        const copy = JSON.parse(JSON.stringify(q));
        copy.id = makeId('q');
        this.currentQuiz.questions.splice(this.activeQuestionIdx + 1, 0, copy);
        this.activeQuestionIdx++;
        this.renderEditor();
        window.QuizApp.showToast('Question duplicated.');
      });

      this.elQDeleteBtn.addEventListener('click', () => {
        if (this.currentQuiz.questions.length <= 1) {
          window.QuizApp.showToast('A quiz needs at least 1 question.');
          return;
        }
        this.currentQuiz.questions.splice(this.activeQuestionIdx, 1);
        this.activeQuestionIdx = Math.min(this.activeQuestionIdx, this.currentQuiz.questions.length - 1);
        this.renderEditor();
      });

      this.elSaveQuizBtn.addEventListener('click', () => this.saveCurrentQuiz());
      this.elExportJsonBtn.addEventListener('click', () => this.exportCurrentQuizJson());
      this.elImportJsonBtn.addEventListener('click', () => this.elImportFileInput.click());
      this.elImportFileInput.addEventListener('change', (e) => this.importQuizJson(e));

      this.elLaunchCustomBtn.addEventListener('click', () => {
        const validation = this.validateQuiz(this.currentQuiz);
        if (!validation.valid) {
          this.activeQuestionIdx = validation.firstInvalidIndex;
          this.renderEditor();
          window.QuizApp.showToast(validation.error);
          return;
        }
        this.saveCurrentQuiz(true);
        const prepared = this.preparePayload(this.currentQuiz);
        window.QuizApp.launchHostedQuiz(prepared);
      });
    }

    switchTab(tab) {
      this.activeTab = tab;
      const isTopics = tab === 'topics';
      this.elTabTopics.classList.toggle('is-active', isTopics);
      this.elTabEditor.classList.toggle('is-active', !isTopics);
      this.elTabTopics.setAttribute('aria-selected', String(isTopics));
      this.elTabEditor.setAttribute('aria-selected', String(!isTopics));
      this.elPanelTopics.hidden = !isTopics;
      this.elPanelEditor.hidden = isTopics;
    }

    _emitSocket(event, payload = {}) {
      return new Promise((resolve, reject) => {
        const sock = window.QuizApp?.socket;
        if (!sock) return reject(new Error('Socket unavailable'));
        const timeout = setTimeout(() => reject(new Error('Request timed out')), 5000);
        sock.emit(event, payload, (res) => {
          clearTimeout(timeout);
          if (res?.ok) resolve(res);
          else reject(new Error(res?.error || 'Request failed'));
        });
      });
    }

    async fetchTopics() {
      try {
        const data = await this._emitSocket('topics:list');
        this.topics = data.topics || [];
        this.renderTopics();
      } catch (_sockErr) {
        try {
          const res = await fetch('/api/topics');
          if (!res.ok) throw new Error('Failed to load topics');
          const data = await res.json();
          this.topics = data.topics || [];
          this.renderTopics();
        } catch (_err) {
          this.elTopicsGrid.innerHTML = '<p>Unable to load topics. Refresh to try again.</p>';
        }
      }
    }

    renderTopics() {
      this.elTopicsGrid.innerHTML = '';
      this.topics.forEach((topic) => {
        const card = document.createElement('article');
        const isSelected = this.selectedTopicIds.has(topic.id);
        card.className = `topic-card${isSelected ? ' is-selected' : ''}`;

        card.innerHTML = `
          <div class="topic-card-body">
            <div class="topic-card-top">
              <span class="topic-category">
                <span class="topic-swatch" style="background:${topic.accent}"></span>
                ${this._escape(topic.category)}
              </span>
              <label class="topic-mix-check">
                <input type="checkbox" ${isSelected ? 'checked' : ''} data-mix-id="${topic.id}" />
                Mix
              </label>
            </div>
            <h3>${this._escape(topic.name)}</h3>
            <p>${this._escape(topic.tagline)}</p>
            <div class="topic-meta">${topic.questionCount} curated questions</div>
          </div>
          <div class="topic-actions">
            <button type="button" class="btn btn-primary btn-sm" data-launch-topic="${topic.id}">Launch Now</button>
            <button type="button" class="btn btn-secondary btn-sm" data-edit-topic="${topic.id}">Edit</button>
          </div>
        `;

        card.querySelector(`[data-mix-id="${topic.id}"]`).addEventListener('change', (e) => {
          if (e.target.checked) {
            this.selectedTopicIds.add(topic.id);
          } else {
            this.selectedTopicIds.delete(topic.id);
          }
          card.classList.toggle('is-selected', e.target.checked);
          this._updateMixSummary();
        });

        card.querySelector(`[data-launch-topic="${topic.id}"]`).addEventListener('click', () => {
          this._loadSingleTopic(topic.id, 'launch');
        });

        card.querySelector(`[data-edit-topic="${topic.id}"]`).addEventListener('click', () => {
          this._loadSingleTopic(topic.id, 'edit');
        });

        this.elTopicsGrid.appendChild(card);
      });

      this._updateMixSummary();
    }

    _updateMixSummary() {
      const n = this.selectedTopicIds.size;
      if (n === 0) {
        this.elMixSummary.textContent = 'Check any topics below to blend them, or shuffle across all 8 topics (80 questions).';
      } else {
        this.elMixSummary.textContent = `${n} topic${n > 1 ? 's' : ''} selected for your custom shuffled mix.`;
      }
    }

    async _loadSingleTopic(topicId, mode) {
      try {
        let data;
        try {
          data = await this._emitSocket('topics:get', { id: topicId });
        } catch (_sockErr) {
          const res = await fetch(`/api/topics/${encodeURIComponent(topicId)}`);
          if (!res.ok) throw new Error('Could not load topic.');
          data = await res.json();
        }
        if (!data.topic) throw new Error('Topic not found.');

        const timerOverride = this.elMixTimer.value ? Number(this.elMixTimer.value) : null;
        const questions = data.topic.questions.map((q) => {
          const norm = normalizeEditorQuestion(q);
          if (timerOverride) norm.timeLimit = timerOverride;
          return norm;
        });

        if (mode === 'launch') {
          window.QuizApp.launchHostedQuiz({
            title: data.topic.name,
            questions,
          });
        } else {
          this.loadIntoEditor({
            title: `${data.topic.name} (Custom)`,
            questions,
          });
        }
      } catch (err) {
        window.QuizApp.showToast(err.message || 'Could not load topic.');
      }
    }

    async _handleMixAction(mode) {
      try {
        const count = Number(this.elMixCount.value) || 10;
        const timeLimit = this.elMixTimer.value ? Number(this.elMixTimer.value) : null;
        const topicIds = Array.from(this.selectedTopicIds);

        let data;
        try {
          data = await this._emitSocket('topics:mix', { topicIds, count, timeLimit });
        } catch (_sockErr) {
          const res = await fetch('/api/topics/mix', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ topicIds, count, timeLimit }),
          });
          if (!res.ok) throw new Error('Failed to build quiz mix.');
          data = await res.json();
        }
        const questions = (data.questions || []).map(normalizeEditorQuestion);

        if (mode === 'launch') {
          window.QuizApp.launchHostedQuiz({
            title: data.title,
            questions,
          });
        } else {
          this.loadIntoEditor({
            title: data.title,
            questions,
          });
        }
      } catch (_err) {
        window.QuizApp.showToast('Failed to build quiz mix.');
      }
    }

    loadIntoEditor({ title, questions }) {
      this.currentQuiz = {
        id: makeId('quiz'),
        title: title || 'Custom Quiz',
        updatedAt: Date.now(),
        questions: questions.length > 0 ? questions.map(normalizeEditorQuestion) : [createBlankQuestion()],
      };
      this.activeQuestionIdx = 0;
      this.switchTab('editor');
      this.renderEditor();
      window.QuizApp.showToast('Loaded into Manual Question Editor — customize freely!');
    }

    _activeQuestion() {
      return this.currentQuiz.questions[this.activeQuestionIdx] || null;
    }

    renderEditor() {
      if (this.currentQuiz.questions.length === 0) {
        this.currentQuiz.questions.push(createBlankQuestion('multiple'));
      }
      if (this.activeQuestionIdx >= this.currentQuiz.questions.length) {
        this.activeQuestionIdx = this.currentQuiz.questions.length - 1;
      }

      const q = this._activeQuestion();
      this.elQuizTitleInput.value = this.currentQuiz.title;
      this.elQuestionCountBadge.textContent = `${this.currentQuiz.questions.length} Q`;
      this.elQIndexLabel.textContent = `Question ${this.activeQuestionIdx + 1} of ${this.currentQuiz.questions.length}`;

      this.elQTypeSelect.value = q.type;
      this.elQTimerSelect.value = String(q.timeLimit);
      this.elQPointsSelect.value = String(q.pointsMultiplier);
      this.elQTextInput.value = q.text;

      this.elQMoveUpBtn.disabled = this.activeQuestionIdx === 0;
      this.elQMoveDownBtn.disabled = this.activeQuestionIdx >= this.currentQuiz.questions.length - 1;
      this.elQDeleteBtn.disabled = this.currentQuiz.questions.length <= 1;

      this.renderQuestionNav();
      this.renderOptionsEditor(q);
      this._updateValidationStatus();
    }

    renderQuestionNav() {
      this.elQuestionNavList.innerHTML = '';
      this.currentQuiz.questions.forEach((q, idx) => {
        const isValid = this._isQuestionValid(q);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `q-nav-item${idx === this.activeQuestionIdx ? ' is-active' : ''}${!isValid ? ' has-warning' : ''}`;
        const multText = q.pointsMultiplier === 2 ? ' • 2x pts' : q.pointsMultiplier === 0 ? ' • No pts' : '';
        btn.innerHTML = `
          <span class="q-nav-num">${idx + 1}</span>
          <div style="min-width:0;flex:1;">
            <div class="q-nav-text">${this._escape(q.text.trim() || 'Untitled question...')}</div>
            <div class="q-nav-meta">${q.type === 'boolean' ? 'True/False' : '4-Choice'} • ${q.timeLimit}s${multText}${!isValid ? ' • Incomplete' : ''}</div>
          </div>
        `;
        btn.addEventListener('click', () => {
          this.activeQuestionIdx = idx;
          this.renderEditor();
        });
        this.elQuestionNavList.appendChild(btn);
      });
    }

    renderOptionsEditor(q) {
      this.elQOptionsGrid.innerHTML = '';
      const count = q.type === 'boolean' ? 2 : 4;

      for (let i = 0; i < count; i++) {
        const isCorrect = q.correctIndices.includes(i);
        const card = document.createElement('div');
        card.className = `editor-option-card${isCorrect ? ' is-correct' : ''}`;

        const badge = document.createElement('span');
        badge.className = `option-shape-badge shape-${i}`;
        badge.textContent = SHAPES[i];

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'editor-option-input';
        input.maxLength = 120;
        input.placeholder = i < 2 ? `Answer ${i + 1} (required)` : `Answer ${i + 1} (optional)`;
        input.value = q.options[i] || '';
        input.addEventListener('input', () => {
          q.options[i] = input.value;
          this.renderQuestionNav();
          this._updateValidationStatus();
        });

        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = `correct-toggle-btn${isCorrect ? ' is-correct' : ''}`;
        toggle.title = isCorrect ? 'Marked as correct answer' : 'Mark as correct answer';
        toggle.setAttribute('aria-label', `Mark answer ${i + 1} as correct`);
        toggle.textContent = '✓';
        toggle.addEventListener('click', () => {
          if (q.type === 'boolean') {
            q.correctIndices = [i];
          } else {
            const exists = q.correctIndices.indexOf(i);
            if (exists >= 0) {
              if (q.correctIndices.length > 1) {
                q.correctIndices.splice(exists, 1);
              } else {
                window.QuizApp.showToast('Keep at least one correct answer selected.');
                return;
              }
            } else {
              q.correctIndices.push(i);
              q.correctIndices.sort((a, b) => a - b);
            }
          }
          this.renderOptionsEditor(q);
          this.renderQuestionNav();
          this._updateValidationStatus();
        });

        card.appendChild(badge);
        card.appendChild(input);
        card.appendChild(toggle);
        this.elQOptionsGrid.appendChild(card);
      }
    }

    _isQuestionValid(q) {
      if (!q.text || !q.text.trim()) return false;
      const nonEmptyIndices = q.options
        .map((opt, idx) => (opt && opt.trim().length > 0 ? idx : -1))
        .filter((idx) => idx !== -1);
      if (nonEmptyIndices.length < 2) return false;
      const validCorrect = q.correctIndices.some((ci) => nonEmptyIndices.includes(ci));
      return validCorrect;
    }

    validateQuiz(quiz) {
      if (!quiz.questions || quiz.questions.length === 0) {
        return { valid: false, firstInvalidIndex: 0, error: 'Add at least one question.' };
      }
      for (let i = 0; i < quiz.questions.length; i++) {
        const q = quiz.questions[i];
        if (!q.text || !q.text.trim()) {
          return { valid: false, firstInvalidIndex: i, error: `Question ${i + 1} needs question text.` };
        }
        const nonEmptyIndices = q.options
          .map((opt, idx) => (opt && opt.trim().length > 0 ? idx : -1))
          .filter((idx) => idx !== -1);
        if (nonEmptyIndices.length < 2) {
          return { valid: false, firstInvalidIndex: i, error: `Question ${i + 1} needs at least 2 answer choices.` };
        }
        if (!q.correctIndices.some((ci) => nonEmptyIndices.includes(ci))) {
          return {
            valid: false,
            firstInvalidIndex: i,
            error: `Question ${i + 1} needs a correct answer checked on a filled option.`,
          };
        }
      }
      return { valid: true };
    }

    _updateValidationStatus() {
      const res = this.validateQuiz(this.currentQuiz);
      if (res.valid) {
        this.elEditorStatus.textContent = `Ready to host (${this.currentQuiz.questions.length} valid question${this.currentQuiz.questions.length > 1 ? 's' : ''}).`;
        this.elEditorStatus.className = 'editor-status-msg is-ok';
      } else {
        this.elEditorStatus.textContent = res.error;
        this.elEditorStatus.className = 'editor-status-msg is-error';
      }
    }

    preparePayload(quiz) {
      return {
        title: (quiz.title || '').trim() || 'Custom QuizPulse',
        questions: quiz.questions.map((q) => {
          const kept = [];
          const newCorrectIndices = [];
          q.options.forEach((opt, idx) => {
            const clean = (opt || '').trim();
            if (clean) {
              if (q.correctIndices.includes(idx)) {
                newCorrectIndices.push(kept.length);
              }
              kept.push(clean);
            }
          });
          return {
            id: q.id,
            text: q.text.trim(),
            type: q.type,
            options: kept,
            correctIndices: newCorrectIndices,
            timeLimit: q.timeLimit,
            pointsMultiplier: q.pointsMultiplier,
          };
        }),
      };
    }

    saveCurrentQuiz(silent = false) {
      this.currentQuiz.title = (this.currentQuiz.title || '').trim() || 'Untitled Custom Quiz';
      this.currentQuiz.updatedAt = Date.now();
      const idx = this.savedQuizzes.findIndex((q) => q.id === this.currentQuiz.id);
      const clone = JSON.parse(JSON.stringify(this.currentQuiz));
      if (idx >= 0) {
        this.savedQuizzes[idx] = clone;
      } else {
        this.savedQuizzes.unshift(clone);
      }
      this._persistSavedQuizzes();
      this.renderSavedSelect();
      if (!silent) {
        window.QuizApp.showToast(`Saved "${this.currentQuiz.title}" to browser storage.`);
      }
    }

    exportCurrentQuizJson() {
      const payload = {
        app: 'QuizPulse',
        version: 1,
        title: this.currentQuiz.title || 'QuizPulse Export',
        questions: this.currentQuiz.questions,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const slug = (payload.title || 'quizpulse').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      a.download = `${slug || 'quizpulse'}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      window.QuizApp.showToast('Exported quiz JSON.');
    }

    importQuizJson(event) {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;

      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (!Array.isArray(parsed.questions) || parsed.questions.length === 0) {
            throw new Error('JSON must contain a non-empty "questions" array.');
          }
          this.loadIntoEditor({
            title: parsed.title || file.name.replace(/\.json$/i, ''),
            questions: parsed.questions,
          });
        } catch (err) {
          window.QuizApp.showToast(`Import failed: ${err.message}`);
        }
      };
      reader.readAsText(file);
    }

    renderSavedSelect() {
      this.elSavedSelect.innerHTML = '';
      if (this.savedQuizzes.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'No saved quizzes yet';
        this.elSavedSelect.appendChild(opt);
        return;
      }
      this.savedQuizzes.forEach((quiz) => {
        const opt = document.createElement('option');
        opt.value = quiz.id;
        opt.textContent = `${quiz.title} (${quiz.questions.length} Q)`;
        if (quiz.id === this.currentQuiz.id) opt.selected = true;
        this.elSavedSelect.appendChild(opt);
      });
    }

    _loadSavedQuizzes() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch (_err) {
        return [];
      }
    }

    _persistSavedQuizzes() {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.savedQuizzes.slice(0, 30)));
      } catch (_err) {
        // Ignore storage quota errors
      }
    }

    _escape(str) {
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }
  }

  window.QuizStudio = new QuizStudio();
})();
