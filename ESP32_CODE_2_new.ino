/*
 * AgriSense ESP32 IoT Node
 * FINAL VERSION (GPIO18 + OPEN-DRAIN RELAY)
 */

#include <WiFi.h>
#include <Firebase_ESP_Client.h>
#include <HTTPClient.h>
#include "DHT.h"
#include "addons/TokenHelper.h"

// --- 1. Wi-Fi Credentials ---
#define WIFI_SSID "YOUR_WIFI_SSID"
#define WIFI_PASSWORD "YOUR_WIFI_PASSWORD"

// --- 2. Firebase Credentials ---
#define API_KEY "YOUR_FIREBASE_API_KEY"
#define FIREBASE_PROJECT_ID "YOUR_FIREBASE_PROJECT_ID"
#define DATABASE_ID "(default)"

#define THINGSPEAK_WRITE_API_KEY "YOUR_THINGSPEAK_WRITE_API_KEY"

// --- 3. Hardware Pins ---
#define LDR_PIN 32
#define MOTOR_PIN 18   // ✅ CHANGED TO GPIO 18
#define DHT_PIN 4
#define SOIL_PIN 34

// --- 4. Relay Logic (Active-LOW + Open Drain) ---
#define RELAY_ON  LOW
#define RELAY_OFF HIGH

// --- 5. Sensor Settings ---
#define DHTTYPE DHT11
#define MOISTURE_THRESHOLD 40.0

DHT dht(DHT_PIN, DHTTYPE);

FirebaseData fbdo;
FirebaseAuth auth;
FirebaseConfig config;

unsigned long sendDataPrevMillis = 0;
unsigned long sendThingSpeakPrevMillis = 0;
bool wifiConfigured = true;
bool firebaseConfigured = true;
bool thingSpeakConfigured = true;

void setup() {
  Serial.begin(115200);

  wifiConfigured = strcmp(WIFI_SSID, "YOUR_WIFI_SSID") != 0 &&
                   strcmp(WIFI_PASSWORD, "YOUR_WIFI_PASSWORD") != 0;
  firebaseConfigured = strcmp(API_KEY, "YOUR_FIREBASE_API_KEY") != 0 &&
                       strcmp(FIREBASE_PROJECT_ID, "YOUR_FIREBASE_PROJECT_ID") != 0;
  thingSpeakConfigured = strcmp(THINGSPEAK_WRITE_API_KEY, "YOUR_THINGSPEAK_WRITE_API_KEY") != 0;

  if (!wifiConfigured) {
    Serial.println("Configuration required: set Wi-Fi credentials.");
  }
  if (!firebaseConfigured) {
    Serial.println("Firebase disabled: set Firebase credentials to enable Firestore updates.");
  }
  if (!thingSpeakConfigured) {
    Serial.println("ThingSpeak disabled: set its write API key to publish dashboard readings.");
  }

  pinMode(LDR_PIN, INPUT);

  // 🔥 OPEN-DRAIN CONFIGURATION
  pinMode(MOTOR_PIN, OUTPUT_OPEN_DRAIN);
  digitalWrite(MOTOR_PIN, RELAY_OFF); // Start with pump OFF

  dht.begin();

  if (wifiConfigured) {
    // --- WiFi Connection ---
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    Serial.print("Connecting to WiFi");
    while (WiFi.status() != WL_CONNECTED) {
      delay(500);
      Serial.print(".");
    }
    Serial.println("\nConnected!");

  }

  if (wifiConfigured && firebaseConfigured) {
    // --- Firebase Setup ---
    config.api_key = API_KEY;
    config.token_status_callback = tokenStatusCallback;

    Firebase.signUp(&config, &auth, "", "");
    Firebase.begin(&config, &auth);
    Firebase.reconnectWiFi(true);
  }
}

void loop() {
  if (wifiConfigured &&
     WiFi.status() == WL_CONNECTED &&
     (millis() - sendDataPrevMillis > 10000 || sendDataPrevMillis == 0)) {

    sendDataPrevMillis = millis();

    // --- A. SOIL MOISTURE ---
    analogRead(SOIL_PIN); delay(10); // stabilize
    int soilRaw = analogRead(SOIL_PIN);

    float soilMoisture = (4095.0 - (float)soilRaw) / (4095.0 - 1500.0) * 100.0;
    soilMoisture = constrain(soilMoisture, 0, 100);

    // --- B. TEMPERATURE & HUMIDITY ---
    float temp = dht.readTemperature();
    float humidity = dht.readHumidity();
    bool dhtValid = !isnan(temp) && !isnan(humidity);

    // --- C. LIGHT ---
    int ldrRaw = analogRead(LDR_PIN);
    float lightPercent = map(ldrRaw, 0, 4095, 0, 100);

    // --- D. IRRIGATION LOGIC ---
    bool irrigationActive = (soilMoisture < MOISTURE_THRESHOLD);

    digitalWrite(MOTOR_PIN, irrigationActive ? RELAY_ON : RELAY_OFF);

    // --- E. SERIAL OUTPUT ---
    Serial.println("\n========= FARM STATUS =========");
    Serial.print("Soil Raw:        "); Serial.println(soilRaw);
    Serial.print("Soil Moisture:   "); Serial.print(soilMoisture); Serial.println("%");
    Serial.print("Temperature:     ");
    if (dhtValid) {
      Serial.print(temp); Serial.println(" C");
    } else {
      Serial.println("Unavailable");
    }
    Serial.print("Humidity:        ");
    if (dhtValid) {
      Serial.print(humidity); Serial.println("%");
    } else {
      Serial.println("Unavailable");
    }
    Serial.print("Light Level:     "); Serial.print(lightPercent); Serial.println("%");
    Serial.print("Motor State:     ");
    Serial.println(irrigationActive ? ">> ON <<" : ">> OFF <<");
    Serial.print("GPIO18 Output:   ");
    Serial.println(irrigationActive ? "LOW (Relay ON)" : "HIGH (Relay OFF)");
    Serial.println("===============================");

    // --- F. FIREBASE UPDATE ---
    if (firebaseConfigured && Firebase.ready()) {
      FirebaseJson content;

      content.set("fields/soilMoisture/doubleValue", soilMoisture);
      if (dhtValid) {
        content.set("fields/temp/doubleValue", temp);
        content.set("fields/humidity/doubleValue", humidity);
      }
      content.set("fields/light/doubleValue", lightPercent);
      content.set("fields/irrigationActive/booleanValue", irrigationActive);

      String updateMask = "soilMoisture,light,irrigationActive";
      if (dhtValid) updateMask += ",temp,humidity";

      Firebase.Firestore.patchDocument(
        &fbdo,
        FIREBASE_PROJECT_ID,
        DATABASE_ID,
        "sensors/current",
        content.raw(),
        updateMask.c_str()
      );
    }

    // Send the shared sensor fields to ThingSpeak for the web dashboard.
    if (thingSpeakConfigured &&
        (millis() - sendThingSpeakPrevMillis >= 15000 || sendThingSpeakPrevMillis == 0)) {
      sendThingSpeakPrevMillis = millis();
      HTTPClient http;
      http.begin("http://api.thingspeak.com/update");
      http.addHeader("Content-Type", "application/x-www-form-urlencoded");

      String payload = "api_key=" + String(THINGSPEAK_WRITE_API_KEY) +
                       "&field3=" + String(soilMoisture, 1) +
                       "&field5=" + String(lightPercent, 1) +
                       "&field6=" + String(irrigationActive ? 1 : 0);
      if (dhtValid) {
        payload += "&field1=" + String(temp, 1) +
                   "&field2=" + String(humidity, 1);
      }

      int httpStatus = http.POST(payload);
      if (httpStatus <= 0) {
        Serial.print("ThingSpeak error: ");
        Serial.println(http.errorToString(httpStatus));
      } else {
        String responseBody = http.getString();
        if (httpStatus != 200) {
          Serial.print("ThingSpeak HTTP status: ");
          Serial.println(httpStatus);
          Serial.println(responseBody);
        } else if (responseBody == "0") {
          Serial.println("ThingSpeak rejected the update; check the write key and update interval.");
        }
      }
      http.end();
    }
  }
}