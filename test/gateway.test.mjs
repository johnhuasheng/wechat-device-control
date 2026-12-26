import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';

const entry = fileURLToPath(new URL('../gateway/server.mjs', import.meta.url));

async function start(t, args, env) {
  const gateway = spawn(process.execPath, [entry, ...args], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const closed = once(gateway, 'close');
  t.after(async () => {
    gateway.kill();
    await closed;
  });
  gateway.stderr.pipe(process.stderr);
  const root = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Gateway did not start')), 8000);
    let output = '';
    gateway.stdout.on('data', (chunk) => {
      output += chunk;
      const match = /http:\/\/127\.0\.0\.1:\d+/.exec(output);
      if (!match) return;
      clearTimeout(timer);
      resolve(match[0]);
    });
    gateway.on('exit', () => {
      clearTimeout(timer);
      reject(new Error('Gateway exited'));
    });
  });
  return (path, { method = 'GET', token, data } = {}) => fetch(root + '/api/v1' + path, {
    method,
    headers: token ? { Authorization: 'Bearer ' + token } : {},
    body: typeof data === 'string' ? data : JSON.stringify(data)
  });
}

const post = (call, path, data, token) => call(path, { method: 'POST', token, data });
const move = (call, device, token, action) => post(call, device + '/commands', {
  type: 'panTilt.move@1', action
}, token);

test('demo pairing, continuously refreshed JPEG, movement and centering', async (t) => {
  const call = await start(t, ['--demo'], { CAMERA_DEMO_PORT: '0' });
  assert.equal((await call('/meta').then((res) => res.json())).loginMode, 'demo');
  assert.equal((await call('/devices')).status, 401);
  const { token } = await post(call, '/session', {}).then((res) => res.json());
  const device = '/devices/demo-camera';
  assert.equal((await call(device + '/frame', { token })).status, 404);
  assert.equal((await post(call, '/pair', { code: 'bad-code' }, token)).status, 404);
  assert.equal((await post(call, '/pair', { code: 'demo' }, token)).status, 200);

  const getFrame = async (after = '') => {
    for (let i = 0; i < 20; i += 1) {
      const response = await call(device + '/frame?after=' + after, { token });
      if (response.ok && response.status === 200) return response;
      await response.arrayBuffer();
      await wait(150);
    }
    assert.fail('No JPEG received. Confirm ffmpeg is installed.');
  };
  const frame = await getFrame();
  const id = frame.headers.get('x-frame-id');
  assert.ok(id);
  assert.equal(frame.headers.get('content-type'), 'image/jpeg');
  const bytes = Buffer.from(await frame.arrayBuffer());
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  assert.equal(bytes.readUInt16BE(bytes.length - 2), 0xffd9);
  const next = await getFrame(id);
  assert.notEqual(next.headers.get('x-frame-id'), id);
  assert.notDeepEqual(Buffer.from(await next.arrayBuffer()), bytes);

  const status = () => call(device, { token }).then((res) => res.json());
  assert.equal((await move(call, device, token, 'right').then((res) => res.json())).command.state, 'pending');
  await wait(230);
  assert.deepEqual((await status()).position, { pan: 95, tilt: 90 });
  await move(call, device, token, 'center');
  await wait(230);
  assert.deepEqual((await status()).position, { pan: 90, tilt: 90 });
  assert.equal((await call('/session', { method: 'DELETE', token })).status, 204);
  assert.equal((await status()).message, '登录已过期，请重新登录');
});

test('hardware credentials, pending command, acknowledgement and timeout', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'camera-gateway-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'config.json');
  const bench = 'test-login-' + 'a'.repeat(24);
  const hardware = 'test-control-' + 'b'.repeat(24);
  await writeFile(path, JSON.stringify({
    host: '127.0.0.1',
    port: 0,
    login: { mode: 'bench', key: bench },
    devices: [{ id: 'test-k230', name: 'Test K230', pairingCode: 'TEST-PAIR', controlToken: hardware }]
  }));
  const call = await start(t, [], { CAMERA_CONFIG: path });
  assert.equal((await post(call, '/session', { key: 'wrong' })).status, 401);
  const { token } = await post(call, '/session', { key: bench }).then((res) => res.json());
  await post(call, '/pair', { code: 'TEST-PAIR' }, token);
  const device = '/devices/test-k230';
  const endpoint = '/hardware/test-k230/poll';
  const poll = (data, key = hardware) => post(call, endpoint, data, key);
  const status = () => call(device, { token }).then((res) => res.json());
  assert.equal((await poll('- 90 90', token)).status, 403);
  assert.equal((await move(call, device, token, 'left')).status, 409);
  assert.equal((await poll('- 90 90').then((res) => res.text())), '-');
  const issued = await move(call, device, token, 'left').then((res) => res.json());
  assert.equal(issued.command.state, 'pending');
  assert.deepEqual(issued.position, { pan: 90, tilt: 90 });
  assert.equal((await move(call, device, token, 'left')).status, 409);
  const expected = issued.command.id + ' 85 90';
  assert.equal(await poll('- 90 90').then((res) => res.text()), expected);
  assert.equal(await poll('- 90 90').then((res) => res.text()), expected);
  assert.equal(await poll(expected).then((res) => res.text()), '-');
  assert.equal((await status()).command.state, 'applied');
  assert.deepEqual((await status()).position, { pan: 85, tilt: 90 });
  const next = await move(call, device, token, 'up').then((res) => res.json());
  assert.equal(await poll(expected).then((res) => res.text()), next.command.id + ' 85 85');
  await wait(3600);
  assert.equal((await status()).command.state, 'unconfirmed');
  assert.equal((await status()).controlOnline, false);
  assert.equal(await poll('- 85 90').then((res) => res.text()), '-');
});
