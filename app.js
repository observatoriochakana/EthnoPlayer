const audio = document.getElementById('audio-core');
const fileInput = document.getElementById('file-input');
const playlistEl = document.getElementById('playlist-items');
const titleEl = document.getElementById('track-title');
const timeEl = document.getElementById('time-display');
const formatBadge = document.getElementById('format-badge');
const seekBar = document.getElementById('seek-bar');

let playlist = [];
let currentIndex = -1;
let isLoop = false;
let isShuffle = false;
let eqEnabled = true;

// --- MOTOR DE AUDIO WEB AUDIO API ---
let audioCtx, source, gainNode, panNode, analyser, bassBoostNode, delayNode, feedbackNode;
const frequencies = new Array(60, 170, 310, 600, 1000, 3000, 6000, 12000);
let filters = [];

const eqPresets = {
    flat:       new Array(0, 0, 0, 0, 0, 0, 0, 0),
    andino:     new Array(4, 2, -1, 2, 4, 6, 5, 3),
    bass:       new Array(9, 7, 4, 0, -1, 0, 1, 2),
    rock:       new Array(5, 3, -2, -3, -1, 3, 5, 6),
    electronic: new Array(7, 5, 1, -2, 0, 3, 6, 7),
    vocal:      new Array(-3, -2, 1, 5, 6, 4, 1, -1),
    cinema:     new Array(6, 4, 0, -2, 0, 2, 4, 6)
};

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

    delayNode = audioCtx.createDelay();
    delayNode.delayTime.value = 0.28;
    feedbackNode = audioCtx.createGain();
    feedbackNode.gain.value = 0;

    delayNode.connect(feedbackNode);
    feedbackNode.connect(delayNode);

    panNode = audioCtx.createStereoPanner();
    gainNode = audioCtx.createGain();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 64;

    const lastFilter = filters[filters.length - 1];
    lastFilter.connect(bassBoostNode);
    bassBoostNode.connect(panNode);

    bassBoostNode.connect(delayNode);
    delayNode.connect(panNode);

    panNode.connect(gainNode);
    gainNode.connect(analyser);
    analyser.connect(audioCtx.destination);

    drawVisualizer();
}

// --- CONSTRUIR INTERFAZ DEL ECUALIZADOR ---
const eqContainer = document.getElementById('eq-bands-container');
frequencies.forEach((freq, idx) => {
    const band = document.createElement('div');
    band.className = 'eq-band';
    const label = freq >= 1000 ? `${freq / 1000}K` : freq;
    band.innerHTML = `
        <input type="range" min="-12" max="12" step="1" value="0" data-band="${idx}">
        <span>${label}</span>
    `;
    eqContainer.appendChild(band);

    band.querySelector('input').addEventListener('input', (e) => {
        if (filters[idx] && eqEnabled) {
            filters[idx].gain.value = parseFloat(e.target.value);
        }
    });
});

document.getElementById('eq-presets').addEventListener('change', (e) => {
    const values = eqPresets[e.target.value];
    const sliders = eqContainer.querySelectorAll('input');
    values.forEach((val, idx) => {
        sliders[idx].value = val;
        if (filters[idx] && eqEnabled) filters[idx].gain.value = val;
    });
});

document.getElementById('btn-eq-toggle').addEventListener('click', (e) => {
    eqEnabled = !eqEnabled;
    e.target.classList.toggle('active-led', eqEnabled);
    e.target.textContent = eqEnabled ? 'ON' : 'OFF';
    const sliders = eqContainer.querySelectorAll('input');
    filters.forEach((filter, idx) => {
        filter.gain.value = eqEnabled ? parseFloat(sliders[idx].value) : 0;
    });
});

// --- CONTROLES DSP ---
document.getElementById('speed-slider').addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    audio.playbackRate = val;
    document.getElementById('speed-val').textContent = `${val.toFixed(2)}x`;
});

document.getElementById('echo-slider').addEventListener('input', (e) => {
    if (feedbackNode) feedbackNode.gain.value = parseFloat(e.target.value);
});

document.getElementById('bass-boost-slider').addEventListener('input', (e) => {
    if (bassBoostNode) bassBoostNode.gain.value = parseFloat(e.target.value);
});

// --- CARGA DE ARCHIVOS Y CARPETAS COMPLETAS ---
const folderInput = document.getElementById('folder-input');
const supportedAudioExts = ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus', 'webm', 'wma', 'alac'];

function processSelectedFiles(fileList) {
    const files = Array.from(fileList);
    // Ordenar alfabéticamente para mantener el orden del álbum/carpeta
    files.sort((a, b) => a.name.localeCompare(b.name));

    let addedCount = 0;
    files.forEach(file => {
        const ext = file.name.split('.').pop().toLowerCase();
        if (file.type.startsWith('audio/') || supportedAudioExts.includes(ext)) {
            playlist.push({
                name: file.name.replace(/\.[^/.]+$/, ""),
                url: URL.createObjectURL(file),
                ext: ext.toUpperCase()
            });
            addedCount++;
        }
    });

    if (addedCount > 0) {
        renderPlaylist();
        if (currentIndex === -1) loadTrack(0);
    } else {
        alert('No se encontraron archivos de audio compatibles en la selección.');
    }
}

fileInput.addEventListener('change', (e) => {
    processSelectedFiles(e.target.files);
    e.target.value = ''; // Permite volver a cargar los mismos archivos si se desea
});

folderInput.addEventListener('change', (e) => {
    processSelectedFiles(e.target.files);
    e.target.value = '';
});

document.getElementById('btn-clear-list').addEventListener('click', () => {
    audio.pause();
    audio.src = '';
    playlist = [];
    currentIndex = -1;
    titleEl.textContent = 'Lista vacía. Carga música...';
    timeEl.textContent = '00:00';
    formatBadge.textContent = 'READY';
    playlistEl.innerHTML = '<li class="empty-msg">Carga archivos o una carpeta completa de música</li>';
});

function renderPlaylist() {
    playlistEl.innerHTML = '';
    playlist.forEach((track, index) => {
        const li = document.createElement('li');
        li.textContent = `${index + 1}. ${track.name}`;
        if (index === currentIndex) li.classList.add('playing');
        li.addEventListener('click', () => loadTrack(index));
        playlistEl.appendChild(li);
    });
}

function loadTrack(index) {
    if (index < 0 || index >= playlist.length) return;
    initAudioEngine();
    if (audioCtx.state === 'suspended') audioCtx.resume();

    currentIndex = index;
    const track = playlist[currentIndex];
    audio.src = track.url;
    titleEl.textContent = `★ ${track.name} ★`;
    formatBadge.textContent = track.ext;
    renderPlaylist();
    audio.play();
}

// --- BOTONES DE TRANSPORTE ---
document.getElementById('btn-play').addEventListener('click', () => {
    if (playlist.length === 0) return fileInput.click();
    initAudioEngine();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    audio.play();
});

document.getElementById('btn-pause').addEventListener('click', () => audio.pause());

document.getElementById('btn-stop').addEventListener('click', () => {
    audio.pause();
    audio.currentTime = 0;
});

document.getElementById('btn-next').addEventListener('click', playNext);
document.getElementById('btn-prev').addEventListener('click', () => {
    let prev = currentIndex - 1;
    if (prev < 0) prev = playlist.length - 1;
    loadTrack(prev);
});

function playNext() {
    if (playlist.length === 0) return;
    let next = isShuffle 
        ? Math.floor(Math.random() * playlist.length) 
        : (currentIndex + 1) % playlist.length;
    loadTrack(next);
}

audio.addEventListener('ended', () => {
    if (isLoop) {
        audio.currentTime = 0;
        audio.play();
    } else {
        playNext();
    }
});

document.getElementById('btn-loop').addEventListener('click', (e) => {
    isLoop = !isLoop;
    e.target.classList.toggle('active', isLoop);
});

document.getElementById('btn-shuffle').addEventListener('click', (e) => {
    isShuffle = !isShuffle;
    e.target.classList.toggle('active', isShuffle);
});

// --- BARRA DE PROGRESO, VOLUMEN, BALANCE Y TEMAS ---
audio.addEventListener('timeupdate', () => {
    if (!audio.duration) return;
    seekBar.value = (audio.currentTime / audio.duration) * 100;
    const mins = Math.floor(audio.currentTime / 60).toString().padStart(2, '0');
    const secs = Math.floor(audio.currentTime % 60).toString().padStart(2, '0');
    timeEl.textContent = `${mins}:${secs}`;
});

seekBar.addEventListener('input', () => {
    if (audio.duration) {
        audio.currentTime = (seekBar.value / 100) * audio.duration;
    }
});

document.getElementById('volume-slider').addEventListener('input', (e) => {
    if (gainNode) gainNode.gain.value = parseFloat(e.target.value);
});

document.getElementById('pan-slider').addEventListener('input', (e) => {
    if (panNode) panNode.pan.value = parseFloat(e.target.value);
});

document.getElementById('theme-selector').addEventListener('change', (e) => {
    document.body.className = e.target.value;
});

// --- ANALIZADOR DE ESPECTRO VISUAL ---
function drawVisualizer() {
    const canvas = document.getElementById('visualizer');
    const ctx = canvas.getContext('2d');
    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    function renderFrame() {
        requestAnimationFrame(renderFrame);
        analyser.getByteFrequencyData(dataArray);
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        const barWidth = (canvas.width / bufferLength) * 1.5;
        let x = 0;

        for (let i = 0; i < bufferLength; i++) {
            const barHeight = (dataArray[i] / 255) * canvas.height;
            ctx.fillStyle = i % 2 === 0 ? '#e09f3e' : '#b8432e';
            ctx.fillRect(x, canvas.height - barHeight, barWidth - 1, barHeight);
            x += barWidth;
        }
    }
    renderFrame();
}

// --- SOPORTE DRAG & DROP (ARRASTRAR CARPETAS EN PC) ---
document.body.addEventListener('dragover', (e) => {
    e.preventDefault();
    document.body.classList.add('drag-over');
});

document.body.addEventListener('dragleave', () => {
    document.body.classList.remove('drag-over');
});

document.body.addEventListener('drop', (e) => {
    e.preventDefault();
    document.body.classList.remove('drag-over');
    if (e.dataTransfer.files.length > 0) {
        processSelectedFiles(e.dataTransfer.files);
    }
});

// --- ATAJOS DE TECLADO EN PC ---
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

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
}
