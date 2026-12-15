/**
 * Subtle synthesized WebAudio optical-glass micro-ticks for Microstructure Tape replay.
 * Pitch and stereo pan map cleanly to price impact and fill size. Zero external audio assets.
 */
class TapeSoundEngine {
  private ctx: AudioContext | null = null;
  enabled = false;

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (on && typeof window !== "undefined" && !this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (on && this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  tick(price01: number, usdc: number, role: "focal" | "sibling" | "other"): void {
    if (!this.enabled || !this.ctx || this.ctx.state !== "running") return;
    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      const panner = this.ctx.createStereoPanner ? this.ctx.createStereoPanner() : null;

      // Map price [0..1] to crisp harmonic glass range 360Hz..1240Hz
      const baseFreq = 360 + Math.max(0, Math.min(1, price01)) * 880;
      osc.type = role === "focal" ? "triangle" : "sine";
      osc.frequency.setValueAtTime(baseFreq, now);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.12, now + 0.045);

      const amp =
        role === "focal"
          ? Math.min(0.08, 0.03 + Math.log10(Math.max(usdc, 100)) * 0.01)
          : role === "sibling"
          ? 0.045
          : 0.018;

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(amp, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + (role === "focal" ? 0.095 : 0.05));

      if (panner) {
        // Stereo pan maps subtly to price level (-0.6 left to +0.6 right)
        panner.pan.setValueAtTime((price01 - 0.5) * 1.1, now);
        osc.connect(gain);
        gain.connect(panner);
        panner.connect(this.ctx.destination);
      } else {
        osc.connect(gain);
        gain.connect(this.ctx.destination);
      }

      osc.start(now);
      osc.stop(now + 0.11);
    } catch {
      // Never block UI on audio errors
    }
  }
}

export const tapeSound = new TapeSoundEngine();
