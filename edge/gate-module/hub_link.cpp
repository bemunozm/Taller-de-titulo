#include "hub_link.h"

#include <WiFi.h>

namespace gate {

namespace {

constexpr uint32_t BACKOFF_START_MS = 1000;
constexpr uint32_t BACKOFF_CAP_MS = 30000;
constexpr uint32_t SCAN_TIMEOUT_MS = 20000;
constexpr uint32_t JOIN_TIMEOUT_MS = 20000;
constexpr uint32_t SOCKET_ATTEMPT_TIMEOUT_MS = 20000;
// A link that stayed registered this long is considered healthy again.
constexpr uint32_t STABLE_AFTER_MS = 30000;
constexpr size_t MAX_PACKET_BYTES = 2048;
// Outgoing events are serialized into one static buffer (no String churn, so
// no heap fragmentation over months of uptime).
constexpr size_t MAX_EMIT_BYTES = 1024;

// engine.io v4 over a plain TCP bridge. The library does the HTTP polling
// handshake and the websocket upgrade itself; "EIO=4" also makes it drop its
// own (EIO=3 style) ping, because in v4 the server pings and the library pongs.
constexpr const char* SOCKET_PATH = "/socket.io/?EIO=4";
constexpr const char* HUB_NAMESPACE = "/hub";
constexpr const char* HUB_CONNECTED_EVENT = "hub:connected";

bool isDue(uint32_t now, uint32_t deadline) { return static_cast<int32_t>(now - deadline) >= 0; }

uint32_t nextBackoff(uint32_t current) {
  if (current == 0) {
    return BACKOFF_START_MS;
  }
  return min(current * 2, BACKOFF_CAP_MS);
}

}  // namespace

void HubLink::begin(const GateConfig& cfg, HubEventHandler handler) {
  cfg_ = &cfg;
  handler_ = handler;

  WiFi.persistent(false);       // Credentials live in our NVS, not in the WiFi driver's.
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(false);  // Reconnection is driven here, with backoff.
  WiFi.setSleep(false);          // Modem sleep adds latency to door commands.
  WiFi.setHostname(("vigilia-gate-" + cfg.accessType).c_str());

  socket_.onEvent([this](socketIOmessageType_t type, uint8_t* payload, size_t length) {
    onSocketMessage(type, payload, length);
  });
  setState(State::WifiWait);
  retryAtMs_ = millis();
}

void HubLink::loop() {
  const uint32_t now = millis();
  switch (state_) {
    case State::WifiWait:
      if (isDue(now, retryAtMs_)) {
        startScan();
      }
      break;
    case State::Scanning:
      pollScan(now);
      break;
    case State::WifiJoining:
      pollJoin(now);
      break;
    case State::SocketWait:
      if (WiFi.status() != WL_CONNECTED) {
        retryWifi("wifi lost");
      } else if (isDue(now, retryAtMs_)) {
        startSocket();
      }
      break;
    case State::SocketConnecting:
    case State::Ready:
      serviceSocket(now);
      break;
  }
}

bool HubLink::emit(const char* event, JsonDocument& body) { return emitPacket(event, body, 0); }

bool HubLink::emitWithAck(const char* event, JsonDocument& body, uint32_t& ackId) {
  ackId = nextAckId_++;
  if (nextAckId_ == 0) {
    nextAckId_ = 1;
  }
  return emitPacket(event, body, ackId);
}

// Wire format: `/hub,[<ackId>]["event",{...}]` (the library adds "42").
bool HubLink::emitPacket(const char* event, JsonDocument& body, uint32_t ackId) {
  if (state_ != State::Ready) {
    return false;
  }
  JsonDocument packet;
  JsonArray args = packet.to<JsonArray>();
  args.add(event);
  args.add(body);

  static char buffer[MAX_EMIT_BYTES + 48];
  int prefix = snprintf(buffer, sizeof(buffer), "%s,", HUB_NAMESPACE);
  if (ackId != 0) {
    prefix += snprintf(buffer + prefix, sizeof(buffer) - prefix, "%lu", static_cast<unsigned long>(ackId));
  }
  if (prefix <= 0 || measureJson(packet) > MAX_EMIT_BYTES) {
    return false;
  }
  const size_t json = serializeJson(packet, buffer + prefix, sizeof(buffer) - prefix);
  if (json == 0) {
    return false;
  }
  return socket_.send(sIOtype_EVENT, buffer, static_cast<size_t>(prefix) + json);
}

const char* HubLink::stateName() const {
  switch (state_) {
    case State::WifiWait:
      return "wifi-wait";
    case State::Scanning:
      return "wifi-scan";
    case State::WifiJoining:
      return "wifi-joining";
    case State::SocketWait:
      return "socket-wait";
    case State::SocketConnecting:
      return "socket-connecting";
    case State::Ready:
      return "ready";
  }
  return "unknown";
}

int HubLink::rssi() const { return WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : 0; }

const NetProfile* HubLink::activeProfile() const {
  if (activeIndex_ < 0 || WiFi.status() != WL_CONNECTED) {
    return nullptr;
  }
  return &cfg_->net[activeIndex_];
}

void HubLink::setState(State next) {
  state_ = next;
  stateSinceMs_ = millis();
}

void HubLink::startScan() {
  WiFi.disconnect(false, false);
  activeIndex_ = -1;
  WiFi.scanDelete();
  if (WiFi.scanNetworks(true) == WIFI_SCAN_FAILED) {
    retryWifi("scan could not start");
    return;
  }
  setState(State::Scanning);
}

// Picks the configured network with the best signal among the visible ones.
void HubLink::pollScan(uint32_t now) {
  const int found = WiFi.scanComplete();
  if (found == WIFI_SCAN_RUNNING) {
    if (now - stateSinceMs_ > SCAN_TIMEOUT_MS) {
      WiFi.scanDelete();
      retryWifi("scan timed out");
    }
    return;
  }
  if (found < 0) {
    WiFi.scanDelete();
    retryWifi("scan failed");
    return;
  }

  int bestProfile = -1;
  int bestRssi = -1000;
  for (int i = 0; i < found; ++i) {
    const String visible = WiFi.SSID(i);
    for (size_t p = 0; p < NET_PROFILE_COUNT; ++p) {
      const NetProfile& net = cfg_->net[p];
      if (net.isUsable() && visible == net.ssid && WiFi.RSSI(i) > bestRssi) {
        bestProfile = static_cast<int>(p);
        bestRssi = WiFi.RSSI(i);
      }
    }
  }
  WiFi.scanDelete();

  if (bestProfile < 0) {
    retryWifi("no configured network is visible");
    return;
  }
  activeIndex_ = bestProfile;
  Serial.printf("[link] joining '%s' (rssi %d dBm)\n", cfg_->net[bestProfile].ssid.c_str(), bestRssi);
  WiFi.begin(cfg_->net[bestProfile].ssid.c_str(), cfg_->net[bestProfile].psk.c_str());
  setState(State::WifiJoining);
}

void HubLink::pollJoin(uint32_t now) {
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("[link] wifi up, ip %s\n", WiFi.localIP().toString().c_str());
    wifiBackoffMs_ = 0;
    retryAtMs_ = now;
    setState(State::SocketWait);
    return;
  }
  if (now - stateSinceMs_ > JOIN_TIMEOUT_MS) {
    retryWifi("wifi join timed out");
  }
}

void HubLink::startSocket() {
  const NetProfile& net = cfg_->net[activeIndex_];
  Serial.printf("[link] connecting to %s:%u\n", net.host.c_str(), net.port);
  socketLost_ = false;
  socket_.releaseTcp();  // See GateSocket: begin() would leak the previous client.
  // Empty subprotocol (none sent). Heartbeat: ws ping every 15 s, drop after
  // two unanswered ones, to detect a half-dead TCP link in about 35 s.
  socket_.begin(net.host, net.port, SOCKET_PATH, "", 15000, 10000, 2);
  // The library sends "Origin: file://" by default and the backend rejects
  // any Origin that is not a known frontend; a firmware sends none.
  socket_.setExtraHeaders("");
  socket_.setReconnectInterval(1000);
  setState(State::SocketConnecting);
}

void HubLink::serviceSocket(uint32_t now) {
  if (WiFi.status() != WL_CONNECTED) {
    dropSocket("wifi lost");
    retryWifi("wifi lost");
    return;
  }
  socket_.loop();

  if (socketLost_) {
    dropSocket("connection closed by peer or backend");
    retrySocket("socket lost");
    return;
  }
  if (state_ == State::SocketConnecting && now - stateSinceMs_ > SOCKET_ATTEMPT_TIMEOUT_MS) {
    dropSocket("connect timed out");
    retrySocket("socket attempt timed out");
    return;
  }
  if (state_ == State::Ready && now - readySinceMs_ > STABLE_AFTER_MS) {
    wifiBackoffMs_ = 0;
    socketBackoffMs_ = 0;
  }
}

void HubLink::dropSocket(const char* reason) {
  Serial.printf("[link] dropping socket: %s\n", reason);
  socket_.disconnect();
}

void HubLink::retryWifi(const char* reason) {
  wifiBackoffMs_ = nextBackoff(wifiBackoffMs_);
  Serial.printf("[link] %s; retrying wifi in %lu ms\n", reason, static_cast<unsigned long>(wifiBackoffMs_));
  retryAtMs_ = millis() + wifiBackoffMs_;
  setState(State::WifiWait);
}

void HubLink::retrySocket(const char* reason) {
  socketBackoffMs_ = nextBackoff(socketBackoffMs_);
  Serial.printf("[link] %s; retrying socket in %lu ms\n", reason, static_cast<unsigned long>(socketBackoffMs_));
  retryAtMs_ = millis() + socketBackoffMs_;
  setState(State::SocketWait);
}

// The library maps two different things onto the same enum values:
//  - sIOtype_CONNECT:    the websocket just opened (payload is the URL), NOT
//                        the namespace CONNECT, which the library swallows.
//  - sIOtype_DISCONNECT: websocket closed (null payload) or a server-sent
//                        namespace DISCONNECT packet.
void HubLink::onSocketMessage(socketIOmessageType_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case sIOtype_CONNECT:
      sendNamespaceConnect();
      break;
    case sIOtype_DISCONNECT:
      socketLost_ = true;
      break;
    case sIOtype_ERROR:
      // CONNECT_ERROR for /hub: bad credentials, revoked hub, rate limited...
      Serial.printf("[link] backend rejected the connection: %.*s\n", static_cast<int>(min<size_t>(length, 160)),
                    reinterpret_cast<const char*>(payload));
      socketLost_ = true;
      break;
    case sIOtype_EVENT:
      if (length > 0 && length <= MAX_PACKET_BYTES) {
        onEventPacket(reinterpret_cast<const char*>(payload), length);
      }
      break;
    case sIOtype_ACK:
      if (length > 0 && length <= MAX_PACKET_BYTES) {
        onAckPacket(reinterpret_cast<const char*>(payload), length);
      }
      break;
    default:
      break;
  }
}

// Namespace CONNECT with auth: `40/hub,{"hubId":...,"hubSecret":...}`. The
// library already prepends "40" (engine.io MESSAGE + socket.io CONNECT).
void HubLink::sendNamespaceConnect() {
  JsonDocument auth;
  auth["hubId"] = cfg_->hubId;
  auth["hubSecret"] = cfg_->hubSecret;
  // serializeJson replaces the String content in ArduinoJson 7: serialize
  // first, then prepend the namespace (otherwise the CONNECT goes to "/").
  String json;
  serializeJson(auth, json);
  String message = String(HUB_NAMESPACE) + "," + json;
  socket_.send(sIOtype_CONNECT, message);
}

// True when `body` starts with the "/hub," namespace prefix.
static bool hasHubPrefix(const char* body, size_t length) {
  const size_t nameLength = strlen(HUB_NAMESPACE);
  return length > nameLength + 1 && strncmp(body, HUB_NAMESPACE, nameLength) == 0 && body[nameLength] == ',';
}

// Parses `/hub,["event",{...}]` and forwards it to the handler. Parsed straight
// from the library buffer (bounded by `length`): no String copy.
void HubLink::onEventPacket(const char* body, size_t length) {
  // Only "/hub,"-prefixed packets are ours; a packet without a namespace
  // belongs to "/" and must never be processed as /hub.
  if (!hasHubPrefix(body, length)) {
    return;
  }
  const size_t prefixLength = strlen(HUB_NAMESPACE) + 1;

  JsonDocument doc;
  if (deserializeJson(doc, body + prefixLength, length - prefixLength) != DeserializationError::Ok ||
      !doc.is<JsonArray>()) {
    Serial.println("[link] ignoring malformed event packet");
    return;
  }
  const char* event = doc[0].as<const char*>();
  if (event == nullptr) {
    return;
  }

  if (strcmp(event, HUB_CONNECTED_EVENT) == 0) {
    Serial.println("[link] registered with the backend");
    readySinceMs_ = millis();
    setState(State::Ready);
  }
  if (handler_ != nullptr) {
    handler_(event, doc[1]);
  }
}

// Parses `/hub,<id>[{...}]` (acknowledgement of one of our events).
void HubLink::onAckPacket(const char* body, size_t length) {
  if (!hasHubPrefix(body, length) || state_ != State::Ready) {
    return;
  }
  const size_t prefixLength = strlen(HUB_NAMESPACE) + 1;
  size_t i = prefixLength;
  uint32_t id = 0;
  size_t digits = 0;
  while (i < length && body[i] >= '0' && body[i] <= '9' && digits < 9) {
    id = id * 10 + static_cast<uint32_t>(body[i] - '0');
    ++i;
    ++digits;
  }
  if (digits == 0 || i >= length || body[i] != '[') {
    return;
  }

  JsonDocument doc;
  if (deserializeJson(doc, body + i, length - i) != DeserializationError::Ok || !doc.is<JsonArray>()) {
    return;
  }
  lastAckId_ = id;
  if (handler_ != nullptr) {
    handler_("hub:ack", doc[0]);
  }
}

}  // namespace gate
