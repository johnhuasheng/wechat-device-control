#include <HTTPClient.h>
#include <WiFi.h>
#include <cstdio>
#include <cstring>

#if __has_include("secrets.h")
#include "secrets.h"
#else
#include "secrets.example.h"
#endif

constexpr int ANGLE_MIN = 45;
constexpr int ANGLE_MAX = 135;
constexpr int SERVO_CENTER = 90;
constexpr int PWM_HZ = 50;
constexpr int PWM_BITS = 14;
constexpr int PERIOD_US = 20000;
constexpr int CENTER_US = 1500;
constexpr int US_PER_DEGREE = 5;

int pan = SERVO_CENTER;
int tilt = SERVO_CENTER;
bool ready = false;
String pollUrl;
String authorization;
String lastCommand;
String acknowledgement = "-";

bool applyAngle(int pin, bool reversed, int angle) {
  if (angle < ANGLE_MIN || angle > ANGLE_MAX) return false;
  const int offset = (angle - SERVO_CENTER) * US_PER_DEGREE;
  const int pulse = CENTER_US + (reversed ? -offset : offset);
  const int duty = (pulse * ((1 << PWM_BITS) - 1) + PERIOD_US / 2) / PERIOD_US;
  return ledcWrite(pin, duty);
}

void executeCommand(const String& response) {
  char id[37];
  char trailing;
  int newPan;
  int newTilt;
  if (sscanf(response.c_str(), "%36s %d %d %c", id, &newPan, &newTilt, &trailing) != 3) return;
  if (strlen(id) != 36 || strspn(id, "0123456789abcdef-") != 36 || lastCommand == id) return;
  if (newPan < ANGLE_MIN || newPan > ANGLE_MAX || newTilt < ANGLE_MIN || newTilt > ANGLE_MAX) return;

  lastCommand = id;
  acknowledgement = "!";
  acknowledgement += id;
  const bool panApplied = applyAngle(PAN_PIN, PAN_REVERSED, newPan);
  const bool tiltApplied = applyAngle(TILT_PIN, TILT_REVERSED, newTilt);
  if (panApplied) pan = newPan;
  if (tiltApplied) tilt = newTilt;
  if (panApplied && tiltApplied) acknowledgement = id;
}

void setup() {
  Serial.begin(115200);
  if (strcmp(WIFI_SSID, "YOUR_WIFI_NAME") == 0 || strlen(CONTROL_TOKEN) < 24 ||
      strcmp(CONTROL_TOKEN, "COPY_DEVICE_CONTROL_TOKEN") == 0) {
    Serial.println("Copy secrets.example.h to secrets.h and configure the gateway.");
    return;
  }

  ready = ledcAttach(PAN_PIN, PWM_HZ, PWM_BITS) &&
          ledcAttach(TILT_PIN, PWM_HZ, PWM_BITS) &&
          applyAngle(PAN_PIN, PAN_REVERSED, pan) &&
          applyAngle(TILT_PIN, TILT_REVERSED, tilt);
  if (!ready) {
    ledcDetach(PAN_PIN);
    ledcDetach(TILT_PIN);
    Serial.println("PWM setup failed. Check board model and GPIO pins.");
    return;
  }

  pollUrl = String(GATEWAY_URL) + "/api/v1/hardware/" + DEVICE_ID + "/poll";
  authorization = String("Bearer ") + CONTROL_TOKEN;
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

void loop() {
  if (!ready || WiFi.status() != WL_CONNECTED) {
    delay(500);
    return;
  }

  WiFiClient connection;
  HTTPClient http;
  http.setConnectTimeout(600);
  http.setTimeout(650);
  if (http.begin(connection, pollUrl)) {
    http.addHeader("Authorization", authorization);
    http.addHeader("Content-Type", "text/plain");
    const String report = acknowledgement + " " + pan + " " + tilt;
    const int status = http.POST(report);
    if (status == 200) {
      executeCommand(http.getString());
    } else {
      static unsigned long lastMessage = 0;
      if (millis() - lastMessage > 2500) {
        Serial.printf("Gateway poll failed: %d\n", status);
        lastMessage = millis();
      }
    }
    http.end();
  }
  delay(160);
}
