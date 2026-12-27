import ctypes as C
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import uuid
import psutil


def windows_gpus():
    class Description(C.Structure):
        _fields_ = [("name", C.c_wchar * 128), ("vendor", C.c_uint), ("device", C.c_uint),
                    ("subsystem", C.c_uint), ("revision", C.c_uint), ("dedicated", C.c_size_t),
                    ("system", C.c_size_t), ("shared", C.c_size_t), ("luid_low", C.c_uint),
                    ("luid_high", C.c_long), ("flags", C.c_uint)]

    def method(obj, index, *args, result=C.c_long):
        table = C.cast(obj, C.POINTER(C.POINTER(C.c_void_p))).contents
        return C.WINFUNCTYPE(result, C.c_void_p, *args)(table[index])

    factory = C.c_void_p()
    iid = (C.c_ubyte * 16).from_buffer_copy(uuid.UUID("770AAE78-F26F-4DBA-A829-253C83D1B387").bytes_le)
    create = C.WinDLL("dxgi").CreateDXGIFactory1
    create.argtypes = (C.c_void_p, C.POINTER(C.c_void_p))
    if create(C.byref(iid), C.byref(factory)) != 0:
        return None
    gpus = []
    try:
        for index in range(64):
            adapter = C.c_void_p()
            hr = method(factory, 12, C.c_uint, C.POINTER(C.c_void_p))(factory, index, C.byref(adapter))
            if hr & 0xffffffff == 0x887A0002:
                return gpus
            if hr != 0:
                return None
            try:
                desc = Description()
                if method(adapter, 10, C.POINTER(Description))(adapter, C.byref(desc)) != 0:
                    return None
                if not desc.flags & 2:
                    gpus.append({"name": desc.name, "vendor_id": desc.vendor,
                                 "dedicated_bytes": desc.dedicated, "shared_bytes": desc.shared})
            finally:
                method(adapter, 2, result=C.c_ulong)(adapter)
    finally:
        method(factory, 2, result=C.c_ulong)(factory)
    return None


def os_info():
    return {"os": platform.system(), "os_version": platform.version(), "architecture": platform.machine(),
            "python": platform.python_version()}


def probe_hardware():
    cpu = platform.processor() or None
    gpus = None
    driver = None
    if sys.platform == "win32":
        import winreg
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as key:
                cpu = winreg.QueryValueEx(key, "ProcessorNameString")[0].strip()
        except OSError:
            pass
        try:
            gpus = windows_gpus()
        except OSError:
            pass
        if gpus and any(gpu["vendor_id"] == 0x10DE for gpu in gpus):
            for variable, relative in (("SystemRoot", "System32/nvidia-smi.exe"),
                                       ("ProgramFiles", "NVIDIA Corporation/NVSMI/nvidia-smi.exe")):
                base = Path(os.getenv(variable, ""))
                tool = base / relative
                if not base.is_absolute() or not tool.is_file():
                    continue
                try:
                    result = subprocess.run([str(tool), "--query-gpu=driver_version", "--format=csv,noheader"],
                                            capture_output=True, text=True, timeout=2, check=True,
                                            creationflags=subprocess.CREATE_NO_WINDOW)
                    versions = sorted(set(result.stdout.split()))
                    if versions and all(re.fullmatch(r"\d+(?:\.\d+)+", version) for version in versions):
                        driver = ", ".join(versions)
                        break
                except (OSError, subprocess.SubprocessError):
                    continue
    return cpu, gpus, driver


def hardware(probe):
    cpu, gpus, driver = probe
    memory = psutil.virtual_memory()
    return {"cpu": cpu, "physical_cores": psutil.cpu_count(logical=False),
            "logical_cores": psutil.cpu_count(), "ram_total_bytes": memory.total,
            "ram_available_bytes": memory.available, "gpus": gpus, "nvidia_driver": driver,
            "runtimes": {"ffmpeg_on_path": shutil.which("ffmpeg") is not None,
                         "cuda_compatible_runtime": False if gpus is not None and
                         not any(gpu["vendor_id"] == 0x10DE for gpu in gpus) else None}}
