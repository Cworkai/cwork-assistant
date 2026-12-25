import * as ort from 'onnxruntime-node';
import type { WakeWordDetector, WakeWordDetectorFactory, WakeWordListener } from './types.js';

/**
 * Taken from melina-bot (github.com/cozfuttu/melina-bot), reduced to one keyword.
 *
 * Node.js port of the openWakeWord (https://github.com/dscripka/openWakeWord) streaming inference pipeline,
 * running the project's ONNX models with onnxruntime-node:
 *
 *   16 kHz PCM16 ──(80 ms = 1280 samples)──▶ melspectrogram.onnx ──▶ 32-bin mel frames (10 ms hop)
 *      ──(window of 76 frames, step 8)──▶ embedding_model.onnx ──▶ 96-dim speech embedding per 80 ms
 *      ──(last 16 embeddings)──▶ <wakeword>.onnx ──▶ probability
 *
 * The numbers below mirror `openwakeword.utils.AudioFeatures` and `openwakeword.model.Model.predict` so that
 * models trained with openWakeWord's training notebook behave the same here as in Python.
 */

export const OPENWAKEWORD_SAMPLE_RATE = 16_000;
/** openWakeWord scores audio in 80 ms chunks. */
export const OPENWAKEWORD_FRAME_LENGTH = 1_280;

const MEL_HOP = 160;
const MEL_LOOKBACK = MEL_HOP * 3; // extra samples prepended to each chunk so the STFT windows line up
const MEL_BINS = 32;
const EMBEDDING_WINDOW = 76; // mel frames per embedding
const EMBEDDING_STEP = 8; // mel frames between embeddings (= 1280 samples)
const EMBEDDING_DIM = 96;
const MEL_BUFFER_MAX = 970; // ~10 s
const FEATURE_BUFFER_MAX = 120; // ~10 s
const WARMUP_PREDICTIONS = 5; // openWakeWord returns 0 for the first 5 predictions of a stream
const MAX_QUEUED_FRAMES = 25; // 2 s; beyond that the CPU cannot keep up and old audio is dropped

export interface OpenWakeWordOptions {
  readonly melspectrogramModelPath: string;
  readonly embeddingModelPath: string;
  /** Keyword model, for example "Hey Cora". */
  readonly wakeModelPath: string;
  /** Score in [0, 1] at or above which a frame counts as a detection. openWakeWord's default is 0.5. */
  readonly threshold: number;
  /** Consecutive frames that must be at/above the threshold before firing (openWakeWord `patience`). */
  readonly patienceFrames: number;
  /** Minimum time between two detections of the same keyword. */
  readonly debounceMs: number;
  /** Threads per ONNX Runtime session; 1 is plenty for these tiny models and keeps per-user cost predictable. */
  readonly threads: number;
}

interface WakeModel {
  readonly session: ort.InferenceSession;
  readonly inputName: string;
  readonly outputName: string;
  /** Number of embedding frames the model consumes (16 for all official models). */
  readonly featureFrames: number;
}

/**
 * Loads the ONNX models once and hands out per-stream detectors. Sessions are shared between detectors
 * (ONNX Runtime sessions are stateless and safe to run concurrently); all per-stream state lives in the detector.
 */
export class OpenWakeWordEngine implements WakeWordDetectorFactory {
  private constructor(
    private readonly melspec: ort.InferenceSession,
    private readonly embedding: ort.InferenceSession,
    private readonly model: WakeModel,
    /** Embeddings of 4 s of noise, used to seed every new stream exactly like openWakeWord does. */
    private readonly seedFeatures: readonly Float32Array[],
    private readonly options: OpenWakeWordOptions,
  ) {}

  static async load(options: OpenWakeWordOptions): Promise<OpenWakeWordEngine> {
    const sessionOptions: ort.InferenceSession.SessionOptions = {
      executionProviders: ['cpu'],
      intraOpNumThreads: options.threads,
      interOpNumThreads: 1,
      graphOptimizationLevel: 'all',
      logSeverityLevel: 3,
    };
    const [melspec, embedding, wake] = await Promise.all([
      ort.InferenceSession.create(options.melspectrogramModelPath, sessionOptions),
      ort.InferenceSession.create(options.embeddingModelPath, sessionOptions),
      ort.InferenceSession.create(options.wakeModelPath, sessionOptions),
    ]);
    const model = describeWakeModel(wake);
    const seed = await new OpenWakeWordEngine(melspec, embedding, model, [], options).computeSeedFeatures();
    return new OpenWakeWordEngine(melspec, embedding, model, seed, options);
  }

  create(onDetection: WakeWordListener): OpenWakeWordDetector {
    return new OpenWakeWordDetector(this, this.model, this.seedFeatures, this.options, onDetection);
  }

  async release(): Promise<void> {
    await Promise.allSettled([
      this.melspec.release(),
      this.embedding.release(),
      this.model.session.release(),
    ]);
  }

  // ------------------------------------------------------------------------------------------------
  // Model calls (shared by all detectors)
  // ------------------------------------------------------------------------------------------------

  /** Mel spectrogram of raw int16 samples (passed as float32 without scaling). Returns rows of 32 bins. */
  async melFrames(samples: Int16Array): Promise<Float32Array[]> {
    const input = new ort.Tensor('float32', Float32Array.from(samples), [1, samples.length]);
    const result = await this.melspec.run({ [this.melspec.inputNames[0] as string]: input });
    const output = result[this.melspec.outputNames[0] as string] as ort.Tensor;
    const data = output.data as Float32Array;
    const frames: Float32Array[] = [];
    for (let i = 0; i + MEL_BINS <= data.length; i += MEL_BINS) {
      const row = new Float32Array(MEL_BINS);
      // openWakeWord applies spec / 10 + 2 to match Google's reference speech_embedding frontend.
      for (let j = 0; j < MEL_BINS; j++) row[j] = (data[i + j] as number) / 10 + 2;
      frames.push(row);
    }
    return frames;
  }

  /** Embeds a batch of 76-frame mel windows. Returns one 96-dim vector per window. */
  async embed(windows: readonly Float32Array[][]): Promise<Float32Array[]> {
    const batch = windows.length;
    const flat = new Float32Array(batch * EMBEDDING_WINDOW * MEL_BINS);
    for (let b = 0; b < batch; b++) {
      const window = windows[b] as Float32Array[];
      for (let f = 0; f < EMBEDDING_WINDOW; f++) flat.set(window[f] as Float32Array, (b * EMBEDDING_WINDOW + f) * MEL_BINS);
    }
    const input = new ort.Tensor('float32', flat, [batch, EMBEDDING_WINDOW, MEL_BINS, 1]);
    const result = await this.embedding.run({ [this.embedding.inputNames[0] as string]: input });
    const data = (result[this.embedding.outputNames[0] as string] as ort.Tensor).data as Float32Array;
    const out: Float32Array[] = [];
    for (let b = 0; b < batch; b++) out.push(data.slice(b * EMBEDDING_DIM, (b + 1) * EMBEDDING_DIM));
    return out;
  }

  /** Scores the most recent `model.featureFrames` embeddings. Multi-output models yield their highest class score. */
  async score(model: WakeModel, features: readonly Float32Array[]): Promise<number> {
    const n = model.featureFrames;
    const flat = new Float32Array(n * EMBEDDING_DIM);
    for (let i = 0; i < n; i++) flat.set(features[i] as Float32Array, i * EMBEDDING_DIM);
    const input = new ort.Tensor('float32', flat, [1, n, EMBEDDING_DIM]);
    const result = await model.session.run({ [model.inputName]: input });
    const data = (result[model.outputName] as ort.Tensor).data as Float32Array;
    let best = 0;
    for (const v of data) if (v > best) best = v;
    return best;
  }

  /**
   * openWakeWord initialises every stream's feature buffer with the embeddings of 4 s of random noise so the
   * classifier always sees a full 16-frame input. We do it once with a fixed seed and copy it per detector.
   */
  private async computeSeedFeatures(): Promise<Float32Array[]> {
    const samples = new Int16Array(OPENWAKEWORD_SAMPLE_RATE * 4);
    let state = 0x2545f491; // deterministic LCG, values in [-1000, 1000) like openWakeWord's np.random.randint
    for (let i = 0; i < samples.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      samples[i] = (state % 2000) - 1000;
    }
    const mel = await this.melFrames(samples);
    const windows: Float32Array[][] = [];
    for (let start = 0; start + EMBEDDING_WINDOW <= mel.length; start += EMBEDDING_STEP) {
      windows.push(mel.slice(start, start + EMBEDDING_WINDOW));
    }
    return this.embed(windows);
  }
}

function describeWakeModel(session: ort.InferenceSession): WakeModel {
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  if (!inputName || !outputName) throw new Error('The wake word model has no inputs/outputs');
  const meta = (session as { inputMetadata?: ReadonlyArray<{ shape?: ReadonlyArray<number | string> }> }).inputMetadata?.[0];
  const dim = meta?.shape?.[1];
  const featureFrames = typeof dim === 'number' && dim > 0 ? dim : 16;
  return { session, inputName, outputName, featureFrames };
}

/**
 * Per-stream state: raw-sample lookback, mel-frame buffer, embedding buffer, score history and a frame queue.
 * Frames are processed strictly in order, one at a time, because every step depends on the previous one.
 */
export class OpenWakeWordDetector implements WakeWordDetector {
  readonly frameLength = OPENWAKEWORD_FRAME_LENGTH;
  readonly sampleRate = OPENWAKEWORD_SAMPLE_RATE;

  private readonly queue: Int16Array[] = [];
  private draining = false;
  private drainPromise: Promise<void> = Promise.resolve();
  private released = false;
  private droppedSinceWarning = 0;

  private previousTail: Int16Array | null = null;
  private melBuffer: Float32Array[];
  private featureBuffer: Float32Array[];
  private predictions = 0;
  private recentScores: number[] = [];
  private lastDetectionAt = 0;

  constructor(
    private readonly engine: OpenWakeWordEngine,
    private readonly model: WakeModel,
    seedFeatures: readonly Float32Array[],
    private readonly options: OpenWakeWordOptions,
    private readonly onDetection: WakeWordListener,
  ) {
    // openWakeWord starts with a mel buffer of ones (76 x 32) and the noise-seeded feature buffer.
    this.melBuffer = Array.from({ length: EMBEDDING_WINDOW }, () => new Float32Array(MEL_BINS).fill(1));
    this.featureBuffer = seedFeatures.map((row) => row.slice());
  }

  process(frame: Int16Array): void {
    if (this.released) return;
    if (frame.length !== OPENWAKEWORD_FRAME_LENGTH) {
      throw new Error(`openWakeWord expects frames of ${OPENWAKEWORD_FRAME_LENGTH} samples, got ${frame.length}`);
    }
    if (this.queue.length >= MAX_QUEUED_FRAMES) {
      this.queue.shift();
      if (this.droppedSinceWarning++ === 0) console.warn('Wake word detection is falling behind; dropping audio');
    }
    this.queue.push(frame.slice());
    if (!this.draining) this.drainPromise = this.drain();
  }

  /** Resolves once every queued frame has been scored (useful for tests and batch processing). */
  flush(): Promise<void> {
    return this.drainPromise;
  }

  release(): void {
    this.released = true;
    this.queue.length = 0;
  }

  private async drain(): Promise<void> {
    this.draining = true;
    try {
      while (!this.released && this.queue.length > 0) {
        const frame = this.queue.shift() as Int16Array;
        await this.step(frame);
      }
    } catch (err) {
      console.error('Wake word detection failed and is now off:', err);
      this.released = true;
    } finally {
      this.draining = false;
      this.droppedSinceWarning = 0;
    }
  }

  private async step(frame: Int16Array): Promise<void> {
    // 1) Mel spectrogram of [tail of previous chunk (480 samples), this chunk] -> 8 new frames (5 for the very first).
    let melInput: Int16Array;
    if (this.previousTail) {
      melInput = new Int16Array(MEL_LOOKBACK + frame.length);
      melInput.set(this.previousTail, 0);
      melInput.set(frame, MEL_LOOKBACK);
    } else {
      melInput = frame;
    }
    this.previousTail = frame.slice(frame.length - MEL_LOOKBACK);
    const newMel = await this.engine.melFrames(melInput);
    if (this.released) return;
    this.melBuffer.push(...newMel);
    if (this.melBuffer.length > MEL_BUFFER_MAX) this.melBuffer.splice(0, this.melBuffer.length - MEL_BUFFER_MAX);

    // 2) One new embedding from the most recent 76 mel frames.
    if (this.melBuffer.length >= EMBEDDING_WINDOW) {
      const [embedding] = await this.engine.embed([this.melBuffer.slice(-EMBEDDING_WINDOW)]);
      if (this.released) return;
      this.featureBuffer.push(embedding as Float32Array);
      if (this.featureBuffer.length > FEATURE_BUFFER_MAX) this.featureBuffer.splice(0, this.featureBuffer.length - FEATURE_BUFFER_MAX);
    }

    // 3) Score the keyword model on the latest embeddings.
    this.predictions++;
    if (this.featureBuffer.length < this.model.featureFrames) return;
    const score = await this.engine.score(this.model, this.featureBuffer.slice(-this.model.featureFrames));
    if (this.released) return;
    this.evaluate(this.predictions <= WARMUP_PREDICTIONS ? 0 : score);
  }

  private evaluate(score: number): void {
    const { patienceFrames, threshold, debounceMs } = this.options;
    this.recentScores = [...this.recentScores, score].slice(-patienceFrames);
    if (this.recentScores.length < patienceFrames || this.recentScores.some((s) => s < threshold)) return;

    const now = Date.now();
    if (now - this.lastDetectionAt < debounceMs) return;
    this.lastDetectionAt = now;
    this.recentScores = [];
    this.onDetection(score);
  }
}
