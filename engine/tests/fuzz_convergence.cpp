#include "binary_codec.hpp"
#include "marks.hpp"
#include "types.hpp"
#include "undo_manager.hpp"
#include "yata_doc.hpp"
#include "zorv_list.hpp"
#include "zorv_map.hpp"

#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstdlib>
#include <iostream>
#include <limits>
#include <random>
#include <string>
#include <vector>

namespace {

using crdt::DocStats;
using crdt::ItemId;
using crdt::Operation;
using crdt::StateVector;
using crdt::YataDoc;

struct TestRunner {
    int passed = 0;
    int failed = 0;

    void check(bool cond, const char* expr, int line) {
        if (!cond) {
            std::cerr << "FAIL line " << line << ": " << expr << '\n';
            ++failed;
        }
    }

    template <typename Fn>
    void run(const char* name, Fn&& fn) {
        int before_failed = failed;
        fn();
        if (failed == before_failed) {
            ++passed;
            std::cout << "[PASS] " << name << '\n';
        } else {
            std::cout << "[FAIL] " << name << '\n';
        }
    }
};

#define CHECK(runner, cond) (runner).check((cond), #cond, __LINE__)

void test_partial_insert_ranges(TestRunner& tr) {
    YataDoc doc(99);
    Operation prefix;
    prefix.id = ItemId{1, 0};
    prefix.text = "abc";
    Operation suffix;
    suffix.id = ItemId{1, 4};
    suffix.left_origin = ItemId{1, 3};
    suffix.text = "efg";
    Operation middle;
    middle.id = ItemId{1, 3};
    middle.left_origin = ItemId{1, 2};
    middle.text = "d";
    CHECK(tr, doc.integrate(prefix));
    CHECK(tr, !doc.integrate(suffix));
    CHECK(tr, doc.integrate(middle));
    CHECK(tr, doc.get_text() == "abcdefg");

    YataDoc partial(100);
    Operation first;
    first.id = ItemId{2, 0};
    first.text = "abc";
    Operation tail;
    tail.id = ItemId{2, 4};
    tail.text = "efg";
    CHECK(tr, partial.integrate(first));
    CHECK(tr, partial.integrate(tail));
    Operation full;
    full.id = ItemId{2, 0};
    full.text = "abcdefg";
    CHECK(tr, partial.integrate(full));
    CHECK(tr, partial.get_text() == "abcdefg");
    CHECK(tr, partial.get_stats().active_chars == 7);
    CHECK(tr, !partial.integrate(full));
    CHECK(tr, partial.get_stats().active_chars == 7);
}

void test_concurrent_insert_at_index_0(TestRunner& tr) {
    std::vector<Operation> ops;
    for (uint64_t cid = 1; cid <= 5; ++cid) {
        YataDoc doc(cid);
        std::string ch(1, static_cast<char>('A' + static_cast<int>(cid - 1)));
        ops.push_back(doc.local_insert(0, ch));
    }

    std::mt19937_64 rng(42);
    std::string expected = "ABCDE";
    for (int trial = 0; trial < 20; ++trial) {
        std::vector<Operation> shuffled = ops;
        std::shuffle(shuffled.begin(), shuffled.end(), rng);
        YataDoc replica(100 + static_cast<uint64_t>(trial));
        for (const auto& op : shuffled) {
            replica.integrate(op);
        }
        CHECK(tr, replica.get_text() == expected);
        CHECK(tr, replica.get_stats().active_chars == 5);
        CHECK(tr, replica.get_stats().pending_ops == 0);
    }

    YataDoc p1(1);
    YataDoc p2(2);
    Operation base = p1.local_insert(0, "Z");
    p2.integrate(base);

    Operation c1 = p1.local_insert(0, "1");
    Operation c2 = p2.local_insert(0, "2");
    p1.integrate(c2);
    p2.integrate(c1);

    CHECK(tr, p1.get_text() == "12Z");
    CHECK(tr, p2.get_text() == "12Z");
}

void test_rle_split_and_tombstone(TestRunner& tr) {
    YataDoc doc(1);
    doc.local_insert(0, "a");
    doc.local_insert(1, "b");
    doc.local_insert(2, "c");
    doc.local_insert(3, "d");
    doc.local_insert(4, "e");

    DocStats s1 = doc.get_stats();
    CHECK(tr, doc.get_text() == "abcde");
    CHECK(tr, s1.active_chars == 5);
    CHECK(tr, s1.tombstone_chars == 0);
    CHECK(tr, s1.block_count == 1);

    doc.local_insert(2, "X");
    DocStats s2 = doc.get_stats();
    CHECK(tr, doc.get_text() == "abXcde");
    CHECK(tr, s2.active_chars == 6);
    CHECK(tr, s2.block_count == 3);

    auto del_ops = doc.local_delete(4, 1);
    CHECK(tr, del_ops.size() == 1);
    DocStats s3 = doc.get_stats();
    CHECK(tr, doc.get_text() == "abXce");
    CHECK(tr, s3.active_chars == 5);
    CHECK(tr, s3.tombstone_chars == 1);
    CHECK(tr, s3.block_count == 5);

    YataDoc peer2(2);
    auto delta = crdt::codec::encode_delta(doc, peer2.get_state_vector());
    CHECK(tr, crdt::codec::apply_delta(peer2, delta));
    CHECK(tr, peer2.get_text() == "abXce");
    CHECK(tr, peer2.get_stats().active_chars == 5);
    CHECK(tr, peer2.get_state_vector() == doc.get_state_vector());
}

void test_binary_codec_roundtrip(TestRunner& tr) {
    std::vector<uint64_t> vals{
        0ULL,
        1ULL,
        127ULL,
        128ULL,
        16383ULL,
        16384ULL,
        std::numeric_limits<uint32_t>::max(),
        std::numeric_limits<uint64_t>::max(),
    };
    for (uint64_t v : vals) {
        std::vector<uint8_t> buf;
        crdt::codec::write_varint_u64(buf, v);
        std::span<const uint8_t> sp(buf);
        uint64_t decoded = 0;
        CHECK(tr, crdt::codec::read_varint_u64(sp, decoded));
        CHECK(tr, decoded == v);
        CHECK(tr, sp.empty());
    }

    StateVector sv;
    sv.update(1, 0);
    sv.update(9999999999ULL, 424242);
    auto sv_bytes = crdt::codec::encode_state_vector(sv);
    auto sv_dec = crdt::codec::decode_state_vector(sv_bytes);
    CHECK(tr, sv_dec.has_value());
    CHECK(tr, *sv_dec == sv);

    Operation ins;
    ins.kind = Operation::Kind::Insert;
    ins.id = ItemId{77, 12};
    ins.left_origin = ItemId{77, 11};
    ins.right_origin = ItemId{88, 3};
    ins.text = "hello_binary";
    auto ins_bytes = crdt::codec::encode_operation(ins);
    auto ins_dec = crdt::codec::decode_operation(ins_bytes);
    CHECK(tr, ins_dec.has_value());
    CHECK(tr, *ins_dec == ins);

    Operation del;
    del.kind = Operation::Kind::Delete;
    del.id = ItemId{77, 5};
    del.delete_len = 9;
    auto del_bytes = crdt::codec::encode_operation(del);
    auto del_dec = crdt::codec::decode_operation(del_bytes);
    CHECK(tr, del_dec.has_value());
    CHECK(tr, *del_dec == del);

    std::span<const uint8_t> truncated(ins_bytes.data(), ins_bytes.size() - 1);
    CHECK(tr, !crdt::codec::decode_operation(truncated).has_value());
    YataDoc empty_doc(1);
    CHECK(tr, !crdt::codec::apply_delta(empty_doc, truncated));
}

void test_pending_out_of_order_flush(TestRunner& tr) {
    YataDoc producer(1);
    Operation op0 = producer.local_insert(0, "a");
    Operation op1 = producer.local_insert(1, "b");
    Operation op2 = producer.local_insert(2, "c");
    auto del_ops = producer.local_delete(1, 1);
    CHECK(tr, del_ops.size() == 1);

    YataDoc consumer(2);
    CHECK(tr, !consumer.integrate(del_ops[0]));
    CHECK(tr, !consumer.integrate(op2));
    CHECK(tr, !consumer.integrate(op1));
    CHECK(tr, consumer.get_stats().pending_ops == 3);

    CHECK(tr, consumer.integrate(op0));
    CHECK(tr, consumer.get_stats().pending_ops == 0);
    CHECK(tr, consumer.get_text() == "ac");
    CHECK(tr, consumer.get_stats().active_chars == 2);
    CHECK(tr, consumer.get_stats().tombstone_chars == 1);
}

void test_fuzz_convergence_5_peers_100k_ops(TestRunner& tr) {
    constexpr size_t kNumPeers = 5;
    constexpr size_t kTotalOps = 100000;
    std::mt19937_64 rng(0xC4D72026ULL);

    std::vector<std::unique_ptr<YataDoc>> generators;
    for (size_t i = 0; i < kNumPeers; ++i) {
        generators.push_back(std::make_unique<YataDoc>(static_cast<uint64_t>(i + 1)));
    }

    std::vector<Operation> log_ops;
    log_ops.reserve(kTotalOps + 512);
    std::vector<std::vector<Operation>> peer_outboxes(kNumPeers);

    size_t generated_ops = 0;
    while (generated_ops < kTotalOps) {
        size_t p = static_cast<size_t>(rng() % kNumPeers);
        YataDoc& doc = *generators[p];
        size_t active = doc.get_stats().active_chars;

        if (active == 0 || (rng() % 100) < 72) {
            size_t idx = active == 0 ? 0 : static_cast<size_t>(rng() % (active + 1));
            size_t burst = (rng() % 5 == 0) ? static_cast<size_t>((rng() % 4) + 2) : 1;
            std::string txt;
            txt.reserve(burst);
            for (size_t k = 0; k < burst; ++k) {
                txt.push_back(static_cast<char>('a' + static_cast<int>(rng() % 26)));
            }
            Operation op = doc.local_insert(idx, txt);
            log_ops.push_back(op);
            for (size_t q = 0; q < kNumPeers; ++q) {
                if (q != p) {
                    peer_outboxes[q].push_back(op);
                }
            }
            ++generated_ops;
        } else {
            size_t idx = static_cast<size_t>(rng() % active);
            size_t max_len = std::min<size_t>(4, active - idx);
            size_t len = static_cast<size_t>((rng() % max_len) + 1);
            auto dels = doc.local_delete(idx, len);
            for (const auto& d : dels) {
                if (generated_ops >= kTotalOps) {
                    break;
                }
                log_ops.push_back(d);
                for (size_t q = 0; q < kNumPeers; ++q) {
                    if (q != p) {
                        peer_outboxes[q].push_back(d);
                    }
                }
                ++generated_ops;
            }
        }

        if ((generated_ops % 250) == 0) {
            size_t target = static_cast<size_t>(rng() % kNumPeers);
            auto& inbox = peer_outboxes[target];
            if (!inbox.empty()) {
                size_t take = std::min<size_t>(inbox.size(), static_cast<size_t>((rng() % 32) + 1));
                for (size_t t = 0; t < take; ++t) {
                    size_t pick = static_cast<size_t>(rng() % inbox.size());
                    generators[target]->integrate(inbox[pick]);
                    inbox[pick] = std::move(inbox.back());
                    inbox.pop_back();
                }
            }
        }
    }

    CHECK(tr, log_ops.size() == kTotalOps);

    std::vector<std::unique_ptr<YataDoc>> peers;
    for (size_t i = 0; i < kNumPeers; ++i) {
        peers.push_back(std::make_unique<YataDoc>(static_cast<uint64_t>(1000 + i)));
    }

    for (size_t p = 0; p < kNumPeers; ++p) {
        std::vector<Operation> delivery = log_ops;
        size_t dup_count = kTotalOps / 10;
        delivery.reserve(delivery.size() + dup_count);
        for (size_t d = 0; d < dup_count; ++d) {
            delivery.push_back(log_ops[static_cast<size_t>(rng() % log_ops.size())]);
        }

        std::shuffle(delivery.begin(), delivery.end(), rng);
        if (p == 0) {
            std::reverse(delivery.begin(), delivery.end());
        }

        for (const auto& op : delivery) {
            peers[p]->integrate(op);
        }

        CHECK(tr, peers[p]->get_stats().pending_ops == 0);
    }

    const std::string reference_text = peers[0]->get_text();
    const size_t reference_active = peers[0]->get_stats().active_chars;
    const StateVector reference_sv = peers[0]->get_state_vector();

    CHECK(tr, reference_text.size() == reference_active);
    CHECK(tr, reference_active > 0);

    for (size_t p = 1; p < kNumPeers; ++p) {
        CHECK(tr, peers[p]->get_text() == reference_text);
        CHECK(tr, peers[p]->get_stats().active_chars == reference_active);
        CHECK(tr, peers[p]->get_state_vector() == reference_sv);
    }

    YataDoc delta_peer(2000);
    auto delta = crdt::codec::encode_delta(*peers[0], delta_peer.get_state_vector());
    CHECK(tr, crdt::codec::apply_delta(delta_peer, delta));
    CHECK(tr, delta_peer.get_stats().pending_ops == 0);
    CHECK(tr, delta_peer.get_text() == reference_text);
    CHECK(tr, delta_peer.get_stats().active_chars == reference_active);
    CHECK(tr, delta_peer.get_state_vector() == reference_sv);
}

void test_evil_inputs_and_idempotency(TestRunner& tr) {
    YataDoc producer(1);
    Operation ins_op = producer.local_insert(0, "hello_world");
    auto del_ops = producer.local_delete(5, 4);
    CHECK(tr, del_ops.size() == 1);
    CHECK(tr, producer.get_text() == "hellold");

    YataDoc consumer(2);
    CHECK(tr, !consumer.integrate(del_ops[0]));
    CHECK(tr, consumer.get_stats().pending_ops == 1);
    CHECK(tr, consumer.integrate(ins_op));
    CHECK(tr, consumer.get_stats().pending_ops == 0);
    CHECK(tr, consumer.get_text() == "hellold");
    CHECK(tr, consumer.get_stats().active_chars == 7);
    CHECK(tr, consumer.get_stats().tombstone_chars == 4);

    auto full_delta = crdt::codec::encode_delta(producer, StateVector{});
    YataDoc idem_peer(3);
    CHECK(tr, crdt::codec::apply_delta(idem_peer, full_delta));
    const std::string text_once = idem_peer.get_text();
    const DocStats stats_once = idem_peer.get_stats();
    const StateVector sv_once = idem_peer.get_state_vector();

    CHECK(tr, crdt::codec::apply_delta(idem_peer, full_delta));
    CHECK(tr, crdt::codec::apply_delta(idem_peer, full_delta));
    CHECK(tr, idem_peer.get_text() == text_once);
    CHECK(tr, idem_peer.get_stats().active_chars == stats_once.active_chars);
    CHECK(tr, idem_peer.get_stats().tombstone_chars == stats_once.tombstone_chars);
    CHECK(tr, idem_peer.get_stats().block_count == stats_once.block_count);
    CHECK(tr, idem_peer.get_state_vector() == sv_once);

    YataDoc safe_doc(4);
    std::vector<uint8_t> empty_buf;
    CHECK(tr, !crdt::codec::apply_delta(safe_doc, empty_buf));

    std::vector<uint8_t> one_byte{0xFF};
    CHECK(tr, !crdt::codec::apply_delta(safe_doc, one_byte));

    std::vector<uint8_t> bad_varint{0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x01};
    CHECK(tr, !crdt::codec::apply_delta(safe_doc, bad_varint));

    for (size_t cut = 0; cut < full_delta.size(); ++cut) {
        std::span<const uint8_t> prefix(full_delta.data(), cut);
        YataDoc scratch(5);
        CHECK(tr, !crdt::codec::apply_delta(scratch, prefix));
    }

    std::vector<uint8_t> trailing = full_delta;
    trailing.push_back(0x42);
    YataDoc trailing_doc(6);
    CHECK(tr, !crdt::codec::apply_delta(trailing_doc, trailing));
    CHECK(tr, safe_doc.get_text().empty());

    YataDoc overlap_doc(7);
    CHECK(tr, overlap_doc.integrate(Operation{Operation::Kind::Insert, ItemId{1, 0}, std::nullopt, std::nullopt, "abc", 0}));
    CHECK(tr, overlap_doc.integrate(Operation{Operation::Kind::Insert, ItemId{1, 4}, ItemId{1, 2}, std::nullopt, "efg", 0}));
    CHECK(tr, overlap_doc.integrate(Operation{Operation::Kind::Insert, ItemId{1, 2}, std::nullopt, std::nullopt, "cdef", 0}));
    CHECK(tr, overlap_doc.get_text() == "abcdefg");
    CHECK(tr, overlap_doc.get_stats().active_chars == 7);

    YataDoc ovf_doc(8);
    ovf_doc.local_insert(0, "x");
    CHECK(tr, !ovf_doc.integrate(Operation{Operation::Kind::Delete, ItemId{1, 0xFFFFFFF0U}, std::nullopt, std::nullopt, "", 0x20U}));
    CHECK(tr, ovf_doc.get_stats().pending_ops == 0);
    CHECK(tr, !ovf_doc.integrate(Operation{Operation::Kind::Insert, ItemId{1, 0xFFFFFFF8U}, std::nullopt, std::nullopt, "0123456789", 0}));
    CHECK(tr, ovf_doc.get_text() == "x");

    YataDoc dedup_doc(9);
    Operation orphan{Operation::Kind::Insert, ItemId{2, 5}, ItemId{2, 4}, std::nullopt, "z", 0};
    CHECK(tr, !dedup_doc.integrate(orphan));
    CHECK(tr, !dedup_doc.integrate(orphan));
    CHECK(tr, !dedup_doc.integrate(orphan));
    CHECK(tr, dedup_doc.get_stats().pending_ops == 1);

    std::vector<uint8_t> bad_flags{0x80U, 0x01U, 0x00U, 0x01U, 'x'};
    CHECK(tr, !crdt::codec::decode_operation(bad_flags).has_value());
}

void test_multi_peer_undo_redo_convergence(TestRunner& tr) {
    YataDoc p1(1);
    YataDoc p2(2);
    crdt::UndoManager u1(p1);
    crdt::UndoManager u2(p2);

    Operation base = u1.local_insert(0, "hello");
    CHECK(tr, p2.integrate(base));

    Operation p2_ins = u2.local_insert(2, "WORLD");
    CHECK(tr, p1.integrate(p2_ins));
    CHECK(tr, p1.get_text() == "heWORLDllo");
    CHECK(tr, p2.get_text() == "heWORLDllo");

    CHECK(tr, u1.can_undo());
    auto undo1 = u1.undo();
    CHECK(tr, !undo1.empty());
    CHECK(tr, p1.get_text() == "WORLD");
    for (const auto& op : undo1) {
        p2.integrate(op);
    }
    CHECK(tr, p2.get_text() == "WORLD");

    CHECK(tr, u1.can_redo());
    auto redo1 = u1.redo();
    CHECK(tr, !redo1.empty());
    CHECK(tr, p1.get_text() == "heWORLDllo");
    for (const auto& op : redo1) {
        p2.integrate(op);
    }
    CHECK(tr, p2.get_text() == "heWORLDllo");

    auto del2 = u2.local_delete(2, 5);
    for (const auto& op : del2) {
        p1.integrate(op);
    }
    CHECK(tr, p1.get_text() == "hello");
    CHECK(tr, p2.get_text() == "hello");

    auto undo2 = u2.undo();
    for (const auto& op : undo2) {
        p1.integrate(op);
    }
    CHECK(tr, p1.get_text() == "heWORLDllo");
    CHECK(tr, p2.get_text() == "heWORLDllo");
}

void test_zorv_map_and_list(TestRunner& tr) {
    crdt::ZorvMap m1(1);
    crdt::ZorvMap m2(2);

    m1.set("title", "Draft");
    m2.set("title", "Final");
    m1.set("theme", "dark");
    m2.erase("theme");

    auto d1 = crdt::codec::encode_map_delta(m1);
    auto d2 = crdt::codec::encode_map_delta(m2);
    CHECK(tr, crdt::codec::apply_map_delta(m1, d2));
    CHECK(tr, crdt::codec::apply_map_delta(m2, d1));

    CHECK(tr, m1.get("title") == m2.get("title"));
    CHECK(tr, m1.get("title").value_or("") == "Final");
    CHECK(tr, !m1.has("theme"));
    CHECK(tr, !m2.has("theme"));

    crdt::ZorvList l1(1);
    crdt::ZorvList l2(2);
    l1.insert(0, "alpha");
    l1.insert(1, "gamma");
    auto ld1 = crdt::codec::encode_list_delta(l1);
    CHECK(tr, crdt::codec::apply_list_delta(l2, ld1));

    l1.insert(1, "beta");
    l2.insert(1, "BETA");
    auto ld1_b = crdt::codec::encode_list_delta(l1);
    auto ld2_b = crdt::codec::encode_list_delta(l2);
    CHECK(tr, crdt::codec::apply_list_delta(l1, ld2_b));
    CHECK(tr, crdt::codec::apply_list_delta(l2, ld1_b));
    CHECK(tr, l1.items() == l2.items());
    CHECK(tr, l1.size() == 4);

    crdt::ZorvList col(1);
    uint64_t c1 = 1ULL;
    uint64_t mult = 11400714819323198485ULL;
    uint64_t inv = mult;
    for (int i = 0; i < 6; ++i) {
        inv *= 2ULL - mult * inv;
    }
    uint64_t c2 = ((c1 * mult) ^ 1ULL) * inv;
    CHECK(tr, col.integrate(crdt::ListOp{crdt::ListOp::Kind::Insert, ItemId{c1, 0}, std::nullopt, std::nullopt, "first"}));
    CHECK(tr, col.integrate(crdt::ListOp{crdt::ListOp::Kind::Insert, ItemId{c2, 1}, std::nullopt, std::nullopt, "second"}));
    CHECK(tr, col.size() == 2);

    crdt::ZorvList prep_src(1);
    prep_src.insert(0, "A");
    prep_src.insert(0, "B");
    auto prep_delta = crdt::codec::encode_list_delta(prep_src);
    crdt::ZorvList prep_dst(2);
    CHECK(tr, crdt::codec::apply_list_delta(prep_dst, prep_delta));
    CHECK(tr, prep_dst.items() == prep_src.items());
    CHECK(tr, prep_dst.size() == 2);

    crdt::ZorvList base(1);
    auto x = base.insert(0, "X");
    auto y = base.insert(1, "Y");
    crdt::ZorvList lp1(1);
    crdt::ZorvList lp2(2);
    crdt::ZorvList lp3(3);
    lp1.integrate(x);
    lp1.integrate(y);
    lp2.integrate(x);
    lp2.integrate(y);
    lp3.integrate(x);
    lp3.integrate(y);
    auto q = lp1.insert(1, "Q");
    auto p_op = lp2.insert(1, "P");
    lp3.integrate(q);
    auto r = lp3.insert(1, "R");
    crdt::ZorvList peer_a(10);
    crdt::ZorvList peer_b(11);
    peer_a.integrate(r);
    peer_a.integrate(p_op);
    peer_a.integrate(q);
    peer_a.integrate(y);
    peer_a.integrate(x);
    peer_b.integrate(x);
    peer_b.integrate(y);
    peer_b.integrate(q);
    peer_b.integrate(r);
    peer_b.integrate(p_op);
    CHECK(tr, peer_a.pending_count() == 0);
    CHECK(tr, peer_b.pending_count() == 0);
    CHECK(tr, peer_a.items() == peer_b.items());
    std::vector<std::string> expected_order{"X", "R", "Q", "P", "Y"};
    CHECK(tr, peer_a.items() == expected_order);
}

void test_rich_text_marks(TestRunner& tr) {
    YataDoc p1(1);
    Operation ins = p1.local_insert(0, "abcdef");
    crdt::MarkSet ms1(1);
    ms1.add_mark(ItemId{ins.id.client_id, 1}, ItemId{ins.id.client_id, 4}, "bold", "true");

    p1.local_insert(0, "XX");
    p1.local_delete(3, 1);

    auto spans = ms1.resolve(p1);
    CHECK(tr, spans.size() == 1);
    CHECK(tr, spans[0].attr == "bold");
    CHECK(tr, spans[0].start_index == 3);
    CHECK(tr, spans[0].end_index == 6);

    crdt::MarkSet ms2(2);
    auto mbytes = crdt::codec::encode_marks_delta(ms1);
    CHECK(tr, crdt::codec::apply_marks_delta(ms2, mbytes));
    CHECK(tr, ms2.resolve(p1) == spans);

    crdt::MarkSet mt1(1);
    crdt::MarkSet mt2(2);
    crdt::MarkOp ma{ItemId{5, 0}, ItemId{1, 0}, ItemId{1, 2}, "bold", "A", 10, true};
    crdt::MarkOp mb{ItemId{5, 1}, ItemId{1, 0}, ItemId{1, 2}, "bold", "B", 10, true};
    mt1.integrate(ma);
    mt1.integrate(mb);
    mt2.integrate(mb);
    mt2.integrate(ma);
    CHECK(tr, mt1.all_ops()[0].value == "B");
    CHECK(tr, mt2.all_ops()[0].value == "B");
}

void test_mark_range_splitting(TestRunner& tr) {
    using crdt::ResolvedMark;

    YataDoc doc(1);
    doc.local_insert(0, "abcdefgh");
    crdt::MarkSet marks(1);
    marks.add_mark(ItemId{1, 1}, ItemId{1, 5}, "bold", "true");
    marks.add_mark(ItemId{1, 3}, ItemId{1, 7}, "italic", "true");
    marks.add_mark(ItemId{1, 2}, ItemId{1, 4}, "link", "https://a.test");
    marks.add_mark(ItemId{1, 4}, ItemId{1, 6}, "link", "https://b.test");
    std::vector<ResolvedMark> overlapping{
        ResolvedMark{1, 6, "bold", "true"},
        ResolvedMark{2, 4, "link", "https://a.test"},
        ResolvedMark{3, 8, "italic", "true"},
        ResolvedMark{4, 7, "link", "https://b.test"},
    };
    CHECK(tr, marks.resolve(doc) == overlapping);

    crdt::MarkSet split(1);
    split.add_mark(ItemId{1, 0}, ItemId{1, 7}, "bold", "true");
    split.remove_mark(ItemId{1, 3}, ItemId{1, 4}, "bold");
    std::vector<ResolvedMark> split_expected{
        ResolvedMark{0, 3, "bold", "true"},
        ResolvedMark{5, 8, "bold", "true"},
    };
    CHECK(tr, split.resolve(doc) == split_expected);

    crdt::MarkSet merged(1);
    merged.add_mark(ItemId{1, 0}, ItemId{1, 3}, "bold", "true");
    merged.add_mark(ItemId{1, 2}, ItemId{1, 5}, "bold", "true");
    std::vector<ResolvedMark> merged_expected{ResolvedMark{0, 6, "bold", "true"}};
    CHECK(tr, merged.resolve(doc) == merged_expected);

    YataDoc boundary(1);
    boundary.local_insert(0, "abcde");
    crdt::MarkSet boundary_marks(1);
    boundary_marks.add_mark(ItemId{1, 1}, ItemId{1, 3}, "bold", "true");
    boundary.local_insert(1, "X");
    boundary.local_insert(5, "Y");
    std::vector<ResolvedMark> boundary_expected{ResolvedMark{2, 5, "bold", "true"}};
    CHECK(tr, boundary.get_text() == "aXbcdYe");
    CHECK(tr, boundary_marks.resolve(boundary) == boundary_expected);
    boundary.local_insert(3, "Z");
    boundary_expected = {ResolvedMark{2, 6, "bold", "true"}};
    CHECK(tr, boundary.get_text() == "aXbZcdYe");
    CHECK(tr, boundary_marks.resolve(boundary) == boundary_expected);

    YataDoc deleted(1);
    deleted.local_insert(0, "abcdef");
    crdt::MarkSet deleted_marks(1);
    deleted_marks.add_mark(ItemId{1, 1}, ItemId{1, 4}, "bold", "true");
    deleted.local_delete(1, 1);
    deleted.local_delete(3, 1);
    std::vector<ResolvedMark> deleted_expected{ResolvedMark{1, 3, "bold", "true"}};
    CHECK(tr, deleted.get_text() == "acdf");
    CHECK(tr, deleted_marks.resolve(deleted) == deleted_expected);

    crdt::MarkSet invalid(1);
    invalid.add_mark(ItemId{1, 5}, ItemId{1, 2}, "bold", "true");
    invalid.add_mark(ItemId{9, 0}, ItemId{9, 1}, "italic", "true");
    invalid.add_mark(ItemId{1, 2}, ItemId{1, 2}, "link", "https://c.test");
    std::vector<ResolvedMark> invalid_expected{ResolvedMark{2, 3, "link", "https://c.test"}};
    CHECK(tr, invalid.resolve(doc) == invalid_expected);
}

void test_mark_concurrent_convergence(TestRunner& tr) {
    using crdt::ResolvedMark;

    YataDoc p1(1);
    Operation base = p1.local_insert(0, "abcdefgh");
    YataDoc p2(2);
    CHECK(tr, p2.integrate(base));

    crdt::MarkSet ms1(1);
    ms1.add_mark(ItemId{1, 1}, ItemId{1, 6}, "bold", "true");
    ms1.add_mark(ItemId{1, 3}, ItemId{1, 7}, "italic", "true");

    crdt::MarkSet ms2(2);
    for (const auto& op : ms1.all_ops()) {
        ms2.integrate(op);
    }
    ms2.add_mark(ItemId{1, 2}, ItemId{1, 5}, "link", "https://a.test");
    ms2.remove_mark(ItemId{1, 3}, ItemId{1, 4}, "bold");

    Operation insert = p1.local_insert(4, "XX");
    auto deletes = p2.local_delete(2, 1);
    CHECK(tr, deletes.size() == 1);

    std::vector<crdt::MarkOp> mark_ops = ms2.all_ops();
    std::vector<ResolvedMark> expected{
        ResolvedMark{1, 2, "bold", "true"},
        ResolvedMark{2, 7, "link", "https://a.test"},
        ResolvedMark{2, 9, "italic", "true"},
        ResolvedMark{6, 8, "bold", "true"},
    };

    std::mt19937_64 rng(20261226ULL);
    for (int trial = 0; trial < 20; ++trial) {
        std::vector<Operation> doc_ops{base, insert, deletes[0]};
        std::vector<crdt::MarkOp> shuffled_marks = mark_ops;
        std::shuffle(doc_ops.begin(), doc_ops.end(), rng);
        std::shuffle(shuffled_marks.begin(), shuffled_marks.end(), rng);

        YataDoc replica(static_cast<uint64_t>(100 + trial));
        for (const auto& op : doc_ops) {
            replica.integrate(op);
        }
        crdt::MarkSet replica_marks(static_cast<uint64_t>(100 + trial));
        for (const auto& op : shuffled_marks) {
            replica_marks.integrate(op);
        }
        CHECK(tr, replica.get_text() == "abdXXefgh");
        CHECK(tr, replica.get_stats().pending_ops == 0);
        CHECK(tr, replica_marks.resolve(replica) == expected);
    }
}

void test_compact_snapshot_pruning(TestRunner& tr) {
    YataDoc doc(1);
    doc.local_insert(0, "hello ");
    doc.local_insert(6, "temporary ");
    doc.local_insert(16, "world");
    doc.local_delete(6, 10);

    DocStats before = doc.get_stats();
    CHECK(tr, doc.get_text() == "hello world");
    CHECK(tr, before.tombstone_chars == 10);

    std::vector<uint8_t> snap = doc.compact_snapshot_at(doc.get_state_vector());
    YataDoc restored(2);
    CHECK(tr, restored.apply_compact_snapshot(snap));

    DocStats after = restored.get_stats();
    CHECK(tr, restored.get_text() == "hello world");
    CHECK(tr, after.tombstone_chars == 0);
    CHECK(tr, after.active_chars == 11);
    CHECK(tr, restored.get_state_vector() == doc.get_state_vector());

    YataDoc non_empty(3);
    non_empty.local_insert(0, "existing");
    CHECK(tr, !non_empty.apply_compact_snapshot(snap));
    CHECK(tr, non_empty.get_text() == "existing");

    crdt::MarkSet ms(1);
    ms.add_mark(ItemId{1, 6}, ItemId{1, 15}, "strike", "true");
    CHECK(tr, ms.resolve(restored).empty());
    CHECK(tr, ms.prune_missing(restored) == 1);

    YataDoc pre(1);
    pre.local_insert(0, "world");
    pre.local_insert(0, "hello ");
    auto pre_snap = pre.compact_snapshot();
    YataDoc post(2);
    CHECK(tr, post.apply_compact_snapshot(pre_snap));
    CHECK(tr, post.get_text() == "hello world");
    CHECK(tr, post.index_of_item(ItemId{1, 0}).has_value());

    YataDoc third(3);
    auto post_delta = crdt::codec::encode_delta(post, StateVector{});
    CHECK(tr, crdt::codec::apply_delta(third, post_delta));
    CHECK(tr, third.get_text() == "hello world");

    Operation remote_after = pre.local_insert(11, "!");
    Operation local_after = post.local_insert(5, ",");
    CHECK(tr, post.integrate(remote_after));
    CHECK(tr, pre.integrate(local_after));
    CHECK(tr, post.get_stats().pending_ops == 0);
    CHECK(tr, pre.get_stats().pending_ops == 0);
    CHECK(tr, post.get_text() == "hello, world!");
    CHECK(tr, pre.get_text() == "hello, world!");
}

void test_fuzz_undo_and_list_convergence(TestRunner& tr) {
    std::mt19937_64 rng(0x5A07F00DULL);
    constexpr size_t kPeers = 3;
    constexpr size_t kSteps = 600;

    std::vector<std::unique_ptr<YataDoc>> docs;
    std::vector<std::unique_ptr<crdt::UndoManager>> undos;
    std::vector<std::unique_ptr<crdt::ZorvList>> lists;
    for (size_t i = 0; i < kPeers; ++i) {
        docs.push_back(std::make_unique<YataDoc>(static_cast<uint64_t>(i + 1)));
        undos.push_back(std::make_unique<crdt::UndoManager>(*docs.back()));
        lists.push_back(std::make_unique<crdt::ZorvList>(static_cast<uint64_t>(i + 1)));
    }

    std::vector<Operation> all_doc_ops;
    std::vector<crdt::ListOp> all_list_ops;

    for (size_t step = 0; step < kSteps; ++step) {
        size_t p = static_cast<size_t>(rng() % kPeers);
        size_t action = static_cast<size_t>(rng() % 100);
        size_t active = docs[p]->get_stats().active_chars;

        if (action < 55 || active == 0) {
            size_t idx = active == 0 ? 0 : static_cast<size_t>(rng() % (active + 1));
            std::string txt(1, static_cast<char>('a' + static_cast<int>(rng() % 26)));
            all_doc_ops.push_back(undos[p]->local_insert(idx, txt));
        } else if (action < 75) {
            size_t idx = static_cast<size_t>(rng() % active);
            auto dels = undos[p]->local_delete(idx, 1);
            for (const auto& d : dels) {
                all_doc_ops.push_back(d);
            }
        } else if (action < 90 && undos[p]->can_undo()) {
            auto uops = undos[p]->undo();
            for (const auto& u : uops) {
                all_doc_ops.push_back(u);
            }
        } else if (undos[p]->can_redo()) {
            auto rops = undos[p]->redo();
            for (const auto& r : rops) {
                all_doc_ops.push_back(r);
            }
        }

        size_t list_len = lists[p]->size();
        if (list_len == 0 || (rng() % 100) < 75) {
            size_t idx = list_len == 0 ? 0 : static_cast<size_t>(rng() % (list_len + 1));
            all_list_ops.push_back(lists[p]->insert(idx, "item_" + std::to_string(step)));
        } else {
            size_t idx = static_cast<size_t>(rng() % list_len);
            auto del = lists[p]->erase(idx);
            if (del.has_value()) {
                all_list_ops.push_back(*del);
            }
        }

        if ((step % 40) == 0) {
            for (const auto& op : all_doc_ops) {
                for (size_t q = 0; q < kPeers; ++q) {
                    docs[q]->integrate(op);
                }
            }
            for (const auto& lop : all_list_ops) {
                for (size_t q = 0; q < kPeers; ++q) {
                    lists[q]->integrate(lop);
                }
            }
        }
    }

    for (const auto& op : all_doc_ops) {
        for (size_t q = 0; q < kPeers; ++q) {
            docs[q]->integrate(op);
        }
    }
    for (const auto& lop : all_list_ops) {
        for (size_t q = 0; q < kPeers; ++q) {
            lists[q]->integrate(lop);
        }
    }

    const std::string ref_doc = docs[0]->get_text();
    const auto ref_list = lists[0]->items();
    for (size_t q = 1; q < kPeers; ++q) {
        CHECK(tr, docs[q]->get_text() == ref_doc);
        CHECK(tr, lists[q]->items() == ref_list);
    }

    auto undo_blob = undos[0]->serialize();
    YataDoc restored_doc(99);
    CHECK(tr, crdt::codec::apply_delta(restored_doc, crdt::codec::encode_delta(*docs[0], StateVector{})));
    crdt::UndoManager restored_undo(restored_doc);
    CHECK(tr, restored_undo.deserialize(undo_blob));
    CHECK(tr, restored_undo.can_undo() == undos[0]->can_undo());
    CHECK(tr, restored_undo.can_redo() == undos[0]->can_redo());
}

void test_undo_redo_binary_merge_fuzz(TestRunner& tr) {
    constexpr size_t kPeers = 4;
    constexpr size_t kSteps = 400;
    const uint64_t seeds[] = {
        0x5A07F00DULL, 0xC0FFEE11ULL, 0xBADC0DE5ULL, 0xFEEDFACEULL,
        0x12345678ULL, 0x9E3779B9ULL, 0xA5A5A5A5ULL, 0x0BADF00DULL,
    };

    size_t total_undos = 0;
    size_t total_redos = 0;
    size_t total_binary_merges = 0;

    for (uint64_t seed : seeds) {
        std::mt19937_64 rng(seed);
        std::vector<std::unique_ptr<YataDoc>> docs;
        std::vector<std::unique_ptr<crdt::UndoManager>> undos;
        for (size_t i = 0; i < kPeers; ++i) {
            docs.push_back(std::make_unique<YataDoc>(static_cast<uint64_t>(i + 1)));
            undos.push_back(std::make_unique<crdt::UndoManager>(*docs.back()));
        }

        struct PendingDelta {
            size_t target;
            std::vector<uint8_t> bytes;
        };
        std::vector<PendingDelta> in_flight;

        auto queue_binary_merge = [&](size_t source, size_t target) {
            auto wire_sv = crdt::codec::encode_state_vector(docs[target]->get_state_vector());
            auto remote_sv = crdt::codec::decode_state_vector(wire_sv);
            CHECK(tr, remote_sv.has_value());
            if (!remote_sv.has_value()) {
                return;
            }
            in_flight.push_back(PendingDelta{target, crdt::codec::encode_delta(*docs[source], *remote_sv)});
        };

        auto deliver_some = [&] {
            std::shuffle(in_flight.begin(), in_flight.end(), rng);
            size_t deliver = in_flight.empty() ? 0 : static_cast<size_t>(rng() % (in_flight.size() + 1));
            for (size_t i = 0; i < deliver; ++i) {
                CHECK(tr, crdt::codec::apply_delta(*docs[in_flight[i].target], in_flight[i].bytes));
                ++total_binary_merges;
                if ((rng() % 4) == 0) {
                    CHECK(tr, crdt::codec::apply_delta(*docs[in_flight[i].target], in_flight[i].bytes));
                }
            }
            in_flight.erase(in_flight.begin(), in_flight.begin() + static_cast<std::ptrdiff_t>(deliver));
        };

        for (size_t step = 0; step < kSteps; ++step) {
            size_t peer = static_cast<size_t>(rng() % kPeers);
            size_t action = static_cast<size_t>(rng() % 100);
            size_t active = docs[peer]->get_stats().active_chars;

            if (action < 45 || active == 0) {
                size_t index = active == 0 ? 0 : static_cast<size_t>(rng() % (active + 1));
                size_t len = 1 + static_cast<size_t>(rng() % 4);
                std::string text;
                for (size_t i = 0; i < len; ++i) {
                    text.push_back(static_cast<char>('a' + static_cast<int>(rng() % 26)));
                }
                undos[peer]->local_insert(index, text);
            } else if (action < 65) {
                size_t index = static_cast<size_t>(rng() % active);
                size_t len = 1 + static_cast<size_t>(rng() % std::min<size_t>(active - index, 4));
                undos[peer]->local_delete(index, len);
            } else if (action < 85 && undos[peer]->can_undo()) {
                if (!undos[peer]->undo().empty()) {
                    ++total_undos;
                }
            } else if (undos[peer]->can_redo()) {
                if (!undos[peer]->redo().empty()) {
                    ++total_redos;
                }
            }

            if ((step % 7) == 0) {
                size_t source = static_cast<size_t>(rng() % kPeers);
                size_t target = static_cast<size_t>(rng() % kPeers);
                if (source != target) {
                    queue_binary_merge(source, target);
                }
            }
            if ((step % 11) == 0) {
                deliver_some();
            }
        }

        for (const auto& pending : in_flight) {
            CHECK(tr, crdt::codec::apply_delta(*docs[pending.target], pending.bytes));
            ++total_binary_merges;
        }

        for (int round = 0; round < 4; ++round) {
            for (size_t source = 0; source < kPeers; ++source) {
                for (size_t target = 0; target < kPeers; ++target) {
                    if (source == target) {
                        continue;
                    }
                    auto delta = crdt::codec::encode_delta(*docs[source], docs[target]->get_state_vector());
                    CHECK(tr, crdt::codec::apply_delta(*docs[target], delta));
                    ++total_binary_merges;
                }
            }
        }

        const std::string reference = docs[0]->get_text();
        for (size_t peer = 1; peer < kPeers; ++peer) {
            CHECK(tr, docs[peer]->get_text() == reference);
            CHECK(tr, docs[peer]->get_state_vector() == docs[0]->get_state_vector());
            CHECK(tr, docs[peer]->get_stats().active_chars == docs[0]->get_stats().active_chars);
            CHECK(tr, docs[peer]->get_stats().pending_ops == 0);
        }
        CHECK(tr, docs[0]->get_stats().pending_ops == 0);

        YataDoc restored(99);
        CHECK(tr, crdt::codec::apply_delta(restored, crdt::codec::encode_delta(*docs[0], StateVector{})));
        CHECK(tr, restored.get_text() == reference);
        CHECK(tr, restored.get_state_vector() == docs[0]->get_state_vector());
        CHECK(tr, restored.get_stats().pending_ops == 0);
    }

    CHECK(tr, total_undos > 0);
    CHECK(tr, total_redos > 0);
    CHECK(tr, total_binary_merges > 0);
}

void test_zorv_list_50k_stress(TestRunner& tr) {
    auto t0 = std::chrono::steady_clock::now();
    crdt::ZorvList list(1);
    std::mt19937_64 rng(0x11575000ULL);
    size_t expected_len = 0;
    for (size_t i = 0; i < 50000; ++i) {
        if (expected_len == 0 || (rng() % 100) < 75) {
            size_t pos = expected_len == 0 ? 0 : static_cast<size_t>(rng() % (expected_len + 1));
            list.insert(pos, "v");
            ++expected_len;
        } else {
            size_t pos = static_cast<size_t>(rng() % expected_len);
            CHECK(tr, list.erase(pos).has_value());
            --expected_len;
        }
    }
    auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
    CHECK(tr, list.size() == expected_len);
    CHECK(tr, ms < 2000);
}

}

int main() {
    auto start = std::chrono::steady_clock::now();
    TestRunner tr;

    tr.run("partial_insert_ranges", [&] { test_partial_insert_ranges(tr); });
    tr.run("concurrent_insert_at_index_0", [&] { test_concurrent_insert_at_index_0(tr); });
    tr.run("rle_split_and_tombstone", [&] { test_rle_split_and_tombstone(tr); });
    tr.run("binary_codec_roundtrip", [&] { test_binary_codec_roundtrip(tr); });
    tr.run("pending_out_of_order_flush", [&] { test_pending_out_of_order_flush(tr); });
    tr.run("fuzz_convergence_5_peers_100k_ops", [&] { test_fuzz_convergence_5_peers_100k_ops(tr); });
    tr.run("evil_inputs_and_idempotency", [&] { test_evil_inputs_and_idempotency(tr); });
    tr.run("multi_peer_undo_redo_convergence", [&] { test_multi_peer_undo_redo_convergence(tr); });
    tr.run("zorv_map_and_list", [&] { test_zorv_map_and_list(tr); });
    tr.run("rich_text_marks", [&] { test_rich_text_marks(tr); });
    tr.run("mark_range_splitting", [&] { test_mark_range_splitting(tr); });
    tr.run("mark_concurrent_convergence", [&] { test_mark_concurrent_convergence(tr); });
    tr.run("compact_snapshot_pruning", [&] { test_compact_snapshot_pruning(tr); });
    tr.run("fuzz_undo_and_list_convergence", [&] { test_fuzz_undo_and_list_convergence(tr); });
    tr.run("undo_redo_binary_merge_fuzz", [&] { test_undo_redo_binary_merge_fuzz(tr); });
    tr.run("zorv_list_50k_stress", [&] { test_zorv_list_50k_stress(tr); });

    auto end = std::chrono::steady_clock::now();
    auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(end - start).count();

    std::cout << "Summary: " << tr.passed << " passed, " << tr.failed << " failed in " << ms << " ms\n";
    return tr.failed == 0 ? 0 : 1;
}
