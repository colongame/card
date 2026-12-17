const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const setupCardWar = require('./games/cardWar');
const setupMemory = require('./games/memory');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

setupCardWar(io);
setupMemory(io);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
