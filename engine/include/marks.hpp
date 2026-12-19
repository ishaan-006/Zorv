#pragma once

#include "types.hpp"
#include "yata_doc.hpp"

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <map>
#include <string>
#include <string_view>
#include <vector>

namespace crdt {

struct MarkOp {
    ItemId id{};
    ItemId start{};
    ItemId end{};
    std::string attr;
    std::string value;
    uint64_t timestamp = 0;
    bool active = true;

    bool operator==(const MarkOp&) const = default;
};

struct ResolvedMark {
    size_t start_index = 0;
    size_t end_index = 0;
    std::string attr;
    std::string value;

    bool operator==(const ResolvedMark&) const = default;
};

class MarkSet {
public:
    explicit MarkSet(uint64_t client_id = 1) : client_id_(client_id) {}

    MarkOp add_mark(ItemId start, ItemId end, std::string_view attr, std::string_view value) {
        ++clock_;
        MarkOp op{
            ItemId{client_id_, next_id_clock_++},
            start,
            end,
            std::string(attr),
            std::string(value),
            clock_,
            true,
        };
        integrate(op);
        return op;
    }

    MarkOp remove_mark(ItemId start, ItemId end, std::string_view attr) {
        ++clock_;
        MarkOp op{
            ItemId{client_id_, next_id_clock_++},
            start,
            end,
            std::string(attr),
            std::string{},
            clock_,
            false,
        };
        integrate(op);
        return op;
    }

    bool integrate(const MarkOp& op) {
        if (op.timestamp > clock_) {
            clock_ = op.timestamp;
        }
        MarkKey key{op.start, op.end, op.attr};
        auto it = marks_.find(key);
        if (it == marks_.end()) {
            marks_.emplace(std::move(key), op);
            return true;
        }
        const MarkOp& cur = it->second;
        if (op.timestamp > cur.timestamp ||
            (op.timestamp == cur.timestamp && op.id.client_id > cur.id.client_id)) {
            it->second = op;
            return true;
        }
        return false;
    }

    std::vector<ResolvedMark> resolve(const YataDoc& doc) const {
        std::vector<ResolvedMark> out;
        for (const auto& [key, op] : marks_) {
            if (!op.active) {
                continue;
            }
            auto s = doc.index_of_item(op.start);
            auto e = doc.index_of_item(op.end);
            if (!s.has_value() || !e.has_value()) {
                continue;
            }
            size_t end_pos = doc.is_item_active(op.end) ? (*e + 1) : *e;
            if (*s >= end_pos) {
                continue;
            }
            out.push_back(ResolvedMark{*s, end_pos, op.attr, op.value});
        }
        std::sort(out.begin(), out.end(), [](const ResolvedMark& a, const ResolvedMark& b) {
            if (a.start_index != b.start_index) {
                return a.start_index < b.start_index;
            }
            if (a.end_index != b.end_index) {
                return a.end_index < b.end_index;
            }
            return a.attr < b.attr;
        });
        return out;
    }

    size_t prune_missing(const YataDoc& doc) {
        size_t removed = 0;
        for (auto it = marks_.begin(); it != marks_.end();) {
            if (!doc.index_of_item(it->second.start).has_value() ||
                !doc.index_of_item(it->second.end).has_value()) {
                it = marks_.erase(it);
                ++removed;
            } else {
                ++it;
            }
        }
        return removed;
    }

    std::vector<MarkOp> all_ops() const {
        std::vector<MarkOp> out;
        out.reserve(marks_.size());
        for (const auto& [k, op] : marks_) {
            out.push_back(op);
        }
        return out;
    }

private:
    struct MarkKey {
        ItemId start{};
        ItemId end{};
        std::string attr;

        auto operator<=>(const MarkKey&) const = default;
    };

    uint64_t client_id_ = 1;
    uint32_t next_id_clock_ = 0;
    uint64_t clock_ = 0;
    std::map<MarkKey, MarkOp> marks_;
};

}
