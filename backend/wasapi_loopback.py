"""Default Windows render endpoint capture. COM objects live on one worker thread."""

import ctypes as win
from array import array
from dataclasses import dataclass
import math
import os
import struct
import time
import uuid
from threading import Event, Lock, Thread

from database import ProjectError

RATE = 48000
ALIGN = 4
SILENT = 2
TIMESTAMP_ERROR = 4
DISCONTINUITY = 1


def qpc_ns():
    return time.perf_counter_ns()


def wav_header(rate, channels):
    align = channels * 2
    return struct.pack("<4sI8sIHHIIHH4sI", b"RIFF", 36, b"WAVEfmt ", 16, 1, channels, rate,
                       rate * align, align, 16, b"data", 0)


class Timeline:
    """Write timestamped packets against active intervals, omitting time spent paused."""

    def __init__(self, stream, rate=RATE, channels=2):
        self.stream = stream
        self.rate = rate
        self.align = channels * 2
        self.stream.write(wav_header(rate, channels))
        self.base = 0
        self.start_ns = None
        self.end_ns = None
        self.position = 0

    def start(self, stamp):
        self.start_ns, self.end_ns = stamp, None

    def stop(self, stamp):
        if self.start_ns is not None and self.end_ns is None:
            self.end_ns = max(stamp, self.start_ns)

    def _advance(self, position):
        if position * self.align > 0xFFFFFFFF - 64:
            raise ProjectError("recording_audio_limit", 413)
        if position > self.position:
            self.stream.seek(44 + position * self.align - 1)
            self.stream.write(b"\0")
            self.position = position

    def packet(self, stamp, count, payload):
        if self.start_ns is None:
            return
        first = self.frames(stamp - self.start_ns)
        left = max(0, first, self.position - self.base)
        right = first + count
        if self.end_ns is not None:
            right = min(right, self.frames(self.end_ns - self.start_ns))
        if right <= left:
            return
        self._advance(self.base + left)
        self._advance(self.base + right)
        if payload is not None:
            if len(payload) != count * self.align:
                raise ProjectError("recording_system_audio_format", 422)
            self.stream.seek(44 + (self.base + left) * self.align)
            self.stream.write(payload[(left - first) * self.align:(right - first) * self.align])

    def frames(self, ns):
        return round(ns * self.rate / 1_000_000_000)

    def commit(self):
        if self.end_ns is None:
            return
        end = self.base + self.frames(self.end_ns - self.start_ns)
        self._advance(end)
        if self.position > end:
            self.stream.truncate(44 + end * self.align)
        self.position = self.base = end
        self.start_ns = self.end_ns = None
        # Checkpoint the PCM header so that completed intervals remain recoverable.
        size = end * self.align
        self.stream.seek(4)
        self.stream.write(struct.pack("<I", 36 + size))
        self.stream.seek(40)
        self.stream.write(struct.pack("<I", size))
        self.stream.flush()


class WasapiFailure(Exception):
    def __init__(self, hresult):
        self.hresult = hresult & 0xFFFFFFFF


def checked(value):
    if value < 0:
        raise WasapiFailure(value)


def guid(value):
    return (win.c_ubyte * 16).from_buffer_copy(uuid.UUID(value).bytes_le)


def method(instance, slot, result, *args):
    table = win.cast(instance, win.POINTER(win.POINTER(win.c_void_p))).contents
    return win.WINFUNCTYPE(result, win.c_void_p, *args)(table[slot])


class Format(win.Structure):
    _pack_ = 1
    _fields_ = [("tag", win.c_uint16), ("channels", win.c_uint16), ("rate", win.c_uint32),
                ("byte_rate", win.c_uint32), ("align", win.c_uint16), ("bits", win.c_uint16), ("extra", win.c_uint16)]


@dataclass(frozen=True)
class MixFormat:
    rate: int
    channels: int
    bits: int
    floating: bool
    mask: int

    @classmethod
    def parse(cls, packet):
        if len(packet) < 18:
            raise ProjectError("recording_system_audio_format", 422)
        tag, channels, rate, byte_rate, align, bits, extra = struct.unpack_from("<HHIIHHH", packet)
        mask = 0
        if tag == 0xFFFE and extra >= 22 and len(packet) >= 40:
            valid, mask = struct.unpack_from("<HI", packet, 18)
            subtype = uuid.UUID(bytes_le=packet[24:40])
            tag = {uuid.UUID("00000001-0000-0010-8000-00aa00389b71"): 1,
                   uuid.UUID("00000003-0000-0010-8000-00aa00389b71"): 3}.get(subtype)
            if not 0 < valid <= bits:
                raise ProjectError("recording_system_audio_format", 422)
        if (not 8000 <= rate <= 192000 or not 1 <= channels <= 8 or bits not in (16, 24, 32)
                or tag not in (1, 3) or tag == 3 and bits != 32
                or align != channels * bits // 8 or byte_rate != rate * align):
            raise ProjectError("recording_system_audio_format", 422)
        return cls(rate, channels, bits, tag == 3, mask)

    @property
    def channels_out(self):
        return min(2, self.channels)

    @property
    def align(self):
        return self.channels * self.bits // 8

    def stereo_weights(self):
        mask = self.mask or {3: 0x7, 4: 0x33, 5: 0x37, 6: 0x3F, 7: 0x70F, 8: 0x63F}[self.channels]
        positions = [1 << bit for bit in range(32) if mask & (1 << bit)]
        if len(positions) != self.channels:
            raise ProjectError("recording_system_audio_format", 422)
        left, right = [], []
        for pos in positions:
            left.append(1 if pos == 1 else .707 if pos in (4, 16, 64, 256, 512) else 0)
            right.append(1 if pos == 2 else .707 if pos in (4, 32, 128, 256, 1024) else 0)
        return tuple(tuple(weight / max(1, sum(channel)) for weight in channel) for channel in (left, right))

    def pcm16(self, payload, count):
        if len(payload) != self.align * count:
            raise ProjectError("recording_system_audio_format", 422)
        if not self.floating and self.bits == 16 and self.channels <= 2:
            return payload
        if self.bits == 24:
            values = [int.from_bytes(payload[i:i + 3], "little", signed=True) for i in range(0, len(payload), 3)]
        else:
            values = array("f" if self.floating else "i" if self.bits == 32 else "h")
            values.frombytes(payload)
        scale = 32768 if self.floating else 32768 / (1 << (self.bits - 1))

        def sample(value):
            return min(32767, max(-32768, round(value * scale))) if math.isfinite(value) else 0

        if self.channels <= 2:
            return array("h", map(sample, values)).tobytes()
        weights = self.stereo_weights()
        output = array("h")
        for offset in range(0, len(values), self.channels):
            frame = [v if math.isfinite(v) else 0 for v in values[offset:offset + self.channels]]
            output.extend(sample(sum(value * weight for value, weight in zip(frame, channel))) for channel in weights)
        return output.tobytes()


class PacketClock:
    """Use exact device frames for adjacent packets and QPC to anchor discontinuities."""

    def __init__(self, rate):
        self.rate = rate
        self.next_position = self.anchor = None
        self.written = 0

    def stamp(self, position, count, qpc, flags):
        if self.anchor is None:
            self.anchor = qpc if not flags & TIMESTAMP_ERROR else qpc_ns() - count * 1_000_000_000 // self.rate
        expected = self.anchor + round(self.written * 1_000_000_000 / self.rate)
        # A small position or timestamp wobble is still the same stream of samples.
        # Only open a silent gap when the device and clock indicate missing frames.
        gap = round((qpc - expected) * self.rate / 1_000_000_000)
        if (self.next_position is not None and not flags & TIMESTAMP_ERROR and gap >= max(1, count // 2)
                and (gap >= self.rate // 10 or flags & DISCONTINUITY
                     or abs(position - self.next_position) >= max(1, count // 2))):
            self.written += gap
            expected = self.anchor + round(self.written * 1_000_000_000 / self.rate)
        self.next_position = position + count
        self.written += count
        return expected


class RenderEndpoint:
    def __init__(self):
        self.ole = win.OleDLL("ole32")
        self.enumerator = win.c_void_p()
        self.device = win.c_void_p()
        self.client = win.c_void_p()
        self.capture = win.c_void_p()
        self.com = self.running = False

    def __enter__(self):
        self.ole.CoInitializeEx(None, 0)
        self.ole.CoTaskMemFree.argtypes = [win.c_void_p]
        self.com = True
        try:
            self.ole.CoCreateInstance(guid("BCDE0395-E52F-467C-8E3D-C4579291692E"), None, 1,
                                      guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), win.byref(self.enumerator))
            self.device = self.default_device()
            self.identity = self.device_id(self.device)
            activate = method(self.device, 3, win.c_long, win.c_void_p, win.c_uint32, win.c_void_p, win.c_void_p)
            checked(activate(self.device, guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), 1, None, win.byref(self.client)))
            initialize = method(self.client, 3, win.c_long, win.c_int, win.c_uint32,
                                win.c_int64, win.c_int64, win.POINTER(Format), win.c_void_p)
            mix = win.POINTER(Format)()
            checked(method(self.client, 8, win.c_long, win.c_void_p)(self.client, win.byref(mix)))
            try:
                self.format = MixFormat.parse(win.string_at(mix, 18 + min(mix.contents.extra, 22)))
                checked(initialize(self.client, 0, 0x00020000, 2_000_000, 0, mix, None))
            finally:
                self.ole.CoTaskMemFree(mix)
            self.clock = PacketClock(self.format.rate)
            service = method(self.client, 14, win.c_long, win.c_void_p, win.c_void_p)
            checked(service(self.client, guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), win.byref(self.capture)))
            checked(method(self.client, 10, win.c_long)(self.client))
            self.running = True
            return self
        except BaseException:
            self.__exit__()
            raise

    def default_device(self):
        device = win.c_void_p()
        endpoint = method(self.enumerator, 4, win.c_long, win.c_int, win.c_int, win.c_void_p)
        checked(endpoint(self.enumerator, 0, 1, win.byref(device)))  # eRender, eMultimedia
        return device

    def device_id(self, device):
        value = win.c_void_p()
        checked(method(device, 5, win.c_long, win.c_void_p)(device, win.byref(value)))
        try:
            return win.wstring_at(value)
        finally:
            self.ole.CoTaskMemFree(value)

    def unchanged(self):
        device = self.default_device()
        try:
            return self.device_id(device) == self.identity
        finally:
            method(device, 2, win.c_uint32)(device)

    def packets(self):
        count = win.c_uint32()
        data, flags, stamp, position = win.c_void_p(), win.c_uint32(), win.c_uint64(), win.c_uint64()
        size = method(self.capture, 5, win.c_long, win.c_void_p)
        get = method(self.capture, 3, win.c_long, *([win.c_void_p] * 5))
        release = method(self.capture, 4, win.c_long, win.c_uint32)
        while True:
            checked(size(self.capture, win.byref(count)))
            if not count.value:
                return
            checked(get(self.capture, win.byref(data), win.byref(count), win.byref(flags), win.byref(position), win.byref(stamp)))
            try:
                timestamp = self.clock.stamp(position.value, count.value, stamp.value * 100, flags.value)
                payload = None
                if not flags.value & SILENT:
                    if not data.value or count.value > self.format.rate * 5:
                        raise ProjectError("recording_system_audio_format", 422)
                    payload = self.format.pcm16(win.string_at(data, count.value * self.format.align), count.value)
                yield timestamp, count.value, payload
            finally:
                checked(release(self.capture, count.value))

    def __exit__(self, *_):
        if self.running:
            method(self.client, 11, win.c_long)(self.client)
        for instance in (self.capture, self.client, self.device, self.enumerator):
            if instance:
                method(instance, 2, win.c_uint32)(instance)
        if self.com:
            self.ole.CoUninitialize()


class Loopback:
    def __init__(self, path):
        if os.name != "nt":
            raise ProjectError("recording_system_audio_unavailable", 503)
        self.ready, self.shutdown = Event(), Event()
        self.lock = Lock()
        self.error = None
        self.staged = None
        self.worker = Thread(target=self.run, args=(path,), name="wasapi-loopback", daemon=True)
        self.worker.start()
        if not self.ready.wait(6) or self.error:
            self.shutdown.set()
            raise ProjectError(self.error or "recording_system_audio_unavailable", 503)

    def check(self):
        if self.error:
            raise ProjectError(self.error, 422)
        if not self.worker.is_alive() and not self.shutdown.is_set():
            raise ProjectError("recording_system_audio_changed", 422)

    def begin(self, stamp):
        with self.lock:
            self.check()
            if self.staged is None:
                raise ProjectError("recording_system_audio_changed", 422)
            self.staged.start(stamp)

    def cutoff(self, stamp):
        with self.lock:
            if self.staged is not None:
                self.staged.stop(stamp)

    def pause(self, stamp):
        self.cutoff(stamp)
        # Drain the endpoint through the cutoff. Packets after the cutoff cannot enter the take.
        if self.worker.is_alive():
            self.shutdown.wait(.04)
        with self.lock:
            if self.staged is not None:
                self.staged.commit()

    def close(self, stamp):
        try:
            self.pause(stamp)
        finally:
            self.shutdown.set()
            self.worker.join(3)
            if self.worker.is_alive():
                raise ProjectError("recording_system_audio_unavailable", 503)

    def run(self, path):
        initialized = False
        try:
            with RenderEndpoint() as endpoint, path.open("xb") as stream:
                self.staged = Timeline(stream, endpoint.format.rate, endpoint.format.channels_out)
                initialized = True
                self.ready.set()
                next_check = time.monotonic() + 1
                try:
                    while not self.shutdown.is_set():
                        for packet in endpoint.packets():
                            with self.lock:
                                self.staged.packet(*packet)
                        if time.monotonic() >= next_check:
                            if not endpoint.unchanged():
                                raise ProjectError("recording_system_audio_changed", 422)
                            next_check = time.monotonic() + 1
                        self.shutdown.wait(.008)
                finally:
                    with self.lock:
                        self.staged.stop(qpc_ns())
                        try:
                            self.staged.commit()
                        finally:
                            self.staged = None
        except ProjectError as error:
            self.error = error.code
        except OSError as error:
            if getattr(error, "errno", None) == 28 or getattr(error, "winerror", None) in (39, 112):
                self.error = "disk_full"
            else:
                self.error = "recording_system_audio_changed" if initialized else "recording_system_audio_unavailable"
        except WasapiFailure:
            self.error = "recording_system_audio_changed" if initialized else "recording_system_audio_unavailable"
        finally:
            self.ready.set()
