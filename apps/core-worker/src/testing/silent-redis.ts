import { createServer, type AddressInfo, type Socket } from 'node:net';

/**
 * A stand-in for a Redis that is connected and then stops answering: it
 * answers what a client asks while connecting, and nothing after that.
 * A server under load, or one cut off half-way, looks like this to a
 * client.
 */
export interface SilentRedis {
  url: string;
  stop(): Promise<void>;
}

const INFO = [
  '# Server',
  'redis_version:7.2.0',
  'redis_mode:standalone',
  '# Persistence',
  'loading:0',
  '# Memory',
  'maxmemory_policy:noeviction',
  '',
].join('\r\n');

const bulk = (text: string): string =>
  `$${Buffer.byteLength(text)}\r\n${text}\r\n`;

/** Reads whole commands (arrays of bulk strings) off the front of `buffer`. */
const commandsIn = (buffer: string): { commands: string[][]; rest: string } => {
  const commands: string[][] = [];
  let at = 0;
  for (;;) {
    const header = /^\*(\d+)\r\n/.exec(buffer.slice(at));
    if (!header) break;
    let cursor = at + header[0].length;
    const parts: string[] = [];
    let complete = true;
    for (let part = 0; part < Number(header[1]); part += 1) {
      const length = /^\$(\d+)\r\n/.exec(buffer.slice(cursor));
      const end = length
        ? cursor + length[0].length + Number(length[1]) + 2
        : Infinity;
      if (!length || end > buffer.length) {
        complete = false;
        break;
      }
      parts.push(buffer.slice(cursor + length[0].length, end - 2));
      cursor = end;
    }
    if (!complete) break;
    commands.push(parts);
    at = cursor;
  }
  return { commands, rest: buffer.slice(at) };
};

const answerTo = (command: string[]): string | undefined => {
  const name = (command[0] ?? '').toUpperCase();
  if (name === 'CLIENT' || name === 'SELECT') return '+OK\r\n';
  if (name === 'INFO') return bulk(INFO);
  // The client asks for the third version of the protocol, as Redis 7
  // speaks it, and takes no answer but a map of who the server is.
  if (name === 'HELLO') {
    return `%3\r\n${bulk('server')}${bulk('redis')}${bulk('version')}${bulk('7.2.0')}${bulk('proto')}:3\r\n`;
  }
  // Everything else, the work itself, is never answered.
  return undefined;
};

export const startSilentRedis = async (): Promise<SilentRedis> => {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    let buffer = '';
    socket.on('data', (chunk: Buffer) => {
      const read = commandsIn(buffer + chunk.toString('latin1'));
      buffer = read.rest;
      for (const command of read.commands) {
        const answer = answerTo(command);
        if (answer !== undefined) socket.write(answer);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `redis://127.0.0.1:${port}`,
    stop: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
};
