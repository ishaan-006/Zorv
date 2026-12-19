#pragma once

#include "types.hpp"

#include <cstddef>
#include <cstdint>
#include <deque>
#include <map>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace crdt {

class YataDoc {
public:
    explicit YataDoc(uint64_t client_id = 1);
    ~YataDoc();

    YataDoc(const YataDoc&) = delete;
    YataDoc& operator=(const YataDoc&) = delete;
    YataDoc(YataDoc&&) = delete;
    YataDoc& operator=(YataDoc&&) = delete;

    uint64_t client_id() const {
        return client_id_;
    }

    Operation local_insert(size_t index, std::string_view text);
    std::vector<Operation> local_delete(size_t index, size_t len);
    std::vector<Operation> local_delete(size_t index, size_t len, std::string* deleted_text);
    bool integrate(const Operation& op);

    std::string get_text() const;
    StateVector get_state_vector() const;
    DocStats get_stats() const;

    std::vector<Operation> collect_missing_inserts(const StateVector& remote_sv) const;
    std::vector<Operation> collect_deletes() const;

    std::optional<size_t> index_of_item(ItemId id) const;
    bool is_item_active(ItemId id) const;
    std::vector<Operation> delete_by_item_range(
        ItemId start,
        uint32_t len,
        std::vector<std::pair<ItemId, std::string>>* deleted_segments = nullptr
    );
    std::vector<uint8_t> compact_snapshot() const;
    std::vector<uint8_t> compact_snapshot(const StateVector& frontier) const;
    std::vector<uint8_t> compact_snapshot_at(const StateVector& safe_frontier) const;
    bool apply_compact_snapshot(std::span<const uint8_t> data);

private:
    struct LeafNode;
    struct InternalNode;

    struct Block {
        ItemId id{};
        std::optional<ItemId> left_origin;
        std::optional<ItemId> right_origin;
        std::string text;
        bool is_deleted = false;
        LeafNode* leaf = nullptr;
        size_t leaf_idx = 0;
        Block* parent_blk = nullptr;
        bool side_left = false;
        std::vector<Block*> left_children;
        std::vector<Block*> right_children;

        ItemId end_id() const {
            return ItemId{id.client_id, id.clock + static_cast<uint32_t>(text.size() - 1)};
        }

        size_t active_len() const {
            return is_deleted ? 0 : text.size();
        }
    };

    struct TreeNode {
        bool is_leaf = true;
        InternalNode* parent = nullptr;
        virtual ~TreeNode() = default;
    };

    struct LeafNode final : TreeNode {
        LeafNode* prev = nullptr;
        LeafNode* next = nullptr;
        std::vector<Block*> blocks;
        size_t active_chars = 0;

        LeafNode() {
            is_leaf = true;
        }
    };

    struct InternalNode final : TreeNode {
        std::vector<TreeNode*> children;
        std::vector<size_t> block_counts;
        std::vector<size_t> active_chars;

        InternalNode() {
            is_leaf = false;
        }
    };

    static constexpr size_t kMaxLeafEntries = 64;
    static constexpr size_t kMaxChildren = 64;

    uint64_t client_id_ = 1;
    uint32_t next_local_clock_ = 0;

    std::deque<Block> blocks_pool_;
    std::vector<std::unique_ptr<TreeNode>> nodes_pool_;
    TreeNode* root_ = nullptr;
    LeafNode* head_leaf_ = nullptr;
    std::vector<Block*> root_children_;
    size_t total_blocks_ = 0;
    size_t total_active_chars_ = 0;
    size_t total_tombstone_chars_ = 0;

    std::unordered_map<uint64_t, std::map<uint32_t, Block*>> client_blocks_;
    StateVector state_vector_;

    std::unordered_map<uint64_t, std::map<uint32_t, std::vector<Operation>>> pending_by_dep_;
    size_t pending_count_ = 0;

    Block* allocate_block(ItemId id, std::optional<ItemId> left_origin, std::optional<ItemId> right_origin, std::string text, bool is_deleted);
    LeafNode* allocate_leaf();
    InternalNode* allocate_internal();

    std::pair<Block*, size_t> find_by_active_index(size_t index) const;
    std::pair<Block*, size_t> find_block_at(ItemId id) const;
    bool has_id(ItemId id) const;
    std::optional<uint32_t> first_missing_clock(uint64_t client_id, uint32_t start, uint32_t end) const;

    Block* first_block() const;
    Block* prev_block(const Block* b) const;
    Block* next_block(const Block* b) const;
    static Block* leftmost_descendant(Block* b);
    static Block* rightmost_descendant(Block* b);
    static bool is_descendant(const Block* candidate, const Block* ancestor);

    void add_tree_delta(TreeNode* node, int64_t block_delta, int64_t active_delta);
    void insert_block_after(Block* prev, Block* new_blk);
    void insert_into_parent(TreeNode* left_child, TreeNode* right_child, size_t right_blocks, size_t right_active);
    Block* split_block(Block* b, size_t offset);
    void mark_block_deleted(Block* b);
    void advance_state_vector(uint64_t client_id);

    bool try_integrate_single(const Operation& op, std::vector<std::pair<uint64_t, std::pair<uint32_t, uint32_t>>>& newly_added);
    bool integrate_insert(const Operation& op, std::vector<std::pair<uint64_t, std::pair<uint32_t, uint32_t>>>& newly_added);
    bool integrate_delete(const Operation& op);
    void queue_pending(ItemId missing_dep, Operation op);
    void drain_ready_pending(uint64_t client_id, uint32_t start, uint32_t end, std::deque<Operation>& worklist);
};

}
