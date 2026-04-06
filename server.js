const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));

// ── 게임 상태 ──────────────────────────────────────────
const FIELD_W = 1200;
const FIELD_H = 700;
const OBJ_COUNT = 15; // 팀당 오브젝트 수
const GAME_DURATION = 60; // 초
const OBJ_RADIUS = 28;

let gameState = {
  phase: 'waiting', // waiting | playing | result
  redScore: 0,
  blueScore: 0,
  timeLeft: GAME_DURATION,
  objects: [],
  players: {},
  winner: null,
};

let timerInterval = null;

function randomBetween(a, b) { return Math.random() * (b - a) + a; }

function initObjects() {
  const objs = [];
  // 빨간 오브젝트 → 오른쪽(파란 진영)에서 시작
  for (let i = 0; i < OBJ_COUNT; i++) {
    objs.push({
      id: 'r' + i,
      team: 'red',
      x: randomBetween(FIELD_W * 0.58, FIELD_W - 60),
      y: randomBetween(60, FIELD_H - 60),
      r: OBJ_RADIUS,
      grabbedBy: null,
    });
  }
  // 파란 오브젝트 → 왼쪽(빨간 진영)에서 시작
  for (let i = 0; i < OBJ_COUNT; i++) {
    objs.push({
      id: 'b' + i,
      team: 'blue',
      x: randomBetween(60, FIELD_W * 0.42),
      y: randomBetween(60, FIELD_H - 60),
      r: OBJ_RADIUS,
      grabbedBy: null,
    });
  }
  return objs;
}

function calcScores() {
  let red = 0, blue = 0;
  for (const o of gameState.objects) {
    if (o.x < FIELD_W / 2 && o.team === 'red') red++;
    if (o.x > FIELD_W / 2 && o.team === 'blue') blue++;
  }
  return { red, blue };
}

function startGame() {
  gameState.objects = initObjects();
  gameState.phase = 'playing';
  gameState.timeLeft = GAME_DURATION;
  gameState.winner = null;

  const scores = calcScores();
  gameState.redScore = scores.red;
  gameState.blueScore = scores.blue;

  // 플레이어 grab 초기화
  for (const pid in gameState.players) {
    gameState.players[pid].grabbing = null;
  }

  timerInterval = setInterval(() => {
    gameState.timeLeft--;
    if (gameState.timeLeft <= 0) {
      clearInterval(timerInterval);
      endGame();
    }
    io.emit('gameState', sanitize());
  }, 1000);

  io.emit('gameState', sanitize());
}

function endGame() {
  gameState.phase = 'result';
  const scores = calcScores();
  gameState.redScore = scores.red;
  gameState.blueScore = scores.blue;
  gameState.winner = scores.red > scores.blue ? 'red'
                   : scores.blue > scores.red ? 'blue' : 'draw';
  // 오브젝트 grab 해제
  gameState.objects.forEach(o => o.grabbedBy = null);
  io.emit('gameState', sanitize());
}

// 클라이언트에 보낼 때 민감한 데이터 제거
function sanitize() {
  return {
    phase: gameState.phase,
    redScore: gameState.redScore,
    blueScore: gameState.blueScore,
    timeLeft: gameState.timeLeft,
    objects: gameState.objects,
    players: Object.fromEntries(
      Object.entries(gameState.players).map(([id, p]) => [id, {
        id, team: p.team, name: p.name, grabbing: p.grabbing, pinch: p.pinch,
        cursorX: p.cursorX, cursorY: p.cursorY,
      }])
    ),
    winner: gameState.winner,
  };
}

// ── Socket 이벤트 ─────────────────────────────────────
io.on('connection', (socket) => {
  console.log('connect:', socket.id);

  // 플레이어 등록
  socket.on('join', ({ name, team }) => {
    gameState.players[socket.id] = {
      id: socket.id, name: name || '익명', team, grabbing: null, pinch: false,
      cursorX: 0, cursorY: 0,
    };
    socket.emit('joined', { id: socket.id, fieldW: FIELD_W, fieldH: FIELD_H });
    io.emit('gameState', sanitize());
  });

  // 손 위치 + 핀치 업데이트
  socket.on('handUpdate', ({ pinch, cursorX, cursorY }) => {
    const player = gameState.players[socket.id];
    if (!player || gameState.phase !== 'playing') return;

    player.pinch = pinch;
    player.cursorX = cursorX;
    player.cursorY = cursorY;

    if (pinch) {
      // 아직 잡지 않았으면 가까운 팀색 물체 잡기 시도
      if (!player.grabbing) {
        for (const o of gameState.objects) {
          if (o.grabbedBy) continue; // 이미 다른 사람이 잡은 것
          const dx = o.x - cursorX, dy = o.y - cursorY;
          if (Math.hypot(dx, dy) < o.r + 30) {
            o.grabbedBy = socket.id;
            player.grabbing = o.id;
            break;
          }
        }
      } else {
        // 잡은 물체 이동
        const o = gameState.objects.find(x => x.id === player.grabbing);
        if (o) {
          o.x = Math.max(o.r, Math.min(FIELD_W - o.r, cursorX));
          o.y = Math.max(o.r, Math.min(FIELD_H - o.r, cursorY));
        }
      }
    } else {
      // 핀치 해제 → 물체 놓기
      if (player.grabbing) {
        const o = gameState.objects.find(x => x.id === player.grabbing);
        if (o) o.grabbedBy = null;
        player.grabbing = null;
      }
    }

    // 점수 갱신
    const scores = calcScores();
    gameState.redScore = scores.red;
    gameState.blueScore = scores.blue;

    io.emit('gameState', sanitize());
  });

  // 방장이 게임 시작
  socket.on('startGame', () => {
    if (gameState.phase !== 'playing') startGame();
  });

  // 재시작
  socket.on('restartGame', () => {
    if (timerInterval) clearInterval(timerInterval);
    gameState.phase = 'waiting';
    gameState.objects = [];
    for (const pid in gameState.players) gameState.players[pid].grabbing = null;
    io.emit('gameState', sanitize());
  });

  socket.on('disconnect', () => {
    const player = gameState.players[socket.id];
    if (player?.grabbing) {
      const o = gameState.objects.find(x => x.id === player.grabbing);
      if (o) o.grabbedBy = null;
    }
    delete gameState.players[socket.id];
    io.emit('gameState', sanitize());
    console.log('disconnect:', socket.id);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`NUI Hand Game running on :${PORT}`));
