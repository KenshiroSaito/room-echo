// Works out a recorded response off the main thread (spec 10-room-echo 5.8, 5.9): the
// calibration, the decay measures and the impulse responses the listening uses, with and
// without the synthesized band. The FFTs take a few hundred milliseconds, too long to keep the
// page waiting.
//
// The very first analysis in a fresh browser context is far slower (2 s on a quiet page, up to
// 13 s on a busy one) because the code has not been optimized yet. The engine therefore sends
// a warm-up job of a typical length when the first recording starts (docs/measurements.md, M2).

import { analyseRecording, listeningResponse, type RoomResponse } from '../sim/response';

export interface AnalysisRequest {
  raw: [Float32Array, Float32Array];
  distances: [number, number];
  /** A job only to get the code optimized; its result is dropped. */
  warmUp?: boolean;
}

export interface AnalysisResult {
  warmUp?: boolean;
  response: RoomResponse;
  /** The responses each ear hears, with the band above 3.5 kHz filled in and without. */
  listening: { filled: [Float32Array, Float32Array]; plain: [Float32Array, Float32Array] };
}

self.onmessage = (event: MessageEvent<AnalysisRequest>) => {
  const { raw, distances, warmUp } = event.data;
  const response = analyseRecording(raw, { distances });
  const ears = (fill: boolean): [Float32Array, Float32Array] => [
    listeningResponse(response.computed[0], response.synthesized[0], fill),
    listeningResponse(response.computed[1], response.synthesized[1], fill),
  ];
  const result: AnalysisResult = {
    warmUp,
    response,
    listening: { filled: ears(true), plain: ears(false) },
  };
  const buffers = [
    ...response.computed,
    ...response.synthesized,
    response.decayDb,
    ...result.listening.filled,
    ...result.listening.plain,
  ].map((a) => a.buffer as ArrayBuffer);
  (self as unknown as Worker).postMessage(result, buffers);
};
