#include "yata_doc.hpp"
#include "binary_codec.hpp"

#include <algorithm>
#include <limits>
#include <utility>

namespace crdt {

YataDoc::YataDoc(uint64_t client_id) : client_id_(client_id) {
    LeafNode* leaf = allocate_leaf();
    root_ = leaf;
    head_leaf_ = leaf;
}

YataDoc::~YataDoc() = default;

YataDoc::Block* YataDoc::allocate_block(
    ItemId id,
    std::optional<ItemId> left_origin,
    std::optional<ItemId> right_origin,
    std::string text,
    bool is_deleted
) {
    blocks_pool_.push_back(Block{
        id,
        left_origin,
        right_origin,
        std::move(text),
        is_deleted,
        nullptr,
        0,
        nullptr,
        false,
        {},
        {},
    });
    return &blocks_pool_.back();
}

YataDoc::LeafNode* YataDoc::allocate_leaf() {
    auto node = std::make_unique<LeafNode>();
    LeafNode* ptr = node.get();
    nodes_pool_.push_back(std::move(node));
    return ptr;
}

YataDoc::InternalNode* YataDoc::allocate_internal() {
    auto node = std::make_unique<InternalNode>();
    InternalNode* ptr = node.get();
    nodes_pool_.push_back(std::move(node));
    return ptr;
}

std::pair<YataDoc::Block*, size_t> YataDoc::find_by_active_index(size_t index) const {
    if (index >= total_active_chars_) {
        return {nullptr, 0};
    }
    const TreeNode* cur = root_;
    size_t remaining = index;
    while (!cur->is_leaf) {
        const auto* internal = static_cast<const InternalNode*>(cur);
        size_t chosen = 0;
        for (size_t i = 0; i < internal->children.size(); ++i) {
            if (remaining < internal->active_chars[i]) {
                chosen = i;
                break;
            }
            remaining -= internal->active_chars[i];
        }
        cur = internal->children[chosen];
    }
    const auto* leaf = static_cast<const LeafNode*>(cur);
    for (Block* b : leaf->blocks) {
        size_t ac = b->active_len();
        if (remaining < ac) {
            return {b, remaining};
        }
        remaining -= ac;
    }
    return {nullptr, 0};
}

std::pair<YataDoc::Block*, size_t> YataDoc::find_block_at(ItemId id) const {
    auto client_it = client_blocks_.find(id.client_id);
    if (client_it == client_blocks_.end()) {
        return {nullptr, 0};
    }
    const auto& map = client_it->second;
    auto it = map.upper_bound(id.clock);
    if (it == map.begin()) {
        return {nullptr, 0};
    }
    --it;
    Block* b = it->second;
    uint32_t offset = id.clock - b->id.clock;
    if (offset >= b->text.size()) {
        return {nullptr, 0};
    }
    return {b, static_cast<size_t>(offset)};
}

bool YataDoc::has_id(ItemId id) const {
    return find_block_at(id).first != nullptr;
}

std::optional<uint32_t> YataDoc::first_missing_clock(uint64_t client_id, uint32_t start, uint32_t end) const {
    auto client_it = client_blocks_.find(client_id);
    if (client_it == client_blocks_.end()) {
        return start;
    }
    const auto& map = client_it->second;
    uint32_t cur = start;
    auto it = map.upper_bound(cur);
    if (it != map.begin()) {
        auto prev = std::prev(it);
        uint32_t prev_end = prev->second->id.clock + static_cast<uint32_t>(prev->second->text.size());
        if (prev_end > cur) {
            cur = prev_end;
        }
    }
    while (cur < end && it != map.end()) {
        if (it->first > cur) {
            return cur;
        }
        uint32_t blk_end = it->second->id.clock + static_cast<uint32_t>(it->second->text.size());
        if (blk_end > cur) {
            cur = blk_end;
        }
        ++it;
    }
    if (cur < end) {
        return cur;
    }
    return std::nullopt;
}

YataDoc::Block* YataDoc::first_block() const {
    LeafNode* leaf = head_leaf_;
    while (leaf != nullptr) {
        if (!leaf->blocks.empty()) {
            return leaf->blocks.front();
        }
        leaf = leaf->next;
    }
    return nullptr;
}

YataDoc::Block* YataDoc::prev_block(const Block* b) const {
    if (b == nullptr) {
        return nullptr;
    }
    if (b->leaf_idx > 0) {
        return b->leaf->blocks[b->leaf_idx - 1];
    }
    LeafNode* pl = b->leaf->prev;
    while (pl != nullptr) {
        if (!pl->blocks.empty()) {
            return pl->blocks.back();
        }
        pl = pl->prev;
    }
    return nullptr;
}

YataDoc::Block* YataDoc::next_block(const Block* b) const {
    if (b == nullptr) {
        return nullptr;
    }
    const LeafNode* leaf = b->leaf;
    if (b->leaf_idx + 1 < leaf->blocks.size()) {
        return leaf->blocks[b->leaf_idx + 1];
    }
    LeafNode* next_leaf = leaf->next;
    while (next_leaf != nullptr) {
        if (!next_leaf->blocks.empty()) {
            return next_leaf->blocks.front();
        }
        next_leaf = next_leaf->next;
    }
    return nullptr;
}

YataDoc::Block* YataDoc::leftmost_descendant(Block* b) {
    while (!b->left_children.empty()) {
        b = b->left_children.front();
    }
    return b;
}

YataDoc::Block* YataDoc::rightmost_descendant(Block* b) {
    while (!b->right_children.empty()) {
        b = b->right_children.back();
    }
    return b;
}

bool YataDoc::is_descendant(const Block* candidate, const Block* ancestor) {
    const Block* cur = candidate;
    while (cur != nullptr) {
        if (cur == ancestor) {
            return true;
        }
        cur = cur->parent_blk;
    }
    return false;
}

void YataDoc::add_tree_delta(TreeNode* node, int64_t block_delta, int64_t active_delta) {
    if (node->is_leaf) {
        auto* leaf = static_cast<LeafNode*>(node);
        leaf->active_chars = static_cast<size_t>(static_cast<int64_t>(leaf->active_chars) + active_delta);
    }
    TreeNode* cur = node;
    while (cur->parent != nullptr) {
        InternalNode* parent = cur->parent;
        for (size_t i = 0; i < parent->children.size(); ++i) {
            if (parent->children[i] == cur) {
                parent->block_counts[i] = static_cast<size_t>(static_cast<int64_t>(parent->block_counts[i]) + block_delta);
                parent->active_chars[i] = static_cast<size_t>(static_cast<int64_t>(parent->active_chars[i]) + active_delta);
                break;
            }
        }
        cur = parent;
    }
}

void YataDoc::insert_into_parent(
    TreeNode* left_child,
    TreeNode* right_child,
    size_t right_blocks,
    size_t right_active
) {
    InternalNode* parent = left_child->parent;
    if (parent == nullptr) {
        InternalNode* new_root = allocate_internal();
        size_t left_blocks = 0;
        size_t left_active = 0;
        if (left_child->is_leaf) {
            auto* lf = static_cast<LeafNode*>(left_child);
            left_blocks = lf->blocks.size();
            left_active = lf->active_chars;
        } else {
            auto* in = static_cast<InternalNode*>(left_child);
            for (size_t c : in->block_counts) {
                left_blocks += c;
            }
            for (size_t a : in->active_chars) {
                left_active += a;
            }
        }
        new_root->children = {left_child, right_child};
        new_root->block_counts = {left_blocks, right_blocks};
        new_root->active_chars = {left_active, right_active};
        left_child->parent = new_root;
        right_child->parent = new_root;
        root_ = new_root;
        return;
    }

    size_t idx = 0;
    while (idx < parent->children.size() && parent->children[idx] != left_child) {
        ++idx;
    }
    parent->block_counts[idx] -= right_blocks;
    parent->active_chars[idx] -= right_active;
    parent->children.insert(parent->children.begin() + static_cast<std::ptrdiff_t>(idx + 1), right_child);
    parent->block_counts.insert(parent->block_counts.begin() + static_cast<std::ptrdiff_t>(idx + 1), right_blocks);
    parent->active_chars.insert(parent->active_chars.begin() + static_cast<std::ptrdiff_t>(idx + 1), right_active);
    right_child->parent = parent;

    if (parent->children.size() > kMaxChildren) {
        size_t mid = parent->children.size() / 2;
        InternalNode* right_internal = allocate_internal();
        right_internal->children.assign(
            parent->children.begin() + static_cast<std::ptrdiff_t>(mid),
            parent->children.end()
        );
        right_internal->block_counts.assign(
            parent->block_counts.begin() + static_cast<std::ptrdiff_t>(mid),
            parent->block_counts.end()
        );
        right_internal->active_chars.assign(
            parent->active_chars.begin() + static_cast<std::ptrdiff_t>(mid),
            parent->active_chars.end()
        );
        parent->children.resize(mid);
        parent->block_counts.resize(mid);
        parent->active_chars.resize(mid);

        size_t moved_blocks = 0;
        size_t moved_active = 0;
        for (size_t i = 0; i < right_internal->children.size(); ++i) {
            right_internal->children[i]->parent = right_internal;
            moved_blocks += right_internal->block_counts[i];
            moved_active += right_internal->active_chars[i];
        }
        insert_into_parent(parent, right_internal, moved_blocks, moved_active);
    }
}

void YataDoc::insert_block_after(Block* prev, Block* new_blk) {
    LeafNode* target_leaf = nullptr;
    size_t insert_idx = 0;
    if (prev == nullptr) {
        target_leaf = head_leaf_;
        insert_idx = 0;
    } else {
        target_leaf = prev->leaf;
        insert_idx = prev->leaf_idx + 1;
    }

    target_leaf->blocks.insert(
        target_leaf->blocks.begin() + static_cast<std::ptrdiff_t>(insert_idx),
        new_blk
    );
    new_blk->leaf = target_leaf;
    for (size_t i = insert_idx; i < target_leaf->blocks.size(); ++i) {
        target_leaf->blocks[i]->leaf_idx = i;
    }

    ++total_blocks_;
    add_tree_delta(target_leaf, 1, static_cast<int64_t>(new_blk->active_len()));

    if (target_leaf->blocks.size() > kMaxLeafEntries) {
        size_t mid = target_leaf->blocks.size() / 2;
        LeafNode* right_leaf = allocate_leaf();
        right_leaf->blocks.assign(
            target_leaf->blocks.begin() + static_cast<std::ptrdiff_t>(mid),
            target_leaf->blocks.end()
        );
        target_leaf->blocks.resize(mid);

        right_leaf->prev = target_leaf;
        right_leaf->next = target_leaf->next;
        if (target_leaf->next != nullptr) {
            target_leaf->next->prev = right_leaf;
        }
        target_leaf->next = right_leaf;

        size_t right_active = 0;
        for (size_t i = 0; i < right_leaf->blocks.size(); ++i) {
            Block* blk = right_leaf->blocks[i];
            blk->leaf = right_leaf;
            blk->leaf_idx = i;
            right_active += blk->active_len();
        }
        right_leaf->active_chars = right_active;
        target_leaf->active_chars -= right_active;

        insert_into_parent(target_leaf, right_leaf, right_leaf->blocks.size(), right_active);
    }
}

YataDoc::Block* YataDoc::split_block(Block* b, size_t offset) {
    ItemId right_id{b->id.client_id, b->id.clock + static_cast<uint32_t>(offset)};
    ItemId right_left_origin{b->id.client_id, b->id.clock + static_cast<uint32_t>(offset - 1)};
    std::string right_text = b->text.substr(offset);
    b->text.resize(offset);

    Block* right_blk = allocate_block(
        right_id,
        right_left_origin,
        b->right_origin,
        std::move(right_text),
        b->is_deleted
    );
    right_blk->parent_blk = b;
    right_blk->side_left = false;
    right_blk->right_children = std::move(b->right_children);
    for (Block* child : right_blk->right_children) {
        child->parent_blk = right_blk;
    }
    b->right_children.clear();
    b->right_children.push_back(right_blk);

    client_blocks_[right_id.client_id].emplace(right_id.clock, right_blk);

    size_t moved_active = right_blk->active_len();
    add_tree_delta(b->leaf, 0, -static_cast<int64_t>(moved_active));
    insert_block_after(b, right_blk);
    return right_blk;
}

void YataDoc::mark_block_deleted(Block* b) {
    if (b->is_deleted) {
        return;
    }
    size_t len = b->text.size();
    b->is_deleted = true;
    total_active_chars_ -= len;
    total_tombstone_chars_ += len;
    add_tree_delta(b->leaf, 0, -static_cast<int64_t>(len));
}

void YataDoc::advance_state_vector(uint64_t client_id) {
    auto client_it = client_blocks_.find(client_id);
    if (client_it == client_blocks_.end()) {
        return;
    }
    const auto& map = client_it->second;
    uint32_t expected = state_vector_.next_clock(client_id);
    auto it = map.upper_bound(expected);
    if (it != map.begin()) {
        auto prev = std::prev(it);
        uint32_t prev_end = prev->second->id.clock + static_cast<uint32_t>(prev->second->text.size());
        if (prev_end > expected) {
            state_vector_.update(client_id, prev_end - 1);
            expected = prev_end;
        }
    }
    while (it != map.end() && it->first == expected) {
        uint32_t end_clock = it->second->id.clock + static_cast<uint32_t>(it->second->text.size());
        state_vector_.update(client_id, end_clock - 1);
        expected = end_clock;
        ++it;
    }
}

Operation YataDoc::local_insert(size_t index, std::string_view text) {
    Operation op;
    op.kind = Operation::Kind::Insert;
    if (text.empty()) {
        return op;
    }
    if (text.size() > std::numeric_limits<uint32_t>::max() - next_local_clock_) {
        return op;
    }
    if (index > total_active_chars_) {
        index = total_active_chars_;
    }

    std::optional<ItemId> left_origin;
    if (index > 0) {
        auto [lblk, loff] = find_by_active_index(index - 1);
        left_origin = ItemId{lblk->id.client_id, lblk->id.clock + static_cast<uint32_t>(loff)};
    }

    std::optional<ItemId> right_origin;
    if (index < total_active_chars_) {
        auto [rblk, roff] = find_by_active_index(index);
        right_origin = ItemId{rblk->id.client_id, rblk->id.clock + static_cast<uint32_t>(roff)};
    }

    op.id = ItemId{client_id_, next_local_clock_};
    next_local_clock_ += static_cast<uint32_t>(text.size());
    op.left_origin = left_origin;
    op.right_origin = right_origin;
    op.text.assign(text);

    integrate(op);
    return op;
}

std::vector<Operation> YataDoc::local_delete(size_t index, size_t len) {
    return local_delete(index, len, nullptr);
}

std::vector<Operation> YataDoc::local_delete(size_t index, size_t len, std::string* deleted_text) {
    std::vector<Operation> ops;
    if (deleted_text != nullptr) {
        deleted_text->clear();
    }
    if (len == 0 || index >= total_active_chars_) {
        return ops;
    }
    if (index + len > total_active_chars_) {
        len = total_active_chars_ - index;
    }

    auto [cur_blk, cur_off] = find_by_active_index(index);
    if (cur_off > 0) {
        cur_blk = split_block(cur_blk, cur_off);
    }

    size_t remaining = len;
    while (remaining > 0 && cur_blk != nullptr) {
        Block* nxt = next_block(cur_blk);
        if (cur_blk->is_deleted) {
            cur_blk = nxt;
            continue;
        }
        if (cur_blk->text.size() > remaining) {
            nxt = split_block(cur_blk, remaining);
        }
        size_t del_len = cur_blk->text.size();
        Operation op;
        op.kind = Operation::Kind::Delete;
        op.id = cur_blk->id;
        op.delete_len = static_cast<uint32_t>(del_len);
        if (!ops.empty() &&
            ops.back().id.client_id == op.id.client_id &&
            ops.back().id.clock + ops.back().delete_len == op.id.clock) {
            ops.back().delete_len += op.delete_len;
        } else {
            ops.push_back(std::move(op));
        }
        if (deleted_text != nullptr) {
            deleted_text->append(cur_blk->text);
        }
        mark_block_deleted(cur_blk);
        remaining -= del_len;
        cur_blk = nxt;
    }
    return ops;
}

void YataDoc::queue_pending(ItemId missing_dep, Operation op) {
    static constexpr size_t kMaxPendingOps = 200000;
    auto client_it = pending_by_dep_.find(missing_dep.client_id);
    if (client_it != pending_by_dep_.end()) {
        auto clock_it = client_it->second.find(missing_dep.clock);
        if (clock_it != client_it->second.end()) {
            for (const auto& existing : clock_it->second) {
                if (existing.kind == op.kind &&
                    existing.id == op.id &&
                    existing.delete_len == op.delete_len &&
                    existing.text.size() == op.text.size()) {
                    return;
                }
            }
        }
    }
    if (pending_count_ >= kMaxPendingOps) {
        return;
    }
    pending_by_dep_[missing_dep.client_id][missing_dep.clock].push_back(std::move(op));
    ++pending_count_;
}

void YataDoc::drain_ready_pending(
    uint64_t client_id,
    uint32_t start,
    uint32_t end,
    std::deque<Operation>& worklist
) {
    auto client_it = pending_by_dep_.find(client_id);
    if (client_it == pending_by_dep_.end()) {
        return;
    }
    auto& clock_map = client_it->second;
    auto it = clock_map.lower_bound(start);
    while (it != clock_map.end() && it->first < end) {
        for (auto& op : it->second) {
            worklist.push_back(std::move(op));
            --pending_count_;
        }
        it = clock_map.erase(it);
    }
    if (clock_map.empty()) {
        pending_by_dep_.erase(client_it);
    }
}

bool YataDoc::integrate_insert(
    const Operation& op,
    std::vector<std::pair<uint64_t, std::pair<uint32_t, uint32_t>>>& newly_added
) {
    if (op.text.empty()) {
        return false;
    }
    if (op.text.size() > std::numeric_limits<uint32_t>::max() - op.id.clock) {
        return false;
    }

    uint32_t start_clock = op.id.clock;
    uint32_t total_len = static_cast<uint32_t>(op.text.size());
    uint32_t end_clock = start_clock + total_len;
    std::vector<std::pair<uint32_t, uint32_t>> missing_ranges;
    uint32_t clock = start_clock;
    bool overlaps = false;
    while (clock < end_clock) {
        auto [block, offset] = find_block_at(ItemId{op.id.client_id, clock});
        if (block != nullptr) {
            overlaps = true;
            clock += std::min(end_clock - clock, static_cast<uint32_t>(block->text.size() - offset));
            continue;
        }
        uint32_t gap_end = end_clock;
        auto client_it = client_blocks_.find(op.id.client_id);
        if (client_it != client_blocks_.end()) {
            auto next = client_it->second.lower_bound(clock);
            if (next != client_it->second.end()) {
                gap_end = std::min(gap_end, next->first);
            }
        }
        missing_ranges.emplace_back(clock, gap_end);
        clock = gap_end;
    }

    if (overlaps) {
        bool integrated = false;
        for (const auto& [gap_start, gap_end] : missing_ranges) {
            Operation part = op;
            part.id.clock = gap_start;
            part.text = op.text.substr(gap_start - start_clock, gap_end - gap_start);
            if (gap_start > start_clock) {
                part.left_origin = ItemId{op.id.client_id, gap_start - 1};
            }
            if (gap_end < end_clock) {
                part.right_origin = ItemId{op.id.client_id, gap_end};
            }
            integrated = integrate_insert(part, newly_added) || integrated;
        }
        return integrated;
    }

    Operation effective = op;

    if (effective.left_origin.has_value() && !has_id(*effective.left_origin)) {
        queue_pending(*effective.left_origin, std::move(effective));
        return false;
    }
    if (effective.right_origin.has_value() && !has_id(*effective.right_origin)) {
        queue_pending(*effective.right_origin, std::move(effective));
        return false;
    }

    if (auto missing = first_missing_clock(
            effective.id.client_id,
            effective.id.clock,
            effective.id.clock + static_cast<uint32_t>(effective.text.size())
        ); !missing.has_value()) {
        return false;
    }

    if (effective.id.client_id == client_id_) {
        uint32_t req_next = effective.id.clock + static_cast<uint32_t>(effective.text.size());
        if (req_next > next_local_clock_) {
            next_local_clock_ = req_next;
        }
    }

    Block* left_blk = nullptr;
    if (effective.left_origin.has_value()) {
        auto [lblk, loff] = find_block_at(*effective.left_origin);
        if (loff + 1 < lblk->text.size()) {
            split_block(lblk, loff + 1);
        }
        left_blk = lblk;
    }

    Block* right_blk = nullptr;
    if (effective.right_origin.has_value()) {
        auto [rblk, roff] = find_block_at(*effective.right_origin);
        if (roff > 0) {
            rblk = split_block(rblk, roff);
        }
        right_blk = rblk;
    }

    Block* parent_blk = nullptr;
    bool side_left = false;
    if (left_blk == nullptr && right_blk == nullptr) {
        parent_blk = nullptr;
        side_left = false;
    } else if (left_blk != nullptr && right_blk == nullptr) {
        parent_blk = left_blk;
        side_left = false;
    } else if (left_blk == nullptr && right_blk != nullptr) {
        parent_blk = right_blk;
        side_left = true;
    } else if (is_descendant(right_blk, left_blk)) {
        parent_blk = right_blk;
        side_left = true;
    } else {
        parent_blk = left_blk;
        side_left = false;
    }

    bool can_coalesce = false;
    if (parent_blk == left_blk &&
        !side_left &&
        left_blk != nullptr &&
        left_blk->id.client_id == effective.id.client_id &&
        !left_blk->is_deleted &&
        left_blk->id.clock + left_blk->text.size() == effective.id.clock &&
        effective.left_origin.has_value() &&
        *effective.left_origin == left_blk->end_id() &&
        left_blk->right_origin == effective.right_origin &&
        left_blk->right_children.empty()) {
        can_coalesce = true;
    }

    if (can_coalesce) {
        left_blk->text.append(effective.text);
        total_active_chars_ += effective.text.size();
        add_tree_delta(left_blk->leaf, 0, static_cast<int64_t>(effective.text.size()));
    } else {
        std::vector<Block*>& siblings = parent_blk == nullptr
            ? root_children_
            : (side_left ? parent_blk->left_children : parent_blk->right_children);

        auto pos_it = std::lower_bound(
            siblings.begin(),
            siblings.end(),
            effective.id,
            [](const Block* a, const ItemId& id) { return a->id < id; }
        );

        Block* dest_after = nullptr;
        if (pos_it != siblings.begin()) {
            Block* prev_sib = *std::prev(pos_it);
            dest_after = rightmost_descendant(prev_sib);
        } else if (parent_blk == nullptr) {
            dest_after = nullptr;
        } else if (side_left) {
            Block* anchor = siblings.empty() ? parent_blk : leftmost_descendant(siblings.front());
            dest_after = prev_block(anchor);
        } else {
            dest_after = parent_blk;
        }

        Block* new_blk = allocate_block(
            effective.id,
            effective.left_origin,
            effective.right_origin,
            effective.text,
            false
        );
        new_blk->parent_blk = parent_blk;
        new_blk->side_left = side_left;
        siblings.insert(pos_it, new_blk);
        client_blocks_[effective.id.client_id].emplace(effective.id.clock, new_blk);
        insert_block_after(dest_after, new_blk);
        total_active_chars_ += effective.text.size();
    }

    advance_state_vector(effective.id.client_id);
    newly_added.emplace_back(
        effective.id.client_id,
        std::pair<uint32_t, uint32_t>{effective.id.clock, end_clock}
    );
    return true;
}

bool YataDoc::integrate_delete(const Operation& op) {
    if (op.delete_len == 0) {
        return false;
    }
    if (op.delete_len > std::numeric_limits<uint32_t>::max() - op.id.clock) {
        return false;
    }
    uint32_t start = op.id.clock;
    uint32_t end = start + op.delete_len;

    if (auto missing = first_missing_clock(op.id.client_id, start, end); missing.has_value()) {
        queue_pending(ItemId{op.id.client_id, *missing}, op);
        return false;
    }

    uint32_t cur = start;
    bool any_newly_deleted = false;
    while (cur < end) {
        auto [blk, off] = find_block_at(ItemId{op.id.client_id, cur});
        if (off > 0) {
            blk = split_block(blk, off);
        }
        uint32_t rem = end - cur;
        if (blk->text.size() > rem) {
            split_block(blk, rem);
        }
        if (!blk->is_deleted) {
            mark_block_deleted(blk);
            any_newly_deleted = true;
        }
        cur += static_cast<uint32_t>(blk->text.size());
    }
    return any_newly_deleted;
}

bool YataDoc::try_integrate_single(
    const Operation& op,
    std::vector<std::pair<uint64_t, std::pair<uint32_t, uint32_t>>>& newly_added
) {
    if (op.kind == Operation::Kind::Insert) {
        return integrate_insert(op, newly_added);
    }
    return integrate_delete(op);
}

bool YataDoc::integrate(const Operation& op) {
    std::deque<Operation> worklist;
    worklist.push_back(op);
    bool root_integrated = false;
    bool first = true;

    while (!worklist.empty()) {
        Operation cur_op = std::move(worklist.front());
        worklist.pop_front();

        std::vector<std::pair<uint64_t, std::pair<uint32_t, uint32_t>>> newly_added;
        bool ok = try_integrate_single(cur_op, newly_added);
        if (first) {
            root_integrated = ok;
            first = false;
        }
        for (const auto& [cid, range] : newly_added) {
            drain_ready_pending(cid, range.first, range.second, worklist);
        }
    }

    return root_integrated;
}

std::string YataDoc::get_text() const {
    std::string result;
    result.reserve(total_active_chars_);
    const LeafNode* leaf = head_leaf_;
    while (leaf != nullptr) {
        for (const Block* b : leaf->blocks) {
            if (!b->is_deleted) {
                result.append(b->text);
            }
        }
        leaf = leaf->next;
    }
    return result;
}

StateVector YataDoc::get_state_vector() const {
    return state_vector_;
}

DocStats YataDoc::get_stats() const {
    return DocStats{
        total_active_chars_,
        total_tombstone_chars_,
        total_blocks_,
        pending_count_,
    };
}

std::vector<Operation> YataDoc::collect_missing_inserts(const StateVector& remote_sv) const {
    std::vector<Operation> inserts;
    for (const auto& [cid, clock_map] : client_blocks_) {
        uint32_t remote_next = remote_sv.next_clock(cid);
        auto it = clock_map.upper_bound(remote_next);
        if (it != clock_map.begin()) {
            auto prev = std::prev(it);
            uint32_t prev_end = prev->second->id.clock + static_cast<uint32_t>(prev->second->text.size());
            if (prev_end > remote_next) {
                it = prev;
            }
        }
        for (; it != clock_map.end(); ++it) {
            const Block* b = it->second;
            uint32_t b_end = b->id.clock + static_cast<uint32_t>(b->text.size());
            if (b_end <= remote_next) {
                continue;
            }
            Operation op;
            op.kind = Operation::Kind::Insert;
            if (b->id.clock < remote_next) {
                uint32_t skip = remote_next - b->id.clock;
                op.id = ItemId{cid, remote_next};
                op.left_origin = ItemId{cid, remote_next - 1};
                op.right_origin = b->right_origin;
                op.text = b->text.substr(skip);
            } else {
                op.id = b->id;
                op.left_origin = b->left_origin;
                op.right_origin = b->right_origin;
                op.text = b->text;
            }
            inserts.push_back(std::move(op));
        }
    }
    return inserts;
}

std::vector<Operation> YataDoc::collect_deletes() const {
    std::vector<Operation> deletes;
    for (const auto& [cid, clock_map] : client_blocks_) {
        for (const auto& [clock, blk] : clock_map) {
            if (!blk->is_deleted) {
                continue;
            }
            uint32_t len = static_cast<uint32_t>(blk->text.size());
            if (!deletes.empty() &&
                deletes.back().id.client_id == cid &&
                deletes.back().id.clock + deletes.back().delete_len == clock) {
                deletes.back().delete_len += len;
            } else {
                Operation op;
                op.kind = Operation::Kind::Delete;
                op.id = ItemId{cid, clock};
                op.delete_len = len;
                deletes.push_back(std::move(op));
            }
        }
    }
    return deletes;
}

bool YataDoc::is_item_active(ItemId id) const {
    auto [blk, off] = find_block_at(id);
    (void)off;
    return blk != nullptr && !blk->is_deleted;
}

std::optional<size_t> YataDoc::index_of_item(ItemId id) const {
    auto [blk, off] = find_block_at(id);
    if (blk == nullptr) {
        return std::nullopt;
    }
    size_t idx = blk->is_deleted ? 0 : off;
    const LeafNode* leaf = blk->leaf;
    for (size_t i = 0; i < blk->leaf_idx; ++i) {
        idx += leaf->blocks[i]->active_len();
    }
    const TreeNode* cur = leaf;
    while (cur->parent != nullptr) {
        const InternalNode* parent = cur->parent;
        for (size_t i = 0; i < parent->children.size(); ++i) {
            if (parent->children[i] == cur) {
                break;
            }
            idx += parent->active_chars[i];
        }
        cur = parent;
    }
    return idx;
}

std::vector<Operation> YataDoc::delete_by_item_range(
    ItemId start,
    uint32_t len,
    std::vector<std::pair<ItemId, std::string>>* deleted_segments
) {
    std::vector<Operation> out;
    if (len == 0 || len > std::numeric_limits<uint32_t>::max() - start.clock) {
        return out;
    }
    uint32_t cur = start.clock;
    uint32_t end = start.clock + len;
    while (cur < end) {
        auto [blk, off] = find_block_at(ItemId{start.client_id, cur});
        if (blk == nullptr) {
            ++cur;
            continue;
        }
        if (off > 0) {
            blk = split_block(blk, off);
        }
        uint32_t rem = end - cur;
        if (blk->text.size() > rem) {
            split_block(blk, rem);
        }
        uint32_t seg_len = static_cast<uint32_t>(blk->text.size());
        if (!blk->is_deleted) {
            if (deleted_segments != nullptr) {
                deleted_segments->emplace_back(blk->id, blk->text);
            }
            mark_block_deleted(blk);
            Operation del;
            del.kind = Operation::Kind::Delete;
            del.id = blk->id;
            del.delete_len = seg_len;
            out.push_back(std::move(del));
        }
        cur += seg_len;
    }
    return out;
}

std::vector<uint8_t> YataDoc::compact_snapshot() const {
    return compact_snapshot_at(state_vector_);
}

std::vector<uint8_t> YataDoc::compact_snapshot(const StateVector& frontier) const {
    return compact_snapshot_at(frontier);
}

std::vector<uint8_t> YataDoc::compact_snapshot_at(const StateVector& safe_frontier) const {
    std::vector<const Block*> kept;
    const LeafNode* leaf = head_leaf_;
    while (leaf != nullptr) {
        for (const Block* b : leaf->blocks) {
            if (b->is_deleted) {
                auto fc = safe_frontier.get(b->id.client_id);
                if (fc.has_value() && b->end_id().clock <= *fc) {
                    continue;
                }
            }
            kept.push_back(b);
        }
        leaf = leaf->next;
    }

    std::vector<uint8_t> out;
    out.push_back(0x5AU);
    out.push_back(0x53U);
    out.push_back(0x01U);

    std::vector<uint8_t> sv_bytes = crdt::codec::encode_state_vector(state_vector_);
    crdt::codec::write_varint_u64(out, static_cast<uint64_t>(sv_bytes.size()));
    out.insert(out.end(), sv_bytes.begin(), sv_bytes.end());

    crdt::codec::write_varint_u64(out, static_cast<uint64_t>(kept.size()));
    for (const Block* b : kept) {
        Operation op;
        op.kind = Operation::Kind::Insert;
        op.id = b->id;
        op.left_origin = b->left_origin;
        op.right_origin = b->right_origin;
        op.text = b->text;
        std::vector<uint8_t> op_bytes = crdt::codec::encode_operation(op);
        out.insert(out.end(), op_bytes.begin(), op_bytes.end());
        out.push_back(b->is_deleted ? 1U : 0U);
    }
    return out;
}

bool YataDoc::apply_compact_snapshot(std::span<const uint8_t> data) {
    if (total_blocks_ > 0 || !state_vector_.empty()) {
        return false;
    }
    if (data.size() < 3 || data[0] != 0x5AU || data[1] != 0x53U || data[2] != 0x01U) {
        return false;
    }
    data = data.subspan(3);

    uint64_t sv_len = 0;
    if (!crdt::codec::read_varint_u64(data, sv_len) || sv_len > data.size()) {
        return false;
    }
    auto sv_opt = crdt::codec::decode_state_vector(data.subspan(0, static_cast<size_t>(sv_len)));
    if (!sv_opt.has_value()) {
        return false;
    }
    data = data.subspan(static_cast<size_t>(sv_len));

    uint64_t count = 0;
    if (!crdt::codec::read_varint_u64(data, count) || count > data.size()) {
        return false;
    }

    struct SnapBlock {
        Operation op;
        bool deleted;
    };
    std::vector<SnapBlock> blocks;
    blocks.reserve(static_cast<size_t>(count));

    for (uint64_t i = 0; i < count; ++i) {
        uint8_t flags = 0;
        if (data.empty()) {
            return false;
        }
        flags = data.front();
        data = data.subspan(1);
        if ((flags & 0x01U) != 0) {
            return false;
        }
        Operation op;
        op.kind = Operation::Kind::Insert;
        if (!crdt::codec::read_varint_u64(data, op.id.client_id) ||
            !crdt::codec::read_varint_u32(data, op.id.clock)) {
            return false;
        }
        if ((flags & 0x02U) != 0) {
            ItemId left{};
            if (!crdt::codec::read_varint_u64(data, left.client_id) ||
                !crdt::codec::read_varint_u32(data, left.clock)) {
                return false;
            }
            op.left_origin = left;
        }
        if ((flags & 0x04U) != 0) {
            ItemId right{};
            if (!crdt::codec::read_varint_u64(data, right.client_id) ||
                !crdt::codec::read_varint_u32(data, right.clock)) {
                return false;
            }
            op.right_origin = right;
        }
        uint64_t text_len = 0;
        if (!crdt::codec::read_varint_u64(data, text_len) || text_len == 0 || text_len > data.size()) {
            return false;
        }
        if (text_len > std::numeric_limits<uint32_t>::max() - op.id.clock) {
            return false;
        }
        op.text.assign(reinterpret_cast<const char*>(data.data()), static_cast<size_t>(text_len));
        data = data.subspan(static_cast<size_t>(text_len));
        if (data.empty()) {
            return false;
        }
        uint8_t del_flag = data.front();
        data = data.subspan(1);
        if (del_flag > 1U) {
            return false;
        }
        blocks.push_back(SnapBlock{std::move(op), del_flag == 1U});
    }

    if (!data.empty()) {
        return false;
    }

    std::unordered_map<uint64_t, std::vector<std::pair<uint32_t, uint32_t>>> seen_ranges;
    for (const auto& sb : blocks) {
        uint32_t start = sb.op.id.clock;
        uint32_t end = start + static_cast<uint32_t>(sb.op.text.size());
        seen_ranges[sb.op.id.client_id].emplace_back(start, end);
    }
    for (auto& [cid, ranges] : seen_ranges) {
        (void)cid;
        std::sort(ranges.begin(), ranges.end());
        for (size_t i = 1; i < ranges.size(); ++i) {
            if (ranges[i].first < ranges[i - 1].second) {
                return false;
            }
        }
    }

    for (const auto& [cid, clock] : sv_opt->entries()) {
        state_vector_.update(cid, clock);
        if (cid == client_id_ && clock >= next_local_clock_) {
            if (clock < std::numeric_limits<uint32_t>::max()) {
                next_local_clock_ = clock + 1;
            } else {
                next_local_clock_ = clock;
            }
        }
    }

    std::vector<Block*> inserted;
    inserted.reserve(blocks.size());
    Block* prev_blk = nullptr;
    for (const auto& sb : blocks) {
        Block* nb = allocate_block(sb.op.id, sb.op.left_origin, sb.op.right_origin, sb.op.text, sb.deleted);
        client_blocks_[nb->id.client_id].emplace(nb->id.clock, nb);
        insert_block_after(prev_blk, nb);
        prev_blk = nb;
        if (sb.deleted) {
            total_tombstone_chars_ += sb.op.text.size();
        } else {
            total_active_chars_ += sb.op.text.size();
        }
        inserted.push_back(nb);
    }

    std::vector<bool> attached(inserted.size(), false);
    std::unordered_map<const Block*, size_t> block_index;
    block_index.reserve(inserted.size());
    for (size_t i = 0; i < inserted.size(); ++i) {
        block_index.emplace(inserted[i], i);
    }
    bool progress = true;
    while (progress) {
        progress = false;
        for (size_t i = 0; i < inserted.size(); ++i) {
            if (attached[i]) {
                continue;
            }
            Block* nb = inserted[i];
            Block* left_blk = nullptr;
            bool left_ready = true;
            if (nb->left_origin.has_value()) {
                auto [lb, loff] = find_block_at(*nb->left_origin);
                if (lb != nullptr) {
                    left_blk = lb;
                    left_ready = (lb != nb) && (loff + 1 == lb->text.size());
                }
            }
            Block* right_blk = nullptr;
            bool right_ready = true;
            if (nb->right_origin.has_value()) {
                auto [rb, roff] = find_block_at(*nb->right_origin);
                if (rb != nullptr) {
                    right_blk = rb;
                    right_ready = (rb != nb) && (roff == 0);
                }
            }
            if (!left_ready || !right_ready) {
                continue;
            }
            if (left_blk == nullptr && right_blk == nullptr) {
                nb->parent_blk = nullptr;
                nb->side_left = false;
                root_children_.push_back(nb);
                attached[i] = true;
                progress = true;
                continue;
            }
            if (left_blk != nullptr && right_blk == nullptr) {
                if (!attached[block_index.at(left_blk)]) {
                    continue;
                }
                nb->parent_blk = left_blk;
                nb->side_left = false;
                left_blk->right_children.push_back(nb);
                attached[i] = true;
                progress = true;
                continue;
            }
            if (left_blk == nullptr && right_blk != nullptr) {
                if (!attached[block_index.at(right_blk)]) {
                    continue;
                }
                nb->parent_blk = right_blk;
                nb->side_left = true;
                right_blk->left_children.push_back(nb);
                attached[i] = true;
                progress = true;
                continue;
            }
            if (!attached[block_index.at(left_blk)] || !attached[block_index.at(right_blk)]) {
                continue;
            }
            if (is_descendant(right_blk, left_blk)) {
                nb->parent_blk = right_blk;
                nb->side_left = true;
                right_blk->left_children.push_back(nb);
            } else {
                nb->parent_blk = left_blk;
                nb->side_left = false;
                left_blk->right_children.push_back(nb);
            }
            attached[i] = true;
            progress = true;
        }
    }

    for (size_t i = 0; i < inserted.size(); ++i) {
        if (!attached[i]) {
            Block* nb = inserted[i];
            nb->parent_blk = nullptr;
            nb->side_left = false;
            root_children_.push_back(nb);
        }
    }

    auto by_id = [](const Block* a, const Block* b) { return a->id < b->id; };
    std::sort(root_children_.begin(), root_children_.end(), by_id);
    for (Block* nb : inserted) {
        std::sort(nb->left_children.begin(), nb->left_children.end(), by_id);
        std::sort(nb->right_children.begin(), nb->right_children.end(), by_id);
    }

    return true;
}

}
