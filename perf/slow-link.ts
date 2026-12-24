// A TCP proxy that puts distance and a line speed between the browser and the local backend:
// bun perf/slow-link.ts <listen>:<target> ... with PERF_RTT_MS (150) and PERF_MBPS (40).
import { connect, createServer, type Socket } from "node:net";

const rtt = Number(process.env.PERF_RTT_MS ?? 150);
const bytesPerMs = (Number(process.env.PERF_MBPS ?? 40) * 1e6) / 8 / 1000;
/** Sends what `from` says to `to` half a round trip later, no faster than the line, in order. */
function pipe(from: Socket, to: Socket, line: { free: number }) {
  // One timer for the head of the queue: timers of their own could fire out of order and shuffle the stream.
  const queue: { at: number; chunk: Buffer | null }[] = [];
  let waiting = false;
  const pump = () => {
    waiting = false;
    for (let next = queue[0]; next; next = queue[0]) {
      const wait = next.at - performance.now();
      if (wait > 0.5) {
        waiting = true;
        setTimeout(pump, wait);
        return;
      }
      queue.shift();
      if (next.chunk === null) to.end();
      else if (to.writable) to.write(next.chunk);
    }
  };
  const send = (chunk: Buffer | null) => {
    line.free = Math.max(line.free, performance.now()) + (chunk?.byteLength ?? 0) / bytesPerMs;
    queue.push({ at: line.free + rtt / 2, chunk });
    if (!waiting) pump();
  };
  from.on("data", (chunk: Buffer) => send(chunk));
  from.on("end", () => send(null));
  from.on("error", () => to.destroy());
}
// One line for every connection, as a home link is.
const down = { free: 0 };
const up = { free: 0 };
for (const pair of process.argv.slice(2)) {
  const [listen, target] = pair.split(":").map(Number);
  createServer((client) => {
    client.setNoDelay(true);
    const server = connect({ port: target as number, host: "127.0.0.1", noDelay: true });
    pipe(client, server, up);
    pipe(server, client, down);
  }).listen(listen, () =>
    console.log(`slow link ${listen} -> ${target}, ${rtt} ms round trip, ${(bytesPerMs * 8) / 1000} Mbps`),
  );
}
