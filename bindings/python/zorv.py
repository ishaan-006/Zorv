import ctypes
import os
from pathlib import Path
from typing import Optional


def _default_lib_path() -> Path:
    env_path = os.environ.get("ZORV_LIB_PATH")
    if env_path:
        return Path(env_path)
    return Path(__file__).resolve().parent.parent / "lib" / "libzorv.so"


class ZorvLib:
    def __init__(self, lib_path: Optional[Path] = None) -> None:
        path = lib_path or _default_lib_path()
        self._lib = ctypes.CDLL(str(path))

        self._lib.doc_create.argtypes = [ctypes.c_uint64]
        self._lib.doc_create.restype = ctypes.c_uint32

        self._lib.doc_destroy.argtypes = [ctypes.c_uint32]
        self._lib.doc_destroy.restype = None

        self._lib.doc_local_insert.argtypes = [ctypes.c_uint32, ctypes.c_size_t, ctypes.c_char_p, ctypes.c_size_t]
        self._lib.doc_local_insert.restype = ctypes.c_size_t

        self._lib.doc_local_delete.argtypes = [ctypes.c_uint32, ctypes.c_size_t, ctypes.c_size_t]
        self._lib.doc_local_delete.restype = ctypes.c_size_t

        self._lib.doc_get_state_vector.argtypes = [ctypes.c_uint32]
        self._lib.doc_get_state_vector.restype = ctypes.c_size_t

        self._lib.doc_encode_delta.argtypes = [ctypes.c_uint32, ctypes.c_void_p, ctypes.c_size_t]
        self._lib.doc_encode_delta.restype = ctypes.c_size_t

        self._lib.doc_apply_delta.argtypes = [ctypes.c_uint32, ctypes.c_void_p, ctypes.c_size_t]
        self._lib.doc_apply_delta.restype = ctypes.c_uint32

        self._lib.doc_get_out_ptr.argtypes = [ctypes.c_uint32]
        self._lib.doc_get_out_ptr.restype = ctypes.c_void_p

        self._lib.doc_get_text.argtypes = [ctypes.c_uint32]
        self._lib.doc_get_text.restype = ctypes.c_size_t

        self._lib.doc_get_text_ptr.argtypes = [ctypes.c_uint32]
        self._lib.doc_get_text_ptr.restype = ctypes.c_void_p

        self._lib.doc_undo.argtypes = [ctypes.c_uint32]
        self._lib.doc_undo.restype = ctypes.c_size_t

        self._lib.doc_redo.argtypes = [ctypes.c_uint32]
        self._lib.doc_redo.restype = ctypes.c_size_t

        self._lib.map_create.argtypes = [ctypes.c_uint64]
        self._lib.map_create.restype = ctypes.c_uint32
        self._lib.map_destroy.argtypes = [ctypes.c_uint32]
        self._lib.map_destroy.restype = None
        self._lib.map_set.argtypes = [ctypes.c_uint32, ctypes.c_char_p, ctypes.c_size_t, ctypes.c_char_p, ctypes.c_size_t]
        self._lib.map_set.restype = None
        self._lib.map_has.argtypes = [ctypes.c_uint32, ctypes.c_char_p, ctypes.c_size_t]
        self._lib.map_has.restype = ctypes.c_uint32
        self._lib.map_get.argtypes = [ctypes.c_uint32, ctypes.c_char_p, ctypes.c_size_t]
        self._lib.map_get.restype = ctypes.c_size_t
        self._lib.map_delete.argtypes = [ctypes.c_uint32, ctypes.c_char_p, ctypes.c_size_t]
        self._lib.map_delete.restype = None
        self._lib.map_encode_delta.argtypes = [ctypes.c_uint32]
        self._lib.map_encode_delta.restype = ctypes.c_size_t
        self._lib.map_apply_delta.argtypes = [ctypes.c_uint32, ctypes.c_void_p, ctypes.c_size_t]
        self._lib.map_apply_delta.restype = ctypes.c_uint32
        self._lib.map_get_out_ptr.argtypes = [ctypes.c_uint32]
        self._lib.map_get_out_ptr.restype = ctypes.c_void_p

        self._lib.list_create.argtypes = [ctypes.c_uint64]
        self._lib.list_create.restype = ctypes.c_uint32
        self._lib.list_destroy.argtypes = [ctypes.c_uint32]
        self._lib.list_destroy.restype = None
        self._lib.list_insert.argtypes = [ctypes.c_uint32, ctypes.c_size_t, ctypes.c_char_p, ctypes.c_size_t]
        self._lib.list_insert.restype = None
        self._lib.list_delete.argtypes = [ctypes.c_uint32, ctypes.c_size_t]
        self._lib.list_delete.restype = ctypes.c_uint32
        self._lib.list_size.argtypes = [ctypes.c_uint32]
        self._lib.list_size.restype = ctypes.c_size_t
        self._lib.list_get.argtypes = [ctypes.c_uint32, ctypes.c_size_t]
        self._lib.list_get.restype = ctypes.c_size_t
        self._lib.list_encode_delta.argtypes = [ctypes.c_uint32]
        self._lib.list_encode_delta.restype = ctypes.c_size_t
        self._lib.list_apply_delta.argtypes = [ctypes.c_uint32, ctypes.c_void_p, ctypes.c_size_t]
        self._lib.list_apply_delta.restype = ctypes.c_uint32
        self._lib.list_get_out_ptr.argtypes = [ctypes.c_uint32]
        self._lib.list_get_out_ptr.restype = ctypes.c_void_p

        self._lib.marks_create.argtypes = [ctypes.c_uint64]
        self._lib.marks_create.restype = ctypes.c_uint32
        self._lib.marks_destroy.argtypes = [ctypes.c_uint32]
        self._lib.marks_destroy.restype = None
        self._lib.marks_add_mark.argtypes = [
            ctypes.c_uint32,
            ctypes.c_uint64,
            ctypes.c_uint32,
            ctypes.c_uint64,
            ctypes.c_uint32,
            ctypes.c_char_p,
            ctypes.c_size_t,
            ctypes.c_char_p,
            ctypes.c_size_t,
        ]
        self._lib.marks_add_mark.restype = None
        self._lib.marks_remove_mark.argtypes = [
            ctypes.c_uint32,
            ctypes.c_uint64,
            ctypes.c_uint32,
            ctypes.c_uint64,
            ctypes.c_uint32,
            ctypes.c_char_p,
            ctypes.c_size_t,
        ]
        self._lib.marks_remove_mark.restype = None
        self._lib.marks_get_marks_at.argtypes = [ctypes.c_uint32, ctypes.c_uint32, ctypes.c_size_t]
        self._lib.marks_get_marks_at.restype = ctypes.c_size_t
        self._lib.marks_encode.argtypes = [ctypes.c_uint32]
        self._lib.marks_encode.restype = ctypes.c_size_t
        self._lib.marks_decode.argtypes = [ctypes.c_uint32, ctypes.c_void_p, ctypes.c_size_t]
        self._lib.marks_decode.restype = ctypes.c_uint32
        self._lib.marks_get_out_ptr.argtypes = [ctypes.c_uint32]
        self._lib.marks_get_out_ptr.restype = ctypes.c_void_p


_shared_lib: Optional[ZorvLib] = None


def _get_lib() -> ZorvLib:
    global _shared_lib
    if _shared_lib is None:
        _shared_lib = ZorvLib()
    return _shared_lib


class ZorvDoc:
    def __init__(self, client_id: int = 1) -> None:
        self._handle = 0
        self._lib = _get_lib()._lib
        self._handle = self._lib.doc_create(client_id)
        if self._handle == 0:
            raise RuntimeError("Failed to create ZorvDoc")

    def _read_out(self, length: int) -> bytes:
        if length == 0:
            return b""
        ptr = self._lib.doc_get_out_ptr(self._handle)
        if not ptr:
            return b""
        return ctypes.string_at(ptr, length)

    def _codepoint_to_utf8_offset(self, index: int) -> int:
        if index <= 0:
            return 0
        return len(self.get_text()[:index].encode("utf-8"))

    def insert(self, index: int, text: str) -> bytes:
        raw = text.encode("utf-8")
        if not raw:
            return b""
        byte_index = self._codepoint_to_utf8_offset(index)
        n = self._lib.doc_local_insert(self._handle, byte_index, raw, len(raw))
        return self._read_out(n)

    def delete(self, index: int, length: int) -> bytes:
        if length <= 0:
            return b""
        start = max(0, index)
        end = index + length
        if end <= start:
            return b""
        current = self.get_text()
        byte_start = len(current[:start].encode("utf-8"))
        byte_end = len(current[:end].encode("utf-8"))
        byte_len = byte_end - byte_start
        if byte_len <= 0:
            return b""
        n = self._lib.doc_local_delete(self._handle, byte_start, byte_len)
        return self._read_out(n)

    def get_text(self) -> str:
        n = self._lib.doc_get_text(self._handle)
        if n == 0:
            return ""
        ptr = self._lib.doc_get_text_ptr(self._handle)
        if not ptr:
            return ""
        return ctypes.string_at(ptr, n).decode("utf-8")

    def get_state_vector(self) -> bytes:
        n = self._lib.doc_get_state_vector(self._handle)
        return self._read_out(n)

    def encode_delta(self, remote_sv: bytes = b"") -> bytes:
        if not remote_sv:
            n = self._lib.doc_encode_delta(self._handle, None, 0)
            return self._read_out(n)
        buf = ctypes.create_string_buffer(remote_sv, len(remote_sv))
        n = self._lib.doc_encode_delta(self._handle, ctypes.cast(buf, ctypes.c_void_p), len(remote_sv))
        return self._read_out(n)

    def apply_delta(self, delta: bytes) -> int:
        if not delta:
            return 0
        buf = ctypes.create_string_buffer(delta, len(delta))
        return int(self._lib.doc_apply_delta(self._handle, ctypes.cast(buf, ctypes.c_void_p), len(delta)))

    def undo(self) -> bytes:
        n = self._lib.doc_undo(self._handle)
        return self._read_out(n)

    def redo(self) -> bytes:
        n = self._lib.doc_redo(self._handle)
        return self._read_out(n)

    def close(self) -> None:
        handle = getattr(self, "_handle", 0)
        if handle != 0:
            self._lib.doc_destroy(handle)
            self._handle = 0

    def __del__(self) -> None:
        self.close()


class ZorvMap:
    def __init__(self, client_id: int = 1) -> None:
        self._handle = 0
        self._lib = _get_lib()._lib
        self._handle = self._lib.map_create(client_id)
        if self._handle == 0:
            raise RuntimeError("Failed to create ZorvMap")

    def set(self, key: str, value: str) -> None:
        kb, vb = key.encode("utf-8"), value.encode("utf-8")
        self._lib.map_set(self._handle, kb, len(kb), vb, len(vb))

    def has(self, key: str) -> bool:
        kb = key.encode("utf-8")
        return self._lib.map_has(self._handle, kb, len(kb)) != 0

    def get(self, key: str) -> Optional[str]:
        kb = key.encode("utf-8")
        if self._lib.map_has(self._handle, kb, len(kb)) == 0:
            return None
        n = self._lib.map_get(self._handle, kb, len(kb))
        if n == 0:
            return ""
        ptr = self._lib.map_get_out_ptr(self._handle)
        if not ptr:
            return ""
        return ctypes.string_at(ptr, n).decode("utf-8")

    def delete(self, key: str) -> None:
        kb = key.encode("utf-8")
        self._lib.map_delete(self._handle, kb, len(kb))

    def encode_delta(self) -> bytes:
        n = self._lib.map_encode_delta(self._handle)
        if n == 0:
            return b""
        ptr = self._lib.map_get_out_ptr(self._handle)
        if not ptr:
            return b""
        return ctypes.string_at(ptr, n)

    def apply_delta(self, delta: bytes) -> bool:
        if not delta:
            return False
        buf = ctypes.create_string_buffer(delta, len(delta))
        return self._lib.map_apply_delta(self._handle, ctypes.cast(buf, ctypes.c_void_p), len(delta)) != 0

    def close(self) -> None:
        handle = getattr(self, "_handle", 0)
        if handle != 0:
            self._lib.map_destroy(handle)
            self._handle = 0

    def __del__(self) -> None:
        self.close()


class ZorvList:
    def __init__(self, client_id: int = 1) -> None:
        self._handle = 0
        self._lib = _get_lib()._lib
        self._handle = self._lib.list_create(client_id)
        if self._handle == 0:
            raise RuntimeError("Failed to create ZorvList")

    def insert(self, index: int, value: str) -> None:
        if index < 0:
            raise ValueError("index must be non-negative")
        vb = value.encode("utf-8")
        self._lib.list_insert(self._handle, index, vb, len(vb))

    def delete(self, index: int) -> bool:
        if index < 0:
            return False
        return self._lib.list_delete(self._handle, index) != 0

    def size(self) -> int:
        return int(self._lib.list_size(self._handle))

    def get(self, index: int) -> Optional[str]:
        if index < 0 or index >= self.size():
            return None
        n = self._lib.list_get(self._handle, index)
        if n == 0:
            return ""
        ptr = self._lib.list_get_out_ptr(self._handle)
        if not ptr:
            return ""
        return ctypes.string_at(ptr, n).decode("utf-8")

    def encode_delta(self) -> bytes:
        n = self._lib.list_encode_delta(self._handle)
        if n == 0:
            return b""
        ptr = self._lib.list_get_out_ptr(self._handle)
        if not ptr:
            return b""
        return ctypes.string_at(ptr, n)

    def apply_delta(self, delta: bytes) -> bool:
        if not delta:
            return False
        buf = ctypes.create_string_buffer(delta, len(delta))
        return self._lib.list_apply_delta(self._handle, ctypes.cast(buf, ctypes.c_void_p), len(delta)) != 0

    def close(self) -> None:
        handle = getattr(self, "_handle", 0)
        if handle != 0:
            self._lib.list_destroy(handle)
            self._handle = 0

    def __del__(self) -> None:
        self.close()


class MarkSet:
    def __init__(self, client_id: int = 1) -> None:
        self._handle = 0
        self._lib = _get_lib()._lib
        self._handle = self._lib.marks_create(client_id)
        if self._handle == 0:
            raise RuntimeError("Failed to create MarkSet")

    def add_mark(self, start_cid: int, start_clk: int, end_cid: int, end_clk: int, attr: str, value: str) -> None:
        ab, vb = attr.encode("utf-8"), value.encode("utf-8")
        self._lib.marks_add_mark(self._handle, start_cid, start_clk, end_cid, end_clk, ab, len(ab), vb, len(vb))

    def remove_mark(self, start_cid: int, start_clk: int, end_cid: int, end_clk: int, attr: str) -> None:
        ab = attr.encode("utf-8")
        self._lib.marks_remove_mark(self._handle, start_cid, start_clk, end_cid, end_clk, ab, len(ab))

    def get_marks_at(self, doc: ZorvDoc, index: int) -> list[dict[str, object]]:
        if index < 0:
            return []
        n = self._lib.marks_get_marks_at(self._handle, doc._handle, index)
        if n == 0:
            return []
        ptr = self._lib.marks_get_out_ptr(self._handle)
        if not ptr:
            return []
        buf = ctypes.string_at(ptr, n)
        pos = 0

        def read_varint() -> int:
            nonlocal pos
            res, shift = 0, 0
            for i in range(10):
                if pos >= len(buf):
                    raise ValueError("Truncated varint")
                b = buf[pos]
                pos += 1
                if i == 9 and (b & 0xFE) != 0:
                    raise ValueError("Varint overflow")
                res |= (b & 0x7F) << shift
                if (b & 0x80) == 0:
                    return res
                shift += 7
            raise ValueError("Varint exceeds max length")

        count = read_varint()
        out = []
        for _ in range(count):
            s_idx = read_varint()
            e_idx = read_varint()
            a_len = read_varint()
            if a_len > len(buf) - pos:
                raise ValueError("Truncated mark attr")
            attr = buf[pos : pos + a_len].decode("utf-8")
            pos += a_len
            v_len = read_varint()
            if v_len > len(buf) - pos:
                raise ValueError("Truncated mark value")
            val = buf[pos : pos + v_len].decode("utf-8")
            pos += v_len
            out.append({"start": s_idx, "end": e_idx, "attr": attr, "value": val})
        return out

    def encode(self) -> bytes:
        n = self._lib.marks_encode(self._handle)
        if n == 0:
            return b""
        ptr = self._lib.marks_get_out_ptr(self._handle)
        if not ptr:
            return b""
        return ctypes.string_at(ptr, n)

    def decode(self, data: bytes) -> bool:
        if not data:
            return False
        buf = ctypes.create_string_buffer(data, len(data))
        return self._lib.marks_decode(self._handle, ctypes.cast(buf, ctypes.c_void_p), len(data)) != 0

    def close(self) -> None:
        handle = getattr(self, "_handle", 0)
        if handle != 0:
            self._lib.marks_destroy(handle)
            self._handle = 0

    def __del__(self) -> None:
        self.close()
