export interface BleWatchConnection {
  deviceName: string;
  mode: 'bluetooth' | 'virtual';
  batteryPct: number | null;
  disconnect: () => void;
}

export function isWebBluetoothSupported(): boolean {
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}

/**
 * Connects to any real Bluetooth Low Energy Smartwatch or Fitness Band via Web Bluetooth
 * (subscribes to Heart Rate 0x180D and reads Battery Service 0x180F when available).
 */
export async function connectSmartwatchBle(
  onHeartRate: (bpm: number) => void,
  onBattery: (pct: number | null) => void,
  onDisconnect: () => void
): Promise<BleWatchConnection> {
  if (!isWebBluetoothSupported()) {
    throw new Error('Bluetooth pairing in browser requires Chrome or Edge over HTTPS / localhost.');
  }

  const bt = (
    navigator as unknown as {
      bluetooth: {
        requestDevice: (opts: unknown) => Promise<{
          name?: string;
          gatt?: {
            connect: () => Promise<{
              disconnect: () => void;
              getPrimaryService: (uuid: string) => Promise<{
                getCharacteristic: (uuid: string) => Promise<{
                  readValue?: () => Promise<DataView>;
                  startNotifications: () => Promise<void>;
                  addEventListener: (evt: string, cb: (e: unknown) => void) => void;
                }>;
              }>;
            }>;
          };
          addEventListener: (evt: string, cb: () => void) => void;
        }>;
      };
    }
  ).bluetooth;

  const device = await bt.requestDevice({
    acceptAllDevices: true,
    optionalServices: ['heart_rate', 'battery_service', 'device_information', 'generic_access'],
  });

  device.addEventListener('gattserverdisconnected', onDisconnect);
  const server = await device.gatt!.connect();

  let batteryPct: number | null = null;
  try {
    const batService = await server.getPrimaryService('battery_service');
    const batChar = await batService.getCharacteristic('battery_level');
    if (batChar.readValue) {
      const val = await batChar.readValue();
      batteryPct = val.getUint8(0);
      onBattery(batteryPct);
    }
  } catch {
    onBattery(null);
  }

  try {
    const hrService = await server.getPrimaryService('heart_rate');
    const hrChar = await hrService.getCharacteristic('heart_rate_measurement');
    await hrChar.startNotifications();
    hrChar.addEventListener('characteristicvaluechanged', (evt: unknown) => {
      const target = (evt as { target?: { value?: DataView } }).target;
      const val = target?.value;
      if (!val) return;
      const flags = val.getUint8(0);
      const is16Bit = (flags & 0x01) !== 0;
      const bpm = is16Bit ? val.getUint16(1, true) : val.getUint8(1);
      onHeartRate(bpm);
    });
  } catch {
    // Watch still stays connected for remote wrist actions even without continuous HR stream
  }

  return {
    deviceName: device.name || 'Bluetooth Smartwatch',
    mode: 'bluetooth',
    batteryPct,
    disconnect: () => server.disconnect(),
  };
}

/**
 * Starts a simulated live Bluetooth smartwatch link so users can pair, view BPM/battery,
 * and trigger Start / Done / +10m wrist actions even without a nearby BLE band.
 */
export function connectVirtualBluetoothWatch(
  onHeartRate: (bpm: number) => void,
  onBattery: (pct: number | null) => void,
  onDisconnect: () => void,
  deviceName = 'BathSafe Smart Band (Bluetooth)'
): BleWatchConnection {
  let active = true;
  let bpm = 74;
  onHeartRate(bpm);
  onBattery(92);

  const timer = window.setInterval(() => {
    if (!active) return;
    const delta = Math.round((Math.random() - 0.5) * 4);
    bpm = Math.max(66, Math.min(86, bpm + delta));
    onHeartRate(bpm);
  }, 3500);

  return {
    deviceName,
    mode: 'virtual',
    batteryPct: 92,
    disconnect: () => {
      if (!active) return;
      active = false;
      window.clearInterval(timer);
      onDisconnect();
    },
  };
}
