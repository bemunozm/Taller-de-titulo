#pragma once

#include <Arduino.h>

namespace gate {

// A door command is honoured only if the backend stamped it within this window
// (either side) of the module's estimate of the server time.
constexpr int64_t FRESHNESS_WINDOW_MS = 15000;
constexpr size_t COMMAND_ID_MAX_BYTES = 64;
// How many recent commandIds are remembered to reject replays.
constexpr size_t COMMAND_HISTORY = 16;
// Server times outside this range are treated as garbage, never as a clock.
constexpr int64_t MIN_PLAUSIBLE_EPOCH_MS = 1704067200000LL;  // 2024-01-01T00:00:00Z
constexpr int64_t MAX_PLAUSIBLE_EPOCH_MS = 4102444800000LL;  // 2100-01-01T00:00:00Z

// Parses `YYYY-MM-DDTHH:MM:SS[.fff]Z` (or a `+00:00` offset) into epoch ms.
// Only UTC is accepted; anything else returns false.
bool parseIso8601Utc(const char* text, int64_t& epochMs);

// Estimates the backend wall clock as `monotonic uptime + offset`. The uptime
// is a 64-bit microsecond timer, so neither the estimate nor the offset can
// wrap (unlike millis(), which wraps every ~49 days).
class ServerClock {
 public:
  // Records that the server clock read `serverEpochMs` at module uptime
  // `atUptimeMs`. Returns false (and keeps the previous state) when the value
  // is implausible.
  bool sync(int64_t serverEpochMs, uint64_t atUptimeMs);

  bool isSynced() const { return synced_; }
  int64_t nowEpochMs(uint64_t uptimeMs) const { return static_cast<int64_t>(uptimeMs) + offsetMs_; }

 private:
  bool synced_ = false;
  int64_t offsetMs_ = 0;
};

enum class CommandVerdict { Accept, MissingFreshness, ClockUnsynced, Stale, Duplicate };

// The `reason` string reported to the backend for a rejected command.
const char* verdictReason(CommandVerdict verdict);

// Decides whether a `hub:door_open` may pulse the relay: it must carry a
// commandId and issuedAt, the clock must be synchronized, issuedAt must be
// within FRESHNESS_WINDOW_MS of the estimated server time and the commandId
// must not be one of the last COMMAND_HISTORY accepted. An accepted commandId
// is remembered immediately (before the relay is even tried), so a replay can
// never pulse twice.
class CommandGuard {
 public:
  CommandVerdict admit(const char* commandId, bool hasIssuedAt, double issuedAtMs, const ServerClock& clock,
                       uint64_t uptimeMs);

 private:
  char ids_[COMMAND_HISTORY][COMMAND_ID_MAX_BYTES + 1] = {};
  size_t used_ = 0;
  size_t next_ = 0;
};

}  // namespace gate
