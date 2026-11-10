import { createServer, request } from 'node:http';

// Loopback-only test gateway. The runtime nginx gateway is checked on the final images in CI.
createServer((req, res) => {
  const api = req.url.startsWith('/api/');
  const port = api ? (req.headers['x-qa-replica'] === '2' ? 3002 : 3001) : 3000;
  const headers = { ...req.headers };
  delete headers['x-qa-replica'];
  if (api) headers['x-gateway-key'] = process.env.GATEWAY_SECRET;
  const upstream = request({ hostname: '127.0.0.1', port, path: req.url, method: req.method, headers }, (reply) => {
    res.writeHead(reply.statusCode, reply.headers);
    reply.pipe(res);
  });
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}).listen(8080, '127.0.0.1');
