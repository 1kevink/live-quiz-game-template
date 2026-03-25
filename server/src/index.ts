import { WebSocketServer } from 'ws';
import { WSMessage } from './types';


const PORT = process.env.PORT ? parseInt(process.env.PORT) : 3000;

// WebSocket server
const wss = new WebSocketServer({ port: PORT });

wss.on('connection', function connection(ws) {
  ws.send('something');

  ws.on('message', function message(rawData: Buffer) {
    const data: WSMessage = JSON.parse(rawData.toString());
    console.log('received:', data);
    console.log(data.type);
    if (data.type === 'reg') {
      console.log('registering user');
    }
  });
});