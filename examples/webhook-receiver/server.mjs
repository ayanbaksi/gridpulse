// A minimal webhook receiver that checks GridPulse's signature before trusting a delivery.
//   WEBHOOK_SECRET=whsec_... node examples/webhook-receiver/server.mjs
import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';

const secret = process.env.WEBHOOK_SECRET;
if (!secret) throw new Error('Set WEBHOOK_SECRET to the secret shown when you created the webhook');

function verify(body, header, toleranceSec = 300) {
  const parts = Object.fromEntries(String(header).split(',').map((kv) => kv.split('=')));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const expected = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return parts.v1?.length === expected.length && timingSafeEqual(Buffer.from(parts.v1), Buffer.from(expected));
}

createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (!verify(body, req.headers['x-gridpulse-signature'])) {
      res.writeHead(401).end('bad signature');
      return;
    }
    const event = JSON.parse(body);
    console.log(`${event.type} for ${event.data.region?.name ?? 'GB'}`, event.data);
    // Turn on the smart plug, start the batch queue, etc.
    res.writeHead(204).end();
  });
}).listen(process.env.PORT || 4000, () => console.log('Listening for GridPulse webhooks'));
