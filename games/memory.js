function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function createSharedValues(pairCount) {
  const vals = [];
  for (let val = 1; val <= pairCount; val++) {
    vals.push(val);
    vals.push(val);
  }
  return shuffle(vals);
}

function createPlayerBoardFromValues(values) {
  return values.map((value) => ({
    value,
    state: 'hidden' // 'hidden' | 'flipped' | 'matched'
  }));
}

function createMemRoom(roomId, isBot, settings) {
  const pairCount = Math.min(Math.max(parseInt(settings?.pairCount) || 8, 4), 18);
  const flipDelay = Math.min(Math.max(parseInt(settings?.flipDelay) || 800, 300), 2500);
  const botLevel = settings?.botLevel || 'normal';
  const sharedValues = createSharedValues(pairCount);

  return {
    id: roomId,
    isBot,
    settings: { pairCount, flipDelay, botLevel },
    sharedValues,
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
      value: c.state === 'flipped' ? c.value : null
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

module.exports = function(io) {
  const memRooms = new Map();

  // プレイヤー単体への即時送信（自分の操作ラグを最小化）
  function sendToPlayer(room, playerIndex) {
    const p = room.players[playerIndex];
    if (p && !p.isBot && p.socketId) {
      io.to(p.socketId).emit('memState', sanitizeMemState(room, playerIndex));
    }
  }

  // 両プレイヤーへ最新状態を送信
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

    // すでに2枚めくり終わって判定待ち・ハズレ硬直中のプレイヤーは追加めくり不可
    if (player.flippedIndices.length >= 2) return;

    const card = player.board[cardIndex];
    if (!card || card.state !== 'hidden') return;

    card.state = 'flipped';
    player.flippedIndices.push(cardIndex);

    if (player.isBot && player.memory) {
      player.memory.set(cardIndex, card.value);
    }

    if (player.flippedIndices.length === 1) {
      // 1枚目はまず自分に即返し、その直後に相手画面へも反映
      sendToPlayer(room, playerIndex);
      sendToPlayer(room, 1 - playerIndex);
      return;
    }

    if (player.flippedIndices.length === 2) {
      const [idx1, idx2] = player.flippedIndices;
      const c1 = player.board[idx1];
      const c2 = player.board[idx2];

      if (c1.value === c2.value) {
        // 揃ったら即座に 'matched'（数字隠し）へ遷移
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
        // ハズレ：このプレイヤー単体のタイマーのみで flipDelay 後に裏戻し
        // （相手プレイヤーのタイマーや操作は一切止めない）
        if (player.flipTimer) {
          clearTimeout(player.flipTimer);
          player.flipTimer = null;
        }
        player.locked = true;
        broadcastMemState(room);

        const delay = room.settings.flipDelay;
        player.flipTimer = setTimeout(() => {
          player.flipTimer = null;
          if (!memRooms.has(room.id)) return;
          if (c1.state === 'flipped') c1.state = 'hidden';
          if (c2.state === 'flipped') c2.state = 'hidden';
          player.flippedIndices = [];
          player.locked = false;
          broadcastMemState(room);
        }, delay);
      }
    }
  }

  function startMemBotLoop(room) {
    if (room.botTimer) clearInterval(room.botTimer);
    const bot = room.players[1];
    const level = room.settings.botLevel;
    const intervalMs = level === 'hard' ? 600 : level === 'normal' ? 900 : 1250;
    const memoryAccuracy = level === 'hard' ? 0.92 : level === 'normal' ? 0.65 : 0.35;

    room.botTimer = setInterval(() => {
      if (!memRooms.has(room.id) || room.winner !== null) {
        clearInterval(room.botTimer);
        return;
      }
      if (bot.locked || bot.flippedIndices.length >= 2) return;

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

  function clearRoomTimers(room) {
    if (room.botTimer) {
      clearInterval(room.botTimer);
      room.botTimer = null;
    }
    room.players.forEach(p => {
      if (p.flipTimer) {
        clearTimeout(p.flipTimer);
        p.flipTimer = null;
      }
    });
  }

  io.on('connection', (socket) => {
    socket.on('joinMemory', ({ mode, roomId, playerName, settings }) => {
      const cleanName = (playerName || 'プレイヤー').slice(0, 12);

      if (mode === 'bot') {
        const botRoomId = `mem_bot_${socket.id}`;
        const room = createMemRoom(botRoomId, true, settings);

        room.players.push({
          socketId: socket.id,
          name: cleanName,
          isBot: false,
          board: createPlayerBoardFromValues(room.sharedValues),
          flippedIndices: [],
          matchedPairs: 0,
          locked: false,
          flipTimer: null
        });
        room.players.push({
          socketId: null,
          name: `ボット(${room.settings.botLevel}) 🤖`,
          isBot: true,
          board: createPlayerBoardFromValues(room.sharedValues),
          flippedIndices: [],
          matchedPairs: 0,
          locked: false,
          flipTimer: null,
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
        board: createPlayerBoardFromValues(room.sharedValues),
        flippedIndices: [],
        matchedPairs: 0,
        locked: false,
        flipTimer: null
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

      clearRoomTimers(room);
      room.winner = null;
      room.sharedValues = createSharedValues(room.settings.pairCount);
      room.players.forEach(p => {
        p.board = createPlayerBoardFromValues(room.sharedValues);
        p.flippedIndices = [];
        p.matchedPairs = 0;
        p.locked = false;
        p.flipTimer = null;
        if (p.isBot) p.memory = new Map();
      });

      broadcastMemState(room);
      if (room.isBot) startMemBotLoop(room);
    });

    socket.on('disconnect', () => {
      if (socket.data.memRoomId) {
        const mRoom = memRooms.get(socket.data.memRoomId);
        if (mRoom) {
          clearRoomTimers(mRoom);
          if (!mRoom.isBot) socket.to(mRoom.id).emit('memOpponentLeft', '相手が切断しました。');
          memRooms.delete(mRoom.id);
        }
      }
    });
  });
};
