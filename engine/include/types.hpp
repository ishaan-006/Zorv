#pragma once

#include <compare>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <map>
#include <optional>
#include <string>

namespace crdt {

struct ItemId {
    uint64_t client_id = 0;
    uint32_t clock = 0;

    auto operator<=>(const ItemId&) const = default;
    bool operator==(const ItemId&) const = default;
};

class StateVector {
public:
    void update(uint64_t client_id, uint32_t clock) {
        auto it = clocks_.find(client_id);
        if (it == clocks_.end()) {
            clocks_.emplace(client_id, clock);
        } else if (clock > it->second) {
            it->second = clock;
        }
    }

    bool contains(ItemId id) const {
        auto it = clocks_.find(id.client_id);
        return it != clocks_.end() && id.clock <= it->second;
    }

    std::optional<uint32_t> get(uint64_t client_id) const {
        auto it = clocks_.find(client_id);
        if (it == clocks_.end()) {
            return std::nullopt;
        }
        return it->second;
    }

    uint32_t next_clock(uint64_t client_id) const {
        auto it = clocks_.find(client_id);
        if (it == clocks_.end()) {
            return 0;
        }
        if (it->second == std::numeric_limits<uint32_t>::max()) {
            return it->second;
        }
        return it->second + 1;
    }

    const std::map<uint64_t, uint32_t>& entries() const {
        return clocks_;
    }

    bool empty() const {
        return clocks_.empty();
    }

    size_t size() const {
        return clocks_.size();
    }

    bool operator==(const StateVector&) const = default;

private:
    std::map<uint64_t, uint32_t> clocks_;
};

struct Operation {
    enum class Kind : uint8_t {
        Insert = 0,
        Delete = 1,
    };

    Kind kind = Kind::Insert;
    ItemId id{};
    std::optional<ItemId> left_origin;
    std::optional<ItemId> right_origin;
    std::string text;
    uint32_t delete_len = 0;

    bool operator==(const Operation&) const = default;
};

struct DocStats {
    size_t active_chars = 0;
    size_t tombstone_chars = 0;
    size_t block_count = 0;
    size_t pending_ops = 0;
};

}
