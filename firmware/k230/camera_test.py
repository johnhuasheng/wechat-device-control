# 第一步测试：只验证摄像头，不联网。
# 在 CanMV IDE 里运行，右上角的帧缓冲区窗口能看到实时画面就算通过。
import time, os
from media.sensor import *
from media.display import *
from media.media import *

WIDTH, HEIGHT = 640, 480
sensor = None
try:
    sensor = Sensor(width=WIDTH, height=HEIGHT)
    sensor.reset()
    sensor.set_framesize(width=WIDTH, height=HEIGHT)
    sensor.set_pixformat(Sensor.RGB565)
    Display.init(Display.VIRT, width=WIDTH, height=HEIGHT, fps=30, to_ide=True)
    sensor.run()
    clock = time.clock()
    while True:
        os.exitpoint()
        clock.tick()
        img = sensor.snapshot()
        Display.show_image(img)
        print("fps:", clock.fps())
except KeyboardInterrupt:
    print("用户停止")
except BaseException as e:
    import sys
    sys.print_exception(e)
finally:
    if isinstance(sensor, Sensor):
        sensor.stop()
    Display.deinit()
    os.exitpoint(os.EXITPOINT_ENABLE_SLEEP)
    time.sleep_ms(100)
