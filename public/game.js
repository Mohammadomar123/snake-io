// public/JS/game.js
const lobbyEl = document.getElementById("lobby");
const gameWrapEl = document.getElementById("gameWrap");
const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");

const btnJoin = document.getElementById("btnJoin");
const btnLeave = document.getElementById("btnLeave");
const boardEl = document.getElementById("board");

const nameEl = document.getElementById("name");
const roomEl = document.getElementById("room");

// Optional button in index.html (recommended)
// <button id="btnMusic" class="btn btn-outline-light btn-sm">Music: Off</button>
const btnMusic = document.getElementById("btnMusic");

/* ===================== CONFIG ===================== */
const WS_URL = "wss://classic-janith-octoontechnologies-a98f3342.koyeb.app";  // <-- apna LAN IP yahan
const INPUT_SEND_MS = 50;
const RENDER_DELAY_MS = 90;

/* ===================== STATE ===================== */
let ws = null;
let myId = null;
let world = { w: 1600, h: 1000 };

let serverPlayers = [];
let serverFoods = [];
let prevSnap = null;
let nextSnap = null;

let mouse = { x: 0, y: 0 };
let lastInputSent = 0;

let isDead = false;
let boosting = false;

let controlMode = "mouse"; // "mouse" | "joystick"
let joy = { active: false, baseX: 0, baseY: 0, dx: 0, dy: 0, angle: 0 };

let lastCam = { x: world.w / 2, y: world.h / 2 };

/* ===================== AUDIO (BG MUSIC) ===================== */
// Put file at: public/audio/bg.mp3  -> URL: /audio/bg.mp3
const bgMusic = new Audio("audio/snake-bg.mp3");
bgMusic.loop = true;
bgMusic.volume = 0.01;
bgMusic.muted = false;

let musicEnabled = false;

function updateMusicBtn() {
    if (!btnMusic) return;
    btnMusic.textContent = `Music: ${musicEnabled ? "On" : "Off"}`;
}

async function playMusic() {
    if (!musicEnabled) return;
    try {
        bgMusic.muted = false;
        await bgMusic.play();
    } catch (e) {
        console.warn("Music play blocked:", e);
    }
}

function stopMusic() {
    bgMusic.pause();
    bgMusic.currentTime = 0;
}

function fadeMusicTo(target = 0.08, ms = 500) {
    const start = bgMusic.volume;
    const t0 = performance.now();
    const step = (t) => {
        const k = Math.min(1, (t - t0) / ms);
        bgMusic.volume = start + (target - start) * k;
        if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
}

function restoreMusicVol() {
    bgMusic.volume = 0.01;
}

/* Toggle button */
if (btnMusic) {
    btnMusic.addEventListener("click", async () => {
        musicEnabled = !musicEnabled;
        updateMusicBtn();
        if (musicEnabled) await playMusic();
        else stopMusic();
    });
    updateMusicBtn();
}

/* ===================== UI: Game Over Overlay ===================== */
const overlay = document.createElement("div");
overlay.style.cssText =
    "position:fixed;inset:0;display:none;align-items:center;justify-content:center;" +
    "background:rgba(0,0,0,.65);z-index:9999;padding:18px;";
overlay.innerHTML = `
  <div style="
    width:min(420px, 92vw);
    background:#ffffff;
    border-radius:16px;
    box-shadow:0 30px 70px rgba(0,0,0,.35);
    padding:18px 18px 16px;">
    <div style="font-weight:800;font-size:22px;margin-bottom:6px;">Game Over</div>
    <div id="deadText" style="color:#444;font-size:14px;margin-bottom:14px;"></div>
    <button id="btnRespawn" class="btn btn-dark w-100">Respawn</button>
  </div>
`;
document.body.appendChild(overlay);

const deadTextEl = overlay.querySelector("#deadText");
const btnRespawn = overlay.querySelector("#btnRespawn");

btnRespawn.addEventListener("click", () => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "respawn" }));
    overlay.style.display = "none";
    restoreMusicVol();
});

/* ===================== UI: Kill Feed ===================== */
const killFeedBox = document.createElement("div");
killFeedBox.style.cssText =
    "position:fixed;right:14px;bottom:14px;z-index:9998;" +
    "display:flex;flex-direction:column;gap:8px;max-width:min(360px,92vw);";
document.body.appendChild(killFeedBox);

function pushKillFeed(victim, killer) {
    const item = document.createElement("div");
    item.style.cssText =
        "background:rgba(0,0,0,.62);color:#fff;padding:10px 12px;border-radius:12px;" +
        "backdrop-filter:blur(8px);font:13px/1.25 Arial;box-shadow:0 10px 28px rgba(0,0,0,.35);";
    item.innerHTML = `<b>${escapeHtml(victim)}</b> was killed by <b>${escapeHtml(killer)}</b>`;
    killFeedBox.appendChild(item);

    setTimeout(() => {
        item.style.opacity = "0";
        item.style.transform = "translateY(6px)";
        item.style.transition = "all .25s ease";
        setTimeout(() => item.remove(), 260);
    }, 3500);

    while (killFeedBox.children.length > 5) killFeedBox.removeChild(killFeedBox.firstChild);
}

/* ===================== UI: Mobile Joystick + Sprint Button ===================== */
const mobileUI = document.createElement("div");
mobileUI.style.cssText =
    "position:fixed;left:0;right:0;bottom:0;pointer-events:none;z-index:9997;";
mobileUI.innerHTML = `
  <div id="joyArea" style="
    position:absolute;left:12px;bottom:12px;width:150px;height:150px;
    pointer-events:auto;touch-action:none;">
    <div id="joyBase" style="
      position:absolute;inset:0;border-radius:999px;
      background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.18);
      backdrop-filter:blur(8px);"></div>
    <div id="joyStick" style="
      position:absolute;left:50%;top:50%;width:64px;height:64px;margin-left:-32px;margin-top:-32px;
      border-radius:999px;background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.22);
      box-shadow:0 18px 40px rgba(0,0,0,.35);"></div>
  </div>

  <button id="btnSprintMobile" style="
    position:absolute;right:14px;bottom:18px;width:74px;height:74px;border-radius:999px;
    pointer-events:auto;touch-action:none;border:0;
    background:rgba(255,255,255,.14);color:#fff;font-weight:800;
    backdrop-filter:blur(10px);box-shadow:0 18px 40px rgba(0,0,0,.35);">
    SPRINT
  </button>
`;
document.body.appendChild(mobileUI);

const joyArea = mobileUI.querySelector("#joyArea");
const joyStick = mobileUI.querySelector("#joyStick");
const btnSprintMobile = mobileUI.querySelector("#btnSprintMobile");

function isMobileLike() {
    return window.matchMedia("(max-width: 992px)").matches || ("ontouchstart" in window);
}
function updateMobileUIVisibility() {
    mobileUI.style.display = isMobileLike() ? "block" : "none";
}
window.addEventListener("resize", updateMobileUIVisibility);
updateMobileUIVisibility();

function setJoyStick(dx, dy) {
    const maxR = 52;
    const len = Math.hypot(dx, dy) || 1;
    const scale = len > maxR ? (maxR / len) : 1;

    joy.dx = dx * scale;
    joy.dy = dy * scale;
    joy.angle = Math.atan2(joy.dy, joy.dx);

    joyStick.style.transform = `translate(${joy.dx}px, ${joy.dy}px)`;
}

joyArea.addEventListener("pointerdown", (e) => {
    controlMode = "joystick";
    joy.active = true;

    const r = joyArea.getBoundingClientRect();
    joy.baseX = r.left + r.width / 2;
    joy.baseY = r.top + r.height / 2;

    setJoyStick(e.clientX - joy.baseX, e.clientY - joy.baseY);
    joyArea.setPointerCapture(e.pointerId);
});

joyArea.addEventListener("pointermove", (e) => {
    if (!joy.active) return;
    setJoyStick(e.clientX - joy.baseX, e.clientY - joy.baseY);
});

function joyEnd() {
    joy.active = false;
    setJoyStick(0, 0);
}
joyArea.addEventListener("pointerup", joyEnd);
joyArea.addEventListener("pointercancel", joyEnd);
joyArea.addEventListener("lostpointercapture", joyEnd);

// Sprint (hold)
btnSprintMobile.addEventListener("pointerdown", (e) => {
    boosting = true;
    btnSprintMobile.style.transform = "scale(0.96)";
    btnSprintMobile.setPointerCapture(e.pointerId);
});
btnSprintMobile.addEventListener("pointerup", () => {
    boosting = false;
    btnSprintMobile.style.transform = "scale(1)";
});
btnSprintMobile.addEventListener("pointercancel", () => {
    boosting = false;
    btnSprintMobile.style.transform = "scale(1)";
});

/* ===================== HELPERS ===================== */
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }
function lerpAngle(a, b, t) {
    let d = b - a;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    return a + d * t;
}
function escapeHtml(str) {
    return String(str)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25); // ✅ cap DPR
    canvas.width = Math.floor(canvas.clientWidth * dpr);
    canvas.height = Math.floor(canvas.clientHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

window.addEventListener("resize", resize);

function openLobby() {
    lobbyEl.classList.remove("d-none");
    gameWrapEl.classList.add("d-none");
    btnLeave.disabled = true;
}

function openGame() {
    lobbyEl.classList.add("d-none");
    gameWrapEl.classList.remove("d-none");
    btnLeave.disabled = false;
    resize();
}

/* ===================== FULLSCREEN (F) ===================== */
function toggleFullscreen() {
    if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => { });
    } else {
        document.exitFullscreen().catch(() => { });
    }
}

/* ===================== SOCKET ===================== */
function connectAndJoin({ name, room }) {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) ws.close();

    isDead = false;
    overlay.style.display = "none";
    restoreMusicVol();

    ws = new WebSocket(WS_URL);

    ws.onopen = () => {
        ws.send(JSON.stringify({ type: "join", name, room }));
    };

    ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);

        if (msg.type === "joined") {
            myId = msg.id;
            world = msg.world || world;
            prevSnap = null;
            nextSnap = null;
            isDead = false;
            overlay.style.display = "none";
            openGame();
            return;
        }

        if (msg.type === "dead") {
            isDead = true;
            deadTextEl.innerHTML = `Killed by <b>${escapeHtml(msg.killedBy || "Unknown")}</b>`;
            overlay.style.display = "flex";
            fadeMusicTo(0.08, 500);
            return;
        }

        if (msg.type === "respawned") {
            isDead = false;
            overlay.style.display = "none";
            restoreMusicVol();
            return;
        }

        if (msg.type === "killfeed") {
            pushKillFeed(msg.victim || "Someone", msg.killer || "Unknown");
            return;
        }

        if (msg.type === "state") {
            const snap = { t: performance.now(), players: msg.players || [], foods: msg.foods || [] };
            prevSnap = nextSnap;
            nextSnap = snap;
            serverPlayers = snap.players;
            serverFoods = snap.foods;
            return;
        }
    };

    ws.onclose = () => { myId = null; };
}

/* ✅ IMPORTANT: play music inside JOIN click (user gesture) */
btnJoin.addEventListener("click", () => {
    const name = (nameEl.value || "Player").trim();
    const room = (roomEl.value || "ROOM").trim().toUpperCase();

    musicEnabled = true;
    updateMusicBtn();
    playMusic(); // play with user gesture

    connectAndJoin({ name, room });
});

btnLeave.addEventListener("click", () => {
    if (ws) ws.close();
    openLobby();

    stopMusic();
    musicEnabled = false;
    updateMusicBtn();
});

/* ===================== INPUT ===================== */
canvas.addEventListener("mousemove", (e) => {
    controlMode = "mouse";
    const r = canvas.getBoundingClientRect();
    mouse.x = e.clientX - r.left;
    mouse.y = e.clientY - r.top;
});

window.addEventListener("keydown", (e) => {
    if (e.code === "Space") boosting = true;
    if (e.code === "KeyF") toggleFullscreen();
});
window.addEventListener("keyup", (e) => {
    if (e.code === "Space") boosting = false;
});

/* ===================== RENDER HELPERS ===================== */
function toScreen(x, y, camX, camY) {
    return { x: x - (camX - canvas.clientWidth / 2), y: y - (camY - canvas.clientHeight / 2) };
}

function drawWorldBounds(camX, camY) {
    const tl = toScreen(0, 0, camX, camY);
    const br = toScreen(world.w, world.h, camX, camY);

    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    ctx.restore();
}

function drawGrid(camX, camY) {
    const step = 140;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;

    const startX = Math.floor((camX - w / 2) / step) * step;
    const endX = camX + w / 2 + step;
    const startY = Math.floor((camY - h / 2) / step) * step;
    const endY = camY + h / 2 + step;

    ctx.save();
    ctx.globalAlpha = 0.10;
    ctx.strokeStyle = "#a6c7ff";
    ctx.lineWidth = 1;

    ctx.beginPath();
    for (let x = startX; x <= endX; x += step) {
        ctx.moveTo(x - (camX - w / 2), 0);
        ctx.lineTo(x - (camX - w / 2), h);
    }
    for (let y = startY; y <= endY; y += step) {
        ctx.moveTo(0, y - (camY - h / 2));
        ctx.lineTo(w, y - (camY - h / 2));
    }
    ctx.stroke();
    ctx.restore();
}

/* ===================== INTERPOLATION ===================== */
function getInterpState() {
    if (!prevSnap || !nextSnap) return { players: serverPlayers, foods: serverFoods };

    const now = performance.now() - RENDER_DELAY_MS;
    const span = nextSnap.t - prevSnap.t;
    const alpha = span > 0 ? clamp((now - prevSnap.t) / span, 0, 1) : 1;

    const foods = nextSnap.foods;

    const prevMap = new Map(prevSnap.players.map(p => [p.id, p]));
    const nextMap = new Map(nextSnap.players.map(p => [p.id, p]));

    const players = [];

    for (const [id, np] of nextMap.entries()) {
        const pp = prevMap.get(id);
        if (!pp || !pp.body || !np.body) { players.push(np); continue; }

        const len = Math.min(pp.body.length, np.body.length);
        const body = [];

        for (let i = 0; i < len; i++) {
            body.push({ x: lerp(pp.body[i].x, np.body[i].x, alpha), y: lerp(pp.body[i].y, np.body[i].y, alpha) });
        }
        for (let i = len; i < np.body.length; i++) body.push({ x: np.body[i].x, y: np.body[i].y });

        players.push({
            ...np,
            angle: (typeof pp.angle === "number" && typeof np.angle === "number")
                ? lerpAngle(pp.angle, np.angle, alpha)
                : (np.angle || 0),
            body
        });
    }

    return { players, foods };
}

/* ===================== DRAW + SEND INPUT ===================== */
function currentAimAngle() {
    if (controlMode === "joystick" && joy.active) return joy.angle;

    // ✅ Sensitivity: higher = less mouse movement needed
    const SENS = 2.6; // try 2.0 / 2.6 / 3.5

    const dx = (mouse.x - canvas.clientWidth / 2) * SENS;
    const dy = (mouse.y - canvas.clientHeight / 2) * SENS;

    return Math.atan2(dy, dx);
}

function draw() {
    requestAnimationFrame(draw);

    ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    if (!myId) return;

    const { players, foods } = getInterpState();
    const me = players.find(p => p.id === myId);

    let camX = lastCam.x;
    let camY = lastCam.y;

    if (me && me.alive && me.body && me.body.length) {
        camX = me.body[0].x;
        camY = me.body[0].y;
        lastCam = { x: camX, y: camY };
    } else {
        const anyAlive = players.find(p => p.alive && p.body && p.body.length);
        if (anyAlive) { camX = anyAlive.body[0].x; camY = anyAlive.body[0].y; }
    }

    ctx.save();
    ctx.fillStyle = "#070a0f";
    ctx.fillRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    ctx.restore();

    drawGrid(camX, camY);
    drawWorldBounds(camX, camY);

    for (const f of foods) {
        const p = toScreen(f.x, f.y, camX, camY);
        ctx.beginPath();
        ctx.arc(p.x, p.y, f.r || 7, 0, Math.PI * 2);
        ctx.fillStyle = f.color || "#E4ED64";
        ctx.fill();
    }

    for (const s of players) {
        if (!s.alive || !s.body || !s.body.length) continue;

        for (let i = s.body.length - 1; i >= 0; i--) {
            const seg = s.body[i];
            const p = toScreen(seg.x, seg.y, camX, camY);
            const r = i === 0 ? 14 : 10;

            ctx.beginPath();
            ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
            ctx.fillStyle = s.skin || "#ffffff";
            ctx.fill();
        }

        const head = s.body[0];
        const headP = toScreen(head.x, head.y, camX, camY);

        ctx.save();
        ctx.font = "14px Arial";
        ctx.textAlign = "center";
        ctx.fillStyle = "rgba(255,255,255,0.92)";
        ctx.fillText(s.name || "Player", headP.x, headP.y - 24);
        ctx.restore();

        const ang = typeof s.angle === "number" ? s.angle : 0;
        const eyeOffset = 8;
        const eyeSize = 3;

        const leftEyeX = head.x + Math.cos(ang - 0.45) * eyeOffset;
        const leftEyeY = head.y + Math.sin(ang - 0.45) * eyeOffset;
        const rightEyeX = head.x + Math.cos(ang + 0.45) * eyeOffset;
        const rightEyeY = head.y + Math.sin(ang + 0.45) * eyeOffset;

        const l = toScreen(leftEyeX, leftEyeY, camX, camY);
        const rE = toScreen(rightEyeX, rightEyeY, camX, camY);

        ctx.save();
        ctx.fillStyle = "#0b0c0f";
        ctx.beginPath(); ctx.arc(l.x, l.y, eyeSize, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(rE.x, rE.y, eyeSize, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
    }

    const top = [...players]
        .filter(p => p.alive && p.body && p.body.length)
        .sort((a, b) => (b.score || 0) - (a.score || 0))
        .slice(0, 8);

    boardEl.innerHTML = top.map(p => {
        const sc = Math.floor(p.score || 0);
        const meCls = p.id === myId ? ' style="font-weight:700"' : "";
        return `<li${meCls}>${escapeHtml(p.name || "Player")} (${sc})</li>`;
    }).join("");

    if (!isDead && ws && ws.readyState === WebSocket.OPEN && me && me.alive) {
        const now = performance.now();
        if (now - lastInputSent >= INPUT_SEND_MS) {
            const angle = currentAimAngle();
            ws.send(JSON.stringify({ type: "input", angle, boost: boosting }));
            lastInputSent = now;
        }
    }
}

/* ===================== INIT ===================== */
function init() {
    lobbyEl.classList.remove("d-none");
    gameWrapEl.classList.add("d-none");
    btnLeave.disabled = true;
    resize();
    draw();
}
init();
