// Copies TCP connections from one address to another. Runs in the eval containers, which have only Node.
// Usage: node relay.mjs <listen-host>:<port> <target-host>:<port>
import net from 'node:net';

const split = s => {
  const i = s.lastIndexOf(':');

  return [s.slice(0, i), Number(s.slice(i + 1))];
};

const [listenHost, listenPort] = split(process.argv[2]);
const [targetHost, targetPort] = split(process.argv[3]);

net
  .createServer(client => {
    const upstream = net.connect(targetPort, targetHost);
    client.pipe(upstream).pipe(client);
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
  })
  .listen(listenPort, listenHost);
