import { WebSocket, WebSocketServer } from 'ws';
import { randomUUID } from 'crypto';
import { Game, User, WSMessage } from './types';

const PORT = process.env.PORT ? parseInt(process.env.PORT) : 3000;
const BASE_POINTS = 1000;
const NEXT_QUESTION_DELAY_MS = 5000;

const wss = new WebSocketServer({ port: PORT });
const users: User[] = [];
const games: Game[] = [];

function send(ws: WebSocket, type: string, data: unknown) {
  ws.send(JSON.stringify({ type, data, id: 0 }));
}

function broadcast(sockets: (WebSocket | undefined)[], type: string, data: unknown) {
  const msg = JSON.stringify({ type, data, id: 0 });
  sockets.forEach(s => s?.send(msg));
}

function getGameSockets(game: Game): WebSocket[] {
  return [...game.players.map(p => p.ws), game.hostWs].filter((s): s is WebSocket => !!s);
}

function serializePlayers(game: Game) {
  return game.players.map(({ ws: _, ...p }) => p);
}

function broadcastQuestionResult(game: Game) {
  clearTimeout(game.questionTimer);

  const question = game.questions[game.currentQuestion];
  const timeLimitMs = question.timeLimitSec * 1000;
  const questionStartTime = game.questionStartTime!;

  const playerResults = game.players.map(player => {
    const answer = game.playerAnswers.get(player.index);
    const answered = answer !== undefined;
    const correct = answered && answer.answerIndex === question.correctIndex;
    let pointsEarned = 0;
    if (correct) {
      const timeRemaining = timeLimitMs - (answer!.timestamp - questionStartTime);
      pointsEarned = Math.round(BASE_POINTS * (timeRemaining / timeLimitMs));
    }
    player.score += pointsEarned;
    return { name: player.name, answered, correct, pointsEarned, totalScore: player.score };
  });

  broadcast(getGameSockets(game), 'question_result', {
    questionIndex: game.currentQuestion,
    correctIndex: question.correctIndex,
    playerResults,
  });

  game.playerAnswers.clear();
  game.currentQuestion++;

  if (game.currentQuestion < game.questions.length) {
    setTimeout(() => startQuestion(game), NEXT_QUESTION_DELAY_MS);
  } else {
    game.status = 'finished';
    const scoreboard = [...game.players]
      .sort((a, b) => b.score - a.score)
      .map((player, i) => ({ name: player.name, score: player.score, rank: i + 1 }));
    broadcast(getGameSockets(game), 'game_finished', { scoreboard });
  }
}

function startQuestion(game: Game) {
  const question = game.questions[game.currentQuestion];
  broadcast(getGameSockets(game), 'question', {
    questionNumber: game.currentQuestion + 1,
    totalQuestions: game.questions.length,
    text: question.text,
    options: question.options,
    timeLimitSec: question.timeLimitSec,
  });
  game.questionStartTime = Date.now();
  game.questionTimer = setTimeout(() => broadcastQuestionResult(game), question.timeLimitSec * 1000);
}

function handleReg(ws: WebSocket, data: { name: string; password: string }, setCurrentUser: (u: User) => void) {
  const existing = users.find(u => u.name === data.name);
  if (existing) {
    if (existing.password === data.password) {
      send(ws, 'reg', { error: false, name: existing.name, index: existing.index });
      setCurrentUser(existing);
    } else {
      send(ws, 'reg', { error: true, errorText: 'Invalid password' });
    }
    return;
  }
  const user: User = { name: data.name, password: data.password, index: randomUUID(), role: 'player' };
  users.push(user);
  send(ws, 'reg', { error: false, name: user.name, index: user.index });
  setCurrentUser(user);
}

function handleCreateGame(ws: WebSocket, currentUser: User, data: { questions: Game['questions'] }) {
  const game: Game = {
    id: randomUUID(),
    code: randomUUID().substring(0, 6).toUpperCase(),
    hostId: currentUser.index,
    hostWs: ws,
    questions: data.questions,
    playerAnswers: new Map(),
    players: [],
    currentQuestion: 0,
    status: 'waiting',
  };
  games.push(game);
  currentUser.role = 'host';
  send(ws, 'game_created', { gameId: game.id, code: game.code });
}

function handleJoinGame(ws: WebSocket, currentUser: User, data: { code: string }) {
  const game = games.find(g => g.code === data.code);
  if (!game) {
    send(ws, 'error', { message: 'Game not found' });
    return;
  }
  game.players.push({ name: currentUser.name, index: currentUser.index, score: 0, ws });
  send(ws, 'game_joined', { gameId: game.id });

  const sockets = getGameSockets(game);
  broadcast(sockets, 'update_players', serializePlayers(game));
  broadcast(sockets, 'player_joined', { playerName: currentUser.name, playerCount: game.players.length });
}

function handleStartGame(ws: WebSocket, currentUser: User, data: { gameId: string }) {
  if (currentUser.role !== 'host') {
    send(ws, 'error', { message: 'Not host' });
    return;
  }
  const game = games.find(g => g.id === data.gameId);
  if (!game) {
    send(ws, 'error', { message: 'Game not found' });
    return;
  }
  game.status = 'in_progress';
  game.currentQuestion = 0;
  game.playerAnswers.clear();
  game.players.forEach(p => { p.score = 0; });
  startQuestion(game);
}

function handleAnswer(ws: WebSocket, currentUser: User, data: { gameId: string; questionIndex: number; answerIndex: number }) {
  const game = games.find(g => g.id === data.gameId);
  if (!game) return;

  if (!game.playerAnswers.has(currentUser.index)) {
    game.playerAnswers.set(currentUser.index, { answerIndex: data.answerIndex, timestamp: Date.now() });
    send(ws, 'answer_accepted', { questionIndex: data.questionIndex });
  }

  if (game.playerAnswers.size === game.players.length) {
    broadcastQuestionResult(game);
  }
}

wss.on('connection', function(ws) {
  let currentUser: User | undefined;

  ws.on('close', function() {
    if (!currentUser) return;

    const game = games.find(g =>
      g.status === 'in_progress' && g.players.some(p => p.index === currentUser!.index)
    );
    if (!game) return;

    game.players = game.players.filter(p => p.index !== currentUser!.index);
    game.playerAnswers.delete(currentUser.index);

    broadcast(getGameSockets(game), 'update_players', serializePlayers(game));

    if (game.players.length === 0) {
      clearTimeout(game.questionTimer);
      game.status = 'finished';
      return;
    }

    if (game.playerAnswers.size === game.players.length) {
      broadcastQuestionResult(game);
    }
  });

  ws.on('message', function(rawData: Buffer) {
    const message: WSMessage = JSON.parse(rawData.toString());
    console.log('received:', message.type, message.data);

    if (!currentUser && message.type !== 'reg') {
      send(ws, 'error', { message: 'Not registered' });
      return;
    }

    switch (message.type) {
      case 'reg':
        handleReg(ws, message.data, user => { currentUser = user; });
        break;
      case 'create_game':
        handleCreateGame(ws, currentUser!, message.data);
        break;
      case 'join_game':
        handleJoinGame(ws, currentUser!, message.data);
        break;
      case 'start_game':
        handleStartGame(ws, currentUser!, message.data);
        break;
      case 'answer':
        handleAnswer(ws, currentUser!, message.data);
        break;
      default:
        console.log('Unknown message type:', message.type);
    }
  });
});
