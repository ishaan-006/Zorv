#pragma once

#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace crdt {

struct MapEntry {
    std::string key;
    std::string value;
    uint64_t timestamp = 0;
    uint64_t client_id = 0;
    bool deleted = false;

    bool operator==(const MapEntry&) const = default;
};

class ZorvMap {
public:
    explicit ZorvMap(uint64_t client_id = 1) : client_id_(client_id) {}

    uint64_t client_id() const {
        return client_id_;
    }

    MapEntry set(std::string_view key, std::string_view value) {
        ++clock_;
        MapEntry entry{
            std::string(key),
            std::string(value),
            clock_,
            client_id_,
            false,
        };
        entries_[entry.key] = entry;
        return entry;
    }

    MapEntry erase(std::string_view key) {
        ++clock_;
        MapEntry entry{
            std::string(key),
            std::string{},
            clock_,
            client_id_,
            true,
        };
        entries_[entry.key] = entry;
        return entry;
    }

    bool integrate(const MapEntry& remote) {
        if (remote.timestamp > clock_) {
            clock_ = remote.timestamp;
        }
        auto it = entries_.find(remote.key);
        if (it == entries_.end()) {
            entries_.emplace(remote.key, remote);
            return true;
        }
        const MapEntry& cur = it->second;
        if (remote.timestamp > cur.timestamp ||
            (remote.timestamp == cur.timestamp && remote.client_id > cur.client_id)) {
            it->second = remote;
            return true;
        }
        return false;
    }

    std::optional<std::string> get(std::string_view key) const {
        auto it = entries_.find(std::string(key));
        if (it == entries_.end() || it->second.deleted) {
            return std::nullopt;
        }
        return it->second.value;
    }

    bool has(std::string_view key) const {
        auto it = entries_.find(std::string(key));
        return it != entries_.end() && !it->second.deleted;
    }

    std::map<std::string, std::string> active_entries() const {
        std::map<std::string, std::string> out;
        for (const auto& [k, e] : entries_) {
            if (!e.deleted) {
                out.emplace(k, e.value);
            }
        }
        return out;
    }

    std::vector<MapEntry> all_entries() const {
        std::vector<MapEntry> out;
        out.reserve(entries_.size());
        for (const auto& [k, e] : entries_) {
            out.push_back(e);
        }
        return out;
    }

    uint64_t clock() const {
        return clock_;
    }

private:
    uint64_t client_id_ = 1;
    uint64_t clock_ = 0;
    std::map<std::string, MapEntry> entries_;
};

}
