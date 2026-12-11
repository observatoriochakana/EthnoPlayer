const audio = document.getElementById('audio-core');
audio.preservesPitch = true;

const fileInput = document.getElementById('file-input');
const folderInput = document.getElementById('folder-input');
const playlistEl = document.getElementById('playlist-items');
const titleEl = document.getElementById('track-title');
const timeEl = document.getElementById('time-display');
const formatBadge = document.getElementById('format-badge');
const seekBar = document.getElementById('seek-bar');
const trackCountEl = document.getElementById('track-count');

// --- GESTIÓN DE USUARIO LOCAL (RECORDADO POR CORREO) ---
let currentUserEmail = (localStorage.getItem('ethno_active_user') || '').trim().toLowerCase();

function getUserStorageKey(baseKey) {
    const tag = currentUserEmail || 'guest';
    return `${baseKey}__${tag}`;
}

let playlist = new Array();
let currentIndex = -1;
let isLoop = false;
let isShuffle = false;
let playAllMode = false;
let eqEnabled = false;
let compressorEnabled = false;
let crossfadeEnabled = false;
let visMode = 0;

let loopPointA = null;
let loopPointB = null;

// --- MOTOR WEB AUDIO API ---
let audioCtx, source, gainNode, panNode, analyser, bassBoostNode, delayNode, feedbackNode, delayWetGain, compressorNode, convolverNode, reverbGainNode;
const frequencies = new Array(60, 170, 310, 600, 1000, 3000, 6000, 12000);
let filters = new Array();

const savedCustomEq = JSON.parse(localStorage.getItem('ethno_custom_eq')) || new Array(0, 0, 0, 0, 0, 0, 0, 0);

const eqPresets = {
    flat:       new Array(0, 0, 0, 0, 0, 0, 0, 0),
    andino:     new Array(4, 2, -1, 2, 4, 6, 5, 3),
    arabe:      new Array(5, 3, -2, 3, 5, 4, 6, 4),
    africana:   new Array(8, 6, 2, -1, 2, 5, 4, 2),
    flamenco:   new Array(3, 2, -2, 1, 4, 6, 5, 3),
    celta:      new Array(3, 1, 0, 2, 4, 5, 6, 5),
    blues:      new Array(4, 5, 3, 1, -1, 2, 3, 1),
    rock:       new Array(5, 3, -2, -3, -1, 3, 5, 6),
    clasica:    new Array(4, 3, 1, 0, 0, 2, 4, 5),
    jazz:       new Array(4, 3, 1, 2, -1, 2, 4, 3),
    bass:       new Array(9, 7, 4, 0, -1, 0, 1, 2),
    electronic: new Array(7, 5, 1, -2, 0, 3, 6, 7),
    vocal:      new Array(-3, -2, 1, 5, 6, 4, 1, -1),
    custom:     savedCustomEq
};

function createImpulseResponse(duration, decay) {
    const rate = audioCtx.sampleRate;
    const length = rate * duration;
    const impulse = audioCtx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
        const data = impulse.getChannelData(ch);
        for (let i = 0; i < length; i++) {
            data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
        }
    }
    return impulse;
}

let vocalCutEnabled = false;
let autoGainEnabled = true;
let splitterNode, mergerNode, invGainNode, normalizerNode, analyserL, analyserR;
let pitchShiftSemitones = 0;
let is432Hz = false;

function updatePlaybackPitchAndSpeed() {
    const baseSpeed = parseFloat(document.getElementById('speed-slider').value);
    const freqRatio = is432Hz ? (432 / 440) : 1.0;
    const semiRatio = Math.pow(2, pitchShiftSemitones / 12);
    const totalPitchFactor = freqRatio * semiRatio;

    if (totalPitchFactor === 1.0) {
        audio.preservesPitch = true;
        audio.playbackRate = baseSpeed;
    } else {
        // Desactiva preservesPitch para permitir afinación exacta en tiempo real
        audio.preservesPitch = false;
        audio.playbackRate = baseSpeed * totalPitchFactor;
    }
}

function initAudioEngine() {
    if (audioCtx) return;
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    source = audioCtx.createMediaElementSource(audio);

    filters = frequencies.map(freq => {
        const filter = audioCtx.createBiquadFilter();
        filter.type = 'peaking';
        filter.frequency.value = freq;
        filter.Q.value = 1.4;
        filter.gain.value = 0;
        return filter;
    });

    source.connect(filters[0]);
    for (let i = 0; i < filters.length - 1; i++) {
        filters[i].connect(filters[i + 1]);
    }

    bassBoostNode = audioCtx.createBiquadFilter();
    bassBoostNode.type = 'lowshelf';
    bassBoostNode.frequency.value = 100;
    bassBoostNode.gain.value = 0;

    // Normalizador automático (ReplayGain / Nivelador dinámico suave)
    normalizerNode = audioCtx.createDynamicsCompressor();
    normalizerNode.threshold.value = -20;
    normalizerNode.knee.value = 18;
    normalizerNode.ratio.value = 3.5;
    normalizerNode.attack.value = 0.08;
    normalizerNode.release.value = 0.5;

    // Limitador Maestro Anti-Saturación (Brickwall Limiter final)
    const masterLimiter = audioCtx.createDynamicsCompressor();
    masterLimiter.threshold.value = -1.0;
    masterLimiter.knee.value = 0.0;
    masterLimiter.ratio.value = 20.0;
    masterLimiter.attack.value = 0.001;
    masterLimiter.release.value = 0.12;

    // Filtro subsónico (limpia bajos que saturan parlantes sin perder cuerpo)
    const subsonicFilter = audioCtx.createBiquadFilter();
    subsonicFilter.type = 'highpass';
    subsonicFilter.frequency.value = 32;

    compressorNode = audioCtx.createDynamicsCompressor();
    compressorNode.threshold.value = -24;
    compressorNode.knee.value = 30;
    compressorNode.ratio.value = 12;
    compressorNode.attack.value = 0.003;
    compressorNode.release.value = 0.25;

    // Reductor de Voz (Cancelación central con conservación de graves)
    splitterNode = audioCtx.createChannelSplitter(2);
    mergerNode = audioCtx.createChannelMerger(2);
    invGainNode = audioCtx.createGain();
    invGainNode.gain.value = 0;

    const vocalHighPass = audioCtx.createBiquadFilter();
    vocalHighPass.type = 'highpass';
    vocalHighPass.frequency.value = 220;

    const bassKeepLowPass = audioCtx.createBiquadFilter();
    bassKeepLowPass.type = 'lowpass';
    bassKeepLowPass.frequency.value = 220;

    delayNode = audioCtx.createDelay();
    delayNode.delayTime.value = 0.28;
    feedbackNode = audioCtx.createGain();
    feedbackNode.gain.value = 0;
    delayWetGain = audioCtx.createGain();
    delayWetGain.gain.value = 0;

    delayNode.connect(feedbackNode);
    feedbackNode.connect(delayNode);
    delayNode.connect(delayWetGain);

    convolverNode = audioCtx.createConvolver();
    reverbGainNode = audioCtx.createGain();
    reverbGainNode.gain.value = 0;
    convolverNode.connect(reverbGainNode);

    panNode = audioCtx.createStereoPanner();
    gainNode = audioCtx.createGain();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;

    const visSplitter = audioCtx.createChannelSplitter(2);
    analyserL = audioCtx.createAnalyser();
    analyserR = audioCtx.createAnalyser();
    analyserL.fftSize = 256;
    analyserR.fftSize = 256;

    const lastFilter = filters[filters.length - 1];
    lastFilter.connect(subsonicFilter);
    subsonicFilter.connect(bassBoostNode);

    // Enrutamiento hacia procesador Vocal Cut mejorado
    bassBoostNode.connect(splitterNode);
    splitterNode.connect(mergerNode, 0, 0);
    splitterNode.connect(mergerNode, 1, 1);

    splitterNode.connect(vocalHighPass, 1);
    vocalHighPass.connect(invGainNode);
    invGainNode.connect(mergerNode, 0, 0);
    invGainNode.connect(mergerNode, 0, 1);

    bassBoostNode.connect(bassKeepLowPass);
    bassKeepLowPass.connect(panNode);

    mergerNode.connect(panNode);
    bassBoostNode.connect(delayNode);
    delayWetGain.connect(panNode);
    bassBoostNode.connect(convolverNode);
    reverbGainNode.connect(panNode);

    // Cadena final protegida por Limitador Maestro + Normalizador activo por defecto
    panNode.connect(normalizerNode);
    normalizerNode.connect(gainNode);
    gainNode.connect(masterLimiter);
    masterLimiter.connect(analyser);
    masterLimiter.connect(visSplitter);
    visSplitter.connect(analyserL, 0);
    visSplitter.connect(analyserR, 1);
    analyser.connect(audioCtx.destination);

    drawVisualizer();
}

// --- INTERFAZ DEL ECUALIZADOR Y DSP CON COLORES POR RANGO Y VALOR ---
const eqContainer = document.getElementById('eq-bands-container');
const eqBandColors = [
    '#ef4444', // 60 Hz  - Sub-graves (Rojo)
    '#f97316', // 170 Hz - Graves (Naranja)
    '#f59e0b', // 310 Hz - Medios-graves (Ámbar)
    '#eab308', // 600 Hz - Medios (Amarillo)
    '#22c55e', // 1K     - Medios-altos (Verde)
    '#06b6d4', // 3K     - Presencia (Cian)
    '#3b82f6', // 6K     - Brillo (Azul)
    '#a855f7'  // 12K    - Aire / Agudos (Violeta)
];

const formatEqVal = (val) => {
    const pct = Math.round((val / 12) * 100);
    const sign = val > 0 ? '+' : '';
    return `${sign}${val}dB (${sign}${pct}%)`;
};

frequencies.forEach((freq, idx) => {
    const band = document.createElement('div');
    band.className = 'eq-band';
    const label = freq >= 1000 ? `${freq / 1000}K` : freq;
    const bandColor = eqBandColors[idx] || '#e09f3e';

    band.innerHTML = `
        <b class="eq-db-val" style="color:${bandColor};">0dB (0%)</b>
        <input type="range" min="-12" max="12" step="1" value="0" data-band="${idx}" style="accent-color:${bandColor};">
        <span style="color:${bandColor} !important;">${label}</span>
    `;
    eqContainer.appendChild(band);

    const slider = band.querySelector('input');
    const valTag = band.querySelector('.eq-db-val');

    slider.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value);
        valTag.textContent = formatEqVal(val);
        if (filters[idx] && eqEnabled) filters[idx].gain.value = val;
    });
});

document.getElementById('eq-presets').addEventListener('change', (e) => {
    if (!eqEnabled) document.getElementById('btn-eq-toggle').click();
    const values = eqPresets[e.target.value];
    const sliders = eqContainer.querySelectorAll('input');
    const valTags = eqContainer.querySelectorAll('.eq-db-val');
    values.forEach((val, idx) => {
        sliders[idx].value = val;
        if (valTags[idx]) valTags[idx].textContent = formatEqVal(val);
        if (filters[idx] && eqEnabled) filters[idx].gain.value = val;
    });
});

document.getElementById('btn-save-eq').addEventListener('click', () => {
    const sliders = eqContainer.querySelectorAll('input');
    const currentVals = Array.from(sliders).map(s => parseFloat(s.value));
    eqPresets.custom = currentVals;
    localStorage.setItem('ethno_custom_eq', JSON.stringify(currentVals));
    document.getElementById('eq-presets').value = 'custom';
    alert('Curva guardada en "★ Mi Preset"');
});

// Ocultar controles EQ/DSP al inicio si está en OFF
const eqBodyElements = document.querySelectorAll('.eq-deck .eq-sliders, .eq-deck .dsp-effects');
eqBodyElements.forEach(el => el.classList.add('hidden'));

document.getElementById('btn-eq-toggle').addEventListener('click', (e) => {
    eqEnabled = !eqEnabled;
    e.target.classList.toggle('active-led', eqEnabled);
    e.target.textContent = eqEnabled ? 'ON' : 'OFF';
    
    // Muestra u oculta el cuerpo del panel EQ y DSP
    eqBodyElements.forEach(el => el.classList.toggle('hidden', !eqEnabled));

    const sliders = eqContainer.querySelectorAll('input');
    filters.forEach((filter, idx) => {
        filter.gain.value = eqEnabled ? parseFloat(sliders[idx].value) : 0;
    });
});

document.getElementById('speed-slider').addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    updatePlaybackPitchAndSpeed();
    document.getElementById('speed-val').textContent = `${val.toFixed(2)}x`;
});

document.getElementById('echo-slider').addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    if (feedbackNode && delayWetGain) {
        feedbackNode.gain.value = val;
        delayWetGain.gain.value = val > 0 ? 0.5 : 0;
    }
    document.getElementById('echo-val').textContent = `${Math.round((val / 0.6) * 100)}%`;
});

document.getElementById('bass-boost-slider').addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    if (bassBoostNode) bassBoostNode.gain.value = val;
    document.getElementById('bass-val').textContent = `${val}dB`;
});

document.getElementById('reverb-select').addEventListener('change', (e) => {
    if (!audioCtx) initAudioEngine();
    const mode = e.target.value;
    if (mode === 'none') {
        reverbGainNode.gain.value = 0;
    } else if (mode === 'pena') {
        convolverNode.buffer = createImpulseResponse(1.2, 3.0);
        reverbGainNode.gain.value = 0.35;
    } else if (mode === 'templo') {
        convolverNode.buffer = createImpulseResponse(2.8, 2.0);
        reverbGainNode.gain.value = 0.5;
    } else if (mode === 'valle') {
        convolverNode.buffer = createImpulseResponse(4.2, 1.5);
        reverbGainNode.gain.value = 0.45;
    }
});

document.getElementById('btn-comp').addEventListener('click', (e) => {
    if (!audioCtx) initAudioEngine();
    compressorEnabled = !compressorEnabled;
    e.target.classList.toggle('active', compressorEnabled);
    e.target.textContent = `COMPRESOR: ${compressorEnabled ? 'ON' : 'OFF'}`;

    bassBoostNode.disconnect();
    if (compressorEnabled) {
        bassBoostNode.connect(compressorNode);
        compressorNode.connect(splitterNode);
    } else {
        bassBoostNode.connect(splitterNode);
    }
    bassBoostNode.connect(delayNode);
    bassBoostNode.connect(convolverNode);
});

document.getElementById('btn-crossfade').addEventListener('click', (e) => {
    crossfadeEnabled = !crossfadeEnabled;
    e.target.classList.toggle('active', crossfadeEnabled);
    e.target.textContent = `CROSSFADE: ${crossfadeEnabled ? 'ON' : 'OFF'}`;
});

// --- INYECCIÓN DE CONTROLES PRO EN PANEL DSP ---
const dspContainer = document.querySelector('.dsp-effects');
const proRack = document.createElement('div');
proRack.style.cssText = 'display:flex; flex-direction:column; gap:6px; margin-top:4px; border-top:1px dashed rgba(255,255,255,0.15); padding-top:6px;';

proRack.innerHTML = `
    <div class="fx-row">
        <div class="fx-box">
            <div style="display:flex; justify-content:space-between; align-items:center;">
                <span>TONO: <b id="pitch-val">0 st</b></span>
                <button id="btn-432hz" class="mini-btn" style="padding:1px 5px;">440 Hz</button>
            </div>
            <input type="range" id="pitch-slider" min="-6" max="6" step="1" value="0">
        </div>
        <div class="fx-box">
            <span>BOOST VOL: <b id="boost-val">100%</b></span>
            <input type="range" id="boost-slider" min="1" max="2.5" step="0.05" value="1">
        </div>
    </div>
    <div class="dsp-toggles">
        <button id="btn-karaoke" class="toggle-btn">🎤 VOZ: NORMAL</button>
        <button id="btn-replaygain" class="toggle-btn active">🔊 NIVEL: AUTO</button>
    </div>
    <div style="display:flex; gap:4px; align-items:center;">
        <select id="sleep-timer-select" style="flex:1;">
            <option value="0">⏱ Sleep Timer: OFF</option>
            <option value="15">⏱ Apagar en 15 min</option>
            <option value="30">⏱ Apagar en 30 min</option>
            <option value="45">⏱ Apagar en 45 min</option>
            <option value="60">⏱ Apagar en 60 min</option>
            <option value="90">⏱ Apagar en 90 min</option>
            <option value="120">⏱ Apagar en 120 min</option>
        </select>
        <span id="sleep-countdown" style="color:var(--screen-text); font-size:0.65rem;"></span>
    </div>
`;

dspContainer.appendChild(proRack);

let volumeBoostFactor = 1.0;

function applyMasterVolume() {
    if (!gainNode) return;
    const baseVol = parseFloat(document.getElementById('volume-slider').value);
    const karaokeComp = vocalCutEnabled ? 0.85 : 1.0;
    gainNode.gain.value = baseVol * volumeBoostFactor * karaokeComp;
}

document.getElementById('boost-slider').addEventListener('input', (e) => {
    volumeBoostFactor = parseFloat(e.target.value);
    document.getElementById('boost-val').textContent = `${Math.round(volumeBoostFactor * 100)}%`;
    applyMasterVolume();
});


document.getElementById('pitch-slider').addEventListener('input', (e) => {
    pitchShiftSemitones = parseInt(e.target.value, 10);
    document.getElementById('pitch-val').textContent = `${pitchShiftSemitones > 0 ? '+' : ''}${pitchShiftSemitones} st`;
    updatePlaybackPitchAndSpeed();
});

document.getElementById('btn-432hz').addEventListener('click', (e) => {
    is432Hz = !is432Hz;
    e.target.classList.toggle('active', is432Hz);
    e.target.textContent = is432Hz ? '432 Hz' : '440 Hz';
    updatePlaybackPitchAndSpeed();
});

document.getElementById('btn-karaoke').addEventListener('click', (e) => {
    if (!audioCtx) initAudioEngine();
    vocalCutEnabled = !vocalCutEnabled;
    e.target.classList.toggle('active', vocalCutEnabled);
    e.target.textContent = vocalCutEnabled ? '🎤 KARAOKE: ON' : '🎤 VOZ: NORMAL';
    invGainNode.gain.value = vocalCutEnabled ? -1.0 : 0;
    // Compensa levemente el nivel para que los bajos no saturen al sumar canales
    applyMasterVolume();

});

document.getElementById('btn-replaygain').addEventListener('click', (e) => {
    if (!audioCtx) initAudioEngine();
    autoGainEnabled = !autoGainEnabled;
    e.target.classList.toggle('active', autoGainEnabled);
    e.target.textContent = autoGainEnabled ? '🔊 NIVEL: AUTO' : '🔊 NIVEL: OFF';

    panNode.disconnect();
    if (autoGainEnabled) {
        panNode.connect(normalizerNode);
        normalizerNode.connect(gainNode);
    } else {
        panNode.connect(gainNode);
    }
});

// --- TEMPORIZADOR DE APAGADO CON FADE-OUT ---
let sleepInterval = null;
document.getElementById('sleep-timer-select').addEventListener('change', (e) => {
    clearInterval(sleepInterval);
    const mins = parseInt(e.target.value, 10);
    const label = document.getElementById('sleep-countdown');
    if (mins === 0) {
        label.textContent = '';
        return;
    }
    let secondsLeft = mins * 60;
    sleepInterval = setInterval(() => {
        secondsLeft--;
        label.textContent = formatTime(secondsLeft);
        if (secondsLeft <= 10 && gainNode && secondsLeft > 0) {
            const targetVol = parseFloat(document.getElementById('volume-slider').value) * volumeBoostFactor;
            gainNode.gain.value = (secondsLeft / 10) * targetVol;
        }
        if (secondsLeft <= 0) {
            clearInterval(sleepInterval);
            audio.pause();
            label.textContent = '💤';
            e.target.value = '0';
            applyMasterVolume();
        }

    }, 1000);
});

// --- BUCLE A-B PARA MÚSICOS ---
function formatTime(sec) {
    const m = Math.floor(sec / 60).toString().padStart(2, '0');
    const s = Math.floor(sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
}

function updateAbStatus() {
    const aText = loopPointA !== null ? formatTime(loopPointA) : '--:--';
    const bText = loopPointB !== null ? formatTime(loopPointB) : '--:--';
    document.getElementById('ab-status').textContent = `${aText}→${bText}`;
}

document.getElementById('btn-loop-a').addEventListener('click', (e) => {
    loopPointA = audio.currentTime;
    e.target.classList.add('active');
    updateAbStatus();
});

document.getElementById('btn-loop-b').addEventListener('click', (e) => {
    if (loopPointA === null) return;
    loopPointB = audio.currentTime;
    e.target.classList.add('active');
    updateAbStatus();
});

document.getElementById('btn-loop-clear').addEventListener('click', () => {
    loopPointA = null;
    loopPointB = null;
    document.getElementById('btn-loop-a').classList.remove('active');
    document.getElementById('btn-loop-b').classList.remove('active');
    updateAbStatus();
});

// --- AFINADOR CROMÁTICO ---
let tunerActive = false;
let micStream, tunerAnalyser, tunerInterval;
const noteStrings = new Array("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B");

document.getElementById('btn-tuner-toggle').addEventListener('click', async (e) => {
    const panel = document.getElementById('tuner-panel');
    tunerActive = !tunerActive;
    e.target.classList.toggle('active', tunerActive);
    panel.classList.toggle('hidden', !tunerActive);

    if (tunerActive) {
        try {
            if (!audioCtx) initAudioEngine();
            if (audioCtx.state === 'suspended') await audioCtx.resume();
            micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const micSource = audioCtx.createMediaStreamSource(micStream);
            tunerAnalyser = audioCtx.createAnalyser();
            tunerAnalyser.fftSize = 2048;
            micSource.connect(tunerAnalyser);
            runTuner();
        } catch (err) {
            alert('Permite el acceso al micrófono para usar el afinador.');
            tunerActive = false;
            panel.classList.add('hidden');
            e.target.classList.remove('active');
        }
    } else {
        stopTuner();
    }
});

function stopTuner() {
    clearInterval(tunerInterval);
    if (micStream) micStream.getTracks().forEach(t => t.stop());
}

function autoCorrelate(buf, sampleRate) {
    let SIZE = buf.length;
    let rms = 0;
    for (let i = 0; i < SIZE; i++) rms += buf[i] * buf[i];
    rms = Math.sqrt(rms / SIZE);
    if (rms < 0.015) return -1;

    let r1 = 0, r2 = SIZE - 1, thres = 0.2;
    for (let i = 0; i < SIZE / 2; i++) if (Math.abs(buf[i]) < thres) { r1 = i; break; }
    for (let i = 1; i < SIZE / 2; i++) if (Math.abs(buf[SIZE - i]) < thres) { r2 = SIZE - i; break; }

    buf = buf.slice(r1, r2);
    SIZE = buf.length;
    const c = new Array(SIZE).fill(0);
    for (let i = 0; i < SIZE; i++) {
        for (let j = 0; j < SIZE - i; j++) c[i] = c[i] + buf[j] * buf[j + i];
    }

    let d = 0;
    while (c[d] > c[d + 1]) d++;
    let maxval = -1, maxpos = -1;
    for (let i = d; i < SIZE; i++) {
        if (c[i] > maxval) { maxval = c[i]; maxpos = i; }
    }
    return sampleRate / maxpos;
}

function runTuner() {
    const buf = new Float32Array(tunerAnalyser.fftSize);
    tunerInterval = setInterval(() => {
        tunerAnalyser.getFloatTimeDomainData(buf);
        const pitch = autoCorrelate(buf, audioCtx.sampleRate);
        if (pitch !== -1 && pitch > 60 && pitch < 1200) {
            const refA4 = parseFloat(document.getElementById('tuner-ref').value);
            const noteNum = 12 * (Math.log(pitch / refA4) / Math.log(2)) + 69;
            const roundedNote = Math.round(noteNum);
            const cents = Math.floor((noteNum - roundedNote) * 100);
            const noteName = noteStrings[roundedNote % 12];
            const octave = Math.floor(roundedNote / 12) - 1;

            document.getElementById('tuner-note').textContent = `${noteName}${octave}`;
            document.getElementById('tuner-freq').textContent = `${pitch.toFixed(1)} Hz`;
            const pct = Math.max(5, Math.min(95, 50 + cents));
            const needle = document.getElementById('tuner-needle');
            needle.style.left = `${pct}%`;
            needle.style.background = Math.abs(cents) <= 5 ? '#4ade80' : '#e09f3e';
        }
    }, 90);
}

// --- INDEXEDDB PARA RECORDAR CARPETA ---
const DB_NAME = 'EthnoPlayerDB';
const STORE_NAME = 'handles';

function openDB() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE_NAME);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function saveDirHandle(dirHandle) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(dirHandle, getUserStorageKey('saved_music_folder'));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}

async function getSavedDirHandle() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(getUserStorageKey('saved_music_folder'));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function clearSavedDirHandle() {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(getUserStorageKey('saved_music_folder'));
}

// --- LECTURA DIRECTA DESDE DISPOSITIVO ---
const supportedAudioExts = new Array('mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus', 'webm', 'wma', 'alac');
let currentObjectUrl = null;

async function scanDirectoryHandle(dirHandle, path = '') {
    const entries = new Array();
    for await (const entry of dirHandle.values()) {
        if (entry.kind === 'file') {
            const ext = entry.name.split('.').pop().toLowerCase();
            if (supportedAudioExts.includes(ext)) {
                entries.push({
                    name: entry.name.replace(/\.[^/.]+$/, ""),
                    handle: entry,
                    ext: ext.toUpperCase(),
                    sortPath: path + entry.name
                });
            }
        } else if (entry.kind === 'directory') {
            const subEntries = await scanDirectoryHandle(entry, `${path}${entry.name}/`);
            entries.push(...subEntries);
        }
    }
    return entries;
}

async function loadFromDirectoryHandle(dirHandle, autoPlayFirst = false) {
    titleEl.textContent = `Escaneando "${dirHandle.name}"...`;
    const foundTracks = await scanDirectoryHandle(dirHandle);
    foundTracks.sort((a, b) => a.sortPath.localeCompare(b.sortPath, undefined, { numeric: true, sensitivity: 'base' }));

    if (foundTracks.length > 0) {
        if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
        playlist = foundTracks;
        fullLibrary = [...foundTracks];
        activePlaylistTab = 'ALL';
        renderPlaylistTabs();
        currentIndex = -1;
        renderPlaylist();

        if (autoPlayFirst) {
            loadTrack(0, 0, true);
        } else {
            const lastTrackName = localStorage.getItem(getUserStorageKey('ethno_last_track'));
            const lastTime = parseFloat(localStorage.getItem(getUserStorageKey('ethno_last_time'))) || 0;
            const savedIdx = playlist.findIndex(t => t.name === lastTrackName);

            if (savedIdx !== -1) {
                await loadTrack(savedIdx, lastTime, false);
            } else {
                titleEl.textContent = `★ ${dirHandle.name} (${foundTracks.length} pistas) ★`;
            }
        }
    } else {
        titleEl.textContent = 'No se encontraron audios compatibles.';
    }
}

document.querySelector('label[for="folder-input"]')?.addEventListener('click', async (e) => {
    if ('showDirectoryPicker' in window) {
        e.preventDefault();
        try {
            const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
            await saveDirHandle(dirHandle);
            await loadFromDirectoryHandle(dirHandle, true);
        } catch (err) {
            if (err.name !== 'AbortError') console.warn('Fallback:', err);
        }
    }
});

function processSelectedFiles(fileList, replaceList = false) {
    const files = Array.from(fileList);
    files.sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name, undefined, { numeric: true, sensitivity: 'base' }));

    if (replaceList) {
        if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
        playlist = new Array();
        currentIndex = -1;
    }

    let addedCount = 0;
    files.forEach(file => {
        const ext = file.name.split('.').pop().toLowerCase();
        if (file.type.startsWith('audio/') || supportedAudioExts.includes(ext)) {
            playlist.push({
                name: file.name.replace(/\.[^/.]+$/, ""),
                fileRef: file,
                ext: ext.toUpperCase()
            });
            addedCount++;
        }
    });

    if (addedCount > 0) {
        fullLibrary = [...playlist];
        activePlaylistTab = 'ALL';
        renderPlaylistTabs();
        renderPlaylist();
        if (currentIndex === -1) loadTrack(0);
    } else {
        alert('No se encontraron archivos de audio compatibles.');
    }
}

fileInput.addEventListener('change', (e) => { processSelectedFiles(e.target.files, false); e.target.value = ''; });
folderInput.addEventListener('change', (e) => { processSelectedFiles(e.target.files, true); e.target.value = ''; });

document.getElementById('playlist-search').addEventListener('input', (e) => {
    renderPlaylist(e.target.value.toLowerCase());
});

document.getElementById('btn-clear-list').addEventListener('click', async () => {
    audio.pause();
    audio.src = '';
    if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
    currentObjectUrl = null;
    playlist = new Array();
    fullLibrary = new Array();
    activePlaylistTab = 'ALL';
    renderPlaylistTabs();
    currentIndex = -1;
    await clearSavedDirHandle();
    titleEl.textContent = 'Lista vacía. Carga música...';
    timeEl.textContent = '00:00';
    formatBadge.textContent = 'READY';
    trackCountEl.textContent = '0';
    playlistEl.innerHTML = '<li class="empty-msg">Carga archivos o una carpeta completa de música</li>';
});

// --- GUARDADO MASIVO DE PLAYLISTS ---
let fullLibrary = new Array();
let customPlaylists = JSON.parse(localStorage.getItem(getUserStorageKey('ethno_playlists'))) || {};
let activePlaylistTab = 'ALL';

// --- BOTÓN PARA OCULTAR / MOSTRAR TODA LA PLAYLIST ---
const playlistDeck = document.querySelector('.playlist-deck');
const playlistTitleBar = playlistDeck?.querySelector('.title-bar');
if (playlistDeck && playlistTitleBar) {
    const btnTogglePl = document.createElement('button');
    btnTogglePl.id = 'btn-toggle-playlist';
    btnTogglePl.className = 'mini-btn';
    btnTogglePl.textContent = '👁 OCULTAR';

    const setPlaylistVisibility = (hidden) => {
        Array.from(playlistDeck.children).forEach(child => {
            if (child !== playlistTitleBar) {
                child.classList.toggle('hidden', hidden);
            }
        });
        btnTogglePl.textContent = hidden ? '👁 MOSTRAR' : '👁 OCULTAR';
        localStorage.setItem('ethno_playlist_hidden', hidden ? '1' : '0');
    };

    btnTogglePl.addEventListener('click', () => {
        const isCurrentlyHidden = btnTogglePl.textContent.includes('MOSTRAR');
        setPlaylistVisibility(!isCurrentlyHidden);
    });

    playlistTitleBar.appendChild(btnTogglePl);

    // Restaurar estado oculto/visible guardado
    if (localStorage.getItem('ethno_playlist_hidden') === '1') {
        setPlaylistVisibility(true);
    }
}

const plBar = document.createElement('div');
plBar.style.cssText = 'display:flex; gap:4px; overflow-x:auto; margin-bottom:6px; padding-bottom:2px;';
const searchInputEl = document.getElementById('playlist-search');
searchInputEl.parentNode.insertBefore(plBar, searchInputEl);

function renderPlaylistTabs() {
    plBar.innerHTML = '';

    // Botón para guardar TODOS los temas actuales en una playlist de golpe
    const btnSaveAll = document.createElement('button');
    btnSaveAll.className = 'mini-btn';
    btnSaveAll.style.borderColor = '#4ade80';
    btnSaveAll.style.color = '#4ade80';
    btnSaveAll.textContent = '💾 NUEVA PLAYLIST';
    btnSaveAll.onclick = () => {
        if (playlist.length === 0) return alert('Primero carga una carpeta o archivos de música.');
        const name = prompt(`Guardar los ${playlist.length} temas cargados como Playlist:\n(Ej: Reggae, Funk, Andina, 70s)`);
        if (name && name.trim()) {
            const cleanName = name.trim();
            customPlaylists[cleanName] = currentFilteredList.map(item => item.track.name);            localStorage.setItem(getUserStorageKey('ethno_playlists'), JSON.stringify(customPlaylists));
            switchPlaylistTab(cleanName);
        }
    };
    plBar.appendChild(btnSaveAll);

    // Pestaña con toda la biblioteca cargada
    const btnAll = document.createElement('button');
    btnAll.className = `mini-btn ${activePlaylistTab === 'ALL' ? 'active' : ''}`;
    btnAll.textContent = `📚 TODO (${fullLibrary.length})`;
    btnAll.onclick = () => switchPlaylistTab('ALL');
    plBar.appendChild(btnAll);

    // Pestañas de playlists guardadas
    Object.keys(customPlaylists).forEach(plName => {
        const btn = document.createElement('button');
        btn.className = `mini-btn ${activePlaylistTab === plName ? 'active' : ''}`;
        btn.textContent = `🎵 ${plName} (${customPlaylists[plName].length})`;
        btn.onclick = () => switchPlaylistTab(plName);
        plBar.appendChild(btn);
    });

    // Botones para vaciar o borrar la playlist activa
    if (activePlaylistTab !== 'ALL') {
        const btnEmptyPl = document.createElement('button');
        btnEmptyPl.className = 'mini-btn';
        btnEmptyPl.style.borderColor = '#f59e0b';
        btnEmptyPl.style.color = '#f59e0b';
        btnEmptyPl.textContent = '🧹 VACIAR PLAYLIST';
        btnEmptyPl.onclick = () => {
            if (confirm(`¿Vaciar todos los temas de "${activePlaylistTab}"?`)) {
                customPlaylists[activePlaylistTab] = [];
                localStorage.setItem(getUserStorageKey('ethno_playlists'), JSON.stringify(customPlaylists));
                switchPlaylistTab(activePlaylistTab);
            }
        };
        plBar.appendChild(btnEmptyPl);

        const btnDel = document.createElement('button');
        btnDel.className = 'mini-btn';
        btnDel.style.borderColor = '#dc2626';
        btnDel.style.color = '#dc2626';
        btnDel.textContent = '🗑 BORRAR LISTA';
        btnDel.onclick = () => {
            if (confirm(`¿Seguro que quieres borrar la playlist "${activePlaylistTab}"?`)) {
                delete customPlaylists[activePlaylistTab];
                localStorage.setItem(getUserStorageKey('ethno_playlists'), JSON.stringify(customPlaylists));
                switchPlaylistTab('ALL');
            }
        };
        plBar.appendChild(btnDel);
    }
}

function switchPlaylistTab(tabName) {
    activePlaylistTab = tabName;
    if (tabName === 'ALL') {
        playlist = [...fullLibrary];
    } else {
        const savedNames = customPlaylists[tabName] || new Array();
        playlist = fullLibrary.filter(t => savedNames.includes(t.name));
    }
    renderPlaylistTabs();
    renderPlaylist(searchInputEl.value.toLowerCase());
}

// --- RENDERIZADO PROGRESIVO (+10,000 TEMAS) ---
let renderedCount = 0;
let currentFilteredList = new Array();
const PAGE_SIZE = 150;

function removeTrackAt(indexToRemove) {
    const removedTrack = playlist[indexToRemove];
    if (!removedTrack) return;

    // Si estamos dentro de una playlist personalizada, la quitamos también de ahí
    if (activePlaylistTab !== 'ALL' && customPlaylists[activePlaylistTab]) {
        customPlaylists[activePlaylistTab] = customPlaylists[activePlaylistTab].filter(
            name => name !== removedTrack.name
        );
        localStorage.setItem(getUserStorageKey('ethno_playlists'), JSON.stringify(customPlaylists));
        renderPlaylistTabs();
    } else {
        // Si estamos en TODO, la quitamos de la biblioteca cargada
        fullLibrary = fullLibrary.filter(t => t !== removedTrack);
        renderPlaylistTabs();
    }

    playlist.splice(indexToRemove, 1);

    // Ajustar reproducción si se eliminó la pista actual o una anterior
    if (indexToRemove === currentIndex) {
        audio.pause();
        audio.src = '';
        if (playlist.length > 0) {
            const nextIdx = Math.min(indexToRemove, playlist.length - 1);
            loadTrack(nextIdx, 0, !audio.paused);
        } else {
            currentIndex = -1;
            titleEl.textContent = 'Lista vacía. Carga música...';
            timeEl.textContent = '00:00';
            formatBadge.textContent = 'READY';
        }
    } else if (indexToRemove < currentIndex) {
        currentIndex--;
    }

    renderPlaylist(document.getElementById('playlist-search').value.toLowerCase());
}

function appendPlaylistBatch() {
    const fragment = document.createDocumentFragment();
    const limit = Math.min(renderedCount + PAGE_SIZE, currentFilteredList.length);

    for (let i = renderedCount; i < limit; i++) {
        const item = currentFilteredList[i];
        const li = document.createElement('li');
        li.className = 'playlist-row';
        if (item.realIndex === currentIndex) li.classList.add('playing');

        const spanTitle = document.createElement('span');
        spanTitle.className = 'track-row-title';
        spanTitle.textContent = `${item.realIndex + 1}. ${item.track.name}`;
        spanTitle.addEventListener('click', () => loadTrack(item.realIndex));

        const btnRemove = document.createElement('button');
        btnRemove.className = 'btn-remove-track';
        btnRemove.title = 'Eliminar canción';
        btnRemove.textContent = '✕';
        btnRemove.addEventListener('click', (e) => {
            e.stopPropagation();
            removeTrackAt(item.realIndex);
        });

        li.appendChild(spanTitle);
        li.appendChild(btnRemove);
        fragment.appendChild(li);
    }

    playlistEl.appendChild(fragment);
    renderedCount = limit;
}

playlistEl.addEventListener('scroll', () => {
    if (playlistEl.scrollTop + playlistEl.clientHeight >= playlistEl.scrollHeight - 60) {
        if (renderedCount < currentFilteredList.length) appendPlaylistBatch();
    }
});

function renderPlaylist(filterText = '') {
    playlistEl.innerHTML = '';
    trackCountEl.textContent = playlist.length;
    renderedCount = 0;

    currentFilteredList = new Array();
    playlist.forEach((track, index) => {
        if (!filterText || track.name.toLowerCase().includes(filterText)) {
            currentFilteredList.push({ track: track, realIndex: index });
        }
    });

    if (currentFilteredList.length === 0 && activePlaylistTab !== 'ALL') {
        playlistEl.innerHTML = `<li class="empty-msg">Conecta la carpeta raíz donde están estos archivos para reproducir "${activePlaylistTab}".</li>`;
        return;
    }

    // Si la canción actual está más abajo de los primeros 150, cargamos hasta ella
    const activePos = currentFilteredList.findIndex(item => item.realIndex === currentIndex);
    while (renderedCount < currentFilteredList.length && (renderedCount === 0 || (activePos !== -1 && renderedCount <= activePos))) {
        appendPlaylistBatch();
    }

    // Desplazar solo dentro de la caja de playlist sin mover la pantalla principal
    const playingLi = playlistEl.querySelector('li.playing');
    if (playingLi) {
        playlistEl.scrollTop = playingLi.offsetTop - playlistEl.offsetTop - (playlistEl.clientHeight / 2);
    }

}

renderPlaylistTabs();

function updateMediaSession(track) {
    if ('mediaSession' in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({
            title: track.name,
            artist: 'Ethno Player Pro',
            album: 'Colección Andina',
            artwork: new Array({ src: '/icon-512.png', sizes: '512x512', type: 'image/png' })
        });
        navigator.mediaSession.setActionHandler('play', () => audio.play());
        navigator.mediaSession.setActionHandler('pause', () => audio.pause());
        navigator.mediaSession.setActionHandler('previoustrack', () => document.getElementById('btn-prev').click());
        navigator.mediaSession.setActionHandler('nexttrack', () => playNext());
    }
}

async function loadTrack(index, startTime = 0, autoPlay = true) {
    if (index < 0 || index >= playlist.length) return;
    initAudioEngine();
    if (audioCtx.state === 'suspended') await audioCtx.resume();

    document.getElementById('btn-loop-clear').click();
    currentIndex = index;
    const track = playlist[currentIndex];

    localStorage.setItem(getUserStorageKey('ethno_last_track'), track.name);

    if (currentObjectUrl) {
        URL.revokeObjectURL(currentObjectUrl);
        currentObjectUrl = null;
    }

    let fileObj = track.fileRef;
    if (track.handle) fileObj = await track.handle.getFile();

    currentObjectUrl = URL.createObjectURL(fileObj);
    audio.src = currentObjectUrl;
    audio.load();

    if (startTime > 0) {
        audio.addEventListener('loadedmetadata', function setInitialTime() {
            audio.currentTime = startTime;
            audio.removeEventListener('loadedmetadata', setInitialTime);
        });
    }

    titleEl.textContent = `★ ${track.name} ★`;
    formatBadge.textContent = track.ext;
    renderPlaylist(document.getElementById('playlist-search').value.toLowerCase());
    updateMediaSession(track);

    if (crossfadeEnabled && gainNode && autoPlay) {
        const targetVol = parseFloat(document.getElementById('volume-slider').value);
        gainNode.gain.setValueAtTime(0.05, audioCtx.currentTime);
        gainNode.gain.linearRampToValueAtTime(targetVol, audioCtx.currentTime + 2.0);
    }

    if (autoPlay) {
        try {
            await audio.play();
            if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
        } catch (err) {
            console.warn("Pausado por el sistema:", err);
        }
    }
}

document.addEventListener('visibilitychange', () => {
    if (document.hidden && !audio.paused && audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
});

document.getElementById('btn-play').addEventListener('click', () => {
    if (playlist.length === 0) return fileInput.click();
    initAudioEngine();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    audio.play();
});

document.getElementById('btn-play-all').addEventListener('click', (e) => {
    if (playlist.length === 0) return fileInput.click();
    playAllMode = !playAllMode;
    e.target.classList.toggle('active', playAllMode);

    if (playAllMode && audio.paused) {
        initAudioEngine();
        if (audioCtx.state === 'suspended') audioCtx.resume();
        currentIndex === -1 ? loadTrack(0) : audio.play();
    }
});

document.getElementById('btn-pause').addEventListener('click', () => audio.pause());
document.getElementById('btn-stop').addEventListener('click', () => { audio.pause(); audio.currentTime = 0; });
document.getElementById('btn-next').addEventListener('click', playNext);
document.getElementById('btn-prev').addEventListener('click', () => {
    let prev = currentIndex - 1;
    if (prev < 0) prev = playlist.length - 1;
    loadTrack(prev);
});

function playNext() {
    if (playlist.length === 0) return;
    let next = isShuffle ? Math.floor(Math.random() * playlist.length) : (currentIndex + 1) % playlist.length;
    loadTrack(next);
}

audio.addEventListener('ended', () => {
    if (isLoop) {
        audio.currentTime = 0;
        audio.play();
    } else if (playAllMode) {
        if (isShuffle || currentIndex + 1 < playlist.length) {
            playNext();
        } else {
            playAllMode = false;
            document.getElementById('btn-play-all').classList.remove('active');
        }
    }
});

document.getElementById('btn-loop').addEventListener('click', (e) => { isLoop = !isLoop; e.target.classList.toggle('active', isLoop); });
document.getElementById('btn-shuffle').addEventListener('click', (e) => { isShuffle = !isShuffle; e.target.classList.toggle('active', isShuffle); });

audio.addEventListener('timeupdate', () => {
    if (!audio.duration) return;
    if (loopPointA !== null && loopPointB !== null && audio.currentTime >= loopPointB) audio.currentTime = loopPointA;
    if (crossfadeEnabled && !isLoop && audio.duration - audio.currentTime <= 3 && audio.duration > 6) {
        playNext();
        return;
    }
    seekBar.value = (audio.currentTime / audio.duration) * 100;
    timeEl.textContent = formatTime(audio.currentTime);
        if (Math.floor(audio.currentTime) % 5 === 0) {
        localStorage.setItem(getUserStorageKey('ethno_last_time'), audio.currentTime);
    }
});

seekBar.addEventListener('input', () => { if (audio.duration) audio.currentTime = (seekBar.value / 100) * audio.duration; });
// --- INDICADORES VISUALES DE % Y COLOR EN VOL Y BAL (L / R) ---
const volSliderEl = document.getElementById('volume-slider');
const panSliderEl = document.getElementById('pan-slider');

let volPctBadge = document.getElementById('vol-pct-val');
if (!volPctBadge && volSliderEl) {
    volPctBadge = document.createElement('b');
    volPctBadge.id = 'vol-pct-val';
    volPctBadge.style.cssText = 'min-width: 38px; text-align: right; color: #ffd166; font-size: 0.72rem;';
    volPctBadge.textContent = `${Math.round(parseFloat(volSliderEl.value) * 100)}%`;
    volSliderEl.parentElement.appendChild(volPctBadge);
}

let balPctBadge = document.getElementById('bal-pct-val');
if (!balPctBadge && panSliderEl) {
    balPctBadge = document.createElement('b');
    balPctBadge.id = 'bal-pct-val';
    balPctBadge.style.cssText = 'min-width: 48px; text-align: right; font-size: 0.72rem;';
    panSliderEl.parentElement.appendChild(balPctBadge);
}

function updatePanIndicator() {
    if (!panSliderEl || !balPctBadge) return;
    const val = parseFloat(panSliderEl.value);
    if (panNode) panNode.pan.value = val;

    const pct = Math.round(Math.abs(val) * 100);
    if (val < -0.02) {
        balPctBadge.textContent = `L ${pct}%`;
        balPctBadge.style.color = '#38bdf8'; // Azul canal Izquierdo (L)
        panSliderEl.style.accentColor = '#38bdf8';
    } else if (val > 0.02) {
        balPctBadge.textContent = `R ${pct}%`;
        balPctBadge.style.color = '#fb7185'; // Coral/Rojo canal Derecho (R)
        panSliderEl.style.accentColor = '#fb7185';
    } else {
        balPctBadge.textContent = 'C 0%';
        balPctBadge.style.color = '#4ade80'; // Verde centrado
        panSliderEl.style.accentColor = '#4ade80';
    }
}

volSliderEl?.addEventListener('input', () => {
    if (volPctBadge) volPctBadge.textContent = `${Math.round(parseFloat(volSliderEl.value) * 100)}%`;
    applyMasterVolume();
});

panSliderEl?.addEventListener('input', updatePanIndicator);
updatePanIndicator();
document.getElementById('theme-selector').addEventListener('change', (e) => { document.body.className = e.target.value; });

document.getElementById('visualizer').addEventListener('click', () => { visMode = (visMode + 1) % 5; });

function drawVisualizer() {
    const canvas = document.getElementById('visualizer');
    const ctx = canvas.getContext('2d');
    const bufferLength = analyser.frequencyBinCount;
    const freqData = new Uint8Array(bufferLength);
    const waveData = new Uint8Array(bufferLength);
    const leftData = new Uint8Array(bufferLength);
    const rightData = new Uint8Array(bufferLength);
    const peaks = new Array(32).fill(0);

    function renderFrame() {
        requestAnimationFrame(renderFrame);
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        if (visMode === 0) {
            // Modo 1: Barras clásicas
            analyser.getByteFrequencyData(freqData);
            const barWidth = (canvas.width / bufferLength) * 1.8;
            let x = 0;
            for (let i = 0; i < bufferLength; i++) {
                const barHeight = (freqData[i] / 255) * canvas.height;
                ctx.fillStyle = i % 2 === 0 ? '#e09f3e' : '#b8432e';
                ctx.fillRect(x, canvas.height - barHeight, barWidth - 1, barHeight);
                x += barWidth;
            }
        } else if (visMode === 1) {
            // Modo 2: Osciloscopio
            analyser.getByteTimeDomainData(waveData);
            ctx.lineWidth = 2;
            ctx.strokeStyle = '#f4d35e';
            ctx.beginPath();
            const sliceWidth = canvas.width / bufferLength;
            let x = 0;
            for (let i = 0; i < bufferLength; i++) {
                const v = waveData[i] / 128.0;
                const y = (v * canvas.height) / 2;
                i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
                x += sliceWidth;
            }
            ctx.stroke();
        } else if (visMode === 2) {
            // Modo 3: Vúmetro estéreo
            analyser.getByteFrequencyData(freqData);
            const avg = freqData.reduce((a, b) => a + b, 0) / bufferLength;
            const level = Math.min(1, avg / 140);
            ctx.fillStyle = '#2a6f97';
            ctx.fillRect(4, 6, (canvas.width - 8) * level, 10);
            ctx.fillStyle = level > 0.8 ? '#dc2626' : '#e09f3e';
            ctx.fillRect(4, 20, (canvas.width - 8) * (level * 0.92), 10);
        } else if (visMode === 3) {
            // Modo 4: Analizador de Espectro Logarítmico con picos de caída
            analyser.getByteFrequencyData(freqData);
            const numBands = 32;
            const bandW = canvas.width / numBands;
            for (let i = 0; i < numBands; i++) {
                const logIdx = Math.floor(Math.pow(i / numBands, 1.8) * (bufferLength * 0.85));
                const val = (freqData[logIdx] / 255) * canvas.height;
                if (val > peaks[i]) peaks[i] = val;
                else peaks[i] = Math.max(0, peaks[i] - 0.6);

                ctx.fillStyle = '#2a6f97';
                ctx.fillRect(i * bandW + 1, canvas.height - val, bandW - 2, val);
                ctx.fillStyle = '#f4d35e';
                ctx.fillRect(i * bandW + 1, canvas.height - peaks[i] - 2, bandW - 2, 2);
            }
        } else {
            // Modo 5: Medidor de Fase Estéreo (Goniómetro)
            analyserL.getByteTimeDomainData(leftData);
            analyserR.getByteTimeDomainData(rightData);
            const cx = canvas.width / 2;
            const cy = canvas.height / 2;
            ctx.strokeStyle = 'rgba(255,255,255,0.15)';
            ctx.beginPath();
            ctx.moveTo(cx, 0); ctx.lineTo(cx, canvas.height);
            ctx.moveTo(0, cy); ctx.lineTo(canvas.width, cy);
            ctx.stroke();

            ctx.fillStyle = '#4ade80';
            for (let i = 0; i < bufferLength; i += 2) {
                const l = (leftData[i] - 128) / 128;
                const r = (rightData[i] - 128) / 128;
                const x = cx + (l - r) * (cx * 0.85);
                const y = cy - (l + r) * (cy * 0.85);
                ctx.fillRect(x, y, 2, 2);
            }
        }
    }
    renderFrame();
}

document.body.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('drag-over'); });
document.body.addEventListener('dragleave', () => { document.body.classList.remove('drag-over'); });
document.body.addEventListener('drop', (e) => {
    e.preventDefault();
    document.body.classList.remove('drag-over');
    if (e.dataTransfer.files.length > 0) processSelectedFiles(e.dataTransfer.files);
});

document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.code === 'Space') {
        e.preventDefault();
        audio.paused ? document.getElementById('btn-play').click() : audio.pause();
    } else if (e.code === 'ArrowRight') {
        playNext();
    } else if (e.code === 'ArrowLeft') {
        document.getElementById('btn-prev').click();
    }
});

// Evitar que el navegador restaure el scroll abajo al recargar
if ('scrollRestoration' in history) {
    history.scrollRestoration = 'manual';
}

window.addEventListener('DOMContentLoaded', async () => {
    window.scrollTo(0, 0);

    if (!('showDirectoryPicker' in window)) return;
    try {
        const savedHandle = await getSavedDirHandle();
        if (!savedHandle) return;

        let perm = await savedHandle.queryPermission({ mode: 'read' });
        if (perm !== 'granted') {
            // Intenta solicitar permiso directamente; si el navegador exige toque, pide el permiso al primer clic en pantalla
            try {
                perm = await savedHandle.requestPermission({ mode: 'read' });
            } catch {
                perm = 'prompt';
            }
        }

        if (perm === 'granted') {
            await loadFromDirectoryHandle(savedHandle, false);
            window.scrollTo(0, 0);
        } else {
            titleEl.textContent = `Toca para activar: "${savedHandle.name}"`;
            playlistEl.innerHTML = `<li id="btn-reconnect-folder" style="color: var(--screen-text); text-align: center; font-weight: bold; padding: 14px;">📂 RECONECTAR CARPETA "${savedHandle.name.toUpperCase()}"</li>`;

            const unlockFolderOnce = async () => {
                document.removeEventListener('pointerdown', unlockFolderOnce);
                try {
                    const status = await savedHandle.requestPermission({ mode: 'read' });
                    if (status === 'granted') {
                        await loadFromDirectoryHandle(savedHandle, false);
                        window.scrollTo(0, 0);
                    }
                } catch (e) {}
            };

            document.getElementById('btn-reconnect-folder')?.addEventListener('click', unlockFolderOnce);
            document.addEventListener('pointerdown', unlockFolderOnce, { once: true });
        }
    } catch (err) {
        console.warn('Error al restaurar carpeta:', err);
    }
});

// --- CHAKANAS TALLADAS EN LAS 4 ESQUINAS DEL MARCO ---
const containerEl = document.querySelector('.winamp-rack') || document.body.firstElementChild;
if (containerEl) {
    const chakanaSvg = `
        <svg viewBox="0 0 24 24" fill="#d99b38" stroke="#4a2e16" stroke-width="1">
            <path d="M9 1h6v4h4v4h4v6h-4v4h-4v4H9v-4H5v-4H1V9h4V5h4V1zm3 8a3 3 0 100 6 3 3 0 000-6z"/>
        </svg>`;
    ['tl', 'tr', 'bl', 'br'].forEach(pos => {
        const corner = document.createElement('div');
        corner.className = `chakana-corner chakana-${pos}`;
        corner.innerHTML = chakanaSvg;
        containerEl.appendChild(corner);
    });
}

let wakeLock = null;
async function requestWakeLock() {
    try {
        if ('wakeLock' in navigator && !audio.paused) {
            wakeLock = await navigator.wakeLock.request('screen');
        }
    } catch {}
}

audio.addEventListener('play', requestWakeLock);
audio.addEventListener('pause', () => { if (wakeLock) { wakeLock.release(); wakeLock = null; } });
document.addEventListener('visibilitychange', () => { if (!document.hidden && !audio.paused) requestWakeLock(); });

// --- DETECTOR DE BPM Y METRÓNOMO DE MADERA ---
let metronomeActive = false;
let metronomeTimer = null;
let detectedBpm = 120;

const bpmBox = document.createElement('div');
bpmBox.style.cssText = 'display:flex; justify-content:space-between; align-items:center; gap:6px; margin-top:6px; padding-top:6px; border-top:1px dashed rgba(255,255,255,0.15);';
bpmBox.innerHTML = `
    <span style="font-size:0.75rem;">🥁 TEMPO: <b id="bpm-display">-- BPM</b></span>
    <div style="display:flex; gap:4px;">
        <button id="btn-detect-bpm" class="mini-btn">MEDIR BPM</button>
        <button id="btn-metronome" class="mini-btn">⏱ METRÓNOMO: OFF</button>
    </div>
`;
document.querySelector('.dsp-effects').appendChild(bpmBox);

function playWoodblockClick() {
    if (!audioCtx) initAudioEngine();
    const osc = audioCtx.createOscillator();
    const clickGain = audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(880, audioCtx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(320, audioCtx.currentTime + 0.04);

    clickGain.gain.setValueAtTime(0.35, audioCtx.currentTime);
    clickGain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.05);

    osc.connect(clickGain);
    clickGain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.05);
}

document.getElementById('btn-detect-bpm').addEventListener('click', () => {
    if (!analyser || audio.paused) return alert('Reproduce una canción primero para medir su tempo.');
    const btn = document.getElementById('btn-detect-bpm');
    btn.textContent = 'MIDIENDO...';
    const data = new Uint8Array(analyser.frequencyBinCount);
    const peaks = [];
    const start = performance.now();

    const scan = setInterval(() => {
        analyser.getByteFrequencyData(data);
        // Suma energía de graves (bombo/bajo)
        const bassEnergy = (data[0] + data[1] + data[2] + data[3]) / 4;
        if (bassEnergy > 185) {
            const now = performance.now();
            if (peaks.length === 0 || now - peaks[peaks.length - 1] > 280) {
                peaks.push(now);
            }
        }
        if (performance.now() - start >= 3500) {
            clearInterval(scan);
            btn.textContent = 'MEDIR BPM';
            if (peaks.length >= 3) {
                const intervals = [];
                for (let i = 1; i < peaks.length; i++) intervals.push(peaks[i] - peaks[i - 1]);
                const avgMs = intervals.reduce((a, b) => a + b, 0) / intervals.length;
                let bpm = Math.round(60000 / avgMs);
                while (bpm < 70) bpm *= 2;
                while (bpm > 175) bpm = Math.round(bpm / 2);
                detectedBpm = bpm;
                document.getElementById('bpm-display').textContent = `${detectedBpm} BPM`;
                if (metronomeActive) restartMetronome();
            } else {
                document.getElementById('bpm-display').textContent = '120 BPM';
            }
        }
    }, 25);
});

function restartMetronome() {
    clearInterval(metronomeTimer);
    if (!metronomeActive) return;
    const speedFactor = audio.playbackRate || 1;
    const intervalMs = (60 / (detectedBpm * speedFactor)) * 1000;
    playWoodblockClick();
    metronomeTimer = setInterval(playWoodblockClick, intervalMs);
}

document.getElementById('btn-metronome').addEventListener('click', (e) => {
    metronomeActive = !metronomeActive;
    e.target.classList.toggle('active', metronomeActive);
    e.target.textContent = metronomeActive ? '⏱ METRÓNOMO: ON' : '⏱ METRÓNOMO: OFF';
    if (metronomeActive) {
        restartMetronome();
    } else {
        clearInterval(metronomeTimer);
    }
});

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
}

// --- BOTÓN ACTUALIZAR APP (LIMPIAR CACHÉ PWA Y RECARGAR) ---
const btnForceUpdate = document.getElementById('btn-force-update');
if (btnForceUpdate) {
    btnForceUpdate.addEventListener('click', async () => {
        btnForceUpdate.textContent = '⏳';
        try {
            if ('serviceWorker' in navigator) {
                const registrations = await navigator.serviceWorker.getRegistrations();
                for (const reg of registrations) {
                    await reg.unregister();
                }
            }
            if ('caches' in window) {
                const cacheNames = await caches.keys();
                for (const name of cacheNames) {
                    await caches.delete(name);
                }
            }
        } catch (err) {
            console.error('Error al limpiar caché:', err);
        }
        window.location.reload(true);
    });
}

// --- SELECTOR DE IDIOMAS (SIEMPRE INICIA EN CASTELLANO POR DEFECTO) ---
const translations = {
    es: {
        boostLabel: 'BOOST VOL:',
        themes: ['Aguayo Nocturno', 'Sol del Altiplano', 'Cerámica Terracota'],
        loop: 'BUCLE:',
        tuner: '✓ AFINADOR',
        eqTitle: '❖ EQ & ESTUDIO DSP',
        eqFlat: 'Plano (Flat)',
                eqPresetNames: [
            'Plano (Flat)',
            'Andina (Charango & Quena)',
            'Árabe (Oud & Percusión)',
            'Africana (Djembé & Kora)',
            'Flamenco / Guitarra Criolla',
            'Celta (Flauta & Violín)',
            'Blues (Armónica & Calidez)',
            'Rock (Guitarras & Pegada)',
            'Clásica / Orquesta',
            'Jazz (Contrabajo & Metales)',
            'Bombo Legüero (Sub-Bass)',
            'Electrónica / Club',
            'Voz / Podcast',
            '★ Mi Preset'
        ],

        compOff: 'COMPRESOR: OFF',
        compOn: 'COMPRESOR: ON',
        crossOff: 'CROSSFADE: OFF',
        crossOn: 'CROSSFADE: ON',
        voiceNormal: '🎤 VOZ: NORMAL',
        voiceKaraoke: '🎤 KARAOKE: ON',
        levelAuto: '🔊 NIVEL: AUTO',
        levelOff: '🔊 NIVEL: OFF',
        sleepOff: '⏱ Sleep Timer: OFF',
        sleepMins: (m) => `⏱ Apagar en ${m} min`,
        bpmMeasure: 'MEDIR BPM',
        metroOff: '⏱ METRÓNOMO: OFF',
        metroOn: '⏱ METRÓNOMO: ON',
        addFiles: '+ ARCHIVOS',
        addFolder: '+ CARPETA',
        hidePl: '👁 OCULTAR',
        showPl: '👁 MOSTRAR',
        newPl: '💾 NUEVA PLAYLIST',
        allTab: '📚 TODO',
        emptyPl: '🧹 VACIAR PLAYLIST',
        delPl: '🗑 BORRAR LISTA',
        searchPlaceholder: 'Buscar canción en la lista...',
        emptyTitle: 'Lista vacía. Carga música...',
        emptyMsg: 'Carga archivos o una carpeta completa de música',
                speedLabel: 'VELOCIDAD:',
        echoLabel: 'ECO:',
        bassLabel: 'GRAVES:',
        reverbLabel: 'REVERB:',
        reverbOpts: ['Sin Reverb', 'Peña Andina', 'Templo Inca', 'Valle Elqui'],
        pitchLabel: 'TONO:'
    },
    fr: {
        boostLabel: 'BOOST VOL:',
        themes: ['Aguayo Nocturne', 'Soleil de l’Altiplano', 'Céramique Terracotta'],
        loop: 'BOUCLE:',
        tuner: '✓ ACCORDEUR',
        eqTitle: '❖ ÉQ & STUDIO DSP',
        eqFlat: 'Plat (Flat)',
                eqPresetNames: [
            'Plat (Flat)',
            'Andine (Charango & Quena)',
            'Arabe (Oud & Percussions)',
            'Africaine (Djembé & Kora)',
            'Flamenco / Guitare Espagnole',
            'Celtique (Flûte & Violon)',
            'Blues (Harmonica & Chaleur)',
            'Rock (Guitares & Punch)',
            'Classique / Orchestre',
            'Jazz (Contrebasse & Cuivres)',
            'Bombo Legüero (Sub-Basses)',
            'Électronique / Club',
            'Voix / Podcast',
            '★ Mon Préréglage'
        ],

        compOff: 'COMPRESSEUR: OFF',
        compOn: 'COMPRESSEUR: ON',
        crossOff: 'FONDU: OFF',
        crossOn: 'FONDU: ON',
        voiceNormal: '🎤 VOIX: NORMALE',
        voiceKaraoke: '🎤 KARAOKÉ: ON',
        levelAuto: '🔊 NIVEAU: AUTO',
        levelOff: '🔊 NIVEAU: OFF',
        sleepOff: '⏱ Minuterie: OFF',
        sleepMins: (m) => `⏱ Arrêt dans ${m} min`,
        bpmMeasure: 'MESURER BPM',
        metroOff: '⏱ MÉTRONOME: OFF',
        metroOn: '⏱ MÉTRONOME: ON',
        addFiles: '+ FICHIERS',
        addFolder: '+ DOSSIER',
        hidePl: '👁 MASQUER',
        showPl: '👁 AFFICHER',
        newPl: '💾 NOUVELLE LISTE',
        allTab: '📚 TOUT',
        emptyPl: '🧹 VIDER LA LISTE',
        delPl: '🗑 SUPPRIMER LISTE',
        searchPlaceholder: 'Rechercher un morceau...',
        emptyTitle: 'Liste vide. Chargez de la musique...',
        emptyMsg: 'Chargez des fichiers ou un dossier complet de musique',
                speedLabel: 'VITESSE:',
        echoLabel: 'ÉCHO:',
        bassLabel: 'BASSES:',
        reverbLabel: 'RÉVERB:',
        reverbOpts: ['Sans Réverb', 'Peña Andine', 'Temple Inca', 'Vallée d’Elqui'],
        pitchLabel: 'TONALITÉ:'
    },
    en: {
        boostLabel: 'VOL BOOST:',
        themes: ['Nocturnal Aguayo', 'Altiplano Sun', 'Terracotta Ceramic'],
        loop: 'LOOP:',
        tuner: '✓ TUNER',
        eqTitle: '❖ EQ & DSP STUDIO',
        eqFlat: 'Flat',
                eqPresetNames: [
            'Flat',
            'Andean (Charango & Quena)',
            'Arabic (Oud & Percussion)',
            'African (Djembe & Kora)',
            'Flamenco / Nylon Guitar',
            'Celtic (Flute & Fiddle)',
            'Blues (Harmonica & Warmth)',
            'Rock (Guitars & Punch)',
            'Classical / Orchestra',
            'Jazz (Upright Bass & Brass)',
            'Bombo Legüero (Sub-Bass)',
            'Electronic / Club',
            'Voice / Podcast',
            '★ My Preset'
        ],

        compOff: 'COMPRESSOR: OFF',
        compOn: 'COMPRESSOR: ON',
        crossOff: 'CROSSFADE: OFF',
        crossOn: 'CROSSFADE: ON',
        voiceNormal: '🎤 VOCAL: NORMAL',
        voiceKaraoke: '🎤 KARAOKE: ON',
        levelAuto: '🔊 LEVEL: AUTO',
        levelOff: '🔊 LEVEL: OFF',
        sleepOff: '⏱ Sleep Timer: OFF',
        sleepMins: (m) => `⏱ Sleep in ${m} min`,
        bpmMeasure: 'MEASURE BPM',
        metroOff: '⏱ METRONOME: OFF',
        metroOn: '⏱ METRONOME: ON',
        addFiles: '+ FILES',
        addFolder: '+ FOLDER',
        hidePl: '👁 HIDE',
        showPl: '👁 SHOW',
        newPl: '💾 NEW PLAYLIST',
        allTab: '📚 ALL',
        emptyPl: '🧹 EMPTY PLAYLIST',
        delPl: '🗑 DELETE LIST',
        searchPlaceholder: 'Search song in list...',
        emptyTitle: 'Empty list. Load music...',
        emptyMsg: 'Load audio files or a full music folder',
                speedLabel: 'SPEED:',
        echoLabel: 'ECHO:',
        bassLabel: 'BASS:',
        reverbLabel: 'REVERB:',
        reverbOpts: ['No Reverb', 'Andean Peña', 'Inca Temple', 'Elqui Valley'],
        pitchLabel: 'PITCH:'
    }
};

let currentLang = 'es';

function applyLanguage(lang) {
    currentLang = translations[lang] ? lang : 'es';
    const t = translations[currentLang];

    // Temas
    const themeOpts = document.querySelectorAll('#theme-selector option');
    themeOpts.forEach((opt, i) => { if (t.themes[i]) opt.textContent = t.themes[i]; });

    // Barra músico
    const abLabel = document.querySelector('.ab-group span');
    if (abLabel) abLabel.textContent = t.loop;
    const tunerBtn = document.getElementById('btn-tuner-toggle');
    if (tunerBtn) tunerBtn.textContent = t.tuner;

    // Panel EQ y DSP
    const eqBrand = document.querySelector('.eq-deck .title-bar span');
    if (eqBrand) eqBrand.textContent = t.eqTitle;
    const eqOpts = document.querySelectorAll('#eq-presets option');
    eqOpts.forEach((opt, i) => {
        if (t.eqPresetNames && t.eqPresetNames[i]) opt.textContent = t.eqPresetNames[i];
    });

    const compBtn = document.getElementById('btn-comp');
    if (compBtn) compBtn.textContent = compressorEnabled ? t.compOn : t.compOff;

    const crossBtn = document.getElementById('btn-crossfade');
    if (crossBtn) crossBtn.textContent = crossfadeEnabled ? t.crossOn : t.crossOff;

    const karaokeBtn = document.getElementById('btn-karaoke');
    if (karaokeBtn) karaokeBtn.textContent = vocalCutEnabled ? t.voiceKaraoke : t.voiceNormal;

    const rgBtn = document.getElementById('btn-replaygain');
    if (rgBtn) rgBtn.textContent = autoGainEnabled ? t.levelAuto : t.levelOff;

    const sleepOpts = document.querySelectorAll('#sleep-timer-select option');
    sleepOpts.forEach(opt => {
        opt.textContent = opt.value === '0' ? t.sleepOff : t.sleepMins(opt.value);
    });

    const bpmBtn = document.getElementById('btn-detect-bpm');
    if (bpmBtn) bpmBtn.textContent = t.bpmMeasure;

    const metroBtn = document.getElementById('btn-metronome');
    if (metroBtn) metroBtn.textContent = metronomeActive ? t.metroOn : t.metroOff;

    // Playlist y botones de carga
    const lblFiles = document.querySelector('label[for="file-input"]');
    if (lblFiles) lblFiles.textContent = t.addFiles;

    const lblFolder = document.querySelector('label[for="folder-input"]');
    if (lblFolder) lblFolder.textContent = t.addFolder;

    const togglePlBtn = document.getElementById('btn-toggle-playlist');
    if (togglePlBtn) {
        const isHidden = localStorage.getItem('ethno_playlist_hidden') === '1';
        togglePlBtn.textContent = isHidden ? t.showPl : t.hidePl;
    }

    const searchEl = document.getElementById('playlist-search');
    if (searchEl) searchEl.placeholder = t.searchPlaceholder;

    // Actualizar pestañas dinámicas de playlist
    plBar.querySelectorAll('button').forEach(btn => {
        if (btn.textContent.includes('NUEVA') || btn.textContent.includes('NOUVELLE') || btn.textContent.includes('NEW')) {
            btn.textContent = t.newPl;
        } else if (btn.textContent.includes('TODO') || btn.textContent.includes('TOUT') || btn.textContent.includes('ALL')) {
            btn.textContent = `${t.allTab} (${fullLibrary.length})`;
        } else if (btn.textContent.includes('VACIAR') || btn.textContent.includes('VIDER') || btn.textContent.includes('EMPTY')) {
            btn.textContent = t.emptyPl;
        } else if (btn.textContent.includes('BORRAR') || btn.textContent.includes('SUPPRIMER') || btn.textContent.includes('DELETE')) {
            btn.textContent = t.delPl;
        }
    });

    if (playlist.length === 0) {
        titleEl.textContent = t.emptyTitle;
        const emptyLi = playlistEl.querySelector('.empty-msg');
        if (emptyLi) emptyLi.textContent = t.emptyMsg;
    }
        // Etiquetas internas de Velocidad, Eco, Graves, Reverb y Tono
    const updateFxLabel = (spanId, newText) => {
        const valEl = document.getElementById(spanId);
        if (valEl && valEl.parentElement && valEl.parentElement.firstChild) {
            valEl.parentElement.firstChild.textContent = `${newText} `;
        }
    };

    updateFxLabel('speed-val', t.speedLabel);
    updateFxLabel('echo-val', t.echoLabel);
    updateFxLabel('bass-val', t.bassLabel);
    updateFxLabel('pitch-val', t.pitchLabel);

    const reverbSelect = document.getElementById('reverb-select');
    if (reverbSelect) {
        if (reverbSelect.previousElementSibling) {
            reverbSelect.previousElementSibling.textContent = t.reverbLabel;
        }
        reverbSelect.querySelectorAll('option').forEach((opt, i) => {
            if (t.reverbOpts[i]) opt.textContent = t.reverbOpts[i];
        });
    }
    updateFxLabel('boost-val', t.boostLabel);

}

const langSelector = document.getElementById('lang-selector');
if (langSelector) {
    langSelector.value = 'es'; // Siempre inicia en castellano por defecto
    langSelector.addEventListener('change', (e) => applyLanguage(e.target.value));
}

// Reaplicar idioma activo cada vez que se redibujan las pestañas de playlist
const origRenderPlaylistTabs = renderPlaylistTabs;
renderPlaylistTabs = function() {
    origRenderPlaylistTabs();
    if (currentLang !== 'es') applyLanguage(currentLang);
};

// --- COLORES DISTINTIVOS PARA SLIDERS DEL ESTUDIO DSP ---
const dspSliderThemes = [
    { sliderId: 'speed-slider',      valId: 'speed-val', color: '#38bdf8' },
    { sliderId: 'echo-slider',       valId: 'echo-val',  color: '#2dd4bf' },
    { sliderId: 'bass-boost-slider', valId: 'bass-val',  color: '#fb923c' },
    { sliderId: 'pitch-slider',      valId: 'pitch-val', color: '#c084fc' },
    { sliderId: 'boost-slider',      valId: 'boost-val', color: '#f43f5e' }
];

dspSliderThemes.forEach(({ sliderId, valId, color }) => {
    const slider = document.getElementById(sliderId);
    const valBadge = document.getElementById(valId);
    if (slider) slider.style.accentColor = color;
    if (valBadge) valBadge.style.setProperty('color', color, 'important');
});

// --- BOTÓN Y MODAL DE USUARIO (SIN SERVIDOR EXTERNO) ---
const btnUserAccount = document.getElementById('btn-user-account');
const userModal = document.getElementById('user-modal');

function refreshUserButtonUI() {
    if (!btnUserAccount) return;
    if (currentUserEmail) {
        const shortName = currentUserEmail.split('@')[0];
        btnUserAccount.textContent = `👤 ${shortName}`;
        btnUserAccount.classList.add('active');
    } else {
        btnUserAccount.textContent = currentLang === 'fr' ? '👤 Connexion' : currentLang === 'en' ? '👤 Sign in' : '👤 Ingresar';
        btnUserAccount.classList.remove('active');
    }
}

btnUserAccount?.addEventListener('click', () => {
    const emailInput = document.getElementById('user-email-input');
    const msgEl = document.getElementById('user-modal-msg');
    const logoutBtn = document.getElementById('btn-user-logout');
    msgEl.textContent = '';

    if (currentUserEmail) {
        emailInput.value = currentUserEmail;
        logoutBtn.classList.remove('hidden');
    } else {
        emailInput.value = '';
        logoutBtn.classList.add('hidden');
    }
    userModal.classList.remove('hidden');
});

document.getElementById('btn-user-cancel')?.addEventListener('click', () => userModal.classList.add('hidden'));

document.getElementById('btn-user-logout')?.addEventListener('click', () => {
    localStorage.removeItem('ethno_active_user');
    userModal.classList.add('hidden');
    window.location.reload();
});

document.getElementById('btn-user-submit')?.addEventListener('click', () => {
    const email = document.getElementById('user-email-input').value.trim().toLowerCase();
    const msgEl = document.getElementById('user-modal-msg');
    if (!email || !email.includes('@')) {
        msgEl.textContent = 'Ingresa un correo electrónico válido.';
        return;
    }
    localStorage.setItem('ethno_active_user', email);
    userModal.classList.add('hidden');
    window.location.reload();
});

// Traducción del apartado Donaciones al cambiar idioma (ES / FR / EN)
const origApplyLanguage = applyLanguage;
applyLanguage = function(lang) {
    origApplyLanguage(lang);
    const donLabel = document.getElementById('donations-label');
    const donBtn = document.getElementById('btn-donate');
    if (donLabel && donBtn) {
        if (lang === 'fr') {
            donLabel.textContent = '💛 Vous aimez Ethno Player Pro ? Soutenez ce projet indépendant :';
            donBtn.textContent = '☕ Faire un don';
        } else if (lang === 'en') {
            donLabel.textContent = '💛 Enjoying Ethno Player Pro? Support this independent project:';
            donBtn.textContent = '☕ Donate';
        } else {
            donLabel.textContent = '💛 ¿Te gusta Ethno Player Pro? Apoya este proyecto independiente:';
            donBtn.textContent = '☕ Donar';
        }
    }
    refreshUserButtonUI();
};

refreshUserButtonUI();

// --- MODAL DE DONACIONES Y MURO DE DONANTES ---
const MP_DONATION_URL = 'https://link.mercadopago.cl/ethnoplayer';
const donateModal = document.getElementById('donate-modal');
const donorsWallList = document.getElementById('donors-wall-list');

function renderDonorsWall() {
    if (!donorsWallList) return;
    const donors = JSON.parse(localStorage.getItem('ethno_donors_wall')) || [];
    if (donors.length === 0) {
        donorsWallList.innerHTML = `<span style="opacity:0.7;">${currentLang === 'fr' ? 'Soyez le premier à soutenir !' : currentLang === 'en' ? 'Be the first to support!' : '¡Sé el primero en apoyar este proyecto!'}</span>`;
        return;
    }
    donorsWallList.innerHTML = donors.map(name => `<span style="background:rgba(244,162,97,0.15); border:1px solid rgba(244,162,97,0.4); padding:2px 7px; border-radius:12px; color:#ffd166;">✦ ${name}</span>`).join('');
}

document.getElementById('btn-donate')?.addEventListener('click', () => {
    document.getElementById('donate-modal-msg').textContent = '';
    if (currentUserEmail) {
        const emailField = document.getElementById('donate-email-input');
        if (emailField && !emailField.value) emailField.value = currentUserEmail;
    }
    renderDonorsWall();
    donateModal?.classList.remove('hidden');
});

document.getElementById('btn-donate-close')?.addEventListener('click', () => donateModal?.classList.add('hidden'));

document.getElementById('btn-donate-confirm')?.addEventListener('click', () => {
    const name = document.getElementById('donate-name-input').value.trim();
    const email = document.getElementById('donate-email-input').value.trim();
    const msgEl = document.getElementById('donate-modal-msg');

    if (!name || !email || !email.includes('@')) {
        msgEl.style.color = '#ff6b6b';
        msgEl.textContent = currentLang === 'fr'
            ? 'Veuillez entrer votre nom et un e-mail valide.'
            : currentLang === 'en'
            ? 'Please enter your name and a valid email.'
            : 'Por favor ingresa tu nombre y un correo válido.';
        return;
    }

    const donors = JSON.parse(localStorage.getItem('ethno_donors_wall')) || [];
    if (!donors.includes(name)) {
        donors.unshift(name);
        localStorage.setItem('ethno_donors_wall', JSON.stringify(donors));
    }
    renderDonorsWall();

    msgEl.style.color = '#4ade80';
    msgEl.textContent = currentLang === 'fr'
        ? 'Merci pour votre soutien ! Ouverture de Mercado Pago...'
        : currentLang === 'en'
        ? 'Thank you for your support! Opening Mercado Pago...'
        : '¡Gracias por tu apoyo! Abriendo Mercado Pago...';

    window.open(MP_DONATION_URL, '_blank', 'noopener,noreferrer');
});

// Traducción completa del modal de Donaciones en ES / FR / EN
const prevApplyLang = applyLanguage;
applyLanguage = function(lang) {
    prevApplyLang(lang);
    const title = document.getElementById('donate-modal-title');
    const desc = document.getElementById('donate-modal-desc');
    const nameLbl = document.getElementById('donate-name-lbl');
    const emailLbl = document.getElementById('donate-email-lbl');
    const confirmBtn = document.getElementById('btn-donate-confirm');
    const wallTitle = document.getElementById('donors-wall-title');

    if (!title) return;
    if (lang === 'fr') {
        title.textContent = 'Soutenez Ethno Player Pro';
        desc.textContent = 'Laissez-nous votre nom et votre e-mail. Seul votre nom apparaîtra sur le Mur des Donateurs ; le montant n’est jamais affiché.';
        nameLbl.textContent = 'Nom';
        emailLbl.textContent = 'Adresse e-mail';
        confirmBtn.textContent = 'Confirmer mon don';
        wallTitle.textContent = '💛 Mur des Donateurs :';
    } else if (lang === 'en') {
        title.textContent = 'Support Ethno Player Pro';
        desc.textContent = 'Leave us your name and email. Only your name will appear on the Donors Wall; the amount is never shown.';
        nameLbl.textContent = 'Name';
        emailLbl.textContent = 'Email address';
        confirmBtn.textContent = 'Confirm my donation';
        wallTitle.textContent = '💛 Donors Wall:';
    } else {
        title.textContent = 'Apoya Ethno Player Pro';
        desc.textContent = 'Déjanos tu nombre y correo. Solo tu nombre aparecerá en el Muro de Donantes; el monto nunca se muestra.';
        nameLbl.textContent = 'Nombre';
        emailLbl.textContent = 'Correo electrónico';
        confirmBtn.textContent = 'Confirmar mi donación';
        wallTitle.textContent = '💛 Muro de Donantes:';
    }
    renderDonorsWall();
};

// --- MODAL GUÍA DE USUARIO Y SUGERENCIAS ---
const guideTexts = {
    es: {
        btnLabel: '📖 Guía',
        title: '📖 Guía de Usuario — Ethno Player Pro',
        suggestTitle: '💡 Sugerir cambios o mejoras',
        suggestDesc: '¿Tienes una idea para mejorar la app? Escríbenos y llegará directamente a edicioneschakana@gmail.com:',
        senderPlaceholder: 'Tu nombre o correo (opcional)',
        textPlaceholder: 'Escribe aquí tu sugerencia, idea o reporte...',
        sendBtn: '✉️ Enviar sugerencia',
        sendingBtn: '⏳ Enviando...',
        sentOk: '✅ ¡Sugerencia enviada! Gracias por ayudar a mejorar Ethno Player Pro.',
        sentErr: '⚠️ Abriendo tu app de correo...',
        alertEmpty: 'Por favor escribe tu sugerencia antes de enviar.',
        sections: [
            {
                h: '1. Barra Superior (Configuración y Perfil)',
                items: [
                    '<b>ES / FR / EN:</b> Cambia el idioma de toda la interfaz (inicia siempre en español).',
                    '<b>Selector de Tema:</b> Alterna entre <i>Aguayo Nocturno</i>, <i>Sol del Altiplano</i> y <i>Cerámica Terracota</i>.',
                    '<b>🔄 Actualizar:</b> Limpia la caché antigua y descarga la última versión sin borrar tus playlists.',
                    '<b>📖 Guía:</b> Abre este manual y el buzón de sugerencias.',
                    '<b>👤 Ingresar:</b> Guarda tu correo para recordar tus playlists, última canción y carpeta vinculada.'
                ]
            },
            {
                h: '2. Pantalla, Visualizador y Controles Principales',
                items: [
                    '<b>Pantalla LCD y Visualizador:</b> Muestra tiempo, título y formato. <i>Toca el visualizador</i> para alternar entre 5 modos (Barras, Osciloscopio, Vúmetro, Espectro con picos y Fase Estéreo).',
                    '<b>Barra de progreso, VOL y BAL:</b> Adelanta o retrocede, ajusta el volumen (%) y el balance entre canal Izquierdo (<b>L</b> azul) y Derecho (<b>R</b> rojo).',
                    '<b>Botones de transporte:</b> ⏮ Anterior, ▶ Reproducir, ▶| Reproducir toda la lista, ⏸ Pausar, ⏹ Detener, ⏭ Siguiente, 🔁 Repetir y 🔀 Aleatorio.'
                ]
            },
            {
                h: '3. Herramientas para Músicos (Bucle A-B y Afinador)',
                items: [
                    '<b>BUCLE A / B / ✕:</b> Marca un punto inicial (<b>A</b>) y final (<b>B</b>) para repetir en bucle un pasaje difícil. Pulsa <b>✕</b> para limpiar.',
                    '<b>🎸 AFINADOR:</b> Activa el afinador cromático por micrófono con referencia en <b>440 Hz</b> o <b>432 Hz</b>.'
                ]
            },
            {
                h: '4. EQ & Estudio DSP (Ecualizador y Efectos)',
                items: [
                    '<b>ON / OFF:</b> Enciende o apaga el ecualizador y muestra u oculta todo el rack DSP.',
                    '<b>Presets y 💾 Guardar:</b> Elige curvas predefinidas o guarda tu propia curva en <i>★ Mi Preset</i>.',
                    '<b>Bandas EQ (60Hz a 12K):</b> Ajusta cada frecuencia entre -12dB (-100%) y +12dB (+100%).',
                    '<b>Velocidad, Eco, Graves y Reverb:</b> Controla velocidad, eco de montaña, realce de graves y acústica espacial.',
                    '<b>Tono (st) y 440/432 Hz:</b> Sube o baja semitonos en tiempo real o afina toda la pista a 432 Hz.',
                    '<b>BOOST VOL:</b> Amplifica la ganancia hasta 250% con limitador maestro anti-saturación.',
                    '<b>Compresor, Crossfade, Karaoke, Nivel Auto, Sleep Timer y BPM:</b> Procesamiento profesional completo y metrónomo de madera.'
                ]
            },
            {
                h: '5. Playlist y Carpetas',
                items: [
                    '<b>👁 OCULTAR / MOSTRAR:</b> Contrae o expande toda la sección de lista de reproducción.',
                    '<b>+ ARCHIVOS / + CARPETA / 🗑:</b> Carga temas sueltos o carpetas completas con subcarpetas.',
                    '<b>💾 NUEVA PLAYLIST / 🧹 VACIAR / 🗑 BORRAR / ✕:</b> Crea listas personalizadas, vacíalas, bórralas o quita canciones individuales.'
                ]
            }
        ]
    },
    fr: {
        btnLabel: '📖 Guide',
        title: '📖 Guide d’utilisation — Ethno Player Pro',
        suggestTitle: '💡 Suggérer des changements ou améliorations',
        suggestDesc: 'Une idée pour améliorer l’application ? Écrivez-nous directement à edicioneschakana@gmail.com :',
        senderPlaceholder: 'Votre nom ou e-mail (optionnel)',
        textPlaceholder: 'Écrivez votre suggestion ou idée ici...',
        sendBtn: '✉️ Envoyer la suggestion',
        sendingBtn: '⏳ Envoi...',
        sentOk: '✅ Suggestion envoyée ! Merci de contribuer à Ethno Player Pro.',
        sentErr: '⚠️ Ouverture de votre messagerie...',
        alertEmpty: 'Veuillez écrire votre suggestion avant d’envoyer.',
        sections: [
            {
                h: '1. Barre Supérieure (Langue, Thème et Profil)',
                items: [
                    '<b>ES / FR / EN :</b> Change la langue de toute l’interface.',
                    '<b>Thèmes Andins :</b> Bascule entre <i>Aguayo Nocturne</i>, <i>Soleil de l’Altiplano</i> et <i>Céramique Terracotta</i>.',
                    '<b>🔄 Actualiser :</b> Vide l’ancien cache et charge la dernière version sans perdre vos listes.',
                    '<b>📖 Guide :</b> Ouvre ce manuel et la boîte à suggestions.',
                    '<b>👤 Connexion :</b> Enregistre votre e-mail pour mémoriser vos listes, le dernier morceau et le dossier lié.'
                ]
            },
            {
                h: '2. Écran, Visualiseur et Lecture',
                items: [
                    '<b>Visualiseur (5 modes) :</b> Touchez l’écran graphique pour changer entre Barres, Oscilloscope, VU-mètre, Spectre et Phase Stéréo.',
                    '<b>VOL et BAL (L/R) :</b> Contrôle le volume (%) et la balance gauche (bleu) / droite (rouge).',
                    '<b>Transport :</b> ⏮ Précédent, ▶ Lecture, ▶| Tout lire en continu, ⏸ Pause, ⏹ Stop, ⏭ Suivant, 🔁 Boucle et 🔀 Aléatoire.'
                ]
            },
            {
                h: '3. Outils Musiciens (Boucle A-B et Accordeur)',
                items: [
                    '<b>BOUCLE A / B / ✕ :</b> Répète un passage précis entre le point A et le point B.',
                    '<b>🎸 ACCORDEUR :</b> Accordeur chromatique via microphone avec référence <b>440 Hz</b> ou <b>432 Hz</b>.'
                ]
            },
            {
                h: '4. ÉQ & Studio DSP',
                items: [
                    '<b>ON / OFF :</b> Active l’égaliseur et affiche ou masque le rack DSP.',
                    '<b>Égaliseur 8 bandes et Préréglages :</b> Ajustez chaque fréquence (-12dB à +12dB) ou sauvegardez votre courbe.',
                    '<b>Vitesse, Écho, Basses, Réverb, Tonalité et Boost Vol :</b> Effets temps réel, accordage 432 Hz et amplification jusqu’à 250% avec limiteur.',
                    '<b>Compresseur, Fondu, Karaoké, Niveau Auto, Minuterie et BPM :</b> Traitement audio complet et métronome intégré.'
                ]
            },
            {
                h: '5. Listes de Lecture et Dossiers',
                items: [
                    '<b>👁 MASQUER / AFFICHER :</b> Réduit ou affiche le panneau de playlist.',
                    '<b>+ FICHIERS / + DOSSIER / 🗑 :</b> Charge des fichiers ou des dossiers complets de musique.',
                    '<b>💾 NOUVELLE LISTE / 🧹 VIDER / ✕ :</b> Créez vos playlists personnalisées ou supprimez des titres.'
                ]
            }
        ]
    }
};

guideTexts.en = {
    btnLabel: '📖 Guide',
    title: '📖 User Guide — Ethno Player Pro',
    suggestTitle: '💡 Suggest changes or improvements',
    suggestDesc: 'Have an idea to improve the app? Write to us and it will go directly to edicioneschakana@gmail.com:',
    senderPlaceholder: 'Your name or email (optional)',
    textPlaceholder: 'Write your suggestion, idea, or feedback here...',
    sendBtn: '✉️ Send suggestion',
    sendingBtn: '⏳ Sending...',
    sentOk: '✅ Suggestion sent! Thank you for helping improve Ethno Player Pro.',
    sentErr: '⚠️ Opening your email app...',
    alertEmpty: 'Please write your suggestion before sending.',
    sections: [
        {
            h: '1. Top Bar (Language, Theme & Profile)',
            items: [
                '<b>ES / FR / EN:</b> Switches the entire app language (defaults to Spanish on startup).',
                '<b>Andean Themes:</b> Switch between <i>Nocturnal Aguayo</i>, <i>Altiplano Sun</i>, and <i>Terracotta Ceramic</i>.',
                '<b>🔄 Update:</b> Clears old cache and loads the latest app version without losing your playlists.',
                '<b>📖 Guide:</b> Opens this user manual and suggestion box.',
                '<b>👤 Sign in:</b> Saves your email to remember your playlists, last played song, and linked music folder.'
            ]
        },
        {
            h: '2. Display, Visualizer & Transport Controls',
            items: [
                '<b>Visualizer (5 modes):</b> Tap the analyzer screen to cycle through Bars, Oscilloscope, VU Meter, Peak Spectrum, and Stereo Phase.',
                '<b>Seek, VOL & BAL (L/R):</b> Scrub tracks, adjust volume (%), and pan between Left (blue) and Right (red) channels.',
                '<b>Transport:</b> ⏮ Previous, ▶ Play, ▶| Continuous Play All, ⏸ Pause, ⏹ Stop, ⏭ Next, 🔁 Loop, and 🔀 Shuffle.'
            ]
        },
        {
            h: '3. Musician Tools (A-B Loop & Tuner)',
            items: [
                '<b>LOOP A / B / ✕:</b> Set start (<b>A</b>) and end (<b>B</b>) points to loop any solo or section. Tap <b>✕</b> to clear.',
                '<b>🎸 TUNER:</b> Microphone chromatic tuner with selectable <b>440 Hz</b> or <b>432 Hz</b> reference.'
            ]
        },
        {
            h: '4. EQ & DSP Studio',
            items: [
                '<b>ON / OFF:</b> Toggles the equalizer and shows or hides the entire DSP rack.',
                '<b>8-Band EQ & Presets:</b> Fine-tune frequencies (-12dB to +12dB) or save your custom curve with <b>💾</b>.',
                '<b>Speed, Echo, Bass, Reverb, Pitch & Vol Boost:</b> Real-time playback rate, mountain echo, sub-bass, room reverb, 432 Hz tuning, and up to 250% volume boost with master limiter.',
                '<b>Compressor, Crossfade, Karaoke, Auto Level, Sleep Timer & BPM:</b> Dynamics, smooth track transitions, vocal reduction, auto-leveling, fade-out timer, and woodblock metronome.'
            ]
        },
        {
            h: '5. Playlist & Folders',
            items: [
                '<b>👁 HIDE / SHOW:</b> Collapses or expands the entire playlist section.',
                '<b>+ FILES / + FOLDER / 🗑:</b> Load individual audio files or full nested music folders.',
                '<b>💾 NEW PLAYLIST / 🧹 EMPTY / ✕:</b> Save custom playlists, empty/delete lists, or remove single tracks with <b>✕</b>.'
            ]
        }
    ]
};

const guideModal = document.getElementById('guide-modal');

function renderGuideModal(lang = currentLang) {
    const g = guideTexts[lang] || guideTexts.es;
    const btnGuide = document.getElementById('btn-user-guide');
    if (btnGuide) btnGuide.textContent = g.btnLabel;

    const modalTitle = document.getElementById('guide-modal-title');
    if (modalTitle) modalTitle.textContent = g.title;

    const sugTitle = document.getElementById('suggest-title');
    const sugDesc = document.getElementById('suggest-desc');
    const sugSender = document.getElementById('suggest-sender');
    const sugText = document.getElementById('suggest-text');
    const sugBtn = document.getElementById('btn-send-suggestion');

    if (sugTitle) sugTitle.textContent = g.suggestTitle;
    if (sugDesc) sugDesc.innerHTML = g.suggestDesc.replace('edicioneschakana@gmail.com', '<b>edicioneschakana@gmail.com</b>');
    if (sugSender) sugSender.placeholder = g.senderPlaceholder;
    if (sugText) sugText.placeholder = g.textPlaceholder;
    if (sugBtn) sugBtn.textContent = g.sendBtn;

    const container = document.getElementById('guide-sections-container');
    if (container) {
        container.innerHTML = g.sections.map(sec => `
            <div style="margin-bottom: 10px;">
                <h5 style="color: #ffd166; font-size: 0.76rem; margin-bottom: 4px;">${sec.h}</h5>
                <ul style="padding-left: 16px; margin: 0;">
                    ${sec.items.map(item => `<li style="margin-bottom: 3px;">${item}</li>`).join('')}
                </ul>
            </div>
        `).join('');
    }
}

document.getElementById('btn-user-guide')?.addEventListener('click', () => {
    renderGuideModal(currentLang);
    if (currentUserEmail) {
        const senderEl = document.getElementById('suggest-sender');
        if (senderEl && !senderEl.value) senderEl.value = currentUserEmail;
    }
    guideModal?.classList.remove('hidden');
});

document.getElementById('btn-guide-close')?.addEventListener('click', () => guideModal?.classList.add('hidden'));

document.getElementById('btn-send-suggestion')?.addEventListener('click', async () => {
    const g = guideTexts[currentLang] || guideTexts.es;
    const btn = document.getElementById('btn-send-suggestion');
    const sender = document.getElementById('suggest-sender').value.trim();
    const message = document.getElementById('suggest-text').value.trim();

    if (!message) {
        alert(g.alertEmpty);
        return;
    }

    btn.disabled = true;
    btn.textContent = g.sendingBtn;

    try {
        const res = await fetch('https://formsubmit.co', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'application/json'
            },
            body: JSON.stringify({
                _subject: 'Sugerencia / Mejora - Ethno Player Pro',
                Remitente: sender || 'Usuario Ethno Player Pro',
                Sugerencia: message
            })
        });

        if (res.ok) {
            alert(g.sentOk);
            document.getElementById('suggest-text').value = '';
            guideModal?.classList.add('hidden');
        } else {
            throw new Error('Error FormSubmit');
        }
    } catch {
        alert(g.sentErr);
        const subject = encodeURIComponent('Sugerencia / Mejora - Ethno Player Pro');
        const bodyText = `${message}\n\n---\nEnviado por: ${sender || 'Usuario Ethno Player Pro'}`;
        window.location.href = `mailto:edicioneschakana@gmail.com{subject}&body=${encodeURIComponent(bodyText)}`;
    } finally {
        btn.disabled = false;
        btn.textContent = g.sendBtn;
    }
});

// Integrar traducción automática de la Guía al cambiar idioma
const applyLangWithGuide = applyLanguage;
applyLanguage = function(lang) {
    applyLangWithGuide(lang);
    renderGuideModal(lang);
};

renderGuideModal('es');

// --- GESTIÓN INTELIGENTE DE INTERRUPCIONES (NOTIFICACIONES VS LLAMADAS) ---
let wasPlayingBeforeCall = false;

// 1. Mantener el AudioContext activo frente a notificaciones o cambios de foco
setInterval(() => {
    if (!audio.paused && audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
    }
}, 1500);

// 2. Detectar cuando el sistema operativo (ej. una llamada entrante) pausa el audio
audio.addEventListener('pause', () => {
    // Si la pausa no fue causada por el usuario pulsando Pausa/Stop o fin de pista
    if (!audio.ended && audio.currentTime > 0 && audio.currentTime < audio.duration) {
        wasPlayingBeforeCall = true;
    }
    if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'paused';
    }
});

// 3. Limpiar bandera si el usuario pulsa Pausa o Stop manualmente
document.getElementById('btn-pause')?.addEventListener('click', () => {
    wasPlayingBeforeCall = false;
});
document.getElementById('btn-stop')?.addEventListener('click', () => {
    wasPlayingBeforeCall = false;
});

// 4. Al volver a la app tras finalizar la llamada, reanudar el motor si quedó listo
document.addEventListener('visibilitychange', async () => {
    if (!document.hidden && audioCtx && audioCtx.state === 'suspended') {
        await audioCtx.resume().catch(() => {});
    }
});

// 5. Permitir reanudar con un toque en controles multimedia / auriculares tras una llamada
if ('mediaSession' in navigator) {
    navigator.mediaSession.setActionHandler('play', async () => {
        if (audioCtx && audioCtx.state === 'suspended') await audioCtx.resume();
        audio.play();
        wasPlayingBeforeCall = false;
    });
}
