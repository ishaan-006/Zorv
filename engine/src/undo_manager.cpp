#include "undo_manager.hpp"
#include "binary_codec.hpp"

#include <algorithm>
#include <utility>

namespace crdt {

UndoManager::UndoManager(YataDoc& doc) : doc_(doc) {}

Operation UndoManager::local_insert(size_t index, std::string_view text) {
    Operation op = doc_.local_insert(index, text);
    if (!op.text.empty()) {
        UndoGroup group;
        group.segments.push_back(UndoSegment{
            true,
            op.id,
            static_cast<uint32_t>(op.text.size()),
            op.text,
        });
        undo_stack_.push_back(std::move(group));
        redo_stack_.clear();
    }
    return op;
}

std::vector<Operation> UndoManager::local_delete(size_t index, size_t len) {
    if (len == 0) {
        return {};
    }
    std::string deleted_slice;
    std::vector<Operation> dels = doc_.local_delete(index, len, &deleted_slice);
    if (!dels.empty()) {
        UndoGroup group;
        size_t offset = 0;
        for (const auto& d : dels) {
            size_t seg_len = static_cast<size_t>(d.delete_len);
            std::string seg_text = (offset + seg_len <= deleted_slice.size())
                ? deleted_slice.substr(offset, seg_len)
                : std::string{};
            offset += seg_len;
            group.segments.push_back(UndoSegment{
                false,
                d.id,
                d.delete_len,
                std::move(seg_text),
            });
        }
        undo_stack_.push_back(std::move(group));
        redo_stack_.clear();
    }
    return dels;
}

std::vector<Operation> UndoManager::apply_group(
    const UndoGroup& group,
    std::vector<UndoGroup>& opposite_stack
) {
    std::vector<Operation> out;
    UndoGroup opposite;

    for (auto it = group.segments.rbegin(); it != group.segments.rend(); ++it) {
        const UndoSegment& seg = *it;
        if (seg.was_insert) {
            std::vector<std::pair<ItemId, std::string>> deleted_segs;
            auto dels = doc_.delete_by_item_range(seg.id, seg.len, &deleted_segs);
            for (auto& d : dels) {
                out.push_back(std::move(d));
            }
            for (const auto& [did, dtext] : deleted_segs) {
                opposite.segments.push_back(UndoSegment{
                    false,
                    did,
                    static_cast<uint32_t>(dtext.size()),
                    dtext,
                });
            }
        } else {
            if (seg.text.empty()) {
                continue;
            }
            size_t idx = doc_.index_of_item(seg.id).value_or(doc_.get_stats().active_chars);
            Operation ins = doc_.local_insert(idx, seg.text);
            if (!ins.text.empty()) {
                opposite.segments.push_back(UndoSegment{
                    true,
                    ins.id,
                    static_cast<uint32_t>(ins.text.size()),
                    ins.text,
                });
                out.push_back(std::move(ins));
            }
        }
    }

    if (!opposite.segments.empty()) {
        opposite_stack.push_back(std::move(opposite));
    }
    return out;
}

std::vector<Operation> UndoManager::undo() {
    if (undo_stack_.empty()) {
        return {};
    }
    UndoGroup group = std::move(undo_stack_.back());
    undo_stack_.pop_back();
    return apply_group(group, redo_stack_);
}

std::vector<Operation> UndoManager::redo() {
    if (redo_stack_.empty()) {
        return {};
    }
    UndoGroup group = std::move(redo_stack_.back());
    redo_stack_.pop_back();
    return apply_group(group, undo_stack_);
}

bool UndoManager::can_undo() const {
    return !undo_stack_.empty();
}

bool UndoManager::can_redo() const {
    return !redo_stack_.empty();
}

void UndoManager::clear() {
    undo_stack_.clear();
    redo_stack_.clear();
}

std::vector<uint8_t> UndoManager::serialize() const {
    std::vector<uint8_t> out;
    out.push_back(0x5AU);
    out.push_back(0x55U);
    out.push_back(0x01U);

    auto write_stack = [&](const std::vector<UndoGroup>& stack) {
        crdt::codec::write_varint_u64(out, static_cast<uint64_t>(stack.size()));
        for (const auto& group : stack) {
            crdt::codec::write_varint_u64(out, static_cast<uint64_t>(group.segments.size()));
            for (const auto& seg : group.segments) {
                out.push_back(seg.was_insert ? 1U : 0U);
                crdt::codec::write_varint_u64(out, seg.id.client_id);
                crdt::codec::write_varint_u32(out, seg.id.clock);
                crdt::codec::write_varint_u32(out, seg.len);
                crdt::codec::write_varint_u64(out, static_cast<uint64_t>(seg.text.size()));
                const auto* raw = reinterpret_cast<const uint8_t*>(seg.text.data());
                out.insert(out.end(), raw, raw + seg.text.size());
            }
        }
    };

    write_stack(undo_stack_);
    write_stack(redo_stack_);
    return out;
}

bool UndoManager::deserialize(std::span<const uint8_t> data) {
    if (data.size() < 3 || data[0] != 0x5AU || data[1] != 0x55U || data[2] != 0x01U) {
        return false;
    }
    data = data.subspan(3);

    auto read_stack = [&](std::vector<UndoGroup>& stack) -> bool {
        uint64_t gcount = 0;
        if (!crdt::codec::read_varint_u64(data, gcount) || gcount > data.size()) {
            return false;
        }
        stack.reserve(static_cast<size_t>(gcount));
        for (uint64_t i = 0; i < gcount; ++i) {
            uint64_t scount = 0;
            if (!crdt::codec::read_varint_u64(data, scount) || scount > data.size()) {
                return false;
            }
            UndoGroup g;
            g.segments.reserve(static_cast<size_t>(scount));
            for (uint64_t j = 0; j < scount; ++j) {
                if (data.empty()) {
                    return false;
                }
                uint8_t flag = data.front();
                data = data.subspan(1);
                if (flag > 1U) {
                    return false;
                }
                UndoSegment seg;
                seg.was_insert = flag == 1U;
                uint64_t text_len = 0;
                if (!crdt::codec::read_varint_u64(data, seg.id.client_id) ||
                    !crdt::codec::read_varint_u32(data, seg.id.clock) ||
                    !crdt::codec::read_varint_u32(data, seg.len) ||
                    !crdt::codec::read_varint_u64(data, text_len) ||
                    text_len > data.size()) {
                    return false;
                }
                seg.text.assign(reinterpret_cast<const char*>(data.data()), static_cast<size_t>(text_len));
                data = data.subspan(static_cast<size_t>(text_len));
                g.segments.push_back(std::move(seg));
            }
            stack.push_back(std::move(g));
        }
        return true;
    };

    std::vector<UndoGroup> next_undo;
    std::vector<UndoGroup> next_redo;
    if (!read_stack(next_undo) || !read_stack(next_redo) || !data.empty()) {
        return false;
    }
    undo_stack_ = std::move(next_undo);
    redo_stack_ = std::move(next_redo);
    return true;
}

}
