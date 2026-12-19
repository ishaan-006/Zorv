#include "binary_codec.hpp"
#include "marks.hpp"
#include "types.hpp"
#include "undo_manager.hpp"
#include "yata_doc.hpp"
#include "zorv_list.hpp"
#include "zorv_map.hpp"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#else
#define EMSCRIPTEN_KEEPALIVE
#endif

#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace {

struct DocHandle {
    explicit DocHandle(uint64_t client_id) : doc(client_id), undo(doc) {}

    crdt::YataDoc doc;
    crdt::UndoManager undo;
    std::vector<uint8_t> out_buf;
    std::string text_buf;
};

struct MapHandle {
    explicit MapHandle(uint64_t client_id) : map(client_id) {}
    crdt::ZorvMap map;
    std::vector<uint8_t> out_buf;
};

struct ListHandle {
    explicit ListHandle(uint64_t client_id) : list(client_id) {}
    crdt::ZorvList list;
    std::vector<uint8_t> out_buf;
};

struct MarksHandle {
    explicit MarksHandle(uint64_t client_id) : marks(client_id) {}
    crdt::MarkSet marks;
    std::vector<uint8_t> out_buf;
};

std::mutex& handle_mutex() {
    static std::mutex mu;
    return mu;
}

template <typename T>
std::unordered_map<uint32_t, T*>& typed_table() {
    static std::unordered_map<uint32_t, T*> table;
    return table;
}

uint32_t& next_handle_id() {
    static uint32_t next_id = 1;
    return next_id;
}

template <typename T>
uint32_t register_handle(T* ptr) {
    std::lock_guard<std::mutex> lock(handle_mutex());
    auto& table = typed_table<T>();
    uint32_t& next_id = next_handle_id();
    uint32_t id = next_id++;
    while (id == 0 || table.find(id) != table.end()) {
        id = next_id++;
    }
    table.emplace(id, ptr);
    return id;
}

template <typename T>
T* lookup_handle(uint32_t handle) {
    if (handle == 0) {
        return nullptr;
    }
    std::lock_guard<std::mutex> lock(handle_mutex());
    auto& table = typed_table<T>();
    auto it = table.find(handle);
    return it == table.end() ? nullptr : it->second;
}

template <typename T>
void release_handle(uint32_t handle) {
    T* ptr = nullptr;
    {
        std::lock_guard<std::mutex> lock(handle_mutex());
        auto& table = typed_table<T>();
        auto it = table.find(handle);
        if (it != table.end()) {
            ptr = it->second;
            table.erase(it);
        }
    }
    delete ptr;
}

DocHandle* from_handle(uint32_t handle) {
    return lookup_handle<DocHandle>(handle);
}

bool read_u8(std::span<const uint8_t>& input, uint8_t& out) {
    if (input.empty()) {
        return false;
    }
    out = input.front();
    input = input.subspan(1);
    return true;
}

bool read_item_id(std::span<const uint8_t>& input, crdt::ItemId& out) {
    return crdt::codec::read_varint_u64(input, out.client_id) &&
           crdt::codec::read_varint_u32(input, out.clock);
}

bool read_insert_op(std::span<const uint8_t>& input, crdt::Operation& op) {
    uint8_t flags = 0;
    if (!read_u8(input, flags)) {
        return false;
    }
    if ((flags & ~0x06U) != 0) {
        return false;
    }
    op.kind = crdt::Operation::Kind::Insert;
    if (!read_item_id(input, op.id)) {
        return false;
    }
    if ((flags & 0x02U) != 0) {
        crdt::ItemId left{};
        if (!read_item_id(input, left)) {
            return false;
        }
        op.left_origin = left;
    } else {
        op.left_origin.reset();
    }
    if ((flags & 0x04U) != 0) {
        crdt::ItemId right{};
        if (!read_item_id(input, right)) {
            return false;
        }
        op.right_origin = right;
    } else {
        op.right_origin.reset();
    }
    uint64_t text_len = 0;
    if (!crdt::codec::read_varint_u64(input, text_len) || text_len > input.size()) {
        return false;
    }
    const size_t n = static_cast<size_t>(text_len);
    op.text.assign(reinterpret_cast<const char*>(input.data()), n);
    input = input.subspan(n);
    op.delete_len = 0;
    return true;
}

void write_delta_from_ops(
    std::vector<uint8_t>& out,
    const std::vector<crdt::Operation>& inserts,
    const std::vector<crdt::Operation>& deletes
) {
    out.clear();
    crdt::codec::write_varint_u64(out, static_cast<uint64_t>(inserts.size()));
    for (const auto& op : inserts) {
        std::vector<uint8_t> encoded = crdt::codec::encode_operation(op);
        out.insert(out.end(), encoded.begin(), encoded.end());
    }
    crdt::codec::write_varint_u64(out, static_cast<uint64_t>(deletes.size()));
    for (const auto& del : deletes) {
        crdt::codec::write_varint_u64(out, del.id.client_id);
        crdt::codec::write_varint_u32(out, del.id.clock);
        crdt::codec::write_varint_u32(out, del.delete_len);
    }
}

}

extern "C" {

EMSCRIPTEN_KEEPALIVE
void* doc_alloc(size_t bytes) {
    return std::malloc(bytes == 0 ? 1 : bytes);
}

EMSCRIPTEN_KEEPALIVE
void doc_free(void* ptr) {
    std::free(ptr);
}

EMSCRIPTEN_KEEPALIVE
uint32_t doc_create(uint64_t client_id) {
    return register_handle(new DocHandle(client_id));
}

EMSCRIPTEN_KEEPALIVE
void doc_destroy(uint32_t handle) {
    release_handle<DocHandle>(handle);
}

EMSCRIPTEN_KEEPALIVE
size_t doc_local_insert(uint32_t handle, size_t index, const char* utf8, size_t len) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr) {
        return 0;
    }
    if (len == 0 || utf8 == nullptr) {
        h->out_buf.clear();
        return 0;
    }
    crdt::Operation op = h->undo.local_insert(index, std::string_view(utf8, len));
    std::vector<crdt::Operation> inserts;
    inserts.push_back(std::move(op));
    std::vector<crdt::Operation> deletes;
    write_delta_from_ops(h->out_buf, inserts, deletes);
    return h->out_buf.size();
}

EMSCRIPTEN_KEEPALIVE
size_t doc_local_delete(uint32_t handle, size_t index, size_t len) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr) {
        return 0;
    }
    std::vector<crdt::Operation> deletes = h->undo.local_delete(index, len);
    if (deletes.empty()) {
        h->out_buf.clear();
        return 0;
    }
    std::vector<crdt::Operation> inserts;
    write_delta_from_ops(h->out_buf, inserts, deletes);
    return h->out_buf.size();
}

EMSCRIPTEN_KEEPALIVE
size_t doc_get_state_vector(uint32_t handle) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr) {
        return 0;
    }
    h->out_buf = crdt::codec::encode_state_vector(h->doc.get_state_vector());
    return h->out_buf.size();
}

EMSCRIPTEN_KEEPALIVE
size_t doc_encode_delta(uint32_t handle, const uint8_t* remote_sv, size_t sv_len) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr) {
        return 0;
    }
    crdt::StateVector sv;
    if (sv_len > 0) {
        if (remote_sv == nullptr) {
            h->out_buf.clear();
            return 0;
        }
        auto decoded = crdt::codec::decode_state_vector(std::span<const uint8_t>(remote_sv, sv_len));
        if (!decoded.has_value()) {
            h->out_buf.clear();
            return 0;
        }
        sv = std::move(*decoded);
    }
    h->out_buf = crdt::codec::encode_delta(h->doc, sv);
    return h->out_buf.size();
}

EMSCRIPTEN_KEEPALIVE
uint32_t doc_apply_delta(uint32_t handle, const uint8_t* data, size_t len) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr || data == nullptr || len == 0) {
        return 0;
    }
    std::span<const uint8_t> input(data, len);

    uint64_t insert_count = 0;
    if (!crdt::codec::read_varint_u64(input, insert_count) || insert_count > input.size()) {
        return 0;
    }
    std::vector<crdt::Operation> inserts;
    inserts.reserve(static_cast<size_t>(insert_count));
    for (uint64_t i = 0; i < insert_count; ++i) {
        crdt::Operation op;
        if (!read_insert_op(input, op)) {
            return 0;
        }
        inserts.push_back(std::move(op));
    }

    uint64_t delete_count = 0;
    if (!crdt::codec::read_varint_u64(input, delete_count) || delete_count > input.size()) {
        return 0;
    }
    std::vector<crdt::Operation> deletes;
    deletes.reserve(static_cast<size_t>(delete_count));
    for (uint64_t i = 0; i < delete_count; ++i) {
        crdt::Operation op;
        op.kind = crdt::Operation::Kind::Delete;
        if (!crdt::codec::read_varint_u64(input, op.id.client_id) ||
            !crdt::codec::read_varint_u32(input, op.id.clock) ||
            !crdt::codec::read_varint_u32(input, op.delete_len)) {
            return 0;
        }
        deletes.push_back(std::move(op));
    }

    if (!input.empty()) {
        return 0;
    }

    uint32_t integrated = 0;
    for (const auto& op : inserts) {
        if (h->doc.integrate(op)) {
            ++integrated;
        }
    }
    for (const auto& del : deletes) {
        if (h->doc.integrate(del)) {
            ++integrated;
        }
    }
    return integrated;
}

EMSCRIPTEN_KEEPALIVE
const uint8_t* doc_get_out_ptr(uint32_t handle) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr) {
        return nullptr;
    }
    return h->out_buf.data();
}

EMSCRIPTEN_KEEPALIVE
size_t doc_get_text(uint32_t handle) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr) {
        return 0;
    }
    h->text_buf = h->doc.get_text();
    return h->text_buf.size();
}

EMSCRIPTEN_KEEPALIVE
const char* doc_get_text_ptr(uint32_t handle) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr) {
        return nullptr;
    }
    return h->text_buf.data();
}

EMSCRIPTEN_KEEPALIVE
void doc_get_stats(uint32_t handle, uint32_t* out_stats_6) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr || out_stats_6 == nullptr) {
        return;
    }
    crdt::DocStats stats = h->doc.get_stats();
    std::vector<uint8_t> full_delta = crdt::codec::encode_delta(h->doc, crdt::StateVector{});
    out_stats_6[0] = static_cast<uint32_t>(stats.active_chars);
    out_stats_6[1] = static_cast<uint32_t>(stats.tombstone_chars);
    out_stats_6[2] = static_cast<uint32_t>(stats.block_count);
    out_stats_6[3] = static_cast<uint32_t>(stats.pending_ops);
    out_stats_6[4] = static_cast<uint32_t>(stats.active_chars + stats.tombstone_chars);
    out_stats_6[5] = static_cast<uint32_t>(full_delta.size());
}

EMSCRIPTEN_KEEPALIVE
size_t doc_undo(uint32_t handle) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr) {
        return 0;
    }
    std::vector<crdt::Operation> ops = h->undo.undo();
    if (ops.empty()) {
        h->out_buf.clear();
        return 0;
    }
    std::vector<crdt::Operation> inserts;
    std::vector<crdt::Operation> deletes;
    for (auto& op : ops) {
        if (op.kind == crdt::Operation::Kind::Insert) {
            inserts.push_back(std::move(op));
        } else {
            deletes.push_back(std::move(op));
        }
    }
    write_delta_from_ops(h->out_buf, inserts, deletes);
    return h->out_buf.size();
}

EMSCRIPTEN_KEEPALIVE
size_t doc_redo(uint32_t handle) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr) {
        return 0;
    }
    std::vector<crdt::Operation> ops = h->undo.redo();
    if (ops.empty()) {
        h->out_buf.clear();
        return 0;
    }
    std::vector<crdt::Operation> inserts;
    std::vector<crdt::Operation> deletes;
    for (auto& op : ops) {
        if (op.kind == crdt::Operation::Kind::Insert) {
            inserts.push_back(std::move(op));
        } else {
            deletes.push_back(std::move(op));
        }
    }
    write_delta_from_ops(h->out_buf, inserts, deletes);
    return h->out_buf.size();
}

EMSCRIPTEN_KEEPALIVE
uint32_t doc_can_undo(uint32_t handle) {
    DocHandle* h = from_handle(handle);
    return (h != nullptr && h->undo.can_undo()) ? 1U : 0U;
}

EMSCRIPTEN_KEEPALIVE
uint32_t doc_can_redo(uint32_t handle) {
    DocHandle* h = from_handle(handle);
    return (h != nullptr && h->undo.can_redo()) ? 1U : 0U;
}

EMSCRIPTEN_KEEPALIVE
size_t doc_compact_snapshot(uint32_t handle) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr) {
        return 0;
    }
    h->out_buf = h->doc.compact_snapshot();
    return h->out_buf.size();
}

EMSCRIPTEN_KEEPALIVE
uint32_t doc_apply_compact_snapshot(uint32_t handle, const uint8_t* data, size_t len) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr || data == nullptr || len == 0) {
        return 0;
    }
    return h->doc.apply_compact_snapshot(std::span<const uint8_t>(data, len)) ? 1U : 0U;
}

EMSCRIPTEN_KEEPALIVE
size_t doc_compact_snapshot_at(uint32_t handle, const uint8_t* frontier_sv, size_t sv_len) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr) {
        return 0;
    }
    crdt::StateVector sv;
    if (sv_len > 0) {
        if (frontier_sv == nullptr) {
            h->out_buf.clear();
            return 0;
        }
        auto decoded = crdt::codec::decode_state_vector(std::span<const uint8_t>(frontier_sv, sv_len));
        if (!decoded.has_value()) {
            h->out_buf.clear();
            return 0;
        }
        sv = std::move(*decoded);
    }
    h->out_buf = h->doc.compact_snapshot_at(sv);
    return h->out_buf.size();
}

EMSCRIPTEN_KEEPALIVE
size_t doc_undo_serialize(uint32_t handle) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr) {
        return 0;
    }
    h->out_buf = h->undo.serialize();
    return h->out_buf.size();
}

EMSCRIPTEN_KEEPALIVE
uint32_t doc_undo_deserialize(uint32_t handle, const uint8_t* data, size_t len) {
    DocHandle* h = from_handle(handle);
    if (h == nullptr || data == nullptr || len == 0) {
        return 0;
    }
    return h->undo.deserialize(std::span<const uint8_t>(data, len)) ? 1U : 0U;
}

EMSCRIPTEN_KEEPALIVE
uint32_t map_create(uint64_t client_id) {
    return register_handle(new MapHandle(client_id));
}

EMSCRIPTEN_KEEPALIVE
void map_destroy(uint32_t handle) {
    release_handle<MapHandle>(handle);
}

EMSCRIPTEN_KEEPALIVE
void map_set(uint32_t handle, const char* key, size_t key_len, const char* val, size_t val_len) {
    MapHandle* h = lookup_handle<MapHandle>(handle);
    if (h == nullptr || key == nullptr) {
        return;
    }
    std::string_view k(key, key_len);
    std::string_view v = val != nullptr ? std::string_view(val, val_len) : std::string_view{};
    h->map.set(k, v);
}

EMSCRIPTEN_KEEPALIVE
uint32_t map_has(uint32_t handle, const char* key, size_t key_len) {
    MapHandle* h = lookup_handle<MapHandle>(handle);
    if (h == nullptr || key == nullptr) {
        return 0;
    }
    return h->map.has(std::string_view(key, key_len)) ? 1U : 0U;
}

EMSCRIPTEN_KEEPALIVE
size_t map_get(uint32_t handle, const char* key, size_t key_len) {
    MapHandle* h = lookup_handle<MapHandle>(handle);
    if (h == nullptr || key == nullptr) {
        return 0;
    }
    auto val = h->map.get(std::string_view(key, key_len));
    if (!val.has_value()) {
        h->out_buf.clear();
        return 0;
    }
    h->out_buf.assign(val->begin(), val->end());
    return h->out_buf.size();
}

EMSCRIPTEN_KEEPALIVE
void map_delete(uint32_t handle, const char* key, size_t key_len) {
    MapHandle* h = lookup_handle<MapHandle>(handle);
    if (h == nullptr || key == nullptr) {
        return;
    }
    h->map.erase(std::string_view(key, key_len));
}

EMSCRIPTEN_KEEPALIVE
size_t map_encode_delta(uint32_t handle) {
    MapHandle* h = lookup_handle<MapHandle>(handle);
    if (h == nullptr) {
        return 0;
    }
    h->out_buf = crdt::codec::encode_map_delta(h->map);
    return h->out_buf.size();
}

EMSCRIPTEN_KEEPALIVE
uint32_t map_apply_delta(uint32_t handle, const uint8_t* data, size_t len) {
    MapHandle* h = lookup_handle<MapHandle>(handle);
    if (h == nullptr || data == nullptr || len == 0) {
        return 0;
    }
    return crdt::codec::apply_map_delta(h->map, std::span<const uint8_t>(data, len)) ? 1U : 0U;
}

EMSCRIPTEN_KEEPALIVE
const uint8_t* map_get_out_ptr(uint32_t handle) {
    MapHandle* h = lookup_handle<MapHandle>(handle);
    return h == nullptr ? nullptr : h->out_buf.data();
}

EMSCRIPTEN_KEEPALIVE
uint32_t list_create(uint64_t client_id) {
    return register_handle(new ListHandle(client_id));
}

EMSCRIPTEN_KEEPALIVE
void list_destroy(uint32_t handle) {
    release_handle<ListHandle>(handle);
}

EMSCRIPTEN_KEEPALIVE
void list_insert(uint32_t handle, size_t index, const char* val, size_t val_len) {
    ListHandle* h = lookup_handle<ListHandle>(handle);
    if (h == nullptr) {
        return;
    }
    std::string_view v = val != nullptr ? std::string_view(val, val_len) : std::string_view{};
    h->list.insert(index, v);
}

EMSCRIPTEN_KEEPALIVE
uint32_t list_delete(uint32_t handle, size_t index) {
    ListHandle* h = lookup_handle<ListHandle>(handle);
    if (h == nullptr) {
        return 0;
    }
    return h->list.erase(index).has_value() ? 1U : 0U;
}

EMSCRIPTEN_KEEPALIVE
size_t list_size(uint32_t handle) {
    ListHandle* h = lookup_handle<ListHandle>(handle);
    return h == nullptr ? 0 : h->list.size();
}

EMSCRIPTEN_KEEPALIVE
size_t list_get(uint32_t handle, size_t index) {
    ListHandle* h = lookup_handle<ListHandle>(handle);
    if (h == nullptr) {
        return 0;
    }
    auto val = h->list.get(index);
    if (!val.has_value()) {
        h->out_buf.clear();
        return 0;
    }
    h->out_buf.assign(val->begin(), val->end());
    return h->out_buf.size();
}

EMSCRIPTEN_KEEPALIVE
size_t list_encode_delta(uint32_t handle) {
    ListHandle* h = lookup_handle<ListHandle>(handle);
    if (h == nullptr) {
        return 0;
    }
    h->out_buf = crdt::codec::encode_list_delta(h->list);
    return h->out_buf.size();
}

EMSCRIPTEN_KEEPALIVE
uint32_t list_apply_delta(uint32_t handle, const uint8_t* data, size_t len) {
    ListHandle* h = lookup_handle<ListHandle>(handle);
    if (h == nullptr || data == nullptr || len == 0) {
        return 0;
    }
    return crdt::codec::apply_list_delta(h->list, std::span<const uint8_t>(data, len)) ? 1U : 0U;
}

EMSCRIPTEN_KEEPALIVE
const uint8_t* list_get_out_ptr(uint32_t handle) {
    ListHandle* h = lookup_handle<ListHandle>(handle);
    return h == nullptr ? nullptr : h->out_buf.data();
}

EMSCRIPTEN_KEEPALIVE
uint32_t marks_create(uint64_t client_id) {
    return register_handle(new MarksHandle(client_id));
}

EMSCRIPTEN_KEEPALIVE
void marks_destroy(uint32_t handle) {
    release_handle<MarksHandle>(handle);
}

EMSCRIPTEN_KEEPALIVE
void marks_add_mark(
    uint32_t handle,
    uint64_t start_cid,
    uint32_t start_clk,
    uint64_t end_cid,
    uint32_t end_clk,
    const char* attr,
    size_t attr_len,
    const char* val,
    size_t val_len
) {
    MarksHandle* h = lookup_handle<MarksHandle>(handle);
    if (h == nullptr || attr == nullptr) {
        return;
    }
    std::string_view a(attr, attr_len);
    std::string_view v = val != nullptr ? std::string_view(val, val_len) : std::string_view{};
    h->marks.add_mark(crdt::ItemId{start_cid, start_clk}, crdt::ItemId{end_cid, end_clk}, a, v);
}

EMSCRIPTEN_KEEPALIVE
void marks_remove_mark(
    uint32_t handle,
    uint64_t start_cid,
    uint32_t start_clk,
    uint64_t end_cid,
    uint32_t end_clk,
    const char* attr,
    size_t attr_len
) {
    MarksHandle* h = lookup_handle<MarksHandle>(handle);
    if (h == nullptr || attr == nullptr) {
        return;
    }
    h->marks.remove_mark(
        crdt::ItemId{start_cid, start_clk},
        crdt::ItemId{end_cid, end_clk},
        std::string_view(attr, attr_len)
    );
}

EMSCRIPTEN_KEEPALIVE
size_t marks_get_marks_at(uint32_t handle, uint32_t doc_handle, size_t index) {
    MarksHandle* h = lookup_handle<MarksHandle>(handle);
    DocHandle* dh = from_handle(doc_handle);
    if (h == nullptr || dh == nullptr) {
        return 0;
    }
    auto resolved = h->marks.resolve(dh->doc);
    std::vector<crdt::ResolvedMark> matching;
    for (const auto& m : resolved) {
        if (m.start_index <= index && index < m.end_index) {
            matching.push_back(m);
        }
    }
    h->out_buf.clear();
    crdt::codec::write_varint_u64(h->out_buf, static_cast<uint64_t>(matching.size()));
    for (const auto& m : matching) {
        crdt::codec::write_varint_u64(h->out_buf, static_cast<uint64_t>(m.start_index));
        crdt::codec::write_varint_u64(h->out_buf, static_cast<uint64_t>(m.end_index));
        crdt::codec::write_varint_u64(h->out_buf, static_cast<uint64_t>(m.attr.size()));
        h->out_buf.insert(h->out_buf.end(), m.attr.begin(), m.attr.end());
        crdt::codec::write_varint_u64(h->out_buf, static_cast<uint64_t>(m.value.size()));
        h->out_buf.insert(h->out_buf.end(), m.value.begin(), m.value.end());
    }
    return h->out_buf.size();
}

EMSCRIPTEN_KEEPALIVE
size_t marks_encode(uint32_t handle) {
    MarksHandle* h = lookup_handle<MarksHandle>(handle);
    if (h == nullptr) {
        return 0;
    }
    h->out_buf = crdt::codec::encode_marks_delta(h->marks);
    return h->out_buf.size();
}

EMSCRIPTEN_KEEPALIVE
uint32_t marks_decode(uint32_t handle, const uint8_t* data, size_t len) {
    MarksHandle* h = lookup_handle<MarksHandle>(handle);
    if (h == nullptr || data == nullptr || len == 0) {
        return 0;
    }
    return crdt::codec::apply_marks_delta(h->marks, std::span<const uint8_t>(data, len)) ? 1U : 0U;
}

EMSCRIPTEN_KEEPALIVE
const uint8_t* marks_get_out_ptr(uint32_t handle) {
    MarksHandle* h = lookup_handle<MarksHandle>(handle);
    return h == nullptr ? nullptr : h->out_buf.data();
}

}
