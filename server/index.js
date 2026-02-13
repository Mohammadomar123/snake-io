// server/index.js
const http = require("http");
const WebSocket = require("ws");

const PORT = process.env.PORT || 3000;

/* ===================== GAME CONFIG ===================== */
const TICK_RATE = 30;     // physics
const SEND_RATE = 12;     // network broadcast (✅ lower = less lag)

const WORLD_W = 1600;
const WORLD_H = 1000;

const BASE_SPEED = 4.6;
const BOOST_MULT = 1.55;
const SEG_GAP = 10;

const START_SCORE = 5;
const START_LEN = 14 + START_SCORE;

const FOOD_TARGET = 90; // ✅ reduced for less payload (was 140)

const SKINS = [
    "#ffffff", "#ff4d4d", "#4da6ff", "#4dff88", "#ffcc00",
    "#b84dff", "#ff884d", "#00e6e6", "#ff66b2", "#99ff33"
];

const FOOD_COLORS = [
    "#E4ED64", "#ff6b6b", "#6bc5ff",
    "#ff9f43", "#b084f5", "#2ed573", "#ff4757"
];

/* ===================== SERVER ===================== */
const server = http.createServer((req, res) => {
    res.writeHead(200);
    res.end("Snake-IO WebSocket server running.");
});

const wss = new WebSocket.Server({ server });
const rooms = new Map(); // roomCode -> { players, clients, foods }

/* ===================== HELPERS ===================== */
function rand(min, max) { return Math.random() * (max - min) + min; }
function uid() { return Math.random().toString(16).slice(2) + Date.now().toString(16); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

function safeSend(ws, obj) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}
function broadcast(room, obj) {
    room.clients.forEach((cws) => safeSend(cws, obj));
}

function spawnFood(x = null, y = null) {
    return {
        id: uid(),
        x: x ?? rand(30, WORLD_W - 30),
        y: y ?? rand(30, WORLD_H - 30),
        r: rand(6, 9),
        color: FOOD_COLORS[Math.floor(Math.random() * FOOD_COLORS.length)]
    };
}

function spawnPlayer(name, forceId = null, skin = null) {
    const x = rand(200, WORLD_W - 200);
    const y = rand(200, WORLD_H - 200);
    const angle = rand(0, Math.PI * 2);

    const body = [];
    for (let i = 0; i < START_LEN; i++) {
        body.push({
            x: x - Math.cos(angle) * i * SEG_GAP,
            y: y - Math.sin(angle) * i * SEG_GAP
        });
    }

    return {
        id: forceId ?? uid(),
        name: (name || "Player").slice(0, 15),
        body,
        angle,
        targetAngle: angle,
        score: START_SCORE,
        skin: skin ?? SKINS[Math.floor(Math.random() * SKINS.length)],
        alive: true,
        killedBy: null,
        boosting: false
    };
}

function makeRoom() {
    const room = { players: new Map(), clients: new Map(), foods: [] };
    while (room.foods.length < FOOD_TARGET) room.foods.push(spawnFood());
    return room;
}

/* ===================== DEATH + DROPS ===================== */
function dropFoodAlongBody(room, player) {
    // drop along last shape
    for (let i = 0; i < player.body.length; i += 2) {
        const seg = player.body[i];
        room.foods.push(spawnFood(seg.x + rand(-8, 8), seg.y + rand(-8, 8)));
    }
    // extra drops = score (spread)
    for (let k = 0; k < player.score; k++) {
        const idx = Math.floor(rand(0, player.body.length));
        const seg = player.body[idx] || player.body[player.body.length - 1];
        if (!seg) break;
        room.foods.push(spawnFood(seg.x + rand(-12, 12), seg.y + rand(-12, 12)));
    }
}

function killPlayer(room, victimId, killerName) {
    const victim = room.players.get(victimId);
    if (!victim || !victim.alive) return;

    victim.alive = false;
    victim.killedBy = killerName || "Unknown";
    victim.boosting = false;

    dropFoodAlongBody(room, victim);

    // tell victim only
    safeSend(room.clients.get(victimId), { type: "dead", killedBy: victim.killedBy });

    // tell everyone killfeed
    broadcast(room, { type: "killfeed", victim: victim.name, killer: victim.killedBy });

    // remove body so it doesn't keep colliding
    victim.body = [];
}

/* ===================== SOCKETS ===================== */
wss.on("connection", (ws) => {
    let room = null;
    let roomCode = null;
    let playerId = null;

    ws.on("message", (raw) => {
        let msg;
        try { msg = JSON.parse(raw.toString()); } catch { return; }

        if (msg.type === "join") {
            roomCode = String(msg.room || "ROOM").trim().toUpperCase().slice(0, 8);
            if (!rooms.has(roomCode)) rooms.set(roomCode, makeRoom());
            room = rooms.get(roomCode);

            // ensure skin uniqueness-ish (not strict, but good enough)
            const player = spawnPlayer(String(msg.name || "Player"));
            playerId = player.id;

            room.players.set(playerId, player);
            room.clients.set(playerId, ws);

            safeSend(ws, { type: "joined", id: playerId, world: { w: WORLD_W, h: WORLD_H } });
            return;
        }

        if (!room || !playerId) return;

        if (msg.type === "input") {
            const p = room.players.get(playerId);
            if (!p || !p.alive) return;

            if (typeof msg.angle === "number") p.targetAngle = msg.angle;
            p.boosting = !!msg.boost;
            return;
        }

        if (msg.type === "respawn") {
            const old = room.players.get(playerId);
            if (!old) return;

            const np = spawnPlayer(old.name, old.id, old.skin);
            room.players.set(playerId, np);
            safeSend(ws, { type: "respawned" });
            return;
        }
    });

    ws.on("close", () => {
        if (room && playerId) {
            room.players.delete(playerId);
            room.clients.delete(playerId);

            // if room empty, remove room
            if (room.clients.size === 0) rooms.delete(roomCode);
        }
    });
});

/* ===================== GAME LOOP (PHYSICS) ===================== */
function stepRoom(room) {
    // keep food filled
    while (room.foods.length < FOOD_TARGET) room.foods.push(spawnFood());

    // move alive players
    room.players.forEach((p) => {
        if (!p.alive || !p.body.length) return;

        const turnSpeed = 0.12;
        let diff = p.targetAngle - p.angle;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        p.angle += clamp(diff, -turnSpeed, turnSpeed);

        const speed = p.boosting ? BASE_SPEED * BOOST_MULT : BASE_SPEED;

        p.body[0].x += Math.cos(p.angle) * speed;
        p.body[0].y += Math.sin(p.angle) * speed;

        // boxed world
        p.body[0].x = clamp(p.body[0].x, 20, WORLD_W - 20);
        p.body[0].y = clamp(p.body[0].y, 20, WORLD_H - 20);

        for (let i = 1; i < p.body.length; i++) {
            const prev = p.body[i - 1];
            const seg = p.body[i];
            const dx = prev.x - seg.x;
            const dy = prev.y - seg.y;
            const dist = Math.hypot(dx, dy) || 1;

            if (dist > SEG_GAP) {
                seg.x += (dx / dist) * (dist - SEG_GAP);
                seg.y += (dy / dist) * (dist - SEG_GAP);
            }
        }

        // eat food: +1 point per dot
        for (let i = room.foods.length - 1; i >= 0; i--) {
            const f = room.foods[i];
            const dx = p.body[0].x - f.x;
            const dy = p.body[0].y - f.y;
            if (dx * dx + dy * dy < 200) {
                room.foods.splice(i, 1);
                p.score += 1;
                const tail = p.body[p.body.length - 1];
                p.body.push({ x: tail.x, y: tail.y });
            }
        }
    });

    // collisions (no self-collision)
    const alive = Array.from(room.players.values()).filter(p => p.alive && p.body.length);

    for (const a of alive) {
        const ax = a.body[0].x;
        const ay = a.body[0].y;

        for (const b of alive) {
            if (a.id === b.id) continue;

            for (let k = 0; k < b.body.length; k++) {
                const seg = b.body[k];
                const dx = ax - seg.x;
                const dy = ay - seg.y;

                if (dx * dx + dy * dy < 150) {
                    killPlayer(room, a.id, b.name);
                    break;
                }
            }
            if (!a.alive) break;
        }
    }
}

// ✅ Physics loop
setInterval(() => {
    rooms.forEach(stepRoom);
}, 1000 / TICK_RATE);

// ✅ Network broadcast loop (less lag)
setInterval(() => {
    rooms.forEach((room) => {
        broadcast(room, {
            type: "state",
            players: Array.from(room.players.values()),
            foods: room.foods
        });
    });
}, 1000 / SEND_RATE);

server.listen(PORT, "0.0.0.0", () => {
    console.log(`Snake-IO server listening on 0.0.0.0:${PORT}`);
});
