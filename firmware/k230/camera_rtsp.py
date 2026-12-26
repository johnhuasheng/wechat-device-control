"""CanMV firmware with media.rtspserver and libs.Network support."""

import os
import time
import multimedia as mm
from libs.Network import connect_network
from media.rtspserver import RtspServer


def main():
    os.exitpoint(os.EXITPOINT_ENABLE)
    network, ip = connect_network("lan")
    if not ip or ip == "0.0.0.0":
        raise RuntimeError("LAN did not obtain an IPv4 address.")

    server = RtspServer(
        session_name="test",
        port=8554,
        video_type=mm.multi_media_type.media_h264,
        enable_audio=False,
        width=640,
        height=360,
        bit_rate=750,
        gop_len=15,
    )
    started = False
    try:
        server.start()
        started = True
        print("RTSP:", server.get_rtsp_url())
        while True:
            os.exitpoint()
            time.sleep_ms(200)
    finally:
        if started:
            server.stop()


main()
