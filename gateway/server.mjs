import { createServer } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { camera, FRAME_LIMIT } from './camera.mjs';

const demo = process.argv.includes('--demo');
const demoPort = Number(process.env.CAMERA_DEMO_PORT || 8765);
const configPath = process.env.CAMERA_CONFIG
  ? resolve(process.env.CAMERA_CONFIG)
  : new URL('../gateway.local.json', import.meta.url);
const config = demo
  ? {
      host: process.argv.includes('--lan') ? '0.0.0.0' : '127.0.0.1',
      port: demoPort,
      login: { mode: 'demo' },
      devices: [{ id: 'demo-camera', name: '演示相机', pairingCode: 'DEMO' }]
    }
  : JSON.parse(readFileSync(configPath, 'utf8'));

const AXES = { min: 45, center: 90, max: 135, step: 5 };
const CONTROL_TTL = 3500;
const ONLINE_TTL = 3500;
const SESSION_TTL = 12 * 60 * 60_000;
const sessions = new Map();
const attempts = new Map();
const devices = new Map();
const idPattern = /^[a-z0-9-]{1,32}$/;
const stateDir = new URL('../.gateway/', import.meta.url);
const bindingsPath = new URL('bindings.json', stateDir);
const tempBindingsPath = new URL('bindings.next.json', stateDir);
let bindings = Object.create(null);

if (!demo) {
  if (!['bench', 'wechat'].includes(config.login?.mode) ||
      (config.login.mode === 'bench' && (config.login.key?.length ?? 0) < 24) ||
      (config.login.mode === 'wechat' && (!config.login.appId || !config.login.appSecret))) {
    throw new Error('请完整设置 gateway.local.json 中的登录方式。');
  }
}

const persistentBindings = config.login.mode === 'wechat';
if (persistentBindings) {
  mkdirSync(stateDir, { recursive: true });
  try {
    Object.assign(bindings, JSON.parse(readFileSync(bindingsPath, 'utf8')));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

for (const definition of config.devices) {
  if (!idPattern.test(definition.id) || devices.has(definition.id) ||
      (!demo && (!/^[A-Z0-9-]{8,32}$/.test(definition.pairingCode) ||
        (definition.controlToken?.length ?? 0) < 24 ||
        (definition.cameraUrl && !/^rtsp:\/\//.test(definition.cameraUrl))))) {
    throw new Error('设备配置无效。请检查 ID、配对码、控制密钥和 RTSP 地址。');
  }
  devices.set(definition.id, {
    ...definition,
    cameraState: definition.cameraUrl || demo ? 'connecting' : 'unconfigured',
    cameraKey: randomBytes(6).toString('hex'),
    frame: null,
    frameNumber: 0,
    lastSeen: 0,
    position: demo ? { pan: 90, tilt: 90 } : null,
    command: null
  });
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function send(res, status, data, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}

async function body(req, limit = 8192) {
  // Consume oversized inputs without retaining them so keep-alive stays usable.
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) fail(413, '请求内容过大');
  return Buffer.concat(chunks).toString('utf8');
}

async function json(req) {
  const raw = await body(req);
  let value;
  try { value = JSON.parse(raw); } catch { fail(400, '无效的请求'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, '无效的请求');
  return value;
}

function secureEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function bearer(req) {
  return /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1];
}

function throttle(key, max) {
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || now >= entry.until) {
    attempts.set(key, { count: 1, until: now + 60_000 });
    return;
  }
  if (entry.count >= max) fail(429, '尝试次数过多，请一分钟后再试');
  entry.count += 1;
}

async function authenticate(input) {
  if (demo) return 'demo';
  if (config.login.mode === 'bench') {
    if (!secureEqual(input.key, config.login.key)) fail(401, '联调口令错误');
    return 'bench';
  }
  if (typeof input.code !== 'string' || !input.code || input.code.length > 256) {
    fail(400, '缺少微信登录凭证');
  }
  const url = new URL('https://api.weixin.qq.com/sns/jscode2session');
  url.search = new URLSearchParams({
    appid: config.login.appId,
    secret: config.login.appSecret,
    js_code: input.code,
    grant_type: 'authorization_code'
  });
  let result;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(7000) });
    if (!response.ok) throw new Error('WeChat HTTP error');
    result = await response.json();
  } catch {
    fail(502, '暂时无法连接微信登录服务');
  }
  if (!result.openid || result.errcode) fail(401, '微信登录凭证无效，请重试并检查 AppID 配置');
  return 'wx:' + config.login.appId + ':' + result.openid;
}

function currentUser(req) {
  const token = bearer(req);
  const session = sessions.get(token);
  if (!session || session.expires <= Date.now()) {
    sessions.delete(token);
    fail(401, '登录已过期，请重新登录');
  }
  return session.user;
}

function pair(device, user) {
  if (bindings[device.id] === user) return;
  if (bindings[device.id]) fail(409, '此设备已被其他账号绑定');
  const next = Object.assign(Object.create(null), bindings, { [device.id]: user });
  if (persistentBindings) {
    writeFileSync(tempBindingsPath, JSON.stringify(next, null, 2), { mode: 0o600 });
    renameSync(tempBindingsPath, bindingsPath);
  }
  bindings = next;
}

function expire(device) {
  if (device.command?.state === 'pending' && Date.now() >= device.command.expires) {
    device.command.state = device.command.delivered ? 'unconfirmed' : 'expired';
  }
}

function online(device) {
  return demo || Date.now() - device.lastSeen < ONLINE_TTL;
}

function snapshot(device) {
  expire(device);
  return {
    id: device.id,
    name: device.name,
    demo,
    cameraState: device.frame && Date.now() - device.frame.at < 1800 ? 'live' : device.cameraState,
    capabilities: {
      'camera.preview@1': 'jpeg',
      'panTilt@1': AXES
    },
    controlOnline: online(device),
    position: online(device) ? device.position : null,
    command: device.command ? { id: device.command.id, state: device.command.state } : null
  };
}

function nextPosition(action, current) {
  const { min, max, center, step } = AXES;
  const clamp = (value) => Math.min(max, Math.max(min, value));
  switch (action) {
    case 'left': return { ...current, pan: clamp(current.pan - step) };
    case 'right': return { ...current, pan: clamp(current.pan + step) };
    case 'up': return { ...current, tilt: clamp(current.tilt - step) };
    case 'down': return { ...current, tilt: clamp(current.tilt + step) };
    case 'center': return { pan: center, tilt: center };
    default: fail(400, '未知的云台操作');
  }
}

function move(device, input) {
  if (!online(device) || !device.position) fail(409, '云台尚未连接');
  expire(device);
  if (device.command?.state === 'pending') fail(409, '上一条指令仍在等待设备确认');
  const target = nextPosition(input.action, device.position);
  if (target.pan === device.position.pan && target.tilt === device.position.tilt) return;
  const command = {
    id: randomUUID(),
    target,
    state: 'pending',
    delivered: false,
    expires: Date.now() + CONTROL_TTL
  };
  device.command = command;
  if (demo) {
    setTimeout(() => {
      device.position = target;
      command.state = 'applied';
    }, 180);
  }
}

const handlers = new Map([['panTilt.move@1', move]]);

function poll(device, report) {
  const match = /^(-|!?[a-f0-9-]{36}) (-?\d{1,3}) (-?\d{1,3})$/.exec(report.trim());
  if (!match) fail(400, '无效的云台心跳');
  const [, ack, panText, tiltText] = match;
  const pan = Number(panText);
  const tilt = Number(tiltText);
  if ([pan, tilt].some((angle) => angle < AXES.min || angle > AXES.max)) {
    fail(400, '云台回报的角度超出配置范围');
  }
  device.lastSeen = Date.now();
  device.position = { pan, tilt };
  expire(device);
  const command = device.command;
  if (command?.delivered) {
    if (ack === command.id && pan === command.target.pan && tilt === command.target.tilt) {
      command.state = 'applied';
    } else if (ack === '!' + command.id || ack === command.id) {
      command.state = 'failed';
    }
  }
  if (command?.state !== 'pending') return '-';
  command.delivered = true;
  return [command.id, command.target.pan, command.target.tilt].join(' ');
}

async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const { pathname } = url;
  const { method } = req;
  const remote = req.socket.remoteAddress;
  const plain = 'text/plain; charset=utf-8';

  if (method === 'GET' && pathname === '/') return send(res, 200, '相机网关已启动', plain);
  if (method === 'GET' && pathname === '/api/v1/meta') {
    return send(res, 200, { loginMode: config.login.mode });
  }
  if (method === 'POST' && pathname === '/api/v1/session') {
    throttle('login:' + remote, 20);
    const user = await authenticate(await json(req));
    const token = randomBytes(32).toString('hex');
    sessions.set(token, { user, expires: Date.now() + SESSION_TTL });
    return send(res, 200, { token });
  }
  const hardware = /^\/api\/v1\/hardware\/([a-z0-9-]+)\/poll$/.exec(pathname);
  if (method === 'POST' && hardware) {
    const device = devices.get(hardware[1]);
    if (demo || !device || !secureEqual(bearer(req), device.controlToken)) fail(403, '设备密钥无效');
    return send(res, 200, poll(device, await body(req, 128)), plain);
  }

  const user = currentUser(req);
  if (method === 'DELETE' && pathname === '/api/v1/session') {
    sessions.delete(bearer(req));
    return send(res, 204);
  }
  if (method === 'GET' && pathname === '/api/v1/devices') {
    return send(res, 200, [...devices.values()].filter((d) => bindings[d.id] === user).map(snapshot));
  }
  if (method === 'POST' && pathname === '/api/v1/pair') {
    throttle('pair:' + remote + ':' + user, 15);
    const input = await json(req);
    const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
    const device = [...devices.values()].find((d) => secureEqual(code, d.pairingCode));
    if (!device) fail(404, '配对码无效');
    pair(device, user);
    return send(res, 200, snapshot(device));
  }

  const path = /^\/api\/v1\/devices\/([a-z0-9-]+)(?:\/(frame|commands))?$/.exec(pathname);
  if (!path || !devices.has(path[1]) || bindings[path[1]] !== user) fail(404, '设备不可用');
  const device = devices.get(path[1]);
  if (method === 'GET' && !path[2]) return send(res, 200, snapshot(device));
  if (method === 'GET' && path[2] === 'frame') {
    const frame = device.frame;
    if (!frame || Date.now() - frame.at >= 1800) return send(res, 503, { message: '暂时没有可用画面' });
    if (url.searchParams.get('after') === frame.id) return send(res, 204);
    res.setHeader('X-Frame-Id', frame.id);
    return send(res, 200, frame.jpeg, 'image/jpeg');
  }
  if (method === 'POST' && path[2] === 'commands') {
    const input = await json(req);
    const handler = handlers.get(input.type);
    if (!handler) fail(400, '设备不支持此指令');
    handler(device, input);
    return send(res, 200, snapshot(device));
  }
  fail(404, '接口不存在');
}

const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000 }, (req, res) => {
  route(req, res).catch((error) => {
    if (res.destroyed) return;
    if (error.status) return send(res, error.status, { message: error.message });
    console.error('网关处理异常：', error.code || error.name);
    if (!res.headersSent) send(res, 500, { message: '网关暂时无法处理请求' });
  });
});
server.maxConnections = 80;
server.listen(config.port, config.host, () => {
  const addresses = config.host === '0.0.0.0'
    ? ['127.0.0.1', ...Object.values(networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal).map((i) => i.address)]
    : [config.host];
  console.log(addresses.map((ip) => '网关 http://' + ip + ':' + server.address().port).join('\n'));
  if (demo) console.log('演示模式 · 配对码 DEMO');
});

const closeCameras = [...devices.values()].map((device) => camera({
  demo,
  source: device.cameraUrl,
  onFrame(jpeg) {
    if (jpeg.length <= FRAME_LIMIT) {
      device.frameNumber += 1;
      device.frame = { id: device.cameraKey + '-' + device.frameNumber, at: Date.now(), jpeg };
    }
  },
  onStatus(status) {
    device.frame = null;
    device.cameraState = status;
    if (status === 'ffmpeg-missing') console.error('找不到 FFmpeg。安装后重启网关。');
  }
}));

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of sessions) if (entry.expires <= now) sessions.delete(key);
  for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
}, 60_000).unref();

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    closeCameras.forEach((stop) => stop());
    server.close();
  });
}
