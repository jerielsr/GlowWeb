import type { Fixture, FixtureLook, Look } from './types';

const UDMX_VENDOR_ID = 0x16c0;
const UDMX_PRODUCT_ID = 0x05dc;

type UsbDeviceLike = {
  productName?: string;
  opened: boolean;
  open(): Promise<void>;
  close(): Promise<void>;
  controlTransferOut(setup: { requestType: 'vendor'; recipient: 'device'; request: number; value: number; index: number }, data: BufferSource): Promise<{ status: string }>;
};

type UsbNavigator = Navigator & { usb?: { requestDevice(options: { filters: Array<{ vendorId: number; productId?: number }> }): Promise<UsbDeviceLike> } };

function toRgb(color: string): [number, number, number] {
  const value = Number.parseInt(color.replace('#', ''), 16) || 0xffffff;
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function scaled(rgb: number[], intensity: number): number[] {
  return rgb.map((value) => Math.round(value * Math.max(0, Math.min(100, intensity)) / 100));
}

export function buildDmxFrame(fixtures: Fixture[], look: Look): Uint8Array {
  const frame = new Uint8Array(513); // DMX start code followed by channels 1–512.
  const write = (address: number, value: number) => {
    if (address >= 1 && address <= 512) frame[address] = Math.max(0, Math.min(255, value));
  };
  for (const fixture of fixtures) {
    if (!fixture.address || !['dmx-rgb', 'dmx-rgbw', 'dimmer'].includes(fixture.kind)) continue;
    const level: FixtureLook = look[fixture.id] || { intensity: 0, color: '#ffffff' };
    const address = Number(fixture.address);
    const rgb = scaled(toRgb(level.color), level.intensity);
    if (fixture.kind === 'dimmer') write(address, Math.round(level.intensity * 2.55));
    else {
      write(address, Math.round(level.intensity * 2.55));
      if (fixture.kind === 'dmx-rgb') {
        write(address + 1, rgb[0]); write(address + 2, rgb[1]); write(address + 3, rgb[2]);
      } else {
        const white = Math.min(...rgb);
        write(address + 1, rgb[0] - white); write(address + 2, rgb[1] - white); write(address + 3, rgb[2] - white); write(address + 4, white);
      }
    }
  }
  return frame;
}

export class UdmxOutput {
  private device: UsbDeviceLike | null = null;
  private busy = false;
  private queuedFrame: Uint8Array | null = null;
  private previousFrame: Uint8Array | null = null;

  get connected() { return Boolean(this.device?.opened); }
  get productName() { return this.device?.productName || 'uDMX USB interface'; }

  async connect(): Promise<string> {
    const usb = (navigator as UsbNavigator).usb;
    if (!usb) throw new Error('WebUSB is unavailable in this app context. Run the macOS desktop build and try again.');
    const device = await usb.requestDevice({ filters: [{ vendorId: UDMX_VENDOR_ID, productId: UDMX_PRODUCT_ID }] });
    await device.open();
    this.device = device;
    this.previousFrame = null;
    return this.productName;
  }

  async send(frame: Uint8Array): Promise<void> {
    if (!this.device?.opened) return;
    if (this.busy) { this.queuedFrame = frame.slice(); return; }
    this.busy = true;
    try {
      const payload = frame.slice();
      const changed: number[] = [];
      for (let channel = 1; channel <= 512; channel += 1) {
        if (!this.previousFrame || payload[channel] !== this.previousFrame[channel]) changed.push(channel);
      }
      // The uDMX vendor request writes one slot: channel-1 is wIndex and the DMX
      // level is wValue. Keep the frame cache so fades only send changed channels.
      for (const channel of changed) {
        const result = await this.device.controlTransferOut(
          { requestType: 'vendor', recipient: 'device', request: 1, value: payload[channel], index: channel - 1 },
          new Uint8Array([0]),
        );
        if (result.status !== 'ok') throw new Error(`uDMX channel ${channel} write failed (${result.status}).`);
      }
      this.previousFrame = payload;
    } finally {
      this.busy = false;
      const queued = this.queuedFrame;
      this.queuedFrame = null;
      if (queued) void this.send(queued).catch(() => {});
    }
  }

  async disconnect(): Promise<void> {
    if (!this.device) return;
    try { await this.device.close(); } catch { /* Ignore teardown errors. */ }
    this.device = null;
    this.previousFrame = null;
    this.queuedFrame = null;
  }
}
