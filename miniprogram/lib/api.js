const { gateway } = require('../config');
const root = gateway.replace(/\/+$/, '');
const tokenKey = 'console.session:' + root;

function request(path, { method = 'GET', data, binary = false, timeout = 4500 } = {}) {
  let task;
  const promise = new Promise((resolve, reject) => {
    const token = wx.getStorageSync(tokenKey);
    task = wx.request({
      url: root + '/api/v1' + path,
      method,
      data,
      timeout,
      responseType: binary ? 'arraybuffer' : 'text',
      header: token ? { Authorization: 'Bearer ' + token } : {},
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(res);
        reject(Object.assign(new Error(res.data?.message || '网关暂时无法处理请求'), { status: res.statusCode }));
      },
      fail() { reject(new Error('连接网关失败，请检查网络和网关地址')); }
    });
  });
  return { promise, abort: () => task?.abort() };
}

function call(path, options) {
  return request(path, options).promise.then((res) => res.data);
}

function wxCode() {
  return new Promise((resolve, reject) => wx.login({
    success: ({ code }) => code ? resolve(code) : reject(new Error('无法获取微信登录凭证')),
    fail: () => reject(new Error('微信登录失败，请重试'))
  }));
}

module.exports = {
  call, request, wxCode,
  hasSession: () => Boolean(wx.getStorageSync(tokenKey)),
  setSession: (token) => wx.setStorageSync(tokenKey, token),
  clearSession: () => wx.removeStorageSync(tokenKey)
};
