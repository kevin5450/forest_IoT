import time
from datetime import datetime, timezone
import smbus2 as smbus
import board, adafruit_dht
import json
import subprocess
import requests

INTERVAL    = 4
SERVER_URL = "http://192.168.0.2:3001/api/ingest"

BH1750_ADDR_PRIMARY   = 0x23

BH1750_CONFIG = {  # "dir": (bus num, addr)
    "E": (0, BH1750_ADDR_PRIMARY),
    "W": (4, BH1750_ADDR_PRIMARY),
    "S": (5, BH1750_ADDR_PRIMARY),
    "N": (6, BH1750_ADDR_PRIMARY),
}
CONT_H_RES_MODE = 0x10

# 온습도 센서 - DHT22
dht_device = adafruit_dht.DHT22(board.D4)

_bus_handles = {}
def get_bus(bus_num):
    if bus_num not in _bus_handles:
        _bus_handles[bus_num] = smbus.SMBus(bus_num)
    return _bus_handles[bus_num]

def read_bh1750(bus_num, addr):
    try:
        bus = get_bus(bus_num)
        bus.write_byte(addr, CONT_H_RES_MODE)
        time.sleep(0.2)
        data = bus.read_i2c_block_data(addr, CONT_H_RES_MODE, 2)
        return int.from_bytes(bytes(data), "big") / 1.2
    except Exception as e:
        print(f"[ERROR] BH1750 (i2c-{bus_num}, 0x{addr:02X}): {e}")
        return None

def read_sensor():
    lux_vals = {}
    for dir, (bus_num, addr) in BH1750_CONFIG.items():
        lux_vals[dir] = read_bh1750(bus_num, addr)
    return lux_vals

def check_valid(dic):
    valid = [(d, v) for d, v in dic.items() if isinstance(v, (int, float))]
    return valid

# ------- 라즈베리 고유 ID (MAC 주소) ----------
def get_raspi_id():
    for iface in ("wlan0", "eth0"):
        try:
            out = subprocess.check_output(
                f"cat /sys/class/net/{iface}/address", shell=True
            )
            mac = out.decode().strip().lower()
            if mac and mac != "00:00:00:00:00:00":
                return mac
        except Exception:
            continue
    return "unknown"

# ---- 시간 동기화 ----
def sync_time():
    try:
        subprocess.run(
            ["sudo", "ntpdate", "time.google.com"],
            capture_output=True,
            text=True,
            check=False,
        )
    except Exception as e:
        print("[TIME] ntpdate 실패:", e)

def send_rest(payload):
    try:
        res = requests.post(SERVER_URL, json=payload, timeout=3)
        if res.status_code != 200:
            print("[REST] 서버 응답 오류:", res.status_code, res.text)
    except Exception as e:
        print("[REST] 전송 오류:", e)

if __name__ == "__main__":
    try:
        raspi_id = get_raspi_id()
        print("raspi_id =", raspi_id)

        sync_time()
        print("Start (REST, raspi_id =", raspi_id, ")...")

        while True:
            date_time = datetime.now().strftime("%Y-%m-%d, %H:%M:%S")
            utc_time = datetime.now(timezone.utc).isoformat()

            # 조도
            lux_vals = read_sensor()
            check = check_valid(lux_vals)
            if check:
                lux_dir, lux_max = max(check, key=lambda kv: kv[1])
            else:
                lux_dir, lux_max = None, None

            # 온습도
            try:
                temperature = dht_device.temperature
                humidity = dht_device.humidity
            except Exception as e:
                print(f"[{date_time}] [DHT] Error:", e)
                temperature, humidity = None, None

            print(
                f"[{date_time}] lux={lux_vals} | Max={lux_max}({lux_dir}) | "
                f"T={temperature}, H={humidity}"
            )

            payload = {
                "raspi_id": raspi_id,
                "timestamp": utc_time,
                "lux": lux_vals,
                "lux_max": lux_max,
                "lux_dir": lux_dir,
                "temp": temperature,
                "humidity": humidity,
                "timestamp_str": date_time,
            }

            send_rest(payload)
            time.sleep(INTERVAL)

    except KeyboardInterrupt:
        print("\nKeyboardInterrupt")
    finally:
        try:
            dht_device.exit()
        except Exception:
            pass
        try:
            for b in _bus_handles.values():
                try:
                    b.close()
                except Exception:
                    pass
        except Exception:
            pass
