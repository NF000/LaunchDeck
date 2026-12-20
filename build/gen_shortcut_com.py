"""用 Windows Shell 接口创建标准桌面快捷方式（带完整 IDList）。
用法：python build/gen_shortcut_com.py
"""
import ctypes
import os
from ctypes import wintypes, POINTER, c_void_p, c_wchar_p, c_int, c_long, byref, cast

# 从脚本所在位置推导项目根目录，避免写死个人路径
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGET = os.path.join(ROOT, "LaunchDeck.cmd")
WORKDIR = ROOT
ICON = os.path.join(ROOT, "build", "icon.ico")
DESC = "LaunchDeck - Project Launcher (Dev)"


class GUID(ctypes.Structure):
    _fields_ = [
        ("Data1", wintypes.DWORD),
        ("Data2", wintypes.WORD),
        ("Data3", wintypes.WORD),
        ("Data4", ctypes.c_ubyte * 8),
    ]


def make_guid(s: str) -> GUID:
    a, b, c, d, e = s.strip("{}").split("-")
    g = GUID()
    g.Data1, g.Data2, g.Data3 = int(a, 16), int(b, 16), int(c, 16)
    raw = bytes.fromhex(d + e)
    for i in range(8):
        g.Data4[i] = raw[i]
    return g


CLSID_ShellLink = make_guid("00021401-0000-0000-C000-000000000046")
IID_IShellLinkW = make_guid("000214F9-0000-0000-C000-000000000046")
IID_IPersistFile = make_guid("0000010B-0000-0000-C000-000000000046")

ole32 = ctypes.windll.ole32
ole32.CoInitialize(None)

p = c_void_p()
hr = ole32.CoCreateInstance(byref(CLSID_ShellLink), None, 1, byref(IID_IShellLinkW), byref(p))
assert hr == 0, f"create failed {hr:#x}"

vt = cast(p, POINTER(POINTER(c_void_p))).contents

# 一次性定义函数原型并保留引用（避免临时对象被回收）
# IShellLinkW vtable（含 GetShowCmd/SetShowCmd，容易漏数）：
# 0 QI 1 AddRef 2 Release | 3 GetPath 4 GetIDList 5 SetIDList
# 6 GetDesc 7 SetDesc 8 GetWorkDir 9 SetWorkDir 10 GetArgs 11 SetArgs
# 12 GetHotkey 13 SetHotkey 14 GetShowCmd 15 SetShowCmd
# 16 GetIconLoc 17 SetIconLoc 18 SetRelativePath 19 Resolve 20 SetPath
FN = {
    "GetPath": ctypes.WINFUNCTYPE(c_long, c_void_p, c_wchar_p, c_int, c_void_p)(vt[3]),
    "SetDescription": ctypes.WINFUNCTYPE(c_long, c_void_p, c_wchar_p)(vt[7]),
    "SetWorkingDirectory": ctypes.WINFUNCTYPE(c_long, c_void_p, c_wchar_p)(vt[9]),
    "SetShowCmd": ctypes.WINFUNCTYPE(c_long, c_void_p, c_int)(vt[15]),
    "SetIconLocation": ctypes.WINFUNCTYPE(c_long, c_void_p, c_wchar_p, c_int)(vt[17]),
    "SetPath": ctypes.WINFUNCTYPE(c_long, c_void_p, c_wchar_p)(vt[20]),
    "QueryInterface": ctypes.WINFUNCTYPE(c_long, c_void_p, POINTER(GUID), POINTER(c_void_p))(vt[0]),
}

for name, args in [
    ("SetDescription", (DESC,)),
    ("SetPath", (TARGET,)),
    ("SetWorkingDirectory", (WORKDIR,)),
    ("SetShowCmd", (7,)),  # SW_SHOWMINNOACTIVE
    ("SetIconLocation", (ICON, 0)),
]:
    r = FN[name](p, *args)
    print(f"{name}: hr={r:#x} {'OK' if r == 0 else 'FAIL'}")

# 读回验证
buf = ctypes.create_unicode_buffer(1024)
r = FN["GetPath"](p, buf, 1024, 0)
print(f"GetPath: hr={r:#x} value={buf.value!r}")

# QueryInterface -> IPersistFile
pp = c_void_p()
r = FN["QueryInterface"](p, byref(IID_IPersistFile), byref(pp))
assert r == 0, f"QI failed {r:#x}"
pvt = cast(pp, POINTER(POINTER(c_void_p))).contents
save = ctypes.WINFUNCTYPE(c_long, c_void_p, c_wchar_p, wintypes.BOOL)(pvt[6])

out = os.path.join(os.environ["USERPROFILE"], "Desktop", "LaunchDeck.lnk")
r = save(pp, out, True)
print(f"Save: hr={r:#x} -> {out}")
ole32.CoUninitialize()
