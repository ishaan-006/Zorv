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
            (op.timestamp == cur.timestamp && op.id > cur.id)) {
            it->second = op;
            return true;
        }
        return false;
    }

    std::vector<ResolvedMark> resolve(const YataDoc& doc) const {
        struct Paint {
            size_t start_index;
            size_t end_index;
            const MarkOp* op;
        };
        std::vector<Paint> paints;
        for (const auto& [key, op] : marks_) {
            (void)key;
            auto s = doc.index_of_item(op.start);
            auto e = doc.index_of_item(op.end);
            if (!s.has_value() || !e.has_value()) {
                continue;
            }
            size_t end_pos = doc.is_item_active(op.end) ? (*e + 1) : *e;
            if (*s >= end_pos) {
                continue;
            }
            paints.push_back(Paint{*s, end_pos, &op});
        }
        std::sort(paints.begin(), paints.end(), [](const Paint& a, const Paint& b) {
            if (a.op->timestamp != b.op->timestamp) {
                return a.op->timestamp < b.op->timestamp;
            }
            return a.op->id < b.op->id;
        });

        std::map<std::string, std::vector<ResolvedMark>> by_attr;
        for (const Paint& paint : paints) {
            std::vector<ResolvedMark>& spans = by_attr[paint.op->attr];
            std::vector<ResolvedMark> kept;
            for (const ResolvedMark& span : spans) {
                if (span.end_index <= paint.start_index || span.start_index >= paint.end_index) {
                    kept.push_back(span);
                    continue;
                }
                if (span.start_index < paint.start_index) {
                    kept.push_back(ResolvedMark{span.start_index, paint.start_index, span.attr, span.value});
                }
                if (span.end_index > paint.end_index) {
                    kept.push_back(ResolvedMark{paint.end_index, span.end_index, span.attr, span.value});
                }
            }
            spans = std::move(kept);
            if (!paint.op->active) {
                continue;
            }
            ResolvedMark next{paint.start_index, paint.end_index, paint.op->attr, paint.op->value};
            std::vector<ResolvedMark> merged;
            for (const ResolvedMark& span : spans) {
                if (span.value == next.value && span.end_index == next.start_index) {
                    next.start_index = span.start_index;
                } else if (span.value == next.value && span.start_index == next.end_index) {
                    next.end_index = span.end_index;
                } else {
                    merged.push_back(span);
                }
            }
            merged.push_back(next);
            spans = std::move(merged);
        }

        std::vector<ResolvedMark> out;
        for (auto& [attr, spans] : by_attr) {
            (void)attr;
            out.insert(out.end(), spans.begin(), spans.end());
        }
        std::sort(out.begin(), out.end(), [](const ResolvedMark& a, const ResolvedMark& b) {
            if (a.start_index != b.start_index) {
                return a.start_index < b.start_index;
            }
            if (a.end_index != b.end_index) {
                return a.end_index < b.end_index;
            }
            if (a.attr != b.attr) {
                return a.attr < b.attr;
            }
            return a.value < b.value;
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
