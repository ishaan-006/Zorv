#pragma once

#include "marks.hpp"
#include "types.hpp"
#include "yata_doc.hpp"
#include "zorv_list.hpp"
#include "zorv_map.hpp"

#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <vector>

namespace crdt::codec {

inline constexpr uint8_t kCodecVersion = 1;

enum class ContainerTag : uint8_t {
    DocDelta = 0x01,
    MapDelta = 0x02,
    ListDelta = 0x03,
    MarksDelta = 0x04,
};

void write_varint_u64(std::vector<uint8_t>& out, uint64_t value);
void write_varint_u32(std::vector<uint8_t>& out, uint32_t value);

bool read_varint_u64(std::span<const uint8_t>& input, uint64_t& out);
bool read_varint_u32(std::span<const uint8_t>& input, uint32_t& out);

std::vector<uint8_t> encode_state_vector(const StateVector& sv);
std::optional<StateVector> decode_state_vector(std::span<const uint8_t> data);

std::vector<uint8_t> encode_operation(const Operation& op);
std::optional<Operation> decode_operation(std::span<const uint8_t> data);

std::vector<uint8_t> encode_delta(const YataDoc& doc, const StateVector& remote_sv);
bool apply_delta(YataDoc& doc, std::span<const uint8_t> data);

std::vector<uint8_t> encode_map_delta(const ZorvMap& map);
bool apply_map_delta(ZorvMap& map, std::span<const uint8_t> data);

std::vector<uint8_t> encode_list_delta(const ZorvList& list);
bool apply_list_delta(ZorvList& list, std::span<const uint8_t> data);

std::vector<uint8_t> encode_marks_delta(const MarkSet& marks);
bool apply_marks_delta(MarkSet& marks, std::span<const uint8_t> data);

}
