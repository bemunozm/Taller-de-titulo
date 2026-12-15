#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include <SocketIOclient.h>

#include "gate_config.h"

namespace gate {

// Called for every socket.io event received on the /hub namespace. A socket.io
// acknowledgement of one of OUR events is delivered with the pseudo-event name
// "hub:ack" and the first acknowledgement argument as payload (the id is in
// HubLink::lastAckId()).
using HubEventHandler = void (*)(const char* event, JsonVariantConst payload);

// WiFi + socket.io link to the backend `/hub` namespace.
//
// Joins the strongest visible configured network, connects to the host/port
// that belongs to that network, authenticates with hubId/hubSecret and keeps
// everything alive with exponential backoff (capped at 30 s). loop() never
// blocks longer than one TCP connect attempt (about 5 s, a library limit).
// SocketIOclient plus one fix: WebSocketsClient::begin() forgets (without
// deleting) the WiFiClient of the previous attempt, so every reconnect through
// begin() leaks one object. During a days-long backend outage that exhausts the
// heap. releaseTcp() deletes it first, exactly as the library does itself
// before each of its own reconnect attempts. Only call it while disconnected.
class GateSocket : public SocketIOclient {
 public:
  void releaseTcp() {
    if (_client.tcp != nullptr) {
      delete _client.tcp;
      _client.tcp = nullptr;
    }
  }
};

class HubLink {
 public:
  void begin(const GateConfig& cfg, HubEventHandler handler);
  void loop();

  // True once the backend confirmed the registration (`hub:connected`).
  bool isReady() const { return state_ == State::Ready; }

  // Emits a `/hub` event. Returns false when the link is not ready.
  bool emit(const char* event, JsonDocument& body);

  // Same, but asks the backend to acknowledge: the id used is returned in
  // `ackId` and the answer arrives as the "hub:ack" pseudo-event.
  bool emitWithAck(const char* event, JsonDocument& body, uint32_t& ackId);

  uint32_t lastAckId() const { return lastAckId_; }

  // Link-recovery diagnostics.
  uint32_t wifiRecoveries() const { return wifiRecoveries_; }  // Radio resets since boot.
  uint32_t radioResetFailed() const { return radioResetFailed_; }  // Resets after which the mode was not STA.
  int lastScanCount() const { return lastScanCount_; }         // Networks seen by the last scan; -1 = scan failed.
  uint32_t lastDisconnectReason() const { return lastDisconnectReason_; }  // wifi_err_reason_t of the last STA_DISCONNECTED.

  // True once after the backend registered again following at least one radio
  // reset; `downMs` is how long the link had been down (since it was last Ready
  // or since boot).
  bool takeRecoveryReport(uint64_t& downMs);

  const char* stateName() const;
  int rssi() const;

  // Endpoint of the network currently joined, or nullptr when offline.
  const NetProfile* activeProfile() const;

 private:
  enum class State { WifiWait, Scanning, WifiJoining, SocketWait, SocketConnecting, Ready };

  void setState(State next);
  void startScan();
  void pollScan(uint32_t now);
  void pollJoin(uint32_t now);
  void startSocket();
  void serviceSocket(uint32_t now);
  void dropSocket(const char* reason);
  void retryWifi(const char* reason);
  void retrySocket(const char* reason);
  void onSocketMessage(socketIOmessageType_t type, uint8_t* payload, size_t length);
  void onEventPacket(const char* body, size_t length);
  void onAckPacket(const char* body, size_t length);
  bool emitPacket(const char* event, JsonDocument& body, uint32_t ackId);
  void sendNamespaceConnect();
  bool configureRadio();
  void maybeRecoverRadio();
  void resetRadio(const char* why);

  GateSocket socket_;
  const GateConfig* cfg_ = nullptr;
  HubEventHandler handler_ = nullptr;

  State state_ = State::WifiWait;
  int activeIndex_ = -1;
  uint32_t stateSinceMs_ = 0;
  uint32_t retryAtMs_ = 0;
  uint32_t wifiBackoffMs_ = 0;
  uint32_t socketBackoffMs_ = 0;
  uint32_t readySinceMs_ = 0;
  bool socketLost_ = false;
  uint32_t nextAckId_ = 1;
  uint32_t lastAckId_ = 0;

  // Radio recovery (all times on the 64-bit uptime).
  uint32_t emptyScans_ = 0;          // Consecutive scans that did not yield a configured network (incl. 0 networks / failures).
  uint32_t wifiRecoveries_ = 0;
  uint32_t radioResetFailed_ = 0;
  int lastScanCount_ = 0;
  volatile uint32_t lastDisconnectReason_ = 0;
  uint64_t wifiUpAtMs_ = 0;          // Last time WiFi was associated (or boot).
  uint64_t lastReadyAtMs_ = 0;       // Last time the link was Ready (or boot).
  uint64_t lastRecoveryAtMs_ = 0;
  uint32_t outageResets_ = 0;        // Radio resets in the current WiFi outage (0 while associated).
  bool recoveryActive_ = false;
  bool recoveryReportPending_ = false;
  uint64_t recoveryDownMs_ = 0;
};

}  // namespace gate
