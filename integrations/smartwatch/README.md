# Smartwatch & Home Assistant Integration Guide

BathSafe is designed so elders **never need to carry their phone into the bathroom**.

## 1. Smartwatch Integration (Web Bluetooth + Apple Watch / Wear OS)
- **Web Bluetooth Live Pairing**: In the BathSafe UI (`Alexa & Smartwatch` tab), click **Connect Bluetooth Watch / Band** to pair via `navigator.bluetooth` (`heart_rate` `0x180D` / fitness band service).
- **Apple Watch (Apple Shortcuts)** / **Wear OS Companion Tile**:
  Configure a 1-tap Watch Shortcut or Wear OS complication calling:
  ```http
  POST https://<YOUR_BATHSAFE_HOST>/api/integrations/watch-action
  Authorization: Bearer <USER_TOKEN>
  Content-Type: application/json

  { "action": "done" }
  ```
  Supported actions: `"start"`, `"done"`, `"extend"`.

## 2. Home Assistant (`configuration.yaml`) / Google Home Webhook
Add a REST command in Home Assistant triggered by a bathroom door sensor or smart button outside the door:
```yaml
rest_command:
  bathsafe_door_enter:
    url: "https://<YOUR_BATHSAFE_HOST>/api/integrations/door-sensor"
    method: POST
    headers:
      authorization: "Bearer {{ states('input_text.bathsafe_token') }}"
      content-type: "application/json"
    payload: '{"deviceId": "bathroom-door-01", "event": "entered"}'
```

## 3. Amazon Alexa Skill
Upload `integrations/alexa/skill-manifest.json` to the Alexa Developer Console (`en-IN` & `hi-IN`) and point the endpoint to the `alexaSkillHandler` AWS Lambda ARN.
