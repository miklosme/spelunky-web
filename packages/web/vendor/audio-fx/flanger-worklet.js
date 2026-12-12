/**
 * DirectSound DSFXFlanger AudioWorkletProcessor and standalone DSP delay line.
 *
 * Web Audio clamps any DelayNode inside a feedback cycle to at least 1 render quantum
 * (128 samples, ~2.90 ms at 44.1 kHz), which pins DirectSound's 2 ms +/- 2 ms flanger
 * sweep mostly flat. Implementing the modulated feedback delay line inside an
 * AudioWorkletProcessor removes the 128-sample floor and supports sub-millisecond
 * delays down to 1 sample with linear interpolation and configurable stereo LFO phase.
 *
 * This module has zero dependencies and exports `FlangerDsp` so Bun tests can
 * exercise the exact same delay-line code headlessly.
 */

const TWO_PI = Math.PI * 2;

export class FlangerDsp {
  /**
   * @param {number} sampleRate
   * @param {{
   *   wetDryMix?: number,
   *   depthSec?: number,
   *   feedback?: number,
   *   frequencyHz?: number,
   *   delaySec?: number,
   *   phaseRad?: number,
   * }} [options]
   */
  constructor(sampleRate, options = {}) {
    this.sampleRate = sampleRate || 44100;
    this.wetDryMix = options.wetDryMix ?? 0.5;
    this.delaySec = options.delaySec ?? 0.002;
    this.depthSec = options.depthSec ?? 0.0018;
    this.feedback = options.feedback ?? -0.5;
    this.frequencyHz = options.frequencyHz ?? 0.25;
    this.phaseRad = options.phaseRad ?? 0;

    // Ring buffer large enough for base delay + depth + safety margin (min 20 ms)
    const maxSec = Math.max(0.02, this.delaySec + this.depthSec + 0.005);
    this.bufLen = Math.ceil(this.sampleRate * maxSec) + 4;
    this.bufL = new Float32Array(this.bufLen);
    this.bufR = new Float32Array(this.bufLen);
    this.writeIdx = 0;
    this.lfoPhase = 0;
  }

  /**
   * Processes one stereo block in place (or mono input duplicated to stereo).
   * @param {Float32Array} inL
   * @param {Float32Array} inR
   * @param {Float32Array} outL
   * @param {Float32Array} outR
   */
  processBlock(inL, inR, outL, outR) {
    const n = outL.length;
    const sr = this.sampleRate;
    const bufLen = this.bufLen;
    const bufL = this.bufL;
    const bufR = this.bufR;
    const dryGain = 1 - this.wetDryMix;
    const wetGain = this.wetDryMix;
    const fb = this.feedback;
    const baseSamples = this.delaySec * sr;
    const depthSamples = this.depthSec * sr;
    const phaseInc = (TWO_PI * this.frequencyHz) / sr;
    const phaseOffR = this.phaseRad;
    const maxDelay = bufLen - 2;

    let w = this.writeIdx;
    let phase = this.lfoPhase;

    for (let i = 0; i < n; i++) {
      const xL = inL[i] || 0;
      const xR = inR[i] || 0;

      // Sub-millisecond modulated delay times (down to 1 sample, no 128-sample clamp)
      let dL = baseSamples + depthSamples * Math.sin(phase);
      if (dL < 1) dL = 1;
      else if (dL > maxDelay) dL = maxDelay;

      let dR = baseSamples + depthSamples * Math.sin(phase + phaseOffR);
      if (dR < 1) dR = 1;
      else if (dR > maxDelay) dR = maxDelay;

      // Read linearly interpolated delayed sample from ring buffer
      let rL = w - dL;
      if (rL < 0) rL += bufLen;
      const iL0 = Math.floor(rL);
      const iL1 = iL0 + 1 < bufLen ? iL0 + 1 : 0;
      const fL = rL - iL0;
      const delayedL = bufL[iL0] + (bufL[iL1] - bufL[iL0]) * fL;

      let rR = w - dR;
      if (rR < 0) rR += bufLen;
      const iR0 = Math.floor(rR);
      const iR1 = iR0 + 1 < bufLen ? iR0 + 1 : 0;
      const fR = rR - iR0;
      const delayedR = bufR[iR0] + (bufR[iR1] - bufR[iR0]) * fR;

      // Write input + feedback into ring buffer
      bufL[w] = xL + delayedL * fb;
      bufR[w] = xR + delayedR * fb;

      // DirectSound DMO IMediaObjectInPlace::Process saturates 16-bit PCM output to [-1, 1]
      // per secondary buffer after effects (no soft limiter or gain reduction).
      let yL = xL * dryGain + delayedL * wetGain;
      if (yL > 1) yL = 1;
      else if (yL < -1) yL = -1;
      let yR = xR * dryGain + delayedR * wetGain;
      if (yR > 1) yR = 1;
      else if (yR < -1) yR = -1;
      outL[i] = yL;
      outR[i] = yR;

      w = w + 1 < bufLen ? w + 1 : 0;
      phase += phaseInc;
      if (phase >= TWO_PI) phase -= TWO_PI;
    }

    this.writeIdx = w;
    this.lfoPhase = phase;
  }
}

if (typeof AudioWorkletProcessor !== "undefined" && typeof registerProcessor === "function") {
  class DsfxFlangerProcessor extends AudioWorkletProcessor {
    constructor(options) {
      super();
      const opts = (options && options.processorOptions) || {};
      this.dsp = new FlangerDsp(sampleRate, opts);
      this.alive = true;
      this.port.onmessage = (ev) => {
        if (ev.data === "stop") this.alive = false;
      };
    }

    process(inputs, outputs) {
      if (!this.alive) return false;
      const input = inputs[0];
      const output = outputs[0];
      if (!output || output.length === 0) return true;
      const outL = output[0];
      const outR = output.length > 1 ? output[1] : outL;
      const inL = input && input.length > 0 ? input[0] : new Float32Array(outL.length);
      const inR = input && input.length > 1 ? input[1] : inL;
      this.dsp.processBlock(inL, inR, outL, outR);
      return true;
    }
  }

  registerProcessor("dsfx-flanger", DsfxFlangerProcessor);
}
