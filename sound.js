/* ============================================================
   INTERACTION SOUNDS
   - Clicks (links, buttons):         Kenney "click"
   - Menu open / close:               Kenney "maximize" / "minimize"
   - Project tile flip:               a fast whoosh
   - Brain:                           a futuristic hum that loops while the
                                      cursor is near, louder the closer it is
   Files are in public/sounds/ and are only downloaded once the visitor
   turns sound on. Every visit starts muted; only the speaker button
   (top right) turns sound on or off.
   Credits: Kenney (kenney.nl, CC0) and Mixkit (mixkit.co, Mixkit License).
   ============================================================ */

const FILES = {
    click:    ['click-1.wav', 'click-2.wav', 'click-3.wav'],
    maximize: ['maximize-1.wav', 'maximize-2.wav', 'maximize-3.wav'],
    minimize: ['minimize-1.wav', 'minimize-2.wav', 'minimize-3.wav'],
    whoosh:   ['whoosh-fast.mp3'],
    hum:      ['brain-hum.mp3'],
};
const LEVEL = { click: 0.3, menu: 0.35, flip: 0.35, hum: 0.12 };   // before loudness matching
const MASTER = 0.7;

let muted = true;                                  // always muted until the speaker button is pressed

let ctx = null, master = null, loading = null;
const sounds = {};                                 // name -> [{ buf, norm }]
let hum = null;                                    // { gain, norm, level }

function live() { return ctx && !muted && ctx.state === 'running' && !loading; }

/* ---------- loading ---------- */
// every file is matched to a similar loudness, then scaled by LEVEL
function loudness(buf) {
    let sum = 0, peak = 1e-9, n = 0;
    for (let c = 0; c < buf.numberOfChannels; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0; i < d.length; i += 4) { sum += d[i] * d[i]; peak = Math.max(peak, Math.abs(d[i])); n++; }
    }
    const rms = Math.sqrt(sum / Math.max(1, n)) || 1e-6;
    return Math.min(0.18 / rms, 0.95 / peak);
}

async function loadFile(name) {
    const res = await fetch('./sounds/' + name);
    const buf = await ctx.decodeAudioData(await res.arrayBuffer());
    return { buf, norm: loudness(buf) };
}

// The hum file swells in and fades out, so it can't simply be looped.
// Instead, build a 12 s loop by blending random slices of its steady
// middle (0.9 s to 3.1 s), each faded in and out over the next. The last
// slice wraps round into the first, so the loop has no seam, and it only
// repeats every 12 s.
function seamlessLoop(src, from = 0.9, to = 3.1, grain = 0.8, length = 12) {
    const sr = src.sampleRate;
    const G = Math.round(grain * sr), hop = G / 2;
    const L = Math.ceil((length * sr) / hop) * hop;
    const out = ctx.createBuffer(src.numberOfChannels, L, sr);
    const win = new Float32Array(G);
    for (let i = 0; i < G; i++) win[i] = Math.sin((Math.PI * i) / G) ** 2;   // overlapping halves sum to 1
    const slices = L / hop;
    const offsets = [];
    for (let k = 0; k < slices; k++) offsets.push(Math.round((from + Math.random() * (to - from - grain)) * sr));
    for (let c = 0; c < src.numberOfChannels; c++) {
        const s = src.getChannelData(c), o = out.getChannelData(c);
        for (let k = 0; k < slices; k++) {
            const start = k * hop, off = offsets[k];
            for (let i = 0; i < G; i++) o[(start + i) % L] += s[off + i] * win[i];
        }
    }
    return out;
}

function build() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    ctx = new AC({ latencyHint: 'interactive' });
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 3;
    comp.connect(ctx.destination);
    master = ctx.createGain();
    master.gain.value = MASTER;
    master.connect(comp);
    ctx.addEventListener('statechange', showState);   // icon follows the real audio state

    loading = (async () => {
        await Promise.all(Object.entries(FILES).map(async ([name, list]) => {
            sounds[name] = (await Promise.all(list.map((f) => loadFile(f).catch(() => null)))).filter(Boolean);
        }));
        const raw = sounds.hum[0];
        if (raw) {
            const buf = seamlessLoop(raw.buf);
            const src = ctx.createBufferSource();
            src.buffer = buf;
            src.loop = true;
            const gain = ctx.createGain();
            gain.gain.value = 0;
            src.connect(gain);
            gain.connect(master);
            src.start();
            hum = { gain, norm: loudness(buf), level: 0 };
        }
        loading = null;
    })();
    return true;
}


document.addEventListener('visibilitychange', () => {
    if (!ctx) return;
    if (document.hidden) ctx.suspend();
    else if (!muted) ctx.resume().then(showState);
});

/* ---------- playing ---------- */
function play(name, level) {
    const list = sounds[name];
    if (!list || !list.length) return;
    const s = list[(Math.random() * list.length) | 0];
    const src = ctx.createBufferSource();
    src.buffer = s.buf;
    const g = ctx.createGain();
    g.gain.value = level * s.norm;
    src.connect(g);
    g.connect(master);
    src.start(ctx.currentTime + 0.002);
}

/* ---------- brain: hum faded by distance, nothing else ---------- */
// near: 0 (far / brain not shown) .. 1 (cursor on the brain); called every frame
export function brainHover(near) {
    if (!hum) return;
    const target = live() ? LEVEL.hum * hum.norm * Math.pow(near, 1.5) : 0;
    if (Math.abs(target - hum.level) < 1e-4) return;
    hum.level = target;
    hum.gain.gain.setTargetAtTime(target, ctx.currentTime, 0.08);
}

/* ---------- interface ---------- */
document.addEventListener('click', (e) => {
    if (!live()) return;
    const el = e.target.closest('a, button, .tile, .hamburger');
    if (!el || el.id === 'sound-toggle') return;
    if (el.classList.contains('tile') && !e.target.closest('.tile-link')) {
        play('whoosh', LEVEL.flip);
    } else if (el.id === 'nav-toggle') {
        play(el.classList.contains('open') ? 'maximize' : 'minimize', LEVEL.menu);
    } else {
        play('click', LEVEL.click);
    }
});

/* ---------- speaker button ---------- */
// The icon shows what you actually hear: "on" only while audio is playing.
// The audio engine is only created here, on the visitor's own click.
const toggle = document.getElementById('sound-toggle');
function audible() { return !muted && !!ctx && ctx.state === 'running'; }
function showState() {
    if (!toggle) return;
    const on = audible();
    toggle.classList.toggle('muted', !on);
    toggle.setAttribute('aria-pressed', String(on));   // pressed = sound on
}
if (toggle) {
    showState();
    toggle.addEventListener('click', async () => {
        if (audible()) {                                // on -> off
            muted = true;
            ctx.suspend();
            showState();
            return;
        }
        if (!ctx && !build()) return;                   // off -> on
        muted = false;
        await ctx.resume();
        showState();
        if (loading) await loading;
        play('click', LEVEL.click);
    });
}
