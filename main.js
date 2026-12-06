import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass';
import { FontLoader } from 'three/examples/jsm/loaders/FontLoader';
import { TextGeometry } from 'three/examples/jsm/geometries/TextGeometry';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader';
import { brainHover } from './sound.js';

/* ============================================================
   TUNABLE CONSTANTS  — tweak these to taste
   ============================================================ */
// The bunny collapses (and the brain grows) over the scroll distance before
// the About Me box comes into view, so it is whole before any text shows.
// That distance depends on the screen size, so it is measured from the page
// (see measureAssembleDistance) instead of being a fixed number of pixels.
const ASSEMBLE_FINISH = 0.35;     // collapse target is reached at this fraction of the way to the About box,
                                  // leaving the spring (which trails the scroll slightly) the rest of the
                                  // way to settle before the box appears
let assembleScrollPx = 600;       // fallback until measured
const BUNNY_MAX_EXPLODE  = 55;    // radial blow-out at the very top (large enough to sit off-screen)
const ROTATION_TURNS     = 3;     // full rotations by page end — SHARED by bunny + brain (kept in sync)
const FADE_HALF          = 0.5;   // fraction of the assemble window over which they fade from invisible to fully visible
/* Timing. All motion runs on real elapsed time, so it plays at the same speed
   on 60, 120 and 144 Hz screens and when frames drop. Per-frame numbers below
   are "per 1/60 s" and are rescaled to the real frame time; long frames are
   split into <= 1/60 s sub-steps so the springs stay stable. */
const SIM_SPEED        = 1.15;  // overall speed of the bunny + brain motion (1 = as designed)
const MAX_FRAME_MS     = 100;   // longest frame simulated in one go (e.g. after a tab switch)
const TIME_SCALE       = 0.75;  // legacy step size of the per-frame integrators below

// Collapse spring, described by how fast it moves and how much it wobbles.
const BUNNY_SPRING_SPEED = 19.7;  // natural frequency (rad/s): higher = faster fly-in + quicker wobble
const BUNNY_WOBBLE       = 0.35;  // damping ratio: ~0.2 = long bouncy wobble, 0.35 = a small wobble (in, out, settle),
                                  // 1 = no overshoot at all
const _wF = BUNNY_SPRING_SPEED / 60; // radians per 60 Hz frame
const BUNNY_STIFFNESS    = (_wF * _wF) / (TIME_SCALE * TIME_SCALE);          // per-frame spring constant
const BUNNY_DAMPING      = Math.exp(-2 * BUNNY_WOBBLE * _wF / TIME_SCALE);   // per-frame velocity retention

const REPEL_RADIUS       = 14;    // world reach of each piece's force field (slightly larger than the old 12)
const REPEL_PUSH         = 4.5;   // impulse strength added per frame while in range
const REPEL_RETURN       = 0.045; // home-spring stiffness (ALWAYS on — this is the anti-bop fix); lower = more momentum
const REPEL_DAMPING      = 0.88;  // velocity damping — closer to 1 = momentum lingers, settles over a longer time
const BRAIN_MAX_SCALE    = 3.5;   // final brain scale

// Soft inner shell — a safety net so pieces can never fly inward through the
// bunny. Each piece has an invisible floor at 75% of its own resting distance
// from the centre (a copy of the bunny shrunk to 75%). Approaching it, a piece
// may only cover a fixed FRACTION of the gap that is left each frame, so it
// slows smoothly and never touches or crosses the shell (no snap, no bounce);
// the spring then eases it back out. It catches the inward part of the
// wobble on fast scrolls. The cursor push is separate and is not limited.
const BUNNY_INNER_FRACTION = 0.75; // shell size relative to the resting bunny
const BUNNY_SOFT_CATCH     = 0.2;  // max share of the remaining gap a piece may close per 1/60 s (lower = earlier, gentler braking)

// Brain neurons — fire around the pointer when the brain is exposed: much
// brighter right at the point of contact, then a quick fall-off with distance.
const BRAIN_NEURON_RADIUS  = 0.32; // hotspot radius in NDC/screen units (localised spot under the cursor)
const BRAIN_NEURON_FALLOFF = 3.5; // higher => quicker fall-off away from the contact point
const BRAIN_NEURON_BOOST   = 3.0; // peak brightness multiplier at the contact point (x3)

// Intro text (name + the two small lines). Grouped so it can be scaled to fit
// any viewport width (portrait included) and lifted/faded out on scroll.
const INTRO_LIFT         = 0.03;  // upward drift per scrolled pixel
const INTRO_FADE_VH      = 0.85;  // name is fully gone after this fraction of one viewport of scroll
const THANK_FADE_VH      = 0.9;   // thank-you fades in over this fraction of a viewport near the very bottom
const TEXT_FIT_FRACTION  = 0.92;  // how much of the visible width the widest text line may occupy

// Brain scale smoothing state
let targetBrainScale = 0;
let currentBrainScale = 0;
const brainScaleLerpFactor = 0.1;

// Scene / camera / renderer
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);
// No WebGL: index.html shows a dismissible "visuals are limited" notice.
// Font fails to load (below): it shows the intro as plain text instead.
const show2DIntro = () => document.documentElement.classList.add('no-3d');
let renderer;
try {
renderer = new THREE.WebGLRenderer({
    canvas: document.querySelector('#bg'),
    // No MSAA on the canvas: every frame goes through the EffectComposer,
    // whose render targets have no MSAA, and the canvas only ever receives a
    // full-screen quad, which has no edges to smooth. Canvas MSAA cost
    // bandwidth every frame and changed nothing on screen.
    antialias: false,
    powerPreference: "high-performance"
});
} catch (err) {
    document.documentElement.classList.add('no-webgl');
    throw err;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
camera.position.setZ(30);
scene.background = new THREE.Color(0x000000);

// Post-processing
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));

/* Bloom at CSS-pixel resolution.
   The stock UnrealBloomPass blurs at the DEVICE resolution, so on a 1.5x or
   2x screen it does 2.25x to 4x the work of a 1x screen, and the glow comes
   out smaller there because its blur radii count device pixels. The glow is a
   soft blur, so extra resolution only costs time. This pass computes it at
   CSS-pixel resolution and divides the blur radii by the same factor, so the
   glow covers the same area on screen as before, for a fraction of the cost.
   On a 1x screen it is exactly the stock pass. */
const BLOOM_KERNELS = [3, 5, 7, 9, 11]; // stock blur radii per mip, in bloom texels

class ScreenResBloomPass extends UnrealBloomPass {
    constructor(resolution, strength, radius, threshold, downscale) {
        super(resolution, strength, radius, threshold);
        this.downscale = 1;

        // Bright-pass downsample: the stock pass reads the frame with ONE
        // bilinear tap per glow pixel, which at exactly half resolution is a
        // clean 2x2 average. At the lower resolution used here one tap would
        // skip pixels, so thin highlights would sparkle and shimmer in motion.
        // Four taps spread over the pixel's footprint restore a clean average.
        this.highPassUniforms.uHalfTexel = { value: new THREE.Vector2() };
        this.materialHighPassFilter.fragmentShader = `
            uniform sampler2D tDiffuse;
            uniform vec3 defaultColor;
            uniform float defaultOpacity;
            uniform float luminosityThreshold;
            uniform float smoothWidth;
            uniform vec2 uHalfTexel;
            varying vec2 vUv;
            void main() {
                vec2 o = uHalfTexel;
                vec4 texel = 0.25 * (texture2D(tDiffuse, vUv + vec2(-o.x, -o.y)) +
                                     texture2D(tDiffuse, vUv + vec2( o.x, -o.y)) +
                                     texture2D(tDiffuse, vUv + vec2(-o.x,  o.y)) +
                                     texture2D(tDiffuse, vUv + vec2( o.x,  o.y)));
                float v = luminance(texel.xyz);
                vec4 outputColor = vec4(defaultColor.rgb, defaultOpacity);
                float alpha = smoothstep(luminosityThreshold, luminosityThreshold + smoothWidth, v);
                gl_FragColor = mix(outputColor, texel, alpha);
            }`;
        this.materialHighPassFilter.needsUpdate = true;

        this.setDownscale(downscale);
    }

    // downscale = device pixels per bloom pixel (the renderer's pixel ratio)
    setDownscale(downscale) {
        downscale = Math.max(1, downscale);
        if (downscale === this.downscale) return;
        this.downscale = downscale;
        for (let i = 0; i < this.nMips; i++) {
            const old = this.separableBlurMaterials[i];
            const sigma = BLOOM_KERNELS[i] / downscale; // same on-screen spread
            const taps = Math.ceil(sigma);              // stock pass: taps = sigma, cut at 1 sigma
            const mat = this.getSeperableBlurMaterial(taps);
            const coeffs = mat.uniforms.gaussianCoefficients.value;
            for (let k = 0; k < taps; k++) {
                coeffs[k] = k < sigma ? 0.39894 * Math.exp(-0.5 * k * k / (sigma * sigma)) / sigma : 0;
            }
            mat.uniforms.invSize.value.copy(old.uniforms.invSize.value);
            this.separableBlurMaterials[i] = mat;
            old.dispose();
        }
    }

    setSize(width, height) { // width/height in device pixels
        super.setSize(Math.round(width / this.downscale), Math.round(height / this.downscale));
        // each bright-pass pixel covers 2*downscale device pixels; tap at +/- a quarter of that
        this.highPassUniforms.uHalfTexel.value.set(0.5 * this.downscale / width, 0.5 * this.downscale / height);
    }

    // The texture holding the finished glow (valid after render)
    get bloomTexture() { return this.renderTargetsHorizontal[0].texture; }

    // Same as UnrealBloomPass.render, minus its last step: the full-resolution
    // additive blend of the glow over the frame. The final pass below adds the
    // glow itself, which saves one full-screen read + write every frame.
    render(renderer, writeBuffer, readBuffer, deltaTime, maskActive) {
        renderer.getClearColor(this._oldClearColor);
        this.oldClearAlpha = renderer.getClearAlpha();
        const oldAutoClear = renderer.autoClear;
        renderer.autoClear = false;
        renderer.setClearColor(this.clearColor, 0);
        if (maskActive) renderer.state.buffers.stencil.setTest(false);

        // 1. Extract bright areas
        this.highPassUniforms['tDiffuse'].value = readBuffer.texture;
        this.highPassUniforms['luminosityThreshold'].value = this.threshold;
        this.fsQuad.material = this.materialHighPassFilter;
        renderer.setRenderTarget(this.renderTargetBright);
        renderer.clear();
        this.fsQuad.render(renderer);

        // 2. Blur all the mips progressively
        let inputRenderTarget = this.renderTargetBright;
        for (let i = 0; i < this.nMips; i++) {
            const mat = this.separableBlurMaterials[i];
            this.fsQuad.material = mat;
            mat.uniforms['colorTexture'].value = inputRenderTarget.texture;
            mat.uniforms['direction'].value = UnrealBloomPass.BlurDirectionX;
            renderer.setRenderTarget(this.renderTargetsHorizontal[i]);
            renderer.clear();
            this.fsQuad.render(renderer);

            mat.uniforms['colorTexture'].value = this.renderTargetsHorizontal[i].texture;
            mat.uniforms['direction'].value = UnrealBloomPass.BlurDirectionY;
            renderer.setRenderTarget(this.renderTargetsVertical[i]);
            renderer.clear();
            this.fsQuad.render(renderer);
            inputRenderTarget = this.renderTargetsVertical[i];
        }

        // 3. Composite all the mips into renderTargetsHorizontal[0] (= bloomTexture)
        this.fsQuad.material = this.compositeMaterial;
        this.compositeMaterial.uniforms['bloomStrength'].value = this.strength;
        this.compositeMaterial.uniforms['bloomRadius'].value = this.radius;
        this.compositeMaterial.uniforms['bloomTintColors'].value = this.bloomTintColors;
        renderer.setRenderTarget(this.renderTargetsHorizontal[0]);
        renderer.clear();
        this.fsQuad.render(renderer);

        if (maskActive) renderer.state.buffers.stencil.setTest(true);
        renderer.setClearColor(this._oldClearColor, this.oldClearAlpha);
        renderer.autoClear = oldAutoClear;
    }
}

const bloomPass = new ScreenResBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    0.23, 0.2, 0.25,
    renderer.getPixelRatio()
);
composer.addPass(bloomPass);

/* Final pass: bloom blend + chromatic aberration in ONE full-screen pass.
   The stock bloom adds the glow with additive blending weighted by its alpha
   (dst + glow.rgb * glow.a), then the chromatic aberration samples the result
   at three offsets. Both steps are linear, so sampling the scene and the glow at
   each offset and adding them gives the same image with one less pass. */
const finalPassShader = {
    uniforms: {
        tDiffuse: { value: null },
        tBloom:   { value: null },
        uOffset:  { value: new THREE.Vector2(0.0015, 0.0015) }
    },
    vertexShader: `
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
    `,
    fragmentShader: `
        uniform sampler2D tDiffuse;
        uniform sampler2D tBloom;
        uniform vec2 uOffset;
        varying vec2 vUv;
        vec3 withGlow(vec2 uv) {
            vec4 glow = texture2D(tBloom, uv);
            return texture2D(tDiffuse, uv).rgb + glow.rgb * glow.a;
        }
        void main() {
            float r = withGlow(vUv + uOffset).r;
            float g = withGlow(vUv).g;
            float b = withGlow(vUv - uOffset).b;
            gl_FragColor = vec4(r, g, b, 1.0);
        }
    `
};
const finalPass = new ShaderPass(finalPassShader);
finalPass.uniforms.tBloom.value = bloomPass.bloomTexture;
composer.addPass(finalPass);

// Brain point-cloud shader — neurons fire around the pointer. A neuron only
// lights up when its own random blink window is open AND it sits near the
// pointer, brightest at the pointer and dimming slowly outward. No pointer =>
// no firing (it is not always-on).
//
// Which hemisphere fires is decided ENTIRELY by the facing gate below
// (view-space normal vs. view direction), NOT by depth/render order. That is
// the whole point: the point cloud's material has depthTest:false /
// depthWrite:false, so nothing can occlude a point out of firing based on the
// order it happens to be drawn. Combined with the facing gate this makes the
// effect fully rotation-correct — no 180° flip.
const brainVertexShader = `
varying vec3 vPosition;
varying float vFire;
varying float vBoost;
uniform float uTime;
uniform vec2  uCursor;
uniform float uAspect;
uniform float uPointerActive;
uniform float uRadius;
uniform float uFalloff;
float random(vec3 pos)  { return fract(sin(dot(pos.xyz, vec3(12.9898,78.233,45.164))) * 43758.5453123); }
float random2(vec3 pos) { return fract(sin(dot(pos.zyx, vec3(45.164,78.233,12.9898))) * 43758.5453123); }
void main() {
    vPosition = position;
    float rand1 = random(position);
    float rand2 = random2(position);
    float randomFrequency = mix(2.0, 4.0, rand1);
    float randomPhase = rand2 * 10.0;
    float firingTime = mod(uTime * randomFrequency + randomPhase, 5.0);
    float blink = step(4.6, firingTime) * rand1;

    vec4 mv   = modelViewMatrix * vec4(position, 1.0);
    vec4 clip = projectionMatrix * mv;
    gl_Position = clip;

    // --- screen-space proximity to the cursor ---
    vec2 ndc = clip.xy / clip.w;
    vec2 diff = ndc - uCursor;
    diff.x *= uAspect;
    float d = length(diff);
    float prox = clamp(1.0 - d / uRadius, 0.0, 1.0);

    // --- facing gate: only points whose surface faces the camera may fire ---
    // Everything is in VIEW space: the camera sits at the origin, so the
    // direction to the camera from a point is just -normalize(viewPos). The
    // normal is rotated into view space by normalMatrix. dot > 0 => faces us.
    //
    // NOTE: if you ever see ONLY the back firing at EVERY rotation (a constant
    // wrong side, no flip), this mesh's normals are wound inward — flip the
    // gate by negating the dot: smoothstep(-0.05, 0.25, -dot(n, toCam)).
    vec3 n     = normalize(normalMatrix * normal);
    vec3 toCam = normalize(-mv.xyz);
    float facing = smoothstep(-0.05, 0.25, dot(n, toCam)); // 1 = faces camera, 0 = away

    vFire  = blink * prox * uPointerActive * facing;
    vBoost = pow(prox, uFalloff) * uPointerActive * facing;

    gl_PointSize = vFire * 6.0 * (1.0 + vBoost);
}
`;

const brainFragmentShader = `
varying vec3 vPosition;
varying float vFire;
varying float vBoost;
uniform float uOpacity;
uniform float uBoost;   // peak brightness multiplier at the contact point (x3)
void main() {
    vec3 firingColor = vec3(0.0, 1.0, 1.0);
    float lit = clamp(vFire * 15.0, 0.0, 1.0);     // a firing neuron reads as full cyan (like before)
    float m = 1.0 + (uBoost - 1.0) * vBoost;        // 1 normally, up to x3 right at the contact point
    vec3 finalColor = firingColor * lit * m;
    float fresnel = pow(1.0 - dot(normalize(vPosition), vec3(0.0, 0.0, 1.0)), 1.4) * 0.6;
    finalColor += vec3(0.1) * fresnel;
    gl_FragColor = vec4(finalColor, clamp(lit * m, 0.0, 1.0) * uOpacity);
}
`;

/* ============================================================
   STATE
   ============================================================ */
let brainMesh;            // { base, points }
let scrollY = 0;

// Single-mesh bunny + its per-triangle buffers
let bunny = null;
const brainCentre = new THREE.Vector3();   // scratch: the brain's centre on screen (sound)
let bunnyData = null;     // { numTri, basePos, livePos, centroids, dirs, offsets, lowerBounds }
let bunnySettled = false; // true once every piece is at rest for the current scroll + cursor
let bunnyQuietMs = 0;     // how long no piece has been moving (see SETTLE_MS)
let bunnyLastScroll = -1, bunnyLastHeight = -1, bunnyLastPointer = -1, bunnyLastActive = false;
const SETTLE_MS = 130;    // stillness must last this long, so a piece briefly at rest at
                          // the turning point of a wobble is never frozen mid-motion
let lastFrameTime = -1;   // rAF timestamp of the previous frame

// Idle-frame skipping: the scene is only re-rendered when something on screen
// can have changed. A still page (nothing animating) costs no GPU time.
let needsRender = true;
function requestRender() { needsRender = true; }
let lastRenderScroll = -1, lastRenderHeight = -1;
const lastRenderMouse = new THREE.Vector2(NaN, NaN);

// Intro text (name + two small lines), grouped for responsive scaling + fade
let introGroup = null;
let introMaxWidth = 1;    // widest natural line width, for fit-to-width scaling
let nameMat, helloMat, welcomeMat, thankMat;
let thankMaxWidth = 1;

// Pointer (shared by mouse + touch). pointerActive is false when the cursor
// leaves or a touch lifts, so influences always relax back to the rest state.
const mouse = new THREE.Vector2();
const pointerWorld = new THREE.Vector3();
const tmpNDC = new THREE.Vector3();
const invBunnyMat = new THREE.Matrix4(); // bunny world->local, for cursor-repel
const cursorLocal = new THREE.Vector3();
let pointerActive = false;
let pointerVersion = 0;   // bumped on every pointer move, so the bunny knows the cursor moved

window.addEventListener('scroll', () => { scrollY = window.scrollY; }, { passive: true });

// Scroll position at which the About Me box's top edge reaches the bottom of
// the screen. Uses layout offsets, not getBoundingClientRect, so the box's
// scroll-reveal slide-in transform doesn't skew the measurement.
function measureAssembleDistance() {
    const box = document.querySelector('#about-section .centered-box') || document.getElementById('about-section');
    if (!box) return;
    let top = 0;
    for (let el = box; el; el = el.offsetParent) top += el.offsetTop;
    const boxEntersView = top - window.innerHeight;
    assembleScrollPx = Math.max(150, boxEntersView * ASSEMBLE_FINISH);
    bunnySettled = false; // the collapse target may have moved without a scroll
    requestRender();
}
measureAssembleDistance();
window.addEventListener('load', measureAssembleDistance); // after images/fonts settle the layout

/* ============================================================
   BUNNY — one mesh, one geometry, one material.
   Each triangle is rigidly translated outward along its own radial
   direction by `offsets[t]`. Because the translation is rigid, the
   normals computed once stay valid (no per-frame recompute).
   ============================================================ */
const objLoader = new OBJLoader();
objLoader.load('./bunn(1).obj', (object) => {
    const src = object.children[0].geometry.getAttribute('position').array;
    const SCALE = 2.8;
    const numTri = Math.floor(src.length / 9);

    const basePos   = new Float32Array(numTri * 9);
    const centroids = new Float32Array(numTri * 3);
    const dirs      = new Float32Array(numTri * 3);
    const offsets   = new Float32Array(numTri);
    const vels      = new Float32Array(numTri); // per-triangle spring velocity

    // scaled vertices + per-triangle centroid
    let bx = 0, by = 0, bz = 0;
    for (let t = 0; t < numTri; t++) {
        const i9 = t * 9;
        let cx = 0, cy = 0, cz = 0;
        for (let k = 0; k < 9; k++) basePos[i9 + k] = src[i9 + k] * SCALE;
        for (let v = 0; v < 3; v++) {
            cx += basePos[i9 + v * 3];
            cy += basePos[i9 + v * 3 + 1];
            cz += basePos[i9 + v * 3 + 2];
        }
        cx /= 3; cy /= 3; cz /= 3;
        const i3 = t * 3;
        centroids[i3] = cx; centroids[i3 + 1] = cy; centroids[i3 + 2] = cz;
        bx += cx; by += cy; bz += cz;
    }
    bx /= numTri; by /= numTri; bz /= numTri; // bunny center

    // radial explosion direction per triangle (from bunny center outward),
    // plus each triangle's resting distance from the centre (rBase).
    const rBase = new Float32Array(numTri);
    for (let t = 0; t < numTri; t++) {
        const i3 = t * 3;
        let dx = centroids[i3] - bx, dy = centroids[i3 + 1] - by, dz = centroids[i3 + 2] - bz;
        let len = Math.hypot(dx, dy, dz);
        rBase[t] = len;
        if (len < 1e-4) { dx = 0; dy = 1; dz = 0; len = 1; } // center triangles get a default up-direction
        dirs[i3] = dx / len; dirs[i3 + 1] = dy / len; dirs[i3 + 2] = dz / len;
    }

    // Soft inner shell: a piece's distance from the centre (rBase + off) may
    // approach, but never go below, BUNNY_INNER_FRACTION of its resting
    // distance, so off >= -(1 - fraction) * rBase. That is always <= 0, so the
    // solid resting shape (every off = 0) sits outside the shell.
    const lowerBounds = new Float32Array(numTri);
    for (let t = 0; t < numTri; t++) {
        lowerBounds[t] = -(1 - BUNNY_INNER_FRACTION) * rBase[t];
    }

    // Per-triangle cursor-repel displacement (local space) + its spring velocity.
    const repel    = new Float32Array(numTri * 3);
    const repelVel = new Float32Array(numTri * 3);

    // start fully blown out so the page opens with the bunny off-screen
    offsets.fill(BUNNY_MAX_EXPLODE);

    const livePos = basePos.slice();
    for (let t = 0; t < numTri; t++) {
        const i9 = t * 9, i3 = t * 3, o = offsets[t];
        const ox = dirs[i3] * o, oy = dirs[i3 + 1] * o, oz = dirs[i3 + 2] * o;
        for (let v = 0; v < 3; v++) {
            livePos[i9 + v * 3]     = basePos[i9 + v * 3]     + ox;
            livePos[i9 + v * 3 + 1] = basePos[i9 + v * 3 + 1] + oy;
            livePos[i9 + v * 3 + 2] = basePos[i9 + v * 3 + 2] + oz;
        }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(livePos, 3));
    geometry.computeVertexNormals();

    const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, metalness: 0.7, transparent: true, opacity: 0 });
    bunny = new THREE.Mesh(geometry, material);
    bunny.position.set(0, -6, 0);
    bunny.visible = false;  // shown once it starts fading in (see animate)
    scene.add(bunny);

    bunnyData = { numTri, basePos, livePos, centroids, dirs, offsets, vels, lowerBounds, repel, repelVel };
    requestRender();
});

/* ============================================================
   BRAIN — base mesh + animated point cloud (two meshes total)
   ============================================================ */
objLoader.load('./brain.obj', (object) => {
    object.traverse((child) => {
        if (!child.isMesh) return;
        const geometry = child.geometry;
        geometry.computeVertexNormals(); // needed by the point cloud's facing gate

        const meshMaterial = new THREE.MeshStandardMaterial({
            color: 0x555555, metalness: 0.6, roughness: 0.4, transparent: true, opacity: 0, depthWrite: false
        });
        const brainMeshBase = new THREE.Mesh(geometry, meshMaterial);
        brainMeshBase.scale.set(0, 0, 0);
        brainMeshBase.position.set(0, -8, 0);
        brainMeshBase.renderOrder = 0;
        scene.add(brainMeshBase);

        // Which hemisphere fires is decided by the facing gate in the shader,
        // NOT by depth. So the points must NOT depth-test or depth-write —
        // otherwise draw/render order can occlude firing points inconsistently
        // as the mesh rotates, which is what caused the sharp flip at 180°.
        const pointsMaterial = new THREE.ShaderMaterial({
            uniforms: {
                uTime:          { value: 0 },
                uOpacity:       { value: 0 },
                uCursor:        { value: new THREE.Vector2(0, 0) },
                uAspect:        { value: window.innerWidth / window.innerHeight },
                uPointerActive: { value: 0 },
                uRadius:        { value: BRAIN_NEURON_RADIUS },
                uFalloff:       { value: BRAIN_NEURON_FALLOFF },
                uBoost:         { value: BRAIN_NEURON_BOOST }
            },
            vertexShader: brainVertexShader,
            fragmentShader: brainFragmentShader,
            transparent: true,
            depthWrite: false,  // never write depth — no order-dependent self-occlusion
            depthTest: false    // never test depth — firing is decided by the facing gate alone
        });
        const brainPoints = new THREE.Points(geometry, pointsMaterial);
        brainPoints.scale.set(0, 0, 0);
        brainPoints.position.set(0, -8, 0);
        brainPoints.renderOrder = 1;
        scene.add(brainPoints);

        brainMeshBase.visible = brainPoints.visible = false; // scale 0 until scrolled
        geometry.computeBoundingSphere();   // its size on screen sets how close "close by" is (sound)
        brainMesh = { base: brainMeshBase, points: brainPoints, sphere: geometry.boundingSphere };
    });
    requestRender();
});

/* ============================================================
   TEXT — curveSegments/bevelSegments trimmed to cut triangle count
   ============================================================ */
let textMesh, smallTextMesh, smallTextMesh2, thankYouMesh;

const fontLoader = new FontLoader();
fontLoader.load('./fonts/helvetiker_bold.typeface.json', (font) => {
    const heavy = { font, curveSegments: 12, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.02, bevelSegments: 3 };
    const light = { font, curveSegments: 10, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.01, bevelSegments: 3 };

    const textMaterial = new THREE.MeshStandardMaterial({
        color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.8, metalness: 1, roughness: 0.2
    });
    const smallTextMaterial = new THREE.MeshStandardMaterial({
        color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.6, metalness: 1, roughness: 0.2
    });

    // Independent material clones so the intro can fade out without touching
    // the (separate) thank-you text that reuses textMaterial.
    nameMat = textMaterial.clone();    nameMat.transparent = true;
    helloMat = smallTextMaterial.clone();   helloMat.transparent = true;
    welcomeMat = smallTextMaterial.clone(); welcomeMat.transparent = true;

    const widthOf = (g) => { g.computeBoundingBox(); return g.boundingBox.max.x - g.boundingBox.min.x; };

    // ---- Intro group (name + the two small lines), centred at origin ----
    introGroup = new THREE.Group();
    introGroup.position.z = -14;

    const g1 = new TextGeometry("G PRABHANJANA", { ...heavy, size: 11, depth: 0.2 });
    g1.center();
    textMesh = new THREE.Mesh(g1, nameMat);
    textMesh.position.set(0, 0, 0);
    introGroup.add(textMesh);

    const g2 = new TextGeometry("Hello, I am", { ...light, size: 5.5, depth: 0.1 });
    g2.center();
    smallTextMesh = new THREE.Mesh(g2, helloMat);
    smallTextMesh.position.set(0, 10, -3);     // above the name
    introGroup.add(smallTextMesh);

    const g3 = new TextGeometry("Welcome to my portfolio website!", { ...light, size: 4.5, depth: 0.1 });
    g3.center();
    smallTextMesh2 = new THREE.Mesh(g3, welcomeMat);
    smallTextMesh2.position.set(0, -10, -3);   // below the name
    introGroup.add(smallTextMesh2);

    scene.add(introGroup);

    // widest line drives the fit-to-width scale so nothing clips in portrait
    introMaxWidth = Math.max(widthOf(g1), widthOf(g2), widthOf(g3), 1);

    // ---- Thank-you text (separate, rises from below at the very end) ----
    thankMat = textMaterial.clone(); thankMat.transparent = true; thankMat.opacity = 0;
    const gThanks = new TextGeometry("THANKS FOR\nSTOPPING BY!", { ...heavy, size: 10, depth: 0.2 });
    gThanks.center();
    thankYouMesh = new THREE.Mesh(gThanks, thankMat);
    thankYouMesh.position.z = -14;
    thankYouMesh.position.y = -20;
    scene.add(thankYouMesh);
    thankMaxWidth = Math.max(widthOf(gThanks), 1);

    applyResponsiveText();
    requestRender();
}, undefined, show2DIntro);

/* ============================================================
   RESPONSIVE TEXT — scales the intro group and thank-you text so the
   widest line fits the visible width. Capped at 1 so landscape keeps its
   original design size; in portrait it shrinks to sit edge-to-edge.
   ============================================================ */
function visibleWidthAt(zPlane) {
    const fov = camera.fov * Math.PI / 180;
    const dist = camera.position.z - zPlane;
    const visH = 2 * Math.tan(fov / 2) * dist;
    return visH * camera.aspect;
}

function applyResponsiveText() {
    if (introGroup) {
        const target = visibleWidthAt(introGroup.position.z) * TEXT_FIT_FRACTION;
        const s = Math.min(target / introMaxWidth, 1);
        introGroup.scale.setScalar(s);
    }
    if (thankYouMesh) {
        const target = visibleWidthAt(thankYouMesh.position.z) * TEXT_FIT_FRACTION;
        const s = Math.min(target / thankMaxWidth, 1);
        thankYouMesh.scale.setScalar(s);
    }
}

function setIntroOpacity(o) {
    if (nameMat)    nameMat.opacity = o;
    if (helloMat)   helloMat.opacity = o;
    if (welcomeMat) welcomeMat.opacity = o;
}

/* ============================================================
   LIGHTS
   ============================================================ */
scene.add(new THREE.AmbientLight(0x8f8d78, 12));

const dirLight1 = new THREE.DirectionalLight(0x0044ff, 3);
dirLight1.position.set(-100, 40, -10);
scene.add(dirLight1);

const dirLight2 = new THREE.DirectionalLight(0xff7700, 3);
dirLight2.position.set(100, -40, -10);
scene.add(dirLight2);

/* ============================================================
   POINTER (mouse + touch, unified)
   ============================================================ */
function setPointer(clientX, clientY) {
    mouse.x =  (clientX / window.innerWidth)  * 2 - 1;
    mouse.y = -(clientY / window.innerHeight) * 2 + 1;
    tmpNDC.set(mouse.x, mouse.y, 0.5).unproject(camera);
    const dir = tmpNDC.sub(camera.position).normalize();
    const dist = -camera.position.z / dir.z;
    pointerWorld.copy(camera.position).add(dir.multiplyScalar(dist));
    pointerVersion++;
}

// Mouse
window.addEventListener('mousemove', (e) => { pointerActive = true; setPointer(e.clientX, e.clientY); });
window.addEventListener('mouseleave', () => { pointerActive = false; });
// Touch — crucially, lifting the finger clears the influence (no stuck hover)
window.addEventListener('touchstart', (e) => { pointerActive = true; const t = e.touches[0]; setPointer(t.clientX, t.clientY); }, { passive: true });
window.addEventListener('touchmove',  (e) => { pointerActive = true; const t = e.touches[0]; setPointer(t.clientX, t.clientY); }, { passive: true });
window.addEventListener('touchend',    () => { pointerActive = false; }, { passive: true });
window.addEventListener('touchcancel', () => { pointerActive = false; }, { passive: true });

window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    composer.setSize(window.innerWidth, window.innerHeight);
    applyResponsiveText();
    measureAssembleDistance();
    requestRender();
});

/* ============================================================
   ANIMATION
   ============================================================ */
function animate(now) {
    requestAnimationFrame(animate);

    // ---- Frame timing: everything below advances by real elapsed time ----
    const frameMs = (lastFrameTime < 0 || now === undefined) ? 1000 / 60
                  : Math.min(Math.max(now - lastFrameTime, 0), MAX_FRAME_MS);
    if (now !== undefined) lastFrameTime = now;
    const realFrames = frameMs * 60 / 1000;   // elapsed time in 60 Hz frames (1 at 60 Hz, 0.5 at 120 Hz)
    const simFrames  = realFrames * SIM_SPEED; // same, sped up for the bunny + brain motion
    // ease that covers `rate` of the remaining gap per 60 Hz frame, for any frame time
    const ease = (rate, frames) => 1 - Math.pow(1 - rate, frames);

    const scrollableHeight = Math.max(document.documentElement.scrollHeight - window.innerHeight, 1);
    const scrollFraction = scrollY / scrollableHeight;          // 0 top → 1 bottom
    const assemble = Math.min(scrollY / assembleScrollPx, 1); // 0 top → 1 once collapsed

    // Fade-in: invisible at the top, fully visible by the halfway point of the assemble window
    const appear = Math.min(assemble / FADE_HALF, 1);

    // Shared rotation: stays 0 until fully solidified (assemble === 1), then turns
    // ROTATION_TURNS times by the bottom of the page. Bunny + brain use this same value.
    const rotateProgress = (scrollableHeight > assembleScrollPx)
        ? Math.min(Math.max((scrollY - assembleScrollPx) / (scrollableHeight - assembleScrollPx), 0), 1)
        : 0;
    const rotation = rotateProgress * Math.PI * 2 * ROTATION_TURNS;

    // When the pointer is gone, ease the mouse-driven tilt back to neutral
    if (!pointerActive) {
        const k = ease(0.1, realFrames);
        mouse.x += (0 - mouse.x) * k; mouse.y += (0 - mouse.y) * k;
        if (Math.abs(mouse.x) < 1e-4 && Math.abs(mouse.y) < 1e-4) mouse.set(0, 0); // arrive, so the page can go idle
    }

    // ---- Intro text: lifts and fades out on scroll, so the name is gone
    //      before any section/info text scrolls into view (portrait included) ----
    if (introGroup) {
        introGroup.position.y = scrollY * INTRO_LIFT;
        introGroup.position.x = -mouse.x;
        introGroup.rotation.x = mouse.y * 0.05;
        introGroup.rotation.y = mouse.x * 0.05;

        const fadeRange = Math.max(window.innerHeight * INTRO_FADE_VH, 1);
        const introFade = 1 - Math.min(scrollY / fadeRange, 1);
        setIntroOpacity(introFade);
        introGroup.visible = introFade > 0.001;
    }
    if (thankYouMesh) {
        thankYouMesh.position.y = -220 + scrollFraction * 220;
        thankYouMesh.position.x = -mouse.x;
        thankYouMesh.rotation.x = mouse.y * 0.05;
        thankYouMesh.rotation.y = mouse.x * 0.05;

        // Same idea as the name: fade based on scroll so it never overlaps the
        // section text. Here it fades IN only in the last stretch near the very
        // bottom, so it stays clear of the Contact section (which sits above it).
        const distFromBottom = scrollableHeight - scrollY;
        const thankRange = Math.max(window.innerHeight * THANK_FADE_VH, 1);
        const thankFade = 1 - Math.min(distFromBottom / thankRange, 1);
        if (thankMat) thankMat.opacity = thankFade;
        thankYouMesh.visible = thankFade > 0.001;
    }

    // Anything driven by scroll or the cursor/tilt changed since the last render?
    // (Page height counts too: rotation + the thank-you text depend on it.)
    if (scrollY !== lastRenderScroll || scrollableHeight !== lastRenderHeight ||
        !mouse.equals(lastRenderMouse)) needsRender = true;

    // ---- Brain: grows + fades over the assemble window, rotates in sync with the bunny ----
    if (brainMesh) {
        targetBrainScale = assemble * BRAIN_MAX_SCALE;
        const prevBrainScale = currentBrainScale;
        currentBrainScale += (targetBrainScale - currentBrainScale) * ease(brainScaleLerpFactor, simFrames);
        if (Math.abs(currentBrainScale - targetBrainScale) < 1e-4) currentBrainScale = targetBrainScale;
        if (currentBrainScale !== prevBrainScale && appear > 0) needsRender = true; // fully transparent at appear 0
        const s = currentBrainScale * 1.1;
        brainMesh.base.scale.setScalar(s * 0.99);
        brainMesh.points.scale.setScalar(s);
        // At scale 0 (top of the page) it can't be seen: don't draw it
        const brainShown = s > 1e-4 && appear > 0;
        brainMesh.base.visible = brainMesh.points.visible = brainShown;

        brainMesh.base.rotation.y = rotation;       // synced with bunny
        brainMesh.points.rotation.y = rotation;

        brainMesh.base.material.opacity = 0.9 * appear;            // fade base in (0.9 is its design opacity)
        const bu = brainMesh.points.material.uniforms;
        bu.uOpacity.value = appear;                 // fade point cloud in
        bu.uTime.value += 0.1 * realFrames;         // neuron blink clock (same rate as before at 60 Hz)
        // Hover firing tracks the cursor in SCREEN space. Eased presence so it fades in/out.
        const brainTargetActive = pointerActive ? 1 : 0;
        bu.uPointerActive.value += (brainTargetActive - bu.uPointerActive.value) * ease(0.15, realFrames);
        if (Math.abs(brainTargetActive - bu.uPointerActive.value) < 1e-3) bu.uPointerActive.value = brainTargetActive;
        bu.uCursor.value.set(mouse.x, mouse.y);
        bu.uAspect.value = window.innerWidth / window.innerHeight;
        // Neurons blink over time while the pointer is over a visible brain,
        // so those frames always render (uTime advances every frame regardless,
        // so skipped frames never change the blink timing).
        if (brainShown && bu.uPointerActive.value > 0) needsRender = true;

        // Sound: how close the cursor is to the brain on screen (1 = on it,
        // 0 = more than 3 brain-radii away), faded in with the brain and
        // with the same eased pointer presence that lights its neurons
        let near = 0;
        if (brainShown && bu.uPointerActive.value > 0) {
            brainCentre.copy(brainMesh.sphere.center).applyMatrix4(brainMesh.points.matrixWorld);
            const camDist = brainCentre.distanceTo(camera.position);
            brainCentre.project(camera);
            const rScreen = (brainMesh.sphere.radius * s) / (camDist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
            const dist = Math.hypot((mouse.x - brainCentre.x) * camera.aspect, mouse.y - brainCentre.y);
            const k = Math.min(1, Math.max(0, 1 - (dist - 0.4 * rScreen) / (2.6 * rScreen)));
            near = k * k * (3 - 2 * k) * bu.uPointerActive.value * appear;
        }
        brainHover(near, mouse.x);
    } else {
        brainHover(0, 0);
    }

    // ---- Bunny: scroll collapses it; the cursor shoves nearby pieces AWAY ----
    if (bunnyData) {
        bunny.rotation.y = rotation;            // 0 until solid, then 3 turns — in sync with the brain
        bunny.material.opacity = appear;        // invisible at top, fully visible by half the assemble window
        bunny.visible = appear > 0;             // opacity 0 at the very top: skip drawing it

        const scrollExplode = (1 - assemble) * BUNNY_MAX_EXPLODE; // rest target — the snap-back state

        // Inputs that can move pieces: scroll (collapse target + rotation) and the cursor
        const inputChanged = scrollY !== bunnyLastScroll || scrollableHeight !== bunnyLastHeight ||
                             pointerVersion !== bunnyLastPointer || pointerActive !== bunnyLastActive;
        bunnyLastScroll = scrollY; bunnyLastHeight = scrollableHeight;
        bunnyLastPointer = pointerVersion; bunnyLastActive = pointerActive;
        if (inputChanged) { bunnySettled = false; bunnyQuietMs = 0; }

        // Skip the whole loop when nothing can change: every piece is at rest
        // and neither the scroll nor the cursor has moved (a still cursor too)
        if (!bunnySettled) {
            if (bunny.visible) needsRender = true; // pieces moving while invisible need no frame
            bunny.updateMatrixWorld();
            // Cursor into the bunny's LOCAL frame, so the repel is computed
            // entirely in local space (cheap, and rotation-correct).
            invBunnyMat.copy(bunny.matrixWorld).invert();
            cursorLocal.copy(pointerWorld).applyMatrix4(invBunnyMat);

            const { numTri, basePos, livePos, centroids, dirs, offsets, vels, lowerBounds, repel, repelVel } = bunnyData;

            // Sub-steps of at most one 60 Hz frame each; every per-frame
            // constant is rescaled to the sub-step's length, so the motion is
            // the same whatever the refresh rate (velocities are per 60 Hz frame).
            const subSteps = Math.max(1, Math.ceil(simFrames - 1e-9));
            const f  = simFrames / subSteps;            // 60 Hz frames per sub-step (<= 1)
            const TS = TIME_SCALE * f;                  // integrator step for this sub-step
            const bunnyDamp = Math.pow(BUNNY_DAMPING, TS);
            const repelDamp = Math.pow(REPEL_DAMPING, TS);
            const catchShare = ease(BUNNY_SOFT_CATCH, f);

            let moving = false;
            for (let t = 0; t < numTri; t++) {
                const i3 = t * 3;
                let off = offsets[t];
                let vel = vels[t];
                let rx = repel[i3],    ry = repel[i3 + 1],    rz = repel[i3 + 2];
                let vx = repelVel[i3], vy = repelVel[i3 + 1], vz = repelVel[i3 + 2];

                for (let s = 0; s < subSteps; s++) {
                    // --- Collapse spring (radial): assemble on scroll. Inward
                    //     moves are capped to a share of the gap left above the
                    //     soft inner shell, so a fast scroll glides to a stop ---
                    vel += (scrollExplode - off) * BUNNY_STIFFNESS * TS;
                    vel *= bunnyDamp;
                    let step = vel * TS;
                    if (step < 0) {
                        const maxIn = (off - lowerBounds[t]) * catchShare;
                        // brake: the piece keeps only the speed it actually used,
                        // so no stored momentum surges it back out afterwards
                        if (-step > maxIn) { step = -maxIn; vel = TS > 0 ? step / TS : 0; }
                    }
                    off += step;

                    // --- Cursor force field (impulse based, like the old code):
                    //     each piece is KICKED away from the cursor and carries
                    //     momentum. The home spring is applied every step (not just
                    //     outside the radius), so a still cursor reaches equilibrium
                    //     and settles instead of bopping forever. Distance uses the
                    //     piece's CURRENT position, so the motion stays lively ---
                    if (pointerActive) {
                        const cxL = centroids[i3]     + dirs[i3]     * off + rx;
                        const cyL = centroids[i3 + 1] + dirs[i3 + 1] * off + ry;
                        const czL = centroids[i3 + 2] + dirs[i3 + 2] * off + rz;
                        const ax = cxL - cursorLocal.x, ay = cyL - cursorLocal.y, az = czL - cursorLocal.z;
                        const d2 = ax*ax + ay*ay + az*az;
                        if (d2 < REPEL_RADIUS * REPEL_RADIUS && d2 > 1e-8) {
                            const dist = Math.sqrt(d2);
                            const infl = 1 - dist / REPEL_RADIUS;
                            const impulse = REPEL_PUSH * infl * infl / dist * TS; // quadratic falloff, like the old code
                            vx += ax * impulse; vy += ay * impulse; vz += az * impulse;
                        }
                    }

                    // home spring (ALWAYS) + damping + integrate
                    vx += -rx * REPEL_RETURN * TS; vy += -ry * REPEL_RETURN * TS; vz += -rz * REPEL_RETURN * TS;
                    vx *= repelDamp; vy *= repelDamp; vz *= repelDamp;
                    rx += vx * TS; ry += vy * TS; rz += vz * TS;
                }

                offsets[t] = off;
                vels[t] = vel;
                if (Math.abs(scrollExplode - off) > 0.01 || Math.abs(vel) > 0.01) moving = true;

                repel[i3] = rx; repel[i3 + 1] = ry; repel[i3 + 2] = rz;
                repelVel[i3] = vx; repelVel[i3 + 1] = vy; repelVel[i3 + 2] = vz;
                // At rest = not moving. With the cursor away, it must also be
                // home; under a still cursor, a piece held out at its pushed
                // equilibrium also counts as at rest.
                if (Math.abs(vx) > 0.01 || Math.abs(vy) > 0.01 || Math.abs(vz) > 0.01) moving = true;
                else if (!pointerActive && (Math.abs(rx) > 0.01 || Math.abs(ry) > 0.01 || Math.abs(rz) > 0.01)) moving = true;

                // --- Total local displacement = radial collapse + cursor repel ---
                const ox = dirs[i3]     * off + rx;
                const oy = dirs[i3 + 1] * off + ry;
                const oz = dirs[i3 + 2] * off + rz;
                const i9 = t * 9;
                for (let v = 0; v < 3; v++) {
                    livePos[i9 + v*3]     = basePos[i9 + v*3]     + ox;
                    livePos[i9 + v*3 + 1] = basePos[i9 + v*3 + 1] + oy;
                    livePos[i9 + v*3 + 2] = basePos[i9 + v*3 + 2] + oz;
                }
            }
            bunny.geometry.attributes.position.needsUpdate = true;

            bunnyQuietMs = moving ? 0 : bunnyQuietMs + frameMs;
            if (bunnyQuietMs >= SETTLE_MS) bunnySettled = true;
        }
    }

    if (needsRender) {
        composer.render();
        needsRender = false;
        lastRenderScroll = scrollY;
        lastRenderHeight = scrollableHeight;
        lastRenderMouse.copy(mouse);
    }
}

animate();

