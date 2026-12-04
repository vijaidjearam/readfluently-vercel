/**
 * ReadFluently — Speech Recognition Engine (v4 — Vosk streaming)
 * PRIMARY  : local Vosk server (ws://localhost:8765), words stream back while speaking
 * FALLBACK : Chrome Web Speech API
 *
 * Public API (unchanged): setText, start, pause, resume, stop, reset,
 * setLanguage, advanceToWord; callbacks onWordMatched, onProgress,
 * onStatusChange, onFinished.
 */
class ReadingSpeechEngine {
    constructor() {
        const isLocal = ['localhost', '127.0.0.1', ''].includes(window.location.hostname);
        // Replace the production wss:// URL below with your Render or Hugging Face Spaces URL
        this.WS_URL = isLocal
            ? 'ws://localhost:8765'
            : (window.READFLUENTLY_WS_URL || 'https://readfluently-ws.onrender.com');
        this.LOOKAHEAD = 3;          // how many words ahead we accept (skipped words)
        this.MAX_GAP_MS = 1500;      // pauses longer than this are not counted in WPM
        this.FINISH_DELAY_MS = 250;

        // Server backend
        this._serverAvailable = false;
        this._ws = null;
        this._audioCtx = null;
        this._workletNode = null;
        this._micStream = null;
        this._usingServer = false;

        // Web Speech fallback
        this.recognition = null;
        this.isSupported = false;
        this._processedWordCount = 0;
        this._lastResultIndex = 0;

        // State
        this.isListening = false;
        this.isPaused = false;
        this.currentLang = 'en';
        this.recognitionLang = 'en-US';
        this.tokens = [];
        this.currentIndex = 0;
        this.matchedCount = 0;
        this.missedWords = [];
        this._finished = false;

        // WPM (active speaking time only)
        this.startTime = null;
        this.activeDurationMs = 0;
        this._lastWordAt = null;
        this._firstWordAt = null;
        this.currentWpm = 0;
        this.wpmTimer = null;

        // Callbacks
        this.onWordMatched = null;
        this.onProgress = null;
        this.onStatusChange = null;
        this.onFinished = null;

        this._probeServer();
        this._initWebSpeech();
    }

    // ───────────────────────── LANGUAGE ─────────────────────────
    setLanguage(lang) {
        this.currentLang = lang;
        this.recognitionLang = lang === 'fr' ? 'fr-FR' : 'en-US';
        if (this.recognition) this.recognition.lang = this.recognitionLang;
        this._wsSend({ type: 'language', lang });
        this._sendGrammar();
        // Re-normalise tokens for the new language
        this.tokens.forEach(t => { t.clean = this.normalizeWord(t.original); });
    }

    // ───────────────────────── SERVER BACKEND ─────────────────────────
    _probeServer() {
        try {
            const probe = new WebSocket(this.WS_URL);
            const timer = setTimeout(() => { try { probe.close(); } catch (_) {} }, 2500);
            probe.onopen = () => {
                clearTimeout(timer);
                this._serverAvailable = true;
                try { probe.close(); } catch (_) {}
                const msg = this.currentLang === 'fr'
                    ? '🤖 Mode IA en continu actif — faible latence !'
                    : '🤖 Streaming AI mode active — low latency!';
                if (this.onStatusChange) this.onStatusChange('whisper-ready', msg);
            };
            probe.onerror = () => { clearTimeout(timer); this._serverAvailable = false; };
        } catch (_) { this._serverAvailable = false; }
    }

    _openWebSocket() {
        return new Promise((resolve, reject) => {
            if (this._ws && this._ws.readyState === WebSocket.OPEN) { resolve(); return; }
            const ws = new WebSocket(this.WS_URL);
            const timer = setTimeout(() => { try { ws.close(); } catch (_) {} reject(new Error('WS timeout')); }, 4000);
            ws.onopen = () => {
                clearTimeout(timer);
                this._ws = ws;
                ws.onmessage = (e) => this._handleServerMessage(e);
                ws.onerror = (e) => console.error('[ReadFluently] WS error', e);
                ws.onclose = () => {
                    this._ws = null;
                    if (this._usingServer && this.isListening && !this.isPaused) {
                        console.warn('[ReadFluently] Server connection lost — fallback to Web Speech');
                        this._usingServer = false;
                        this._stopMicAudio();
                        this._startWebSpeech();
                    }
                };
                resolve();
            };
            ws.onerror = () => { clearTimeout(timer); this._serverAvailable = false; reject(new Error('Cannot connect')); };
        });
    }

    async _openMicWorklet() {
        this._stopMicAudio();
        this._audioCtx = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' });
        if (this._audioCtx.state === 'suspended') await this._audioCtx.resume();

        // 40 ms packets (2 x 20 ms) = fewer messages, still very low latency.
        const WORKLET_SRC = `
class AudioCaptureRF extends AudioWorkletProcessor {
    constructor() { super(); this._n = 640; this._buf = new Int16Array(this._n); this._i = 0; }
    process(inputs) {
        const ch = inputs[0] && inputs[0][0];
        if (!ch) return true;
        for (let k = 0; k < ch.length; k++) {
            const s = Math.max(-1, Math.min(1, ch[k]));
            this._buf[this._i++] = s < 0 ? s * 32768 : s * 32767;
            if (this._i === this._n) {
                const out = this._buf;
                this.port.postMessage(out.buffer, [out.buffer]);
                this._buf = new Int16Array(this._n);
                this._i = 0;
            }
        }
        return true;
    }
}
registerProcessor('audio-capture-rf', AudioCaptureRF);`;
        const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: 'application/javascript' }));
        await this._audioCtx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);

        this._micStream = await navigator.mediaDevices.getUserMedia({
            audio: { channelCount: 1, sampleRate: 16000, echoCancellation: true,
                     noiseSuppression: true, autoGainControl: true }
        });
        const src = this._audioCtx.createMediaStreamSource(this._micStream);
        this._workletNode = new AudioWorkletNode(this._audioCtx, 'audio-capture-rf');
        this._workletNode.port.onmessage = (e) => {
            if (!this.isListening || this.isPaused) return;
            if (!this._ws || this._ws.readyState !== WebSocket.OPEN) return;
            this._ws.send(e.data);
        };
        const mute = this._audioCtx.createGain();
        mute.gain.value = 0;
        src.connect(this._workletNode);
        this._workletNode.connect(mute);
        mute.connect(this._audioCtx.destination);
    }

    _stopMicAudio() {
        if (this._workletNode) { try { this._workletNode.disconnect(); } catch (_) {} this._workletNode = null; }
        if (this._micStream) { this._micStream.getTracks().forEach(t => t.stop()); this._micStream = null; }
        if (this._audioCtx) { try { this._audioCtx.close(); } catch (_) {} this._audioCtx = null; }
    }

    _sendGrammar() {
        if (!this.tokens.length) return;
        const set = new Set();
        for (const t of this.tokens) {
            this._grammarWords(t.original).forEach(w => set.add(w));
        }
        this._wsSend({ type: 'grammar', words: [...set] });
    }   

    /** Lower-case form Vosk's vocabulary understands (keeps accents, drops punctuation). */
    _grammarWords(raw) {
        const base = (raw || '').toLowerCase().replace(/[\u2019]/g, "'")
            .replace(/[^a-z0-9\u00e0-\u00ff'\-]/g, '');
        if (!base) return [];
        // French/English elisions: s'enroula -> s', enroula  (also try the joined form)
        const parts = base.split("'").filter(Boolean);
        const out = new Set([base.replace(/'/g, '')]);
        parts.forEach(p => out.add(p));
        // hyphenated words: also accept each half
        base.split('-').filter(Boolean).forEach(p => out.add(p.replace(/'/g, '')));
        return [...out].filter(Boolean);
    }

    _handleServerMessage(event) {
        if (!this.isListening || this.isPaused) return;
        let data;
        try { data = JSON.parse(event.data); } catch (_) { return; }
        if (!data || data.type !== 'word' || !data.word) return;
        this._processSpokenWord(data.word);
    }

    // ───────────────────────── MATCHING (shared) ─────────────────────────
    _processSpokenWord(rawWord) {
        if (this._finished) return;
        const spoken = this.normalizeWord(rawWord);
        if (!spoken) return;
        if (this.currentIndex >= this.tokens.length) { this.finishReading(); return; }

        for (let k = 0; k <= this.LOOKAHEAD && this.currentIndex + k < this.tokens.length; k++) {
            if (this.isWordMatch(spoken, this.tokens[this.currentIndex + k].clean)) {
                // Short function words may be skipped silently; flag them as missed
                for (let s = 0; s < k; s++) this.missedWords.push(this.tokens[this.currentIndex + s]);
                this._markSpeech();
                this._advanceOne(this.currentIndex + k);
                this.updateWpm();
                return;
            }
        }
        // No match within lookahead: ignore (likely noise / mis-hearing)
    }

    _markSpeech() {
        const now = performance.now();
        if (this._lastWordAt !== null) {
            this.activeDurationMs += Math.min(now - this._lastWordAt, this.MAX_GAP_MS);
        } else {
            this._firstWordAt = now;
        }
        this._lastWordAt = now;
    }

    // ───────────────────────── WEB SPEECH FALLBACK ─────────────────────────
    _initWebSpeech() {
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) return;
        this.recognition = new SR();
        this.recognition.continuous = true;
        this.recognition.interimResults = true;
        this.recognition.maxAlternatives = 1;
        this.recognition.lang = this.recognitionLang;
        this.isSupported = true;

        this.recognition.onstart = () => {
            const msg = window.i18n ? window.i18n.t('micListening') : 'Microphone is listening…';
            if (this.onStatusChange) this.onStatusChange('listening', msg);
        };
        this.recognition.onresult = (e) => this._handleWebSpeechResult(e);
        this.recognition.onerror = (e) => {
            if (e.error === 'no-speech' || e.error === 'aborted') return;
            if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
                const msg = window.i18n ? window.i18n.t('mascotError')
                    : 'Microphone permission blocked. Please allow microphone access.';
                if (this.onStatusChange) this.onStatusChange('error', msg);
                this.stop();
            }
        };
        this.recognition.onend = () => {
            if (this.isListening && !this.isPaused && !this._usingServer) {
                try { this.recognition.start(); }
                catch (_) { setTimeout(() => {
                    if (this.isListening && !this.isPaused && !this._usingServer) {
                        try { this.recognition.start(); } catch (_e) {}
                    } }, 50); }
            } else if (!this.isListening) {
                const msg = window.i18n ? window.i18n.t('micReady') : 'Microphone ready';
                if (this.onStatusChange) this.onStatusChange('idle', msg);
            }
        };
    }

    _startWebSpeech() {
        this._usingServer = false;
        if (!this.isSupported) {
            if (this.onStatusChange) this.onStatusChange('unsupported',
                'Speech recognition unavailable. Run start.bat to enable AI mode!');
            return;
        }
        try { this.recognition.lang = this.recognitionLang; this.recognition.start(); } catch (_) {}
    }

    _handleWebSpeechResult(event) {
        if (!this.isListening || this.isPaused) return;
        let transcript = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
            const r = event.results[i];
            if (r && r[0] && r[0].transcript) transcript += ' ' + r[0].transcript;
        }
        const all = transcript.trim().split(/\s+/).filter(Boolean);
        if (!all.length) return;

        if (event.resultIndex > (this._lastResultIndex || 0)) {
            this._lastResultIndex = event.resultIndex;
            this._processedWordCount = 0;
        }
        const fresh = all.slice(this._processedWordCount || 0);
        for (const w of fresh) {
            this._processedWordCount++;
            this._processSpokenWord(w);
            if (this._finished) return;
        }
    }

    // ───────────────────────── LIFECYCLE ─────────────────────────
    setText(text) {
        this.reset();
        if (!text) { this.tokens = []; return []; }
        this.tokens = text.trim().split(/\s+/).filter(Boolean).map((raw, idx) => ({
            index: idx, original: raw, clean: this.normalizeWord(raw), matched: false,
        }));
        this._sendGrammar();
        return this.tokens;
    }

    start() {
        if (this.tokens.length === 0) return;
        this._finished = false;
        this.isListening = true;
        this.isPaused = false;
        this.startTime = Date.now();
        this._lastWordAt = null;
        this._begin();
    }

    resume() {
        this.isPaused = false;
        this.isListening = true;
        this._lastWordAt = null;   // do not count paused time
        this._begin();
    }

    _begin() {
        this.startWpmTimer();
        if (this._serverAvailable) this._startWithServer();
        else this._startWebSpeech();
    }

    async _startWithServer() {
        try {
            await this._openWebSocket();
            this._wsSend({ type: 'language', lang: this.currentLang });
            this._sendGrammar();
            await this._openMicWorklet();
            this._usingServer = true;
            const msg = this.currentLang === 'fr'
                ? '🎙️ IA à l\'écoute… Lis clairement !'
                : '🎙️ AI listening… Read clearly!';
            if (this.onStatusChange) this.onStatusChange('listening', msg);
        } catch (err) {
            console.warn('[ReadFluently] Server start failed, using Web Speech:', err.message);
            this._serverAvailable = false;
            this._usingServer = false;
            this._stopMicAudio();
            this._startWebSpeech();
            // Retry detecting the server in the background for next time
            setTimeout(() => this._probeServer(), 3000);
        }
    }

    pause() {
        this.isPaused = true;
        this.isListening = false;
        this.stopWpmTimer();
        this._stopMicAudio();
        if (this.recognition) { try { this.recognition.stop(); } catch (_) {} }
        const msg = window.i18n ? window.i18n.t('micPaused') : 'Paused. Click microphone to resume!';
        if (this.onStatusChange) this.onStatusChange('paused', msg);
    }

    stop() {
        this.isListening = false;
        this.isPaused = false;
        this._usingServer = false;
        this.stopWpmTimer();
        this._stopMicAudio();
        if (this.recognition) { try { this.recognition.stop(); } catch (_) {} }
    }

    reset() {
        this.stop();
        this.currentIndex = 0;
        this.matchedCount = 0;
        this.activeDurationMs = 0;
        this._lastWordAt = null;
        this._firstWordAt = null;
        this.currentWpm = 0;
        this.missedWords = [];
        this.tokens = [];
        this._finished = false;
        this._processedWordCount = 0;
        this._lastResultIndex = 0;
        this._wsSend({ type: 'reset' });
    }

    // ───────────────────────── HELPERS ─────────────────────────
    _advanceOne(index) {
        const tok = this.tokens[index];
        tok.matched = true;
        this.matchedCount++;
        this.currentIndex = index + 1;
        if (this.onWordMatched) this.onWordMatched(index, tok, this.currentWpm);
        if (this.currentIndex >= this.tokens.length) {
            setTimeout(() => { if (!this._finished) this.finishReading(); }, this.FINISH_DELAY_MS);
        }
    }

    advanceToWord(index) {
        if (index < 0 || index >= this.tokens.length) return;
        this.tokens[index].matched = true;
        this.matchedCount++;
        this.currentIndex = index + 1;
        if (this.onWordMatched) this.onWordMatched(index, this.tokens[index], this.currentWpm);
        this.updateWpm();
        if (this.currentIndex >= this.tokens.length) this.finishReading();
    }

    _wsSend(obj) {
        if (this._ws && this._ws.readyState === WebSocket.OPEN) {
            try { this._ws.send(JSON.stringify(obj)); } catch (_) {}
        }
    }

    startWpmTimer() {
        this.stopWpmTimer();
        this.wpmTimer = setInterval(() => {
            if (this.isListening && !this.isPaused) this.updateWpm();
        }, 250);
    }
    stopWpmTimer() { if (this.wpmTimer) { clearInterval(this.wpmTimer); this.wpmTimer = null; } }

    updateWpm() {
        // Active time = time between spoken words (long pauses capped) — not wall-clock time.
        let active = this.activeDurationMs;
        if (this._lastWordAt !== null && this.isListening) {
            active += Math.min(performance.now() - this._lastWordAt, this.MAX_GAP_MS);
        }
        if (this.matchedCount < 2 || active < 1000) {
            this.currentWpm = 0;
        } else {
            this.currentWpm = Math.round(this.matchedCount / (active / 60000));
        }
        if (this.onProgress) {
            const pct = this.tokens.length ? Math.round((this.currentIndex / this.tokens.length) * 100) : 0;
            this.onProgress(this.currentIndex, this.tokens.length, this.currentWpm, pct);
        }
    }

    normalizeWord(str) {
        if (!str) return '';
        const en = { '0':'zero','1':'one','2':'two','3':'three','4':'four','5':'five','6':'six','7':'seven','8':'eight','9':'nine','10':'ten' };
        const fr = { '0':'zero','1':'un','2':'deux','3':'trois','4':'quatre','5':'cinq','6':'six','7':'sept','8':'huit','9':'neuf','10':'dix' };
        let c = str.toLowerCase();
        if (this.currentLang === 'fr') {
            c = c.replace(/^(l\u2019|d\u2019|c\u2019|j\u2019|m\u2019|t\u2019|s\u2019|n\u2019|qu\u2019|l'|d'|c'|j'|m'|t'|s'|n'|qu')/, '');
        }
        c = c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
        if (this.currentLang === 'fr' && fr[c]) c = fr[c];
        else if (en[c]) c = en[c];
        return c;
    }

    isWordMatch(spoken, target) {
        if (!spoken || !target) return false;
        if (spoken === target) return true;
        const s = spoken.replace(/[^a-z0-9]/g, '');
        const t = target.replace(/[^a-z0-9]/g, '');
        if (!s || !t) return false;
        if (s === t) return true;
        if (s === 'l' + t || s === 'd' + t || t === 'l' + s || t === 'd' + s) return true;
        if (s.length >= 3 && t.length >= 3 && (s.startsWith(t) || t.startsWith(s))) return true;
        const dist = this.levenshtein(s, t);
        if (t.length <= 2) return dist === 0;
        if (t.length <= 3) return dist <= 1;
        if (t.length <= 6) return dist <= (t.length >= 5 ? 2 : 1);
        return dist <= 2;
    }

    levenshtein(a, b) {
        const al = a.length, bl = b.length, m = [];
        for (let i = 0; i <= bl; i++) m[i] = [i];
        for (let j = 0; j <= al; j++) m[0][j] = j;
        for (let i = 1; i <= bl; i++)
            for (let j = 1; j <= al; j++)
                m[i][j] = b[i-1] === a[j-1] ? m[i-1][j-1]
                    : Math.min(m[i-1][j-1] + 1, m[i][j-1] + 1, m[i-1][j] + 1);
        return m[bl][al];
    }

    finishReading() {
        if (this._finished) return;
        this._finished = true;
        let active = this.activeDurationMs;
        this.stop();
        const dur = Math.max(Math.round(active / 1000), 1);
        const summary = {
            totalWords: this.tokens.length,
            wordsRead: this.matchedCount,
            durationSeconds: dur,
            wpm: Math.max(Math.round(this.matchedCount / (dur / 60)), 10),
            accuracy: this.tokens.length
                ? Math.min(Math.round((this.matchedCount / this.tokens.length) * 100), 100) : 100,
            missedWords: this.missedWords,
        };
        const msg = this.currentLang === 'fr' ? "Hourra ! Tu as terminé l'histoire !" : 'Hooray! You finished the story!';
        if (this.onStatusChange) this.onStatusChange('finished', msg);
        if (this.onFinished) this.onFinished(summary);
    }
}

window.ReadingSpeechEngine = ReadingSpeechEngine;