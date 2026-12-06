const CACHE_NAME = 'ethno-player-v10';
const ARCHIVOS = [
    './',
    './index.html',
    './styles.css',
    './app.js'
];

self.addEventListener('install', (e) => {
    e.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.addAll(ARCHIVOS))
    );
});

self.addEventListener('fetch', (e) => {
    e.respondWith(
        caches.match(e.request).then((respuesta) => {
            return respuesta || fetch(e.request);
        })
    );
});
