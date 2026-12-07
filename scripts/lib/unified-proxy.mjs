import http from 'node:http';
import net from 'node:net';

export function isApiRoute(url = '') {
  return (
    url.startsWith('/api/') ||
    url === '/api' ||
    url === '/health' ||
    url.startsWith('/gateway')
  );
}

/**
 * Creates the front-door HTTP + WebSocket reverse proxy server routing `/api/*`,
 * `/health`, and `/gateway*` to Fastify and all remaining requests to Next.js.
 */
export function createUnifiedProxyServer({
  apiPort,
  nextPort,
  getExtraApiHeaders,
}) {
  const proxyServer = http.createServer((clientReq, clientRes) => {
    const toApi = isApiRoute(clientReq.url);
    const targetPort = toApi ? apiPort : nextPort;
    const clientIp = clientReq.socket.remoteAddress;
    const existingXff = clientReq.headers['x-forwarded-for'];
    const forwardedFor = existingXff ? `${existingXff}, ${clientIp}` : clientIp;
    const forwardedProto =
      clientReq.headers['x-forwarded-proto'] || (clientReq.socket.encrypted ? 'https' : 'http');
    const forwardedHost = clientReq.headers['x-forwarded-host'] || clientReq.headers.host;

    const upstreamHeaders = {
      ...clientReq.headers,
      ...(clientIp ? { 'x-forwarded-for': forwardedFor } : {}),
      'x-forwarded-proto': forwardedProto,
      ...(forwardedHost ? { 'x-forwarded-host': forwardedHost } : {}),
    };
    // Strip internal trust-boundary headers from external callers
    delete upstreamHeaders['x-guildly-proxy-token'];
    delete upstreamHeaders['x-guildly-tunnel-url'];
    if (toApi && getExtraApiHeaders) {
      Object.assign(upstreamHeaders, getExtraApiHeaders());
    }

    const proxyReq = http.request(
      {
        hostname: '127.0.0.1',
        port: targetPort,
        path: clientReq.url,
        method: clientReq.method,
        headers: upstreamHeaders,
      },
      (proxyRes) => {
        clientRes.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(clientRes, { end: true });
      },
    );

    proxyReq.on('error', () => {
      if (!clientRes.headersSent) {
        clientRes.writeHead(502, { 'Content-Type': 'application/json' });
      }
      clientRes.end(JSON.stringify({ error: 'Upstream service starting up' }));
    });

    clientReq.pipe(proxyReq, { end: true });
  });

  proxyServer.on('upgrade', (req, clientSocket, head) => {
    const toApi = Boolean(req.url?.startsWith('/gateway'));
    const targetPort = toApi ? apiPort : nextPort;
    const clientIp = clientSocket.remoteAddress;
    const upstreamSocket = net.connect(targetPort, '127.0.0.1', () => {
      const reqLines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      let hasXff = false;
      let hasXfp = false;
      let hasXfh = false;
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i];
        const lower = key.toLowerCase();
        if (lower === 'x-guildly-proxy-token' || lower === 'x-guildly-tunnel-url') {
          continue;
        }
        if (lower === 'x-forwarded-for') {
          hasXff = true;
          reqLines.push(`${key}: ${req.rawHeaders[i + 1]}${clientIp ? `, ${clientIp}` : ''}`);
        } else {
          if (lower === 'x-forwarded-proto') hasXfp = true;
          if (lower === 'x-forwarded-host') hasXfh = true;
          reqLines.push(`${key}: ${req.rawHeaders[i + 1]}`);
        }
      }
      if (!hasXff && clientIp) reqLines.push(`x-forwarded-for: ${clientIp}`);
      if (!hasXfp) {
        reqLines.push(`x-forwarded-proto: ${clientSocket.encrypted ? 'https' : 'http'}`);
      }
      if (!hasXfh && req.headers.host) reqLines.push(`x-forwarded-host: ${req.headers.host}`);
      if (toApi && getExtraApiHeaders) {
        for (const [k, v] of Object.entries(getExtraApiHeaders())) {
          reqLines.push(`${k}: ${v}`);
        }
      }
      reqLines.push('', '');
      upstreamSocket.write(reqLines.join('\r\n'));
      if (head && head.length > 0) {
        upstreamSocket.write(head);
      }
      clientSocket.pipe(upstreamSocket);
      upstreamSocket.pipe(clientSocket);
    });

    upstreamSocket.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => upstreamSocket.destroy());
  });

  return proxyServer;
}
