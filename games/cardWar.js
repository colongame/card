function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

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
      myUsed: me ? [...me.used].sort((a, b) => a - b) : [],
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
      used: [...me.used].sort((a, b) => a - b),
      reserveCount: me.reserve.length,
      selectedCard: me.selectedCard,
      hasSelected: me.selectedCard !== null,
      cycle: me.cycle
    },
    opp: {
      name: opp.name,
      handCount: opp.hand.length,
      used: [...opp.used].sort((a, b) => a - b),
      reserveCount: opp.reserve.length,
      revealedCard: room.resolving || room.winner !== null ? opp.selectedCard : null,
      hasSelected: opp.selectedCard !== null,
      cycle: opp.cycle
    },
    lastResult: room.lastResult,
    winner: room.winner === null ? null : (room.winner === playerIndex ? 'me' : 'opp')
  };
}

module.exports = function(io) {
  const warRooms = new Map();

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
        p.used = [];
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
    p0.used.push(c0);
    p1.used.push(c1);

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

  io.on('connection', (socket) => {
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
          used: [],
          selectedCard: null,
          cycle: 1
        });
        room.players.push({
          socketId: null,
          name: '練習ボット 🤖',
          isBot: true,
          hand: createInitialDeck(),
          reserve: [],
          used: [],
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
        used: [],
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
        p.used = [];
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

    socket.on('disconnect', () => {
      if (socket.data.warRoomId) {
        const wRoom = warRooms.get(socket.data.warRoomId);
        if (wRoom) {
          if (!wRoom.isBot) socket.to(wRoom.id).emit('opponentLeft', '相手が切断しました。');
          warRooms.delete(wRoom.id);
        }
      }
    });
  });
};
