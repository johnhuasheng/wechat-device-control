import { spawn } from 'node:child_process';

const START = Buffer.from([0xff, 0xd8]);
const END = Buffer.from([0xff, 0xd9]);
export const FRAME_LIMIT = 512 * 1024;

export function camera({ demo, source, onFrame, onStatus }) {
  if (!demo && !source) return () => {};

  let child;
  let restart;
  let guard;
  let stopped = false;

  function start() {
    onStatus('connecting');
    const input = demo
      ? ['-re', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=6']
      : ['-rtsp_transport', 'tcp', '-analyzeduration', '1000000', '-i', source];
    child = spawn('ffmpeg', [
      '-nostdin', '-hide_banner', '-loglevel', 'error', ...input,
      '-an', '-vf', 'fps=6,scale=640:-2', '-c:v', 'mjpeg',
      '-q:v', '6', '-threads', '1', '-f', 'image2pipe', 'pipe:1'
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let buffered = Buffer.alloc(0);
    let lastFrameAt = Date.now();
    let missing = false;
    child.stdout.on('data', (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length) {
        const first = buffered.indexOf(START);
        if (first < 0) {
          buffered = buffered.subarray(-1);
          break;
        }
        const last = buffered.indexOf(END, first + 2);
        if (last < 0) {
          buffered = buffered.length - first < FRAME_LIMIT
            ? buffered.subarray(first)
            : Buffer.alloc(0);
          break;
        }
        if (last + 2 - first <= FRAME_LIMIT) {
          lastFrameAt = Date.now();
          onFrame(Buffer.from(buffered.subarray(first, last + 2)));
        }
        buffered = buffered.subarray(last + 2);
      }
    });
    guard = setInterval(() => {
      if (Date.now() - lastFrameAt > 12_000) child.kill();
    }, 2000);
    child.on('error', (error) => {
      missing = error.code === 'ENOENT';
    });
    child.once('close', () => {
      clearInterval(guard);
      if (stopped) return;
      onStatus(missing ? 'ffmpeg-missing' : 'reconnecting');
      if (!missing) restart = setTimeout(start, 2500);
    });
  }

  start();
  return () => {
    stopped = true;
    clearInterval(guard);
    clearTimeout(restart);
    child?.kill();
  };
}
