"""Respond to PID lists with Windows process memory counters, in bytes."""

import ctypes
import json
import sys
from ctypes import wintypes


class ProcessMemory(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD),
        ("faults", wintypes.DWORD),
        ("peak_working_set", ctypes.c_size_t),
        ("working_set", ctypes.c_size_t),
        ("peak_paged_pool", ctypes.c_size_t),
        ("paged_pool", ctypes.c_size_t),
        ("peak_nonpaged_pool", ctypes.c_size_t),
        ("nonpaged_pool", ctypes.c_size_t),
        ("pagefile", ctypes.c_size_t),
        ("peak_pagefile", ctypes.c_size_t),
        ("private_bytes", ctypes.c_size_t),
    ]


kernel = ctypes.WinDLL("kernel32", use_last_error=True)
psapi = ctypes.WinDLL("psapi", use_last_error=True)
kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
kernel.OpenProcess.restype = wintypes.HANDLE
kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
psapi.GetProcessMemoryInfo.argtypes = (
    wintypes.HANDLE,
    ctypes.POINTER(ProcessMemory),
    wintypes.DWORD,
)
psapi.GetProcessMemoryInfo.restype = wintypes.BOOL


def counters(pid):
    handle = kernel.OpenProcess(0x0400 | 0x0010, False, pid)
    if not handle:
        return {"pid": pid, "error": ctypes.get_last_error()}
    try:
        metrics = ProcessMemory()
        metrics.cb = ctypes.sizeof(metrics)
        if not psapi.GetProcessMemoryInfo(handle, ctypes.byref(metrics), metrics.cb):
            return {"pid": pid, "error": ctypes.get_last_error()}
        return {
            "pid": pid,
            "privateBytes": metrics.private_bytes,
            "workingSetBytes": metrics.working_set,
        }
    finally:
        kernel.CloseHandle(handle)


for line in sys.stdin:
    print(json.dumps([counters(pid) for pid in json.loads(line)]), flush=True)
