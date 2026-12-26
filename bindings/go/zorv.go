package zorv

/*
#cgo LDFLAGS: -L${SRCDIR}/../lib -lzorv -Wl,-rpath,${SRCDIR}/../lib
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>

uint32_t doc_create(uint64_t client_id);
void doc_destroy(uint32_t handle);
size_t doc_local_insert(uint32_t handle, size_t index, const char* utf8, size_t len);
size_t doc_local_delete(uint32_t handle, size_t index, size_t len);
size_t doc_get_state_vector(uint32_t handle);
size_t doc_encode_delta(uint32_t handle, const uint8_t* remote_sv, size_t sv_len);
uint32_t doc_apply_delta(uint32_t handle, const uint8_t* data, size_t len);
const uint8_t* doc_get_out_ptr(uint32_t handle);
size_t doc_get_text(uint32_t handle);
const char* doc_get_text_ptr(uint32_t handle);
size_t doc_undo(uint32_t handle);
size_t doc_redo(uint32_t handle);

uint32_t map_create(uint64_t client_id);
void map_destroy(uint32_t handle);
void map_set(uint32_t handle, const char* key, size_t key_len, const char* val, size_t val_len);
uint32_t map_has(uint32_t handle, const char* key, size_t key_len);
size_t map_get(uint32_t handle, const char* key, size_t key_len);
void map_delete(uint32_t handle, const char* key, size_t key_len);
size_t map_encode_delta(uint32_t handle);
uint32_t map_apply_delta(uint32_t handle, const uint8_t* data, size_t len);
const uint8_t* map_get_out_ptr(uint32_t handle);

uint32_t list_create(uint64_t client_id);
void list_destroy(uint32_t handle);
void list_insert(uint32_t handle, size_t index, const char* val, size_t val_len);
uint32_t list_delete(uint32_t handle, size_t index);
size_t list_size(uint32_t handle);
size_t list_get(uint32_t handle, size_t index);
size_t list_encode_delta(uint32_t handle);
uint32_t list_apply_delta(uint32_t handle, const uint8_t* data, size_t len);
const uint8_t* list_get_out_ptr(uint32_t handle);

uint32_t marks_create(uint64_t client_id);
void marks_destroy(uint32_t handle);
void marks_add_mark(uint32_t handle, uint64_t s_cid, uint32_t s_clk, uint64_t e_cid, uint32_t e_clk, const char* attr, size_t attr_len, const char* val, size_t val_len);
void marks_remove_mark(uint32_t handle, uint64_t s_cid, uint32_t s_clk, uint64_t e_cid, uint32_t e_clk, const char* attr, size_t attr_len);
size_t marks_get_marks_at(uint32_t handle, uint32_t doc_handle, size_t index);
size_t marks_encode(uint32_t handle);
uint32_t marks_decode(uint32_t handle, const uint8_t* data, size_t len);
const uint8_t* marks_get_out_ptr(uint32_t handle);
*/
import "C"
import (
	"math"
	"unsafe"
)

func safeGoBytes(ptr *C.uint8_t, n C.size_t) []byte {
	if ptr == nil || n == 0 || uint64(n) > math.MaxInt32 {
		return nil
	}
	return C.GoBytes(unsafe.Pointer(ptr), C.int(n))
}

func safeGoString(ptr *C.char, n C.size_t) string {
	if ptr == nil || n == 0 || uint64(n) > math.MaxInt32 {
		return ""
	}
	return C.GoStringN(ptr, C.int(n))
}

type Doc struct {
	handle C.uint32_t
}

func NewDoc(clientID uint64) *Doc {
	return &Doc{handle: C.doc_create(C.uint64_t(clientID))}
}

func (d *Doc) Close() {
	if d.handle != 0 {
		C.doc_destroy(d.handle)
		d.handle = 0
	}
}

func (d *Doc) readOut(n C.size_t) []byte {
	if n == 0 {
		return nil
	}
	return safeGoBytes(C.doc_get_out_ptr(d.handle), n)
}

func (d *Doc) Insert(index int, text string) []byte {
	if len(text) == 0 {
		return nil
	}
	if index < 0 {
		index = 0
	}
	cstr := C.CString(text)
	defer C.free(unsafe.Pointer(cstr))
	n := C.doc_local_insert(d.handle, C.size_t(index), cstr, C.size_t(len(text)))
	return d.readOut(n)
}

func (d *Doc) Delete(index int, length int) []byte {
	if index < 0 || length <= 0 {
		return nil
	}
	n := C.doc_local_delete(d.handle, C.size_t(index), C.size_t(length))
	return d.readOut(n)
}

func (d *Doc) Text() string {
	n := C.doc_get_text(d.handle)
	if n == 0 {
		return ""
	}
	return safeGoString(C.doc_get_text_ptr(d.handle), n)
}

func (d *Doc) StateVector() []byte {
	n := C.doc_get_state_vector(d.handle)
	return d.readOut(n)
}

func (d *Doc) EncodeDelta(remoteSV []byte) []byte {
	if len(remoteSV) == 0 {
		n := C.doc_encode_delta(d.handle, nil, 0)
		return d.readOut(n)
	}
	n := C.doc_encode_delta(d.handle, (*C.uint8_t)(unsafe.Pointer(&remoteSV[0])), C.size_t(len(remoteSV)))
	return d.readOut(n)
}

func (d *Doc) ApplyDelta(delta []byte) uint32 {
	if len(delta) == 0 {
		return 0
	}
	return uint32(C.doc_apply_delta(d.handle, (*C.uint8_t)(unsafe.Pointer(&delta[0])), C.size_t(len(delta))))
}

func (d *Doc) Undo() []byte {
	n := C.doc_undo(d.handle)
	return d.readOut(n)
}

func (d *Doc) Redo() []byte {
	n := C.doc_redo(d.handle)
	return d.readOut(n)
}

type ZorvMap struct {
	handle C.uint32_t
}

func NewMap(clientID uint64) *ZorvMap {
	return &ZorvMap{handle: C.map_create(C.uint64_t(clientID))}
}

func (m *ZorvMap) Close() {
	if m.handle != 0 {
		C.map_destroy(m.handle)
		m.handle = 0
	}
}

func (m *ZorvMap) Set(key, value string) {
	ck, cv := C.CString(key), C.CString(value)
	defer C.free(unsafe.Pointer(ck))
	defer C.free(unsafe.Pointer(cv))
	C.map_set(m.handle, ck, C.size_t(len(key)), cv, C.size_t(len(value)))
}

func (m *ZorvMap) Get(key string) (string, bool) {
	ck := C.CString(key)
	defer C.free(unsafe.Pointer(ck))
	if C.map_has(m.handle, ck, C.size_t(len(key))) == 0 {
		return "", false
	}
	n := C.map_get(m.handle, ck, C.size_t(len(key)))
	if n == 0 {
		return "", true
	}
	ptr := C.map_get_out_ptr(m.handle)
	return safeGoString((*C.char)(unsafe.Pointer(ptr)), n), true
}

func (m *ZorvMap) Delete(key string) {
	ck := C.CString(key)
	defer C.free(unsafe.Pointer(ck))
	C.map_delete(m.handle, ck, C.size_t(len(key)))
}

func (m *ZorvMap) EncodeDelta() []byte {
	n := C.map_encode_delta(m.handle)
	if n == 0 {
		return nil
	}
	return safeGoBytes(C.map_get_out_ptr(m.handle), n)
}

func (m *ZorvMap) ApplyDelta(delta []byte) bool {
	if len(delta) == 0 {
		return false
	}
	return C.map_apply_delta(m.handle, (*C.uint8_t)(unsafe.Pointer(&delta[0])), C.size_t(len(delta))) != 0
}

type ZorvList struct {
	handle C.uint32_t
}

func NewList(clientID uint64) *ZorvList {
	return &ZorvList{handle: C.list_create(C.uint64_t(clientID))}
}

func (l *ZorvList) Close() {
	if l.handle != 0 {
		C.list_destroy(l.handle)
		l.handle = 0
	}
}

func (l *ZorvList) Insert(index int, value string) {
	if index < 0 {
		index = 0
	}
	cv := C.CString(value)
	defer C.free(unsafe.Pointer(cv))
	C.list_insert(l.handle, C.size_t(index), cv, C.size_t(len(value)))
}

func (l *ZorvList) Delete(index int) bool {
	if index < 0 {
		return false
	}
	return C.list_delete(l.handle, C.size_t(index)) != 0
}

func (l *ZorvList) Size() int {
	return int(C.list_size(l.handle))
}

func (l *ZorvList) Get(index int) (string, bool) {
	if index < 0 || index >= l.Size() {
		return "", false
	}
	n := C.list_get(l.handle, C.size_t(index))
	if n == 0 {
		return "", true
	}
	return safeGoString((*C.char)(unsafe.Pointer(C.list_get_out_ptr(l.handle))), n), true
}

func (l *ZorvList) EncodeDelta() []byte {
	n := C.list_encode_delta(l.handle)
	if n == 0 {
		return nil
	}
	return safeGoBytes(C.list_get_out_ptr(l.handle), n)
}

func (l *ZorvList) ApplyDelta(delta []byte) bool {
	if len(delta) == 0 {
		return false
	}
	return C.list_apply_delta(l.handle, (*C.uint8_t)(unsafe.Pointer(&delta[0])), C.size_t(len(delta))) != 0
}

type MarkSet struct {
	handle C.uint32_t
}

func NewMarkSet(clientID uint64) *MarkSet {
	return &MarkSet{handle: C.marks_create(C.uint64_t(clientID))}
}

func (ms *MarkSet) Close() {
	if ms.handle != 0 {
		C.marks_destroy(ms.handle)
		ms.handle = 0
	}
}

func (ms *MarkSet) AddMark(sCID uint64, sClk uint32, eCID uint64, eClk uint32, attr, val string) {
	ca, cv := C.CString(attr), C.CString(val)
	defer C.free(unsafe.Pointer(ca))
	defer C.free(unsafe.Pointer(cv))
	C.marks_add_mark(ms.handle, C.uint64_t(sCID), C.uint32_t(sClk), C.uint64_t(eCID), C.uint32_t(eClk), ca, C.size_t(len(attr)), cv, C.size_t(len(val)))
}

func (ms *MarkSet) RemoveMark(sCID uint64, sClk uint32, eCID uint64, eClk uint32, attr string) {
	ca := C.CString(attr)
	defer C.free(unsafe.Pointer(ca))
	C.marks_remove_mark(ms.handle, C.uint64_t(sCID), C.uint32_t(sClk), C.uint64_t(eCID), C.uint32_t(eClk), ca, C.size_t(len(attr)))
}

func (ms *MarkSet) Encode() []byte {
	n := C.marks_encode(ms.handle)
	if n == 0 {
		return nil
	}
	return safeGoBytes(C.marks_get_out_ptr(ms.handle), n)
}

func (ms *MarkSet) Decode(data []byte) bool {
	if len(data) == 0 {
		return false
	}
	return C.marks_decode(ms.handle, (*C.uint8_t)(unsafe.Pointer(&data[0])), C.size_t(len(data))) != 0
}
