import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT ?? 3000);
const server = createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, ws: true }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('ws-probe');
});

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'hello', ts: Date.now() }));
  ws.on('message', (raw) => {
    ws.send(JSON.stringify({ type: 'echo', data: raw.toString().slice(0, 200) }));
  });
  const ping = setInterval(() => {
    if (ws.readyState === ws.OPEN) ws.ping();
  }, 25000);
  ws.on('close', () => clearInterval(ping));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('ws-probe listening on ' + PORT);
});
