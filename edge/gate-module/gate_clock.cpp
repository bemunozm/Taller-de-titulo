#include "gate_clock.h"

#include <math.h>

namespace gate {

namespace {

bool isDigit(char c) { return c >= '0' && c <= '9'; }

// Reads exactly `count` decimal digits starting at `*cursor`.
bool readDigits(const char*& cursor, int count, int& out) {
  int value = 0;
  for (int i = 0; i < count; ++i) {
    if (!isDigit(cursor[i])) {
      return false;
    }
    value = value * 10 + (cursor[i] - '0');
  }
  cursor += count;
  out = value;
  return true;
}

bool expect(const char*& cursor, char wanted) {
  if (*cursor != wanted) {
    return false;
  }
  ++cursor;
  return true;
}

bool isLeapYear(int year) { return (year % 4 == 0 && year % 100 != 0) || year % 400 == 0; }

int daysInMonth(int year, int month) {
  static const int DAYS[] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
  return (month == 2 && isLeapYear(year)) ? 29 : DAYS[month - 1];
}

// Days since 1970-01-01 for a proleptic Gregorian date (Howard Hinnant's
// days_from_civil).
int64_t daysFromCivil(int year, int month, int day) {
  const int64_t y = year - (month <= 2 ? 1 : 0);
  const int64_t era = (y >= 0 ? y : y - 399) / 400;
  const int64_t yoe = y - era * 400;
  const int64_t mp = (month + 9) % 12;  // March = 0
  const int64_t doy = (153 * mp + 2) / 5 + day - 1;
  const int64_t doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  return era * 146097 + doe - 719468;
}

}  // namespace

bool parseIso8601Utc(const char* text, int64_t& epochMs) {
  if (text == nullptr) {
    return false;
  }
  const char* c = text;
  int year, month, day, hour, minute, second;
  if (!readDigits(c, 4, year) || !expect(c, '-') || !readDigits(c, 2, month) || !expect(c, '-') ||
      !readDigits(c, 2, day) || !expect(c, 'T') || !readDigits(c, 2, hour) || !expect(c, ':') ||
      !readDigits(c, 2, minute) || !expect(c, ':') || !readDigits(c, 2, second)) {
    return false;
  }
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) || hour > 23 || minute > 59 ||
      second > 59) {
    return false;
  }

  int fractionMs = 0;
  if (*c == '.') {
    ++c;
    if (!isDigit(*c)) {
      return false;
    }
    int digits = 0;
    while (isDigit(*c)) {
      if (digits < 3) {
        fractionMs = fractionMs * 10 + (*c - '0');
        ++digits;
      }
      ++c;
    }
    while (digits < 3) {  // ".5" means 500 ms.
      fractionMs *= 10;
      ++digits;
    }
  }

  if (*c == 'Z') {
    ++c;
  } else if (strcmp(c, "+00:00") == 0) {
    c += 6;
  } else {
    return false;
  }
  if (*c != '\0') {
    return false;
  }

  const int64_t seconds = daysFromCivil(year, month, day) * 86400LL + hour * 3600LL + minute * 60LL + second;
  epochMs = seconds * 1000LL + fractionMs;
  return true;
}

bool ServerClock::sync(int64_t serverEpochMs, uint64_t atUptimeMs) {
  if (serverEpochMs < MIN_PLAUSIBLE_EPOCH_MS || serverEpochMs > MAX_PLAUSIBLE_EPOCH_MS) {
    return false;
  }
  offsetMs_ = serverEpochMs - static_cast<int64_t>(atUptimeMs);
  synced_ = true;
  return true;
}

const char* verdictReason(CommandVerdict verdict) {
  switch (verdict) {
    case CommandVerdict::Accept:
      return "accepted";
    case CommandVerdict::MissingFreshness:
      return "missing_freshness";
    case CommandVerdict::ClockUnsynced:
      return "clock_unsynced";
    case CommandVerdict::Stale:
      return "stale_command";
    case CommandVerdict::Duplicate:
      return "duplicate_command";
  }
  return "missing_freshness";
}

CommandVerdict CommandGuard::admit(const char* commandId, bool hasIssuedAt, double issuedAtMs,
                                   const ServerClock& clock, uint64_t uptimeMs) {
  if (commandId == nullptr || !hasIssuedAt || !isfinite(issuedAtMs) || issuedAtMs <= 0) {
    return CommandVerdict::MissingFreshness;
  }
  const size_t length = strlen(commandId);
  if (length == 0 || length > COMMAND_ID_MAX_BYTES) {
    return CommandVerdict::MissingFreshness;
  }
  for (size_t i = 0; i < length; ++i) {
    const unsigned char ch = static_cast<unsigned char>(commandId[i]);
    if (ch <= 32 || ch >= 127) {  // A UUID is printable ASCII without spaces.
      return CommandVerdict::MissingFreshness;
    }
  }
  if (!clock.isSynced()) {
    return CommandVerdict::ClockUnsynced;
  }

  const double delta = static_cast<double>(clock.nowEpochMs(uptimeMs)) - issuedAtMs;
  if (fabs(delta) > static_cast<double>(FRESHNESS_WINDOW_MS)) {
    return CommandVerdict::Stale;
  }
  for (size_t i = 0; i < used_; ++i) {
    if (strcmp(ids_[i], commandId) == 0) {
      return CommandVerdict::Duplicate;
    }
  }

  memcpy(ids_[next_], commandId, length + 1);
  next_ = (next_ + 1) % COMMAND_HISTORY;
  if (used_ < COMMAND_HISTORY) {
    ++used_;
  }
  return CommandVerdict::Accept;
}

}  // namespace gate
