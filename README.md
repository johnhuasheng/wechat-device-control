# 微信小程序远程控制 · 相机与双轴云台

在局域网内通过微信小程序查看 K230 相机画面，由 Node.js 网关和 ESP32 协同控制云台的水平与俯仰角度。

[手机与电脑浏览](https://johnhuasheng.github.io/project-gallery/wechat-device-control/) · [作品目录](https://johnhuasheng.github.io/project-gallery/)

## 从这里开始

- [小程序](https://github.com/johnhuasheng/wechat-device-control/tree/main/miniprogram)
- [相机与云台固件](https://github.com/johnhuasheng/wechat-device-control/tree/main/firmware)
- [网关代码](https://github.com/johnhuasheng/wechat-device-control/tree/main/gateway)

手机可阅读说明并查看项目资料。完整功能需要在电脑上安装依赖或连接相应设备。

图示与仿真用于说明设计思路。实物接线、控制参数和运行条件需按对应硬件单独核验。

[MIT 许可](./LICENSE) · MIT 仅适用于 johnhuasheng 有权许可的原创程序代码。第三方代码、教程与示例、课程文档、数据、模型、硬件设计、字体和影音图片均保留各自权利及原许可。

---

## 原项目文档

# K230 远程相机与双轴云台

用微信小程序绑定相机、查看持续更新的画面，并调整镜头的水平和俯仰方向。首版按同一局域网联调设计，电脑运行 Node 与 FFmpeg 网关。

```text
K230 摄像头 ── H.264 / RTSP ──→ 电脑网关 ── JPEG 图像帧 ──→ 微信小程序
ESP32 云台  ←── 指令及回报 ───── 电脑网关 ←── 操作与登录 ───── 微信小程序
```

## 先打开演示

电脑需要 Node.js 20+、PATH 中的 FFmpeg，以及微信开发者工具。

1. 在项目根目录运行 `npm.cmd run demo`。保留这个窗口。
2. 在微信开发者工具中导入此**项目根目录**，选择测试号或使用自己的 AppID。开发者工具内可使用默认的 `http://127.0.0.1:8765`。如果工具提示域名校验，打开本地设置中的「不校验合法域名」。
3. 在模拟器点「进入演示」，输入 **DEMO**，点「连接设备」。可以查看动态测试图、点方向键、更改目标角度或回中。演示用测试图与模拟云台。

如要用手机联调，把 [miniprogram/config.js](miniprogram/config.js) 的 `gateway` 改成电脑在当前 Wi-Fi 下的地址，例如 `http://192.168.1.10:8765`，运行 `npm.cmd run demo -- --lan`，用开发者工具的「真机调试」扫码。手机与电脑要在同一局域网。先用手机浏览器打开该地址确认能看到「相机网关已启动」。真机调试的域名限制和本地网络权限取决于微信版本与系统设置。演示服务面向开发联调，请在可信网络使用。

## 连接真设备

### 1. 准备相机

先确认板卡丝印、摄像头型号与 CanMV 固件版本。嘉立创庐山派 K230 标准版和 Lite K230D 的外设和联网条件有差异。建议优先运行当前板卡固件自带的相机例程，确认摄像头可用。 [嘉立创板卡差异](https://wiki.lckfb.com/public/storage/html/canmv-web-ide/lushan-skill/hardware.html)

- 如果固件有 `libs.Network` 和新版 `media.rtspserver.RtspServer`，且板子可用有线网，使用 CanMV IDE 运行 [camera_rtsp.py](firmware/k230/camera_rtsp.py)。脚本会打印地址并保持采集。
- Wi-Fi 接入或 API 版本不匹配时，优先使用该固件配套的 RTSP Server 示例。新版路径为 `/sdcard/examples/02-Media/rtsp_server.py`。在示例中填写可用的网络接口和 Wi-Fi 配置，选择 H.264，再把 IDE 输出的实际 RTSP 地址填入网关。 [CanMV 视频示例](https://www.kendryte.com/k230_canmv/en/main/example/media/video.html)
- 在电脑上先执行下面的命令，确认出现相机实拍画面，然后关闭播放器再启动网关。

```powershell
ffplay -rtsp_transport tcp rtsp://K230实际IP:8554/test
```

### 2. 配置电脑网关

运行 `npm.cmd run configure`，会首次生成 `gateway.local.json`。

| 字段 | 填写方式 |
| --- | --- |
| `host` | 改为电脑连接该局域网的 IPv4，供手机与 ESP32 访问 |
| `port` | 默认 `8765` |
| `devices[0].cameraUrl` | K230 打印的 RTSP 地址 |
| `devices[0].id` | 默认 `k230-01` |
| `devices[0].pairingCode` | 小程序里输入或扫码的配对码 |
| `devices[0].controlToken` | 填进 ESP32 的设备密钥 |
| `login.key` | bench 模式下，在小程序里输入的联调口令 |

运行 `npm.cmd start`，然后把小程序的网关地址换成 `http://电脑局域网IPv4:8765`。真机打开小程序，点「进入联调」，输入联调口令和配对码。此时即使 ESP32 尚未接入，也可以先验证相机。

### 3. 接入 ESP32 和云台

视角由机械结构转动。准备两自由度云台支架、两只适合相机重量的舵机，以及满足舵机额定电压与电流的独立电源。

| 信号 | 示例接法 |
| --- | --- |
| 水平舵机信号 | ESP32 GPIO18 |
| 俯仰舵机信号 | ESP32 GPIO19 |
| 舵机电源 | 按舵机规格接独立电源 |
| 地线 | 舵机电源 GND 与 ESP32 GND 相连 |

示例 GPIO 针对经典 ESP32 DevKit。按你的具体型号核对引脚，可以在配置里更改。用 Arduino IDE 2 与 Arduino-ESP32 3.x，打开 [esp32_pan_tilt.ino](firmware/esp32_pan_tilt/esp32_pan_tilt.ino)。把同目录下的 [secrets.example.h](firmware/esp32_pan_tilt/secrets.example.h) 复制成 `secrets.h`，填 Wi-Fi、网关 URL、设备 ID、设备密钥后编译并上传。 [Espressif LEDC 接口](https://docs.espressif.com/projects/arduino-esp32/en/latest/api/ledc.html)

先空载上电，舵机初始化会回到中位。观察水平和俯仰方向，反了就改 `PAN_REVERSED` 或 `TILT_REVERSED`。确认机械空间和排线余量后再装摄像头。当前每次移动 5°，逻辑范围 45°–135°。两个数值是 PWM 目标角度，实体角度受舵机型号、脉宽映射和装配影响。ESP32 报告的是 PWM 写入结果。

### 4. 使用微信身份登录

1. 在微信公众平台获得自己的 AppID 与 AppSecret。导入项目时使用同一个 AppID。
2. 把网关的 `login` 改成 `{ "mode": "wechat", "appId": "你的 AppID", "appSecret": "你的 AppSecret" }`。AppSecret 只填在电脑网关配置中。
3. 网关重启后，退出此前的联调身份，点「微信登录」重新配对。微信模式会按账号保存设备绑定。联调模式的绑定随网关重启清空。

小程序调用 `wx.login()`，网关用临时凭证向微信换取 OpenID 并创建自己的会话。真机微信登录需要用自己的 AppID 实测。 [微信登录流程](https://cloud.tencent.com/document/product/1441/68677)

## 验收与扩展

- 离线与重连分别测试。拔掉 K230 的网络，云台状态应独立更新。断开 ESP32，画面应继续刷新，云台按钮应在心跳超时后禁用。
- 用有明显变化的场景观察画面，再点方向键确认真实视角和目标角度。网关设置为每秒最多输出 6 张 JPEG，手机端实际帧率与延迟取决于网络、编码和真机，建议对着另一个设备上的时钟实测。
- 执行 `npm.cmd test` 可以验证演示配对、JPEG 连续刷新、方向与回中，以及模拟硬件鉴权、指令重发、确认和超时。测试需要 FFmpeg。
- 接入新功能时，给它增加独立的带版本能力名、命令处理器和 UI 控件。例如补光灯使用 `light.switch@1`，使用自己的回报和执行状态。云台继续使用 `panTilt@1` 和 `panTilt.move@1`，预览使用 `camera.preview@1`。改硬件时在确认 GPIO、PWM 通道、供电与 K230 摄像头资源后再分配。
- 跨网使用需要部署带有效 TLS 证书的 HTTPS 接入并设置微信 `request` 合法域名，让相机网关安全连通该入口。RTSP 和板端轮询保留在受信任的网络中。正式发布前还要验证小程序类目、主体和隐私要求。如后续需要音频或更流畅的低延迟视频，再核对主体的实时播放能力。 [微信网络域名说明](https://pay.wechatpay.cn/doc/v3/partner/4012089542) · [小程序直播类目与资质](https://cloud.tencent.com/document/product/1078/43316)
