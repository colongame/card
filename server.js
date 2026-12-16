const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// ==========================================
// 共通ユーティリティ
// ==========================================
function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ==========================================
// ゲーム1: 1〜13 カードバトル
// ==========================================
const warRooms = new Map();

function createInitialDeck() {
  const deck = [];
  for (let i = 1; i <= 13; i++) deck.push(i);
  return shuffle(deck);
}

function judgeRound(c1, c2) {
  if (c1 === c2) return 0;
  if (c1 === 1 && c2 === 13) return 1;
  if (c2 === 1 && c1 === 13) return 2;
  return c1 > c2 ? 1 : 2;
}

function chooseBotCard(botPlayer, humanPlayer) {
  const hand = botPlayer.hand;
  if (hand.length === 1) return hand[0];
  const humanHas13 = humanPlayer.hand.includes(13);
  const humanHas1 = humanPlayer.hand.includes(1);

  if (humanHas13 && hand.includes(1) && Math.random() < 0.45) return 1;

  let candidates = [...hand];
  if (humanHas1 && candidates.includes(13) && candidates.length > 1 && Math.random() < 0.7) {
    candidates = candidates.filter(c => c !== 13);
  }
  return candidates[Math.floor(Math.random() * candidates.length)];
}

function createWarRoom(roomId, isBot = false) {
  return {
    id: roomId,
    isBot,
    players: [],
    turn: 1,
    resolving: false,
    winner: null,
    lastResult: null
  };
}

function sanitizeWarState(room, playerIndex) {
  const me = room.players[playerIndex];
  const opp = room.players[1 - playerIndex];

  if (!opp) {
    return {
      status: 'waiting',
      roomId: room.id,
      myHand: me ? [...me.hand].sort((a, b) => a - b) : [],
      myReserveCount: me ? me.reserve.length : 0,
      myCycle: me ? me.cycle : 1
    };
  }

  return {
    status: room.winner !== null ? 'finished' : 'playing',
    roomId: room.id,
    isBot: room.isBot,
    turn: room.turn,
    resolving: room.resolving,
    me: {
      name: me.name,
      hand: [...me.hand].sort((a, b) => a - b),
      reserveCount: me.reserve.length,
      selectedCard: me.selectedCard,
      hasSelected: me.selectedCard !== null,
      cycle: me.cycle
    },
    opp: {
      name: opp.name,
      handCount: opp.hand.length,
      reserveCount: opp.reserve.length,
      revealedCard: room.resolving || room.winner !== null ? opp.selectedCard : null,
      hasSelected: opp.selectedCard !== null,
      cycle: opp.cycle
    },
    lastResult: room.lastResult,
    winner: room.winner === null ? null : (room.winner === playerIndex ? 'me' : 'opp')
  };
}

function broadcastWarState(room) {
  room.players.forEach((p, idx) => {
    if (!p.isBot && p.socketId) {
      io.to(p.socketId).emit('gameState', sanitizeWarState(room, idx));
    }
  });
}

function checkRefillAndGameOver(room) {
  const p0 = room.players[0];
  const p1 = room.players[1];

  [p0, p1].forEach(p => {
    if (p.hand.length === 0 && p.reserve.length > 0) {
      p.hand = shuffle(p.reserve);
      p.reserve = [];
      p.cycle += 1;
    }
  });

  const p0Empty = p0.hand.length === 0 && p0.reserve.length === 0;
  const p1Empty = p1.hand.length === 0 && p1.reserve.length === 0;

  if (p0Empty && p1Empty) room.winner = -1;
  else if (p0Empty) room.winner = 1;
  else if (p1Empty) room.winner = 0;
}

function resolveWarTurn(room) {
  const p0 = room.players[0];
  const p1 = room.players[1];
  const c0 = p0.selectedCard;
  const c1 = p1.selectedCard;

  room.resolving = true;
  const outcome = judgeRound(c0, c1);

  if (outcome === 1) p0.reserve.push(c0, c1);
  else if (outcome === 2) p1.reserve.push(c0, c1);
  else {
    p0.reserve.push(c0);
    p1.reserve.push(c1);
  }

  room.players.forEach((p, idx) => {
    if (!p.isBot && p.socketId) {
      let resultText = 'DRAW';
      if (outcome === 1) resultText = idx === 0 ? 'WIN' : 'LOSE';
      if (outcome === 2) resultText = idx === 1 ? 'WIN' : 'LOSE';

      room.lastResult = {
        myCard: idx === 0 ? c0 : c1,
        oppCard: idx === 0 ? c1 : c0,
        outcome: resultText,
        isGiantKilling: (c0 === 1 && c1 === 13) || (c1 === 1 && c0 === 13)
      };
      io.to(p.socketId).emit('gameState', sanitizeWarState(room, idx));
    }
  });

  setTimeout(() => {
    if (!warRooms.has(room.id)) return;
    p0.selectedCard = null;
    p1.selectedCard = null;
    room.resolving = false;
    room.turn += 1;

    checkRefillAndGameOver(room);
    broadcastWarState(room);

    if (room.isBot && room.winner === null) {
      setTimeout(() => {
        if (!warRooms.has(room.id) || room.winner !== null) return;
        const bot = room.players[1];
        const human = room.players[0];
        if (bot.selectedCard === null && bot.hand.length > 0) {
          const chosen = chooseBotCard(bot, human);
          bot.hand.splice(bot.hand.indexOf(chosen), 1);
          bot.selectedCard = chosen;
          if (human.selectedCard !== null) resolveWarTurn(room);
          else broadcastWarState(room);
        }
      }, 500);
    }
  }, 1800);
}

// ==========================================
// ゲーム2: 二画面・リアルタイム神経衰弱
// ==========================================
const memRooms = new Map();

function createMemoryBoard(pairCount) {
  const cards = [];
  for (let val = 1; val <= pairCount; val++) {
    cards.push({ value: val, state: 'hidden' });
    cards.push({ value: val, state: 'hidden' });
  }
  return shuffle(cards);
}

function createMemRoom(roomId, isBot, settings) {
  const pairCount = Math.min(Math.max(parseInt(settings?.pairCount) || 8, 4), 18);
  const flipDelay = Math.min(Math.max(parseInt(settings?.flipDelay) || 900, 400), 2500);
  const botLevel = settings?.botLevel || 'normal';

  return {
    id: roomId,
    isBot,
    settings: { pairCount, flipDelay, botLevel },
    players: [],
    winner: null,
    botTimer: null
  };
}

function sanitizeMemState(room, playerIndex) {
  const me = room.players[playerIndex];
  const opp = room.players[1 - playerIndex];

  const mapBoard = (board) =>
    board.map((c) => ({
      state: c.state,
      value: c.state === 'hidden' ? null : c.value
    }));

  if (!opp) {
    return {
      status: 'waiting',
      roomId: room.id,
      settings: room.settings,
      me: {
        name: me.name,
        board: mapBoard(me.board),
        matchedPairs: me.matchedPairs,
        totalPairs: room.settings.pairCount
      }
    };
  }

  return {
    status: room.winner !== null ? 'finished' : 'playing',
    roomId: room.id,
    isBot: room.isBot,
    settings: room.settings,
    me: {
      name: me.name,
      board: mapBoard(me.board),
      matchedPairs: me.matchedPairs,
      totalPairs: room.settings.pairCount,
      locked: me.locked
    },
    opp: {
      name: opp.name,
      board: mapBoard(opp.board),
      matchedPairs: opp.matchedPairs,
      totalPairs: room.settings.pairCount,
      locked: opp.locked
    },
    winner: room.winner === null ? null : (room.winner === playerIndex ? 'me' : 'opp')
  };
}

function broadcastMemState(room) {
  room.players.forEach((p, idx) => {
    if (!p.isBot && p.socketId) {
      io.to(p.socketId).emit('memState', sanitizeMemState(room, idx));
    }
  });
}

function handleMemFlip(room, playerIndex, cardIndex) {
  if (room.winner !== null || room.players.length < 2) return;
  const player = room.players[playerIndex];
  if (!player || player.locked) return;

  const card = player.board[cardIndex];
  if (!card || card.state !== 'hidden') return;

  card.state = 'flipped';
  player.flippedIndices.push(cardIndex);

  if (player.isBot && player.memory) {
    player.memory.set(cardIndex, card.value);
  }

  if (player.flippedIndices.length === 1) {
    broadcastMemState(room);
    return;
  }

  if (player.flippedIndices.length === 2) {
    const [idx1, idx2] = player.flippedIndices;
    const c1 = player.board[idx1];
    const c2 = player.board[idx2];

    if (c1.value === c2.value) {
      c1.state = 'matched';
      c2.state = 'matched';
      player.flippedIndices = [];
      player.matchedPairs += 1;

      if (player.isBot && player.memory) {
        player.memory.delete(idx1);
        player.memory.delete(idx2);
      }

      if (player.matchedPairs >= room.settings.pairCount) {
        room.winner = playerIndex;
        if (room.botTimer) clearInterval(room.botTimer);
      }
      broadcastMemState(room);
    } else {
      player.locked = true;
      broadcastMemState(room);

      setTimeout(() => {
        if (!memRooms.has(room.id)) return;
        if (c1.state === 'flipped') c1.state = 'hidden';
        if (c2.state === 'flipped') c2.state = 'hidden';
        player.flippedIndices = [];
        player.locked = false;
        broadcastMemState(room);
      }, room.settings.flipDelay);
    }
  }
}

function startMemBotLoop(room) {
  if (room.botTimer) clearInterval(room.botTimer);
  const bot = room.players[1];
  const level = room.settings.botLevel;
  const intervalMs = level === 'hard' ? 650 : level === 'normal' ? 950 : 1300;
  const memoryAccuracy = level === 'hard' ? 0.92 : level === 'normal' ? 0.65 : 0.35;

  room.botTimer = setInterval(() => {
    if (!memRooms.has(room.id) || room.winner !== null) {
      clearInterval(room.botTimer);
      return;
    }
    if (bot.locked) return;

    const hiddenIndices = [];
    bot.board.forEach((c, i) => {
      if (c.state === 'hidden') hiddenIndices.push(i);
    });
    if (hiddenIndices.length === 0) return;

    if (bot.flippedIndices.length === 1) {
      const firstIdx = bot.flippedIndices[0];
      const targetVal = bot.board[firstIdx].value;

      let knownPairIdx = null;
      for (const [idx, val] of bot.memory.entries()) {
        if (idx !== firstIdx && val === targetVal && bot.board[idx].state === 'hidden') {
          if (Math.random() < memoryAccuracy) {
            knownPairIdx = idx;
            break;
          }
        }
      }

      const nextIdx =
        knownPairIdx !== null
          ? knownPairIdx
          : hiddenIndices[Math.floor(Math.random() * hiddenIndices.length)];
      handleMemFlip(room, 1, nextIdx);
      return;
    }

    if (bot.flippedIndices.length === 0) {
      const valToIndices = new Map();
      for (const [idx, val] of bot.memory.entries()) {
        if (bot.board[idx].state === 'hidden') {
          if (!valToIndices.has(val)) valToIndices.set(val, []);
          valToIndices.get(val).push(idx);
        }
      }

      for (const [, indices] of valToIndices.entries()) {
        if (indices.length >= 2 && Math.random() < memoryAccuracy) {
          handleMemFlip(room, 1, indices[0]);
          return;
        }
      }

      const unknownIndices = hiddenIndices.filter(i => !bot.memory.has(i));
      const pool = unknownIndices.length > 0 ? unknownIndices : hiddenIndices;
      const pick = pool[Math.floor(Math.random() * pool.length)];
      handleMemFlip(room, 1, pick);
    }
  }, intervalMs);
}

// ==========================================
// Socket.io イベント処理
// ==========================================
io.on('connection', (socket) => {
  // --- カードバトル用 ---
  socket.on('joinGame', ({ mode, roomId, playerName }) => {
    const cleanName = (playerName || 'プレイヤー').slice(0, 12);

    if (mode === 'bot') {
      const botRoomId = `war_bot_${socket.id}`;
      const room = createWarRoom(botRoomId, true);
      room.players.push({
        socketId: socket.id,
        name: cleanName,
        isBot: false,
        hand: createInitialDeck(),
        reserve: [],
        selectedCard: null,
        cycle: 1
      });
      room.players.push({
        socketId: null,
        name: '練習ボット 🤖',
        isBot: true,
        hand: createInitialDeck(),
        reserve: [],
        selectedCard: null,
        cycle: 1
      });

      warRooms.set(botRoomId, room);
      socket.join(botRoomId);
      socket.data.warRoomId = botRoomId;

      const bot = room.players[1];
      const chosen = chooseBotCard(bot, room.players[0]);
      bot.hand.splice(bot.hand.indexOf(chosen), 1);
      bot.selectedCard = chosen;

      broadcastWarState(room);
      return;
    }

    const targetRoomId = (roomId || 'default').trim().slice(0, 20);
    let room = warRooms.get(targetRoomId);
    if (!room) {
      room = createWarRoom(targetRoomId, false);
      warRooms.set(targetRoomId, room);
    }
    if (room.players.length >= 2) {
      socket.emit('errorMsg', 'この合言葉のルームは満員です。別の合言葉を入力してください。');
      return;
    }

    room.players.push({
      socketId: socket.id,
      name: cleanName,
      isBot: false,
      hand: createInitialDeck(),
      reserve: [],
      selectedCard: null,
      cycle: 1
    });

    socket.join(targetRoomId);
    socket.data.warRoomId = targetRoomId;
    broadcastWarState(room);
  });

  socket.on('playCard', (cardValue) => {
    const room = warRooms.get(socket.data.warRoomId);
    if (!room || room.resolving || room.winner !== null || room.players.length < 2) return;

    const pIndex = room.players.findIndex(p => p.socketId === socket.id);
    if (pIndex === -1) return;

    const player = room.players[pIndex];
    if (player.selectedCard !== null) return;

    const cardIdx = player.hand.indexOf(cardValue);
    if (cardIdx === -1) return;

    player.hand.splice(cardIdx, 1);
    player.selectedCard = cardValue;

    const opp = room.players[1 - pIndex];
    if (opp.selectedCard !== null) resolveWarTurn(room);
    else broadcastWarState(room);
  });

  socket.on('rematch', () => {
    const room = warRooms.get(socket.data.warRoomId);
    if (!room || room.players.length < 2) return;

    room.turn = 1;
    room.resolving = false;
    room.winner = null;
    room.lastResult = null;

    room.players.forEach(p => {
      p.hand = createInitialDeck();
      p.reserve = [];
      p.selectedCard = null;
      p.cycle = 1;
    });

    if (room.isBot) {
      const bot = room.players[1];
      const chosen = chooseBotCard(bot, room.players[0]);
      bot.hand.splice(bot.hand.indexOf(chosen), 1);
      bot.selectedCard = chosen;
    }
    broadcastWarState(room);
  });

  // --- 神経衰弱用 ---
  socket.on('joinMemory', ({ mode, roomId, playerName, settings }) => {
    const cleanName = (playerName || 'プレイヤー').slice(0, 12);

    if (mode === 'bot') {
      const botRoomId = `mem_bot_${socket.id}`;
      const room = createMemRoom(botRoomId, true, settings);

      room.players.push({
        socketId: socket.id,
        name: cleanName,
        isBot: false,
        board: createMemoryBoard(room.settings.pairCount),
        flippedIndices: [],
        matchedPairs: 0,
        locked: false
      });
      room.players.push({
        socketId: null,
        name: `ボット(${room.settings.botLevel}) 🤖`,
        isBot: true,
        board: createMemoryBoard(room.settings.pairCount),
        flippedIndices: [],
        matchedPairs: 0,
        locked: false,
        memory: new Map()
      });

      memRooms.set(botRoomId, room);
      socket.join(botRoomId);
      socket.data.memRoomId = botRoomId;

      broadcastMemState(room);
      startMemBotLoop(room);
      return;
    }

    const targetRoomId = (roomId || 'default').trim().slice(0, 20);
    let room = memRooms.get(targetRoomId);

    if (!room) {
      room = createMemRoom(targetRoomId, false, settings);
      memRooms.set(targetRoomId, room);
    }

    if (room.players.length >= 2) {
      socket.emit('memError', 'この合言葉のルームは満員です。別の合言葉を入力してください。');
      return;
    }

    room.players.push({
      socketId: socket.id,
      name: cleanName,
      isBot: false,
      board: createMemoryBoard(room.settings.pairCount),
      flippedIndices: [],
      matchedPairs: 0,
      locked: false
    });

    socket.join(targetRoomId);
    socket.data.memRoomId = targetRoomId;
    broadcastMemState(room);
  });

  socket.on('flipMemoryCard', (cardIndex) => {
    const room = memRooms.get(socket.data.memRoomId);
    if (!room) return;
    const pIndex = room.players.findIndex(p => p.socketId === socket.id);
    if (pIndex === -1) return;
    handleMemFlip(room, pIndex, cardIndex);
  });

  socket.on('rematchMemory', () => {
    const room = memRooms.get(socket.data.memRoomId);
    if (!room || room.players.length < 2) return;

    room.winner = null;
    room.players.forEach(p => {
      p.board = createMemoryBoard(room.settings.pairCount);
      p.flippedIndices = [];
      p.matchedPairs = 0;
      p.locked = false;
      if (p.isBot) p.memory = new Map();
    });

    broadcastMemState(room);
    if (room.isBot) startMemBotLoop(room);
  });

  // --- 切断処理 ---
  socket.on('disconnect', () => {
    if (socket.data.warRoomId) {
      const wRoom = warRooms.get(socket.data.warRoomId);
      if (wRoom) {
        if (!wRoom.isBot) socket.to(wRoom.id).emit('opponentLeft', '相手が切断しました。');
        warRooms.delete(wRoom.id);
      }
    }
    if (socket.data.memRoomId) {
      const mRoom = memRooms.get(socket.data.memRoomId);
      if (mRoom) {
        if (mRoom.botTimer) clearInterval(mRoom.botTimer);
        if (!mRoom.isBot) socket.to(mRoom.id).emit('memOpponentLeft', '相手が切断しました。');
        memRooms.delete(mRoom.id);
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
