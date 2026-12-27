import { createServer } from 'node:net';

const FETCH_BLOCKED = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

export async function listenAllowed(app, host = '127.0.0.1') {
  for (;;) {
    const server = app.listen(0, host);
    server.keepAliveTimeout = 0;
    await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    if (!FETCH_BLOCKED.has(server.address().port)) return server;
    await new Promise(resolve => server.close(resolve));
  }
}

export async function allowedPort(host = '127.0.0.1') {
  const server = await listenAllowed(createServer(), host);
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}
