const api = require('../../lib/api');

const cameraLabels = {
  live: '接收画面',
  connecting: '正在连接相机',
  reconnecting: '正在重连相机',
  unconfigured: '相机地址未配置',
  'ffmpeg-missing': '网关缺少 FFmpeg'
};
const commandLabels = {
  pending: '等候 ESP32 确认',
  applied: '设备已更新目标角度',
  expired: '指令超时，请重试',
  unconfirmed: '设备未确认，请查看实际位置',
  failed: '设备执行失败'
};
const cachePrefix = 'gimbal-preview-';

Page({
  data: {
    ready: false,
    signedIn: false,
    loginMode: '',
    benchKey: '',
    loginBusy: false,
    pairBusy: false,
    pairCode: '',
    showDevices: false,
    devices: [],
    device: null,
    cameraLabel: '等待相机',
    commandLabel: '',
    hasControls: false,
    blocked: true,
    frame: '',
    issue: ''
  },

  onLoad() {
    this.fs = wx.getFileSystemManager();
    this.generation = 0;
    this.cache = [];
    this.frameScope = Date.now().toString(36);
    const directory = wx.env.USER_DATA_PATH;
    this.fs.readdir({
      dirPath: directory,
      success: ({ files }) => files.filter((name) => name.startsWith(cachePrefix))
        .forEach((name) => this.removeFrame(directory + '/' + name))
    });
  },

  onShow() {
    this.active = true;
    this.refresh();
  },

  onHide() {
    this.active = false;
    this.stopPipes();
    this.setData({ frame: '', blocked: true });
  },

  onUnload() {
    this.active = false;
    this.stopPipes();
  },

  async refresh() {
    if (!this.active) return;
    const attempt = this.refreshAttempt = (this.refreshAttempt || 0) + 1;
    try {
      const meta = await api.call('/meta');
      if (!this.active || attempt !== this.refreshAttempt) return;
      this.setData({ loginMode: meta.loginMode, ready: true, issue: '' });
      if (!api.hasSession()) return;
      const devices = await api.call('/devices');
      if (!this.active || attempt !== this.refreshAttempt) return;
      this.setData({ signedIn: true, devices });
      const device = devices.find((item) => item.id === this.data.device?.id) || devices[0];
      if (device) this.select(device);
    } catch (error) {
      if (!this.active || attempt !== this.refreshAttempt) return;
      if (error.status === 401) return this.clearLogin('登录已过期，请重新登录');
      this.setData({ ready: true, issue: error.message, blocked: true });
      if (this.data.device) this.select(this.data.device, true);
    }
  },

  setKey(event) { this.setData({ benchKey: event.detail.value }); },
  setCode(event) { this.setData({ pairCode: event.detail.value }); },

  async login() {
    if (this.data.loginBusy || !this.data.loginMode) return;
    this.setData({ loginBusy: true, issue: '' });
    try {
      const { loginMode, benchKey } = this.data;
      const data = loginMode === 'wechat' ? { code: await api.wxCode() } : { key: benchKey.trim() };
      const { token } = await api.call('/session', { method: 'POST', data, timeout: 10_000 });
      api.setSession(token);
      this.setData({ benchKey: '' });
      await this.refresh();
    } catch (error) {
      this.setData({ issue: error.message });
    } finally {
      this.setData({ loginBusy: false });
    }
  },

  logout() {
    api.call('/session', { method: 'DELETE' }).catch(() => {});
    this.clearLogin('');
  },

  clearLogin(issue) {
    this.refreshAttempt += 1;
    this.stopPipes();
    api.clearSession();
    this.setData({ signedIn: false, device: null, devices: [], showDevices: false, frame: '', issue });
  },

  openDevices() { this.setData({ showDevices: true, pairCode: '', issue: '' }); },
  closeDevices() { this.setData({ showDevices: false, issue: '' }); },

  scanCode() {
    wx.scanCode({
      onlyFromCamera: true,
      scanType: ['qrCode'],
      success: ({ result }) => this.setData({ pairCode: result.trim().slice(0, 32) })
    });
  },

  async pair() {
    const code = this.data.pairCode.trim();
    if (!code || this.data.pairBusy) return;
    this.setData({ pairBusy: true, issue: '' });
    try {
      const device = await api.call('/pair', { method: 'POST', data: { code } });
      if (!this.data.signedIn) return;
      const devices = this.data.devices.filter((item) => item.id !== device.id).concat(device);
      this.setData({ devices, showDevices: false, pairCode: '' });
      if (this.active) this.select(device);
    } catch (error) {
      if (error.status === 401) return this.clearLogin(error.message);
      this.setData({ issue: error.message });
    } finally {
      this.setData({ pairBusy: false });
    }
  },

  switchDevice(event) {
    const device = this.data.devices.find((item) => item.id === event.currentTarget.dataset.id);
    if (!device) return;
    this.setData({ showDevices: false, issue: '' });
    this.select(device);
  },

  renderStatus(device) {
    const hasControls = Boolean(device.capabilities['panTilt@1']);
    this.setData({
      device,
      hasControls,
      blocked: this.sending || !device.controlOnline || !device.position || device.command?.state === 'pending',
      cameraLabel: cameraLabels[device.cameraState] || '等待相机',
      commandLabel: commandLabels[device.command?.state] || ''
    });
  },

  select(device, networkLost = false) {
    this.stopPipes();
    this.sending = false;
    this.revision = 0;
    this.frameId = '';
    const generation = this.generation;
    this.setData({ frame: '' });
    this.renderStatus(networkLost ? { ...device, controlOnline: false } : device);
    this.statusLoop(generation, device.id);
    if (device.capabilities['camera.preview@1'] === 'jpeg') this.frameLoop(generation, device.id);
  },

  isCurrent(generation) {
    return this.active && this.generation === generation;
  },

  stopPipes() {
    this.generation += 1;
    clearTimeout(this.statusTimer);
    clearTimeout(this.frameTimer);
    this.statusRequest?.abort();
    this.frameRequest?.abort();
    this.commandRequest?.abort();
    this.cache.forEach((path) => this.removeFrame(path));
    this.cache = [];
  },

  removeFrame(filePath) {
    this.fs.unlink({ filePath, fail() {} });
  },

  async statusLoop(generation, id) {
    const revision = this.revision;
    const task = api.request('/devices/' + id);
    this.statusRequest = task;
    let wait = 850;
    try {
      const { data } = await task.promise;
      if (!this.isCurrent(generation) || revision !== this.revision) return;
      this.renderStatus(data);
      wait = data.command?.state === 'pending' ? 220 : 850;
    } catch (error) {
      if (!this.isCurrent(generation) || revision !== this.revision) return;
      if (error.status === 401) return this.clearLogin(error.message);
      this.renderStatus({ ...this.data.device, controlOnline: false, position: null });
      wait = 1300;
    } finally {
      if (this.isCurrent(generation) && this.statusRequest === task) {
        this.statusTimer = setTimeout(() => this.statusLoop(generation, id), wait);
      }
    }
  },

  saveFrame(data, generation) {
    const filePath = wx.env.USER_DATA_PATH + '/' + cachePrefix + this.frameScope
      + '-' + generation + '-' + (this.frameSequence = (this.frameSequence || 0) + 1) + '.jpg';
    return new Promise((resolve, reject) => this.fs.writeFile({
      filePath, data,
      success: () => resolve(filePath),
      fail: () => {
        this.removeFrame(filePath);
        reject(new Error('无法写入预览缓存'));
      }
    }));
  },

  async frameLoop(generation, id) {
    const after = this.frameId;
    const task = api.request('/devices/' + id + '/frame?after=' + encodeURIComponent(after), {
      binary: true, timeout: 3000
    });
    this.frameRequest = task;
    let wait = 165;
    try {
      const res = await task.promise;
      if (!this.isCurrent(generation) || res.statusCode === 204) return;
      const header = Object.keys(res.header || {}).find((key) => key.toLowerCase() === 'x-frame-id');
      const path = await this.saveFrame(res.data, generation);
      if (!this.isCurrent(generation)) return this.removeFrame(path);
      this.frameId = header ? res.header[header] : '';
      this.cache.push(path);
      this.setData({ frame: path, cameraLabel: '接收画面' });
      if (this.cache.length > 3) this.removeFrame(this.cache.shift());
    } catch (error) {
      if (!this.isCurrent(generation)) return;
      if (error.status === 401) return this.clearLogin('登录已过期，请重新登录');
      this.frameId = '';
      const label = this.data.device?.cameraState;
      this.setData({ frame: '', cameraLabel: label && label !== 'live' ? cameraLabels[label] : '正在等待画面' });
      wait = 850;
    } finally {
      if (this.isCurrent(generation)) {
        this.frameTimer = setTimeout(() => this.frameLoop(generation, id), wait);
      }
    }
  },

  async move(event) {
    if (this.data.blocked || !this.data.device || this.data.showDevices) return;
    const generation = this.generation;
    const id = this.data.device.id;
    this.sending = true;
    this.revision += 1;
    this.setData({ blocked: true, commandLabel: '正在下发指令', issue: '' });
    this.commandRequest = api.request('/devices/' + id + '/commands', {
      method: 'POST',
      data: { type: 'panTilt.move@1', action: event.currentTarget.dataset.action },
      timeout: 3000
    });
    try {
      const { data } = await this.commandRequest.promise;
      if (!this.isCurrent(generation)) return;
      this.sending = false;
      this.revision += 1;
      this.renderStatus(data);
    } catch (error) {
      if (!this.isCurrent(generation)) return;
      if (error.status === 401) return this.clearLogin(error.message);
      this.sending = false;
      this.revision += 1;
      this.setData({ issue: error.message, commandLabel: '' });
    } finally {
      if (this.isCurrent(generation)) {
        clearTimeout(this.statusTimer);
        this.statusRequest?.abort();
        this.statusRequest = null;
        this.statusTimer = setTimeout(() => this.statusLoop(generation, id), 200);
      }
    }
  }
});
