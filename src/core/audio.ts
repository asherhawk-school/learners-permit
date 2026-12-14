/** Tiny synthesized sound set: engine, tyres, blinker, horn, siren, crash, chimes. */
export class Audio {
  ctx: AudioContext | null = null;
  master!: GainNode;
  private eng1!: OscillatorNode; private eng2!: OscillatorNode; private engGain!: GainNode; private engFilter!: BiquadFilterNode;
  private squeal!: GainNode; private squealSrc!: AudioBufferSourceNode;
  private horn!: GainNode;
  private siren!: OscillatorNode; private sirenGain!: GainNode;
  private rain!: GainNode;
  volume = 0.6;
  muted = false;

  /** Must be called from a user gesture. */
  start() {
    if (this.ctx) { if (this.ctx.state === 'suspended') void this.ctx.resume(); return; }
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain(); this.master.gain.value = this.volume; this.master.connect(ctx.destination);
    // engine: two detuned saws through a low-pass
    this.engFilter = ctx.createBiquadFilter(); this.engFilter.type = 'lowpass'; this.engFilter.frequency.value = 600;
    this.engGain = ctx.createGain(); this.engGain.gain.value = 0;
    this.eng1 = ctx.createOscillator(); this.eng1.type = 'sawtooth';
    this.eng2 = ctx.createOscillator(); this.eng2.type = 'square';
    const g2 = ctx.createGain(); g2.gain.value = 0.35;
    this.eng1.connect(this.engFilter); this.eng2.connect(g2); g2.connect(this.engFilter);
    this.engFilter.connect(this.engGain); this.engGain.connect(this.master);
    this.eng1.start(); this.eng2.start();
    // noise buffer (tyre squeal / rain)
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.squealSrc = ctx.createBufferSource(); this.squealSrc.buffer = buf; this.squealSrc.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 8;
    this.squeal = ctx.createGain(); this.squeal.gain.value = 0;
    this.squealSrc.connect(bp); bp.connect(this.squeal); this.squeal.connect(this.master); this.squealSrc.start();
    const rs = ctx.createBufferSource(); rs.buffer = buf; rs.loop = true;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2400;
    this.rain = ctx.createGain(); this.rain.gain.value = 0;
    rs.connect(lp); lp.connect(this.rain); this.rain.connect(this.master); rs.start();
    // horn: two square tones
    this.horn = ctx.createGain(); this.horn.gain.value = 0;
    for (const f of [415, 494]) { const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = f; const gg = ctx.createGain(); gg.gain.value = 0.12; o.connect(gg); gg.connect(this.horn); o.start(); }
    this.horn.connect(this.master);
    // siren
    this.siren = ctx.createOscillator(); this.siren.type = 'sawtooth';
    this.sirenGain = ctx.createGain(); this.sirenGain.gain.value = 0;
    const sf = ctx.createBiquadFilter(); sf.type = 'lowpass'; sf.frequency.value = 2200;
    this.siren.connect(sf); sf.connect(this.sirenGain); this.sirenGain.connect(this.master); this.siren.start();
  }

  setMuted(m: boolean) { this.muted = m; if (this.master) this.master.gain.value = m ? 0 : this.volume; }

  update(rpm: number, throttle: number, skid: number, hornOn: boolean, sirenDist: number | null, t: number, raining: boolean) {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    const f = 28 + rpm / 60 * 1.0;
    this.eng1.frequency.setTargetAtTime(f, now, 0.03);
    this.eng2.frequency.setTargetAtTime(f * 0.5, now, 0.03);
    this.engFilter.frequency.setTargetAtTime(350 + rpm * 0.18 + throttle * 500, now, 0.05);
    this.engGain.gain.setTargetAtTime(0.05 + throttle * 0.05, now, 0.05);
    this.squeal.gain.setTargetAtTime(skid * 0.12, now, 0.05);
    this.horn.gain.setTargetAtTime(hornOn ? 0.6 : 0, now, 0.01);
    this.rain.gain.setTargetAtTime(raining ? 0.05 : 0, now, 0.3);
    if (sirenDist !== null) {
      const wail = 700 + 450 * (0.5 + 0.5 * Math.sin(t * 2.2));
      this.siren.frequency.setTargetAtTime(wail, now, 0.02);
      this.sirenGain.gain.setTargetAtTime(Math.min(0.12, 6 / Math.max(sirenDist, 20)), now, 0.1);
    } else this.sirenGain.gain.setTargetAtTime(0, now, 0.1);
  }

  private blip(freq: number, dur: number, type: OscillatorType = 'sine', vol = 0.2, slide = 0) {
    const ctx = this.ctx;
    if (!ctx) return;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.value = freq;
    if (slide) o.frequency.linearRampToValueAtTime(freq + slide, ctx.currentTime + dur);
    g.gain.value = vol;
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
    o.connect(g); g.connect(this.master);
    o.start(); o.stop(ctx.currentTime + dur + 0.02);
  }
  tick(on: boolean) { this.blip(on ? 1400 : 1000, 0.03, 'square', 0.06); }
  chime(bad = true) { if (bad) { this.blip(520, 0.25, 'triangle', 0.25); setTimeout(() => this.blip(390, 0.35, 'triangle', 0.25), 180); } else { this.blip(660, 0.18, 'triangle', 0.2); setTimeout(() => this.blip(880, 0.25, 'triangle', 0.2), 140); } }
  crash(strength: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    this.blip(80, 0.4, 'sawtooth', Math.min(0.5, 0.15 + strength * 0.05), -40);
    this.blip(160, 0.2, 'square', 0.15, -60);
  }
  trainHorn() { this.blip(311, 1.2, 'sawtooth', 0.12); this.blip(370, 1.2, 'sawtooth', 0.1); }
  honk() { this.blip(400, 0.35, 'square', 0.12); this.blip(480, 0.35, 'square', 0.1); }
}
