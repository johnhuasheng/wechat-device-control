# 庐山派 K230：连接 Wi-Fi 后启动 RTSP（H.264）推流，供电脑网关拉流。
# 适用固件：CanMV K230 LCKFB v1.8（没有 libs.Network / media.rtspserver 的版本）。
# 推流部分改写自该固件自带的 /sdcard/examples/02-Media/rtsp_server.py，去掉了 60 秒自动停止。
# 新版固件可以直接用同目录的 camera_rtsp.py。

from media.vencoder import *
from media.sensor import *
from media.media import *
import time, os, uctypes, network
import _thread
import multimedia as mm

# ===== 按实际情况修改 =====
WIFI_SSID = "你的WiFi名称"      # 必须是 2.4 GHz
WIFI_PASSWORD = "你的WiFi密码"
WIDTH, HEIGHT = 640, 480        # 先用小分辨率，跑通后可改 1280x720
PORT = 8554
SESSION = "test"
# =========================


def connect_wifi():
    sta = network.WLAN(network.STA_IF)
    sta.connect(WIFI_SSID, WIFI_PASSWORD)
    start = time.time()
    while sta.ifconfig()[0] == "0.0.0.0":
        if time.time() - start > 20:
            raise RuntimeError("Wi-Fi 连接超时：检查名称/密码，并确认是 2.4 GHz")
        os.exitpoint()
        time.sleep_ms(200)
    ip = sta.ifconfig()[0]
    print("Wi-Fi 已连接，K230 IP:", ip)
    return sta, ip


class RtspServer:
    def __init__(self):
        self.rtspserver = mm.rtsp_server()
        self.venc_chn = VENC_CHN_ID_0
        self.running = False
        self.thread_over = False

    def start(self):
        width = ALIGN_UP(WIDTH, 16)
        self.sensor = Sensor()
        self.sensor.reset()
        self.sensor.set_framesize(width=width, height=HEIGHT, alignment=12)
        self.sensor.set_pixformat(Sensor.YUV420SP)
        self.encoder = Encoder()
        self.encoder.SetOutBufs(self.venc_chn, 8, width, HEIGHT)
        self.link = MediaManager.link(self.sensor.bind_info()['src'],
                                      (VIDEO_ENCODE_MOD_ID, VENC_DEV_ID, self.venc_chn))
        attr = ChnAttrStr(self.encoder.PAYLOAD_TYPE_H264, self.encoder.H264_PROFILE_MAIN, width, HEIGHT)
        self.encoder.Create(self.venc_chn, attr)

        self.rtspserver.rtspserver_init(PORT)
        self.rtspserver.rtspserver_createsession(SESSION, mm.multi_media_type.media_h264, False)
        self.rtspserver.rtspserver_start()

        self.encoder.Start(self.venc_chn)
        self.sensor.run()
        self.running = True
        _thread.start_new_thread(self._loop, ())

    def url(self):
        return self.rtspserver.rtspserver_getrtspurl(SESSION)

    def _loop(self):
        try:
            data = StreamData()
            while self.running:
                os.exitpoint()
                self.encoder.GetStream(self.venc_chn, data)
                for i in range(data.pack_cnt):
                    pkt = bytes(uctypes.bytearray_at(data.data[i], data.data_size[i]))
                    self.rtspserver.rtspserver_sendvideodata(SESSION, pkt, data.data_size[i], 1000)
                self.encoder.ReleaseStream(self.venc_chn, data)
        except BaseException as e:
            import sys
            sys.print_exception(e)
        finally:
            self.thread_over = True

    def stop(self):
        if not self.running:
            return
        self.running = False
        while not self.thread_over:
            time.sleep_ms(100)
        self.sensor.stop()
        del self.link
        self.encoder.Stop(self.venc_chn)
        self.encoder.Destroy(self.venc_chn)
        self.rtspserver.rtspserver_stop()
        self.rtspserver.rtspserver_deinit()


if __name__ == "__main__":
    os.exitpoint(os.EXITPOINT_ENABLE)
    sta, ip = connect_wifi()   # 保持 sta 引用，避免网络对象被回收
    server = RtspServer()
    try:
        server.start()
        print("RTSP 地址:", server.url())
        print("把上面的地址填进 gateway.local.json 的 devices[0].cameraUrl")
        while not server.thread_over:
            os.exitpoint()
            time.sleep_ms(200)
    except KeyboardInterrupt:
        print("用户停止")
    finally:
        server.stop()
        os.exitpoint(os.EXITPOINT_ENABLE_SLEEP)
        time.sleep_ms(100)
