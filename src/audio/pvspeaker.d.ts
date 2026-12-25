/** The package ships without type information that TypeScript can find. */
declare module '@picovoice/pvspeaker-node' {
  export class PvSpeaker {
    constructor(sampleRate: number, bitsPerSample: number, options?: { bufferSizeSecs?: number; deviceIndex?: number });
    start(): void;
    stop(): void;
    /** Returns how many samples fit in the device buffer. */
    write(pcm: ArrayBuffer): number;
    getSelectedDevice(): string;
    release(): void;
    static getAvailableDevices(): string[];
  }
}
