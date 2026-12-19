#pragma once

#include "types.hpp"
#include "yata_doc.hpp"

#include <cstddef>
#include <cstdint>
#include <span>
#include <string>
#include <string_view>
#include <vector>

namespace crdt {

class UndoManager {
public:
    explicit UndoManager(YataDoc& doc);

    Operation local_insert(size_t index, std::string_view text);
    std::vector<Operation> local_delete(size_t index, size_t len);

    std::vector<Operation> undo();
    std::vector<Operation> redo();

    bool can_undo() const;
    bool can_redo() const;
    void clear();

    std::vector<uint8_t> serialize() const;
    bool deserialize(std::span<const uint8_t> data);

private:
    struct UndoSegment {
        bool was_insert = true;
        ItemId id{};
        uint32_t len = 0;
        std::string text;
    };

    struct UndoGroup {
        std::vector<UndoSegment> segments;
    };

    YataDoc& doc_;
    std::vector<UndoGroup> undo_stack_;
    std::vector<UndoGroup> redo_stack_;

    std::vector<Operation> apply_group(const UndoGroup& group, std::vector<UndoGroup>& opposite_stack);
};

}
