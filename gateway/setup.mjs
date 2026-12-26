import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const secret = () => randomBytes(24).toString('hex');
const file = new URL('../gateway.local.json', import.meta.url);
const config = {
  host: '127.0.0.1',
  port: 8765,
  login: { mode: 'bench', key: secret() },
  devices: [{
    id: 'k230-01',
    name: '庐山派 K230',
    pairingCode: 'K230-' + randomBytes(5).toString('hex').toUpperCase(),
    controlToken: secret(),
    cameraUrl: 'rtsp://192.168.1.100:8554/test'
  }]
};

try {
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log('已创建 gateway.local.json。请编辑网关地址和 K230 的 RTSP 地址。');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.error('gateway.local.json 已存在，保留现有配置。');
  process.exitCode = 1;
}
