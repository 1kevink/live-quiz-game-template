import { WebSocketServer } from 'ws';
import { randomUUID } from 'crypto';
import { Game, User, WSMessage } from './types';


const PORT = process.env.PORT ? parseInt(process.env.PORT) : 3000;

// WebSocket server
const wss = new WebSocketServer({ port: PORT });

const users: User[] = [];
const games: Game[] = [];
wss.on('connection', function connection(ws) {
  ws.send('something');

  let currentUser: User;

  ws.on('message', function message(rawData: Buffer) {
    const message: WSMessage = JSON.parse(rawData.toString());
    console.log('received:', message);
    console.log(message.type);
    if (message.type === 'reg') {
      const existingUser = users.find(user => user.name === message.data.name);
      if (existingUser) {
        if (existingUser.password === message.data.password) {
          ws.send(JSON.stringify({ type: 'reg', data: { error: false, name: existingUser.name, index: existingUser.index }, id: 0 }));
          currentUser = existingUser;
          return;
        }
        else {
          ws.send(JSON.stringify({ type: 'reg', data: { error: true, errorText: 'Invalid password' }, id: 0 }));
          return;
        }
      } else {
        console.log('registering user');
        const user: User = {
          name: message.data.name,
          password: message.data.password,
          index: randomUUID(),
          role: 'player',
        };
        users.push(user);
        ws.send(JSON.stringify({ type: 'reg', data: { error: false, name: user.name, index: user.index }, id: 0 }));
        currentUser = user;
     }
    } else if (message.type === 'create_game') {
      if (!currentUser) {
        ws.send(JSON.stringify({ type: 'error', data: { message: 'Not registered' }, id: 0 }));
        return;
      }
      const game: Game = {
        id: randomUUID(),
        code: randomUUID().substring(0, 6).toUpperCase(),
        hostId: currentUser.index,
        questions: message.data.questions,
        playerAnswers: new Map(),
        players: [],
        currentQuestion: 0,
        status: 'waiting',
      };
      games.push(game);
      currentUser.role = 'host';
      ws.send(JSON.stringify({ type: 'game_created', data: { gameId: game.id, code: game.code }, id: 0 }));
      console.log('game created', game);
      return;
    }
    else if (message.type === 'join_game') {
      if (!currentUser) {
        ws.send(JSON.stringify({ type: 'error', data: { message: 'Not registered' }, id: 0 }));
        return;
      }
      const game = games.find(game => game.code === message.data.code);
      if (game) {
        game.players.push({ name: currentUser.name, index: currentUser.index, score: 0, ws });
        ws.send(JSON.stringify({ type: 'game_joined', data: { gameId: game.id }, id: 0 }));

        const broadcast = JSON.stringify({
          type: 'player_joined',
          data: { playerName: currentUser.name, playerCount: game.players.length },
          id: 0,
        });

        const broadcast2 = JSON.stringify({
          type: 'update_players',
          data: game.players,
          id: 0,
        });
        game.players.forEach(p => p.ws?.send(broadcast2));
        game.players.forEach(p => p.ws?.send(broadcast));
        return;
      } else {
        ws.send(JSON.stringify({ type: 'error', data: { message: 'Game not found' }, id: 0 }));
        return;
      }
    }
  });
});