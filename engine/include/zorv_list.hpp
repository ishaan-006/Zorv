#pragma once

#include "types.hpp"

#include <cstddef>
#include <cstdint>
#include <deque>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace crdt {

struct ListOp {
    enum class Kind : uint8_t {
        Insert = 0,
        Delete = 1,
    };

    Kind kind = Kind::Insert;
    ItemId id{};
    std::optional<ItemId> left_origin;
    std::optional<ItemId> right_origin;
    std::string value;

    bool operator==(const ListOp&) const = default;
};

class ZorvList {
public:
    explicit ZorvList(uint64_t client_id = 1) : client_id_(client_id) {
        head_leaf_ = allocate_leaf();
        root_ = head_leaf_;
    }

    ZorvList(const ZorvList&) = delete;
    ZorvList& operator=(const ZorvList&) = delete;
    ZorvList(ZorvList&&) = delete;
    ZorvList& operator=(ZorvList&&) = delete;

    ListOp insert(size_t index, std::string_view value) {
        if (index > total_active_) {
            index = total_active_;
        }
        std::optional<ItemId> left_origin;
        std::optional<ItemId> right_origin;
        if (index > 0) {
            Node* lnode = find_active_at(index - 1);
            if (lnode != nullptr) {
                left_origin = lnode->id;
            }
        }
        if (index < total_active_) {
            Node* rnode = find_active_at(index);
            if (rnode != nullptr) {
                right_origin = rnode->id;
            }
        }

        ListOp op;
        op.kind = ListOp::Kind::Insert;
        op.id = ItemId{client_id_, next_clock_++};
        op.left_origin = left_origin;
        op.right_origin = right_origin;
        op.value = std::string(value);
        integrate(op);
        return op;
    }

    std::optional<ListOp> erase(size_t index) {
        Node* n = find_active_at(index);
        if (n == nullptr) {
            return std::nullopt;
        }
        mark_deleted(n);
        ListOp op;
        op.kind = ListOp::Kind::Delete;
        op.id = n->id;
        return op;
    }

    bool integrate(const ListOp& op) {
        if (op.kind == ListOp::Kind::Delete) {
            auto it = by_id_.find(op.id);
            if (it == by_id_.end() || it->second->deleted) {
                return false;
            }
            mark_deleted(it->second);
            return true;
        }

        if (by_id_.find(op.id) != by_id_.end()) {
            return false;
        }
        if (op.left_origin.has_value() && by_id_.find(*op.left_origin) == by_id_.end()) {
            return false;
        }
        if (op.right_origin.has_value() && by_id_.find(*op.right_origin) == by_id_.end()) {
            return false;
        }

        if (op.id.client_id == client_id_ && op.id.clock >= next_clock_) {
            next_clock_ = op.id.clock + 1;
        }

        size_t left_idx = 0;
        if (op.left_origin.has_value()) {
            left_idx = order_index_of(by_id_.at(*op.left_origin)) + 1;
        }
        size_t right_idx = total_nodes_;
        if (op.right_origin.has_value()) {
            right_idx = order_index_of(by_id_.at(*op.right_origin));
        }

        size_t insert_pos = left_idx;
        if (left_idx < right_idx) {
            auto [leaf, leaf_pos] = leaf_at_order_index(left_idx);
            size_t i = left_idx;
            while (leaf != nullptr && i < right_idx) {
                for (size_t k = leaf_pos; k < leaf->nodes.size() && i < right_idx; ++k, ++i) {
                    const Node* o = leaf->nodes[k];
                    size_t o_left = o->left_origin.has_value()
                        ? order_index_of(by_id_.at(*o->left_origin)) + 1
                        : 0;
                    size_t o_right = o->right_origin.has_value()
                        ? order_index_of(by_id_.at(*o->right_origin))
                        : total_nodes_;

                    if (o_left < left_idx) {
                        i = right_idx;
                        break;
                    }
                    if (o_left > left_idx) {
                        insert_pos = i + 1;
                        continue;
                    }
                    if (o->id.client_id < op.id.client_id) {
                        insert_pos = i + 1;
                        continue;
                    }
                    if (o->id.client_id > op.id.client_id) {
                        i = right_idx;
                        break;
                    }
                    if (o_right == right_idx && o->id.clock < op.id.clock) {
                        insert_pos = i + 1;
                        continue;
                    }
                    i = right_idx;
                    break;
                }
                leaf = leaf->next;
                leaf_pos = 0;
            }
        }

        pool_.push_back(Node{op.id, op.left_origin, op.right_origin, op.value, false, nullptr, 0});
        Node* node_ptr = &pool_.back();
        by_id_.emplace(op.id, node_ptr);
        insert_at_order_index(insert_pos, node_ptr);
        return true;
    }

    size_t size() const {
        return total_active_;
    }

    std::optional<std::string> get(size_t index) const {
        const Node* n = find_active_at(index);
        if (n == nullptr) {
            return std::nullopt;
        }
        return n->value;
    }

    std::vector<std::string> items() const {
        std::vector<std::string> out;
        out.reserve(total_active_);
        const LeafNode* leaf = head_leaf_;
        while (leaf != nullptr) {
            for (const Node* n : leaf->nodes) {
                if (!n->deleted) {
                    out.push_back(n->value);
                }
            }
            leaf = leaf->next;
        }
        return out;
    }

    std::vector<ListOp> all_ops() const {
        std::vector<ListOp> out;
        out.reserve(total_nodes_ * 2);
        const LeafNode* leaf = head_leaf_;
        while (leaf != nullptr) {
            for (const Node* n : leaf->nodes) {
                out.push_back(ListOp{
                    ListOp::Kind::Insert,
                    n->id,
                    n->left_origin,
                    n->right_origin,
                    n->value,
                });
            }
            leaf = leaf->next;
        }
        leaf = head_leaf_;
        while (leaf != nullptr) {
            for (const Node* n : leaf->nodes) {
                if (n->deleted) {
                    out.push_back(ListOp{
                        ListOp::Kind::Delete,
                        n->id,
                        std::nullopt,
                        std::nullopt,
                        std::string{},
                    });
                }
            }
            leaf = leaf->next;
        }
        return out;
    }

private:
    struct LeafNode;
    struct InternalNode;

    struct Node {
        ItemId id{};
        std::optional<ItemId> left_origin;
        std::optional<ItemId> right_origin;
        std::string value;
        bool deleted = false;
        LeafNode* leaf = nullptr;
        size_t leaf_idx = 0;
    };

    struct TreeNode {
        bool is_leaf = true;
        InternalNode* parent = nullptr;
        virtual ~TreeNode() = default;
    };

    struct LeafNode final : TreeNode {
        LeafNode* prev = nullptr;
        LeafNode* next = nullptr;
        std::vector<Node*> nodes;
        size_t active_count = 0;

        LeafNode() {
            is_leaf = true;
        }
    };

    struct InternalNode final : TreeNode {
        std::vector<TreeNode*> children;
        std::vector<size_t> total_counts;
        std::vector<size_t> active_counts;

        InternalNode() {
            is_leaf = false;
        }
    };

    static constexpr size_t kMaxLeaf = 64;
    static constexpr size_t kMaxChildren = 64;

    uint64_t client_id_ = 1;
    uint32_t next_clock_ = 0;
    std::deque<Node> pool_;
    std::vector<std::unique_ptr<TreeNode>> tree_pool_;
    TreeNode* root_ = nullptr;
    LeafNode* head_leaf_ = nullptr;
    size_t total_nodes_ = 0;
    size_t total_active_ = 0;
    struct ItemIdHash {
        size_t operator()(const ItemId& id) const noexcept {
            uint64_t h1 = id.client_id * 11400714819323198485ULL;
            uint64_t h2 = static_cast<uint64_t>(id.clock) * 14029467366897019727ULL;
            return static_cast<size_t>(h1 ^ (h2 + 0x9e3779b97f4a7c15ULL + (h1 << 6) + (h1 >> 2)));
        }
    };

    std::unordered_map<ItemId, Node*, ItemIdHash> by_id_;

    LeafNode* allocate_leaf() {
        auto leaf = std::make_unique<LeafNode>();
        LeafNode* ptr = leaf.get();
        tree_pool_.push_back(std::move(leaf));
        return ptr;
    }

    InternalNode* allocate_internal() {
        auto node = std::make_unique<InternalNode>();
        InternalNode* ptr = node.get();
        tree_pool_.push_back(std::move(node));
        return ptr;
    }

    Node* find_active_at(size_t index) const {
        if (index >= total_active_) {
            return nullptr;
        }
        const TreeNode* cur = root_;
        size_t rem = index;
        while (!cur->is_leaf) {
            const auto* internal = static_cast<const InternalNode*>(cur);
            for (size_t i = 0; i < internal->children.size(); ++i) {
                if (rem < internal->active_counts[i]) {
                    cur = internal->children[i];
                    break;
                }
                rem -= internal->active_counts[i];
            }
        }
        const auto* leaf = static_cast<const LeafNode*>(cur);
        for (Node* n : leaf->nodes) {
            if (!n->deleted) {
                if (rem == 0) {
                    return n;
                }
                --rem;
            }
        }
        return nullptr;
    }

    std::pair<LeafNode*, size_t> leaf_at_order_index(size_t order_idx) const {
        if (order_idx >= total_nodes_) {
            LeafNode* tail = head_leaf_;
            while (tail != nullptr && tail->next != nullptr) {
                tail = tail->next;
            }
            return {tail, tail ? tail->nodes.size() : 0};
        }
        const TreeNode* cur = root_;
        size_t rem = order_idx;
        while (!cur->is_leaf) {
            const auto* internal = static_cast<const InternalNode*>(cur);
            for (size_t i = 0; i < internal->children.size(); ++i) {
                if (rem < internal->total_counts[i]) {
                    cur = internal->children[i];
                    break;
                }
                rem -= internal->total_counts[i];
            }
        }
        return {const_cast<LeafNode*>(static_cast<const LeafNode*>(cur)), rem};
    }

    size_t order_index_of(const Node* n) const {
        size_t idx = n->leaf_idx;
        const TreeNode* cur = n->leaf;
        while (cur->parent != nullptr) {
            const InternalNode* p = cur->parent;
            for (size_t i = 0; i < p->children.size(); ++i) {
                if (p->children[i] == cur) {
                    break;
                }
                idx += p->total_counts[i];
            }
            cur = p;
        }
        return idx;
    }

    void add_deltas(TreeNode* child, int64_t total_delta, int64_t active_delta) {
        if (child->is_leaf) {
            auto* leaf = static_cast<LeafNode*>(child);
            leaf->active_count = static_cast<size_t>(static_cast<int64_t>(leaf->active_count) + active_delta);
        }
        TreeNode* cur = child;
        while (cur->parent != nullptr) {
            InternalNode* p = cur->parent;
            for (size_t i = 0; i < p->children.size(); ++i) {
                if (p->children[i] == cur) {
                    p->total_counts[i] = static_cast<size_t>(static_cast<int64_t>(p->total_counts[i]) + total_delta);
                    p->active_counts[i] = static_cast<size_t>(static_cast<int64_t>(p->active_counts[i]) + active_delta);
                    break;
                }
            }
            cur = p;
        }
    }

    void mark_deleted(Node* n) {
        if (n->deleted) {
            return;
        }
        n->deleted = true;
        --total_active_;
        add_deltas(n->leaf, 0, -1);
    }

    void insert_into_parent(TreeNode* left, TreeNode* right, size_t right_total, size_t right_active) {
        if (left->parent == nullptr) {
            InternalNode* new_root = allocate_internal();
            size_t left_total = 0;
            size_t left_active = 0;
            if (left->is_leaf) {
                auto* l = static_cast<LeafNode*>(left);
                left_total = l->nodes.size();
                left_active = l->active_count;
            } else {
                auto* l = static_cast<InternalNode*>(left);
                for (size_t i = 0; i < l->children.size(); ++i) {
                    left_total += l->total_counts[i];
                    left_active += l->active_counts[i];
                }
            }
            new_root->children = {left, right};
            new_root->total_counts = {left_total, right_total};
            new_root->active_counts = {left_active, right_active};
            left->parent = new_root;
            right->parent = new_root;
            root_ = new_root;
            return;
        }

        InternalNode* p = left->parent;
        size_t pos = 0;
        while (pos < p->children.size() && p->children[pos] != left) {
            ++pos;
        }
        p->total_counts[pos] -= right_total;
        p->active_counts[pos] -= right_active;
        p->children.insert(p->children.begin() + static_cast<std::ptrdiff_t>(pos + 1), right);
        p->total_counts.insert(p->total_counts.begin() + static_cast<std::ptrdiff_t>(pos + 1), right_total);
        p->active_counts.insert(p->active_counts.begin() + static_cast<std::ptrdiff_t>(pos + 1), right_active);
        right->parent = p;

        if (p->children.size() > kMaxChildren) {
            size_t mid = p->children.size() / 2;
            InternalNode* right_int = allocate_internal();
            size_t rt = 0;
            size_t ra = 0;
            for (size_t i = mid; i < p->children.size(); ++i) {
                right_int->children.push_back(p->children[i]);
                right_int->total_counts.push_back(p->total_counts[i]);
                right_int->active_counts.push_back(p->active_counts[i]);
                p->children[i]->parent = right_int;
                rt += p->total_counts[i];
                ra += p->active_counts[i];
            }
            p->children.resize(mid);
            p->total_counts.resize(mid);
            p->active_counts.resize(mid);
            insert_into_parent(p, right_int, rt, ra);
        }
    }

    void insert_at_order_index(size_t order_idx, Node* new_node) {
        auto [leaf, pos] = leaf_at_order_index(order_idx);
        leaf->nodes.insert(leaf->nodes.begin() + static_cast<std::ptrdiff_t>(pos), new_node);
        new_node->leaf = leaf;
        for (size_t i = pos; i < leaf->nodes.size(); ++i) {
            leaf->nodes[i]->leaf_idx = i;
        }
        ++total_nodes_;
        ++total_active_;
        add_deltas(leaf, 1, 1);

        if (leaf->nodes.size() > kMaxLeaf) {
            size_t mid = leaf->nodes.size() / 2;
            LeafNode* right_leaf = allocate_leaf();
            right_leaf->nodes.assign(leaf->nodes.begin() + static_cast<std::ptrdiff_t>(mid), leaf->nodes.end());
            leaf->nodes.resize(mid);

            size_t right_active = 0;
            for (size_t i = 0; i < right_leaf->nodes.size(); ++i) {
                right_leaf->nodes[i]->leaf = right_leaf;
                right_leaf->nodes[i]->leaf_idx = i;
                if (!right_leaf->nodes[i]->deleted) {
                    ++right_active;
                }
            }
            right_leaf->active_count = right_active;
            leaf->active_count -= right_active;

            right_leaf->next = leaf->next;
            right_leaf->prev = leaf;
            if (leaf->next != nullptr) {
                leaf->next->prev = right_leaf;
            }
            leaf->next = right_leaf;

            insert_into_parent(leaf, right_leaf, right_leaf->nodes.size(), right_active);
        }
    }
};

}
