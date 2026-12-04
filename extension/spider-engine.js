// Shizhen 1:1 Procedural Spider Engine
// 1:1 port of kinematics, rig rendering, silk dragline, and random idle roaming from:
// lulu38m/spider-crawler (MIT License, https://github.com/lulu38m/spider-crawler)
// Works both as an ES module side-effect import (`import './spider-engine.js'`) and via `chrome.scripting.executeScript`.
(() => {
  if (globalThis.shizhenSpider) return;

  // ── Core Math & PRNG (1:1 from src/core/math.ts & src/core/rng.ts) ──────
  const vec = (x = 0, y = 0) => ({x, y});
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeInOutCubic = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const easeOutCubic = t => 1 - Math.pow(1 - clamp(t, 0, 1), 3);

  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function rotate(a, angle) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return {x: a.x * c - a.y * s, y: a.x * s + a.y * c};
  }

  function wrapAngle(a) {
    let x = a;
    while (x <= -Math.PI) x += Math.PI * 2;
    while (x > Math.PI) x -= Math.PI * 2;
    return x;
  }

  function dampAngle(current, target, halfLife, dt) {
    const delta = wrapAngle(target - current);
    return current + delta * (1 - Math.pow(2, -dt / Math.max(halfLife, 1e-6)));
  }

  function smoothDamp(current, target, velocity, smoothTime, dt, maxSpeed = Infinity) {
    const st = Math.max(0.0001, smoothTime);
    const omega = 2 / st;
    const x = omega * dt;
    const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    let change = current - target;
    const maxChange = maxSpeed * st;
    change = clamp(change, -maxChange, maxChange);
    const t = current - change;
    const temp = (velocity + omega * change) * dt;
    let newVel = (velocity - omega * temp) * exp;
    let out = t + (change + temp) * exp;
    if ((target - current > 0) === (out > target)) {
      out = target;
      newVel = (out - target) / Math.max(dt, 1e-6);
    }
    return [out, newVel];
  }

  // ── Analytic 2-Bone IK (1:1 from src/spider/ik.ts) ──────────────────────
  function solveTwoBone(hip, target, a, b, awayFrom) {
    const dx = target.x - hip.x;
    const dy = target.y - hip.y;
    const raw = Math.hypot(dx, dy);
    const dir = raw > 1e-6 ? {x: dx / raw, y: dy / raw} : {x: 1, y: 0};
    const d = Math.min(Math.max(raw, Math.abs(a - b) + 1e-3), a + b - 1e-3);
    const cosAngle = clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1);
    const angle = Math.acos(cosAngle);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const k1 = {x: hip.x + (dir.x * c - dir.y * s) * a, y: hip.y + (dir.x * s + dir.y * c) * a};
    const k2 = {x: hip.x + (dir.x * c + dir.y * s) * a, y: hip.y + (-dir.x * s + dir.y * c) * a};
    const d1 = (k1.x - awayFrom.x) ** 2 + (k1.y - awayFrom.y) ** 2;
    const d2 = (k2.x - awayFrom.x) ** 2 + (k2.y - awayFrom.y) ** 2;
    return {
      knee: d1 >= d2 ? k1 : k2,
      end: {x: hip.x + dir.x * d, y: hip.y + dir.y * d},
      extension: d / (a + b)
    };
  }

  // ── Skins (1:1 from src/spider/skins.ts) ────────────────────────────────
  const SKINS = [
    {
      id: 'blueprint',
      name: 'Blueprint',
      scale: 1.15,
      legLength: 1,
      legWidth: 1,
      abdomen: {length: 1, width: 1},
      body: 'ellipse',
      joints: 'circle',
      eyes: 'pair',
      colors: {legs: ['#f4b400', '#ff4f86'], ink: '#3f9cf0', fill: 'rgba(63, 156, 240, 0.22)', eye: '#0d1b2a', accent: '#f4b400'},
      glow: 0,
      halo: false
    },
    {
      id: 'boxy',
      name: 'Boxy',
      scale: 1.15,
      legLength: 0.95,
      legWidth: 1.3,
      abdomen: {length: 1, width: 1.05},
      body: 'rect',
      joints: 'square',
      eyes: 'visor',
      colors: {legs: ['#ff6b4a', '#00b3a4'], ink: '#8b5cf6', fill: 'rgba(139, 92, 246, 0.2)', eye: '#1b1530', accent: '#5ef2ff'},
      glow: 0,
      halo: false
    },
    {
      id: 'hexa',
      name: 'Hexa',
      scale: 1.15,
      legLength: 1.05,
      legWidth: 1.05,
      abdomen: {length: 1.12, width: 0.95},
      body: 'hex',
      joints: 'diamond',
      eyes: 'quad',
      colors: {legs: ['#6fb800', '#3f9cf0'], ink: '#14b8a6', fill: 'rgba(20, 184, 166, 0.2)', eye: '#0b2420', accent: '#7cc800'},
      glow: 0,
      halo: false
    },
    {
      id: 'neon',
      name: 'Neon',
      scale: 1.1,
      legLength: 1.1,
      legWidth: 0.95,
      abdomen: {length: 1.05, width: 0.92},
      body: 'diamond',
      joints: 'circle',
      eyes: 'cyclops',
      colors: {legs: ['#ff2bd6', '#00c8ff'], ink: '#a979ff', fill: 'rgba(169, 121, 255, 0.16)', eye: '#14002a', accent: '#00e5ff'},
      glow: 1,
      halo: false
    },
    {
      id: 'sketch',
      name: 'Sketch',
      scale: 1.15,
      legLength: 1,
      legWidth: 1.05,
      abdomen: {length: 1, width: 1},
      body: 'ellipse',
      joints: 'circle',
      eyes: 'pair',
      colors: {legs: ['#23253a', '#6b6e88'], ink: '#23253a', fill: 'rgba(255, 255, 255, 0.8)', eye: '#23253a', accent: '#ff4f86'},
      glow: 0,
      halo: true
    }
  ];

  const skinById = id => SKINS.find(s => s.id === id) || SKINS[0];

  // ── Procedural Spider (1:1 from src/spider/spider.ts) ───────────────────
  const BASE_LEGS = [
    {hip: vec(9.5, 3.6), rest: vec(50, 32), a: 30, b: 34},
    {hip: vec(6.5, 5.6), rest: vec(20, 52), a: 30, b: 36},
    {hip: vec(2.5, 6.0), rest: vec(-14, 50), a: 27, b: 32},
    {hip: vec(-1.0, 4.6), rest: vec(-42, 35), a: 30, b: 37}
  ];

  const BODY_Z = 9;

  class Spider {
    constructor(pos, skin = SKINS[0], heading = 0) {
      this.pos = {...pos};
      this.goal = {...pos};
      this.vel = vec();
      this.heading = heading;
      this.angVel = 0;
      this.z = BODY_Z;
      this.mode = 'walk'; // 'walk' | 'jump' | 'rappel' | 'ascend'
      this.legs = [];
      this.skin = skin;
      this.face = null;
      this.speedLimit = 300;
      this.abdomenSwing = 0;
      this.abdomenSwingVel = 0;
      this.tasting = 0;
      this.curiosity = 0;
      this.time = 0;
      this.steps = 0;
      this.traveled = 0;
      this.bobPhase = 0;
      this.jump = null;
      this.rappel = null;
      this.onStep = null;
      this.onLand = null;
      this.rig();
    }

    get scale() { return this.skin.scale; }
    get reach() { return 48 * this.skin.scale * Math.sqrt(this.skin.legLength); }
    get speed() { return Math.hypot(this.vel.x, this.vel.y); }
    get busy() { return this.mode !== 'walk'; }

    get headPos() {
      const r = rotate({x: 15 * this.scale, y: 0}, this.heading);
      return {x: this.pos.x + r.x, y: this.pos.y + r.y};
    }

    get spinnerets() {
      const back = (14 + 15 * this.skin.abdomen.length) * this.scale;
      const r = rotate({x: -back, y: 0}, this.heading + this.abdomenSwing);
      return {x: this.pos.x + r.x, y: this.pos.y + r.y};
    }

    setSkin(skin) {
      this.skin = skin;
      this.rig();
    }

    rig() {
      const s = this.skin.scale;
      const L = this.skin.legLength;
      this.legs = [];
      for (const side of [-1, 1]) {
        BASE_LEGS.forEach((base, pair) => {
          const hip = vec(base.hip.x * s, base.hip.y * side * s);
          const restRel = vec((base.rest.x - base.hip.x) * L, (base.rest.y - base.hip.y) * L);
          const rest = vec(hip.x + restRel.x * s, hip.y + restRel.y * side * s);
          this.legs.push({
            side,
            pair,
            group: (pair + (side === 1 ? 1 : 0)) % 2,
            hip,
            rest,
            a: base.a * s * L,
            b: base.b * s * L,
            foot: vec(),
            footZ: 0,
            stepping: false,
            stepT: 0,
            stepDur: 0.15,
            stepFrom: vec(),
            stepTo: vec(),
            hipW: vec(),
            kneeW: vec(),
            endW: vec(),
            kneeZ: 0,
            stepCount: 0,
            jitter: ((pair * 7 + (side + 1) * 3) % 5) / 5
          });
        });
      }
      this.plantAll();
      this.solveLegs();
    }

    plantAll(at = this.pos) {
      for (const leg of this.legs) {
        leg.foot = this.restWorld(leg, at);
        leg.stepping = false;
        leg.footZ = 0;
      }
    }

    restWorld(leg, at = this.pos, heading = this.heading, shrink = 1) {
      const r = rotate({x: leg.rest.x * shrink, y: leg.rest.y * shrink}, heading);
      return {x: at.x + r.x, y: at.y + r.y};
    }

    place(p, heading = this.heading) {
      this.pos = {...p};
      this.goal = {...p};
      this.vel = vec();
      this.heading = heading;
      this.mode = 'walk';
      this.jump = null;
      this.rappel = null;
      this.plantAll();
      this.solveLegs();
    }

    jumpTo(to, height) {
      const d = dist(this.pos, to);
      this.mode = 'jump';
      this.jump = {
        from: {...this.pos},
        to: {...to},
        height: height ?? clamp(30 + d * 0.22, 30, 140),
        t: 0,
        crouch: 0.12,
        flight: clamp(0.28 + d / 1500, 0.3, 0.75),
        land: 0.16,
        landed: false
      };
    }

    rappelTo(anchor, to, duration) {
      const from = {x: to.x, y: anchor.y + 30};
      this.place(from, Math.PI / 2);
      this.mode = 'rappel';
      this.rappel = {
        anchor: {...anchor},
        from,
        to: {...to},
        t: 0,
        dur: duration ?? clamp(0.6 + (to.y - from.y) / 1400, 0.7, 2.2)
      };
    }

    ascendTo(topY, duration = 0.9) {
      this.mode = 'ascend';
      this.jump = null;
      this.rappel = {
        anchor: {x: this.pos.x, y: topY},
        from: {...this.pos},
        to: {x: this.pos.x, y: topY - 24},
        t: 0,
        dur: duration
      };
    }

    update(dt) {
      if (dt <= 0) return;
      this.time += dt;
      const prevHeading = this.heading;
      if (this.mode === 'walk') this.updateWalk(dt);
      else if (this.mode === 'jump') this.updateJump(dt);
      else if (this.mode === 'rappel') this.updateRappel(dt);
      else this.updateAscend(dt);
      this.angVel = wrapAngle(this.heading - prevHeading) / dt;

      // Abdomen swings opposite to turns, like a trailer behind a car.
      const target = clamp(-this.angVel * 0.045, -0.5, 0.5);
      const k = 70;
      const c = 2 * Math.sqrt(k) * 0.55;
      this.abdomenSwingVel += (k * (target - this.abdomenSwing) - c * this.abdomenSwingVel) * dt;
      this.abdomenSwing += this.abdomenSwingVel * dt;

      this.tasting = Math.max(0, this.tasting - dt * 0.9);
      this.solveLegs();
    }

    updateWalk(dt) {
      const [x, vx] = smoothDamp(this.pos.x, this.goal.x, this.vel.x, 0.1, dt, this.speedLimit);
      const [y, vy] = smoothDamp(this.pos.y, this.goal.y, this.vel.y, 0.1, dt, this.speedLimit);
      const moved = Math.hypot(x - this.pos.x, y - this.pos.y);
      this.pos = {x, y};
      this.vel = {x: vx, y: vy};
      this.traveled += moved;
      const speed = this.speed;

      if (speed > 14) {
        const desired = Math.atan2(vy, vx);
        const halfLife = 0.05 + 0.09 * (1 - Math.min(speed / 260, 1));
        this.heading = dampAngle(this.heading, desired, halfLife, dt);
      } else if (this.face !== null) {
        this.heading = dampAngle(this.heading, this.face, 0.14, dt);
      }

      // Gentle bob, synced with the distance walked.
      this.bobPhase += moved / (26 * this.scale);
      const bob = speed > 8 ? Math.sin(this.bobPhase * Math.PI * 2) * 0.7 : Math.sin(this.time * 2.2) * 0.25;
      this.z = BODY_Z * this.scale - this.tasting * 2.5 + bob;

      this.updateGait(dt, speed);
    }

    updateGait(dt, speed) {
      const s = this.scale;
      const stepDur = clamp(0.2 - speed * 0.00016, 0.07, 0.2);
      const lift = clamp(5 + speed * 0.014, 5, 13) * s;
      const moving = speed > 10;
      const threshold = this.reach * (moving ? clamp(0.3 + speed / 900, 0.3, 0.7) : 0.16);
      const leadLen = Math.min(speed * stepDur * 1.1, threshold * 0.85);
      const lead = speed > 1e-3 ? {x: (this.vel.x / speed) * leadLen, y: (this.vel.y / speed) * leadLen} : {x: 0, y: 0};
      const steppingIn = [0, 0];
      for (const leg of this.legs) if (leg.stepping) steppingIn[leg.group]++;

      const homes = this.legs.map(leg => this.restWorld(leg));
      const err = [0, 0];
      this.legs.forEach((leg, i) => {
        if (!leg.stepping) err[leg.group] = Math.max(err[leg.group], dist(leg.foot, homes[i]));
      });

      this.legs.forEach((leg, i) => {
        const home = homes[i];
        const want = {x: home.x + lead.x, y: home.y + lead.y};
        if (leg.stepping) {
          leg.stepT += dt / leg.stepDur;
          leg.stepTo = {x: lerp(leg.stepTo.x, want.x, 0.3), y: lerp(leg.stepTo.y, want.y, 0.3)};
          if (leg.stepT < 0) return;
          const t = Math.min(1, leg.stepT);
          const e = easeInOutCubic(t);
          leg.foot = {x: lerp(leg.stepFrom.x, leg.stepTo.x, e), y: lerp(leg.stepFrom.y, leg.stepTo.y, e)};
          leg.footZ = Math.sin(Math.PI * t) * lift;
          if (t >= 1) {
            leg.stepping = false;
            leg.footZ = 0;
            leg.stepCount++;
            this.steps++;
            this.onStep?.(leg);
          }
          return;
        }
        const d = dist(leg.foot, home);
        const other = 1 - leg.group;
        const groupTurn = steppingIn[other] === 0 && err[leg.group] >= threshold && err[leg.group] >= err[other] * 0.8;
        const emergency = d > Math.max(threshold * 1.6, this.reach * 0.75);
        const settle = !moving && steppingIn[other] === 0 && d > 3.5 * s && err[leg.group] >= err[other];
        if ((groupTurn && d > threshold * 0.5) || emergency || settle) {
          leg.stepping = true;
          leg.stepT = -leg.jitter * 0.15;
          leg.stepDur = stepDur * (0.92 + leg.jitter * 0.16);
          leg.stepFrom = {...leg.foot};
          leg.stepTo = want;
          steppingIn[leg.group]++;
        }
      });
    }

    updateJump(dt) {
      const j = this.jump;
      if (!j) { this.mode = 'walk'; return; }
      j.t += dt;
      const base = BODY_Z * this.scale;
      if (j.t < j.crouch) {
        this.z = base - 4 * this.scale * easeOutCubic(j.t / j.crouch);
        this.vel = vec();
        this.heading = dampAngle(this.heading, Math.atan2(j.to.y - j.from.y, j.to.x - j.from.x), 0.04, dt);
        return;
      }
      const ft = j.t - j.crouch;
      if (ft < j.flight) {
        const u = ft / j.flight;
        const e = easeInOutCubic(u);
        const prev = this.pos;
        this.pos = {x: lerp(j.from.x, j.to.x, e), y: lerp(j.from.y, j.to.y, e)};
        this.vel = {x: (this.pos.x - prev.x) / dt, y: (this.pos.y - prev.y) / dt};
        this.traveled += dist(prev, this.pos);
        this.z = base + j.height * 4 * u * (1 - u);
        this.heading = dampAngle(this.heading, Math.atan2(j.to.y - j.from.y, j.to.x - j.from.x), 0.05, dt);
        const tuck = 0.55 + (0.35 * Math.max(0, u - 0.6)) / 0.4;
        for (const leg of this.legs) {
          leg.stepping = false;
          leg.foot = this.restWorld(leg, this.pos, this.heading, tuck);
          leg.footZ = Math.max(0, this.z - 6 * this.scale);
        }
        return;
      }
      if (!j.landed) {
        j.landed = true;
        this.pos = {...j.to};
        this.goal = {...j.to};
        this.vel = vec();
        this.plantAll();
        this.onLand?.();
      }
      const lt = (ft - j.flight) / j.land;
      this.z = base - 3.5 * this.scale * Math.sin(Math.PI * Math.min(1, lt));
      if (lt >= 1) {
        this.mode = 'walk';
        this.jump = null;
        this.z = base;
      }
    }

    updateRappel(dt) {
      const r = this.rappel;
      if (!r) { this.mode = 'walk'; return; }
      r.t += dt;
      const u = Math.min(1, r.t / r.dur);
      const e = easeOutCubic(u);
      const prev = this.pos;
      const sway = Math.sin(this.time * 2.6) * 7 * (1 - e);
      this.pos = {x: r.to.x + sway, y: lerp(r.from.y, r.to.y, e)};
      this.vel = {x: (this.pos.x - prev.x) / dt, y: (this.pos.y - prev.y) / dt};
      this.traveled += dist(prev, this.pos);
      this.heading = Math.PI / 2 + Math.sin(this.time * 1.7) * 0.12 * (1 - e);
      this.z = BODY_Z * this.scale + 70 * (1 - e) * this.scale;
      this.legs.forEach((leg, i) => {
        leg.stepping = false;
        const paddle = 0.68 + 0.08 * Math.sin(this.time * 7 + i * 1.3);
        leg.foot = this.restWorld(leg, this.pos, this.heading, paddle);
        leg.footZ = Math.max(0, this.z - 5 * this.scale);
      });
      if (u >= 1) {
        this.rappel = null;
        this.mode = 'walk';
        this.pos = {...r.to};
        this.goal = {...r.to};
        this.vel = vec();
        this.z = BODY_Z * this.scale;
        this.plantAll();
        this.onLand?.();
      }
    }

    updateAscend(dt) {
      const r = this.rappel;
      if (!r) return;
      r.t += dt;
      const u = Math.min(1, r.t / r.dur);
      const e = easeInOutCubic(u);
      const prev = this.pos;
      const sway = Math.sin(this.time * 2.6) * 5 * e;
      this.pos = {x: r.from.x + sway, y: lerp(r.from.y, r.to.y, e)};
      this.vel = {x: (this.pos.x - prev.x) / dt, y: (this.pos.y - prev.y) / dt};
      this.heading = dampAngle(this.heading, -Math.PI / 2, 0.08, dt);
      this.z = BODY_Z * this.scale + 50 * e * this.scale;
      this.legs.forEach((leg, i) => {
        leg.stepping = false;
        const paddle = 0.72 + 0.09 * Math.sin(this.time * 8 + i * 1.3);
        leg.foot = this.restWorld(leg, this.pos, this.heading, paddle);
        leg.footZ = Math.max(0, this.z - 5 * this.scale);
      });
    }

    solveLegs() {
      const center = this.pos;
      for (const leg of this.legs) {
        const h = rotate(leg.hip, this.heading);
        leg.hipW = {x: center.x + h.x, y: center.y + h.y};
        const res = solveTwoBone(leg.hipW, leg.foot, leg.a, leg.b, center);
        leg.kneeW = res.knee;
        leg.endW = res.end;
        leg.kneeZ = this.z + (10 + 12 * (1 - res.extension)) * this.scale + leg.footZ * 0.4;
      }
    }
  }

  // ── Technical Diagram Renderer (1:1 from src/spider/draw.ts) ────────────
  const DEFAULT_DRAW = {shadow: 1, light: {x: 0.42, y: 0.78}, px: 1, alpha: 1};
  const SHADOW_RGB = '20, 18, 46';

  function at(sp, x, y) {
    const r = rotate({x, y}, sp.heading);
    return {x: sp.pos.x + r.x, y: sp.pos.y + r.y};
  }

  function bodyGeometry(sp) {
    const s = sp.scale;
    const skin = sp.skin;
    const pedicel = at(sp, -3.5 * s, 0);
    const abdR = {x: 15 * skin.abdomen.length * s, y: 11.5 * skin.abdomen.width * s};
    const abdAngle = sp.heading + sp.abdomenSwing;
    const off = rotate({x: -abdR.x * 0.9, y: 0}, abdAngle);
    return {
      ceph: at(sp, 6 * s, 0),
      cephR: {x: 10.5 * s, y: 8.6 * s},
      abd: {x: pedicel.x + off.x, y: pedicel.y + off.y},
      abdR,
      abdAngle,
      pedicel
    };
  }

  function shapePath(ctx, shape, c, rx, ry, angle) {
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(angle);
    ctx.beginPath();
    switch (shape) {
      case 'ellipse':
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        break;
      case 'circle':
        ctx.arc(0, 0, (rx + ry) / 2, 0, Math.PI * 2);
        break;
      case 'rect':
        ctx.roundRect(-rx, -ry, rx * 2, ry * 2, Math.min(rx, ry) * 0.28);
        break;
      case 'hex':
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2;
          const x = Math.cos(a) * rx;
          const y = Math.sin(a) * ry * 1.12;
          if (k === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        break;
      case 'diamond':
        ctx.moveTo(rx * 1.08, 0);
        ctx.lineTo(0, ry * 1.08);
        ctx.lineTo(-rx * 1.08, 0);
        ctx.lineTo(0, -ry * 1.08);
        ctx.closePath();
        break;
    }
    ctx.restore();
  }

  function jointPath(ctx, shape, p, r, angle) {
    ctx.beginPath();
    if (shape === 'circle') {
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      return;
    }
    const a0 = shape === 'diamond' ? angle + Math.PI / 4 : angle;
    const d = shape === 'diamond' ? r * 1.35 : r * 1.25;
    for (let k = 0; k < 4; k++) {
      const a = a0 + Math.PI / 4 + (k * Math.PI) / 2;
      const x = p.x + Math.cos(a) * d;
      const y = p.y + Math.sin(a) * d;
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  function stroke(ctx, skin, color, width, s, opts) {
    if (skin.halo) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = width + 3.2 * s;
      ctx.stroke();
    }
    if (skin.glow > 0) {
      ctx.shadowColor = color;
      ctx.shadowBlur = 10 * skin.glow * opts.px * s;
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
    if (skin.glow > 0) {
      ctx.shadowBlur = 0;
      ctx.shadowColor = 'transparent';
    }
  }

  function drawShadow(ctx, sp, geo, opts, lw) {
    const skin = sp.skin;
    const off = {x: opts.light.x * sp.z, y: opts.light.y * sp.z};
    const a = Math.max(0.35, 1 - (sp.z - 9 * sp.scale) / 160) * opts.alpha;
    ctx.strokeStyle = `rgba(${SHADOW_RGB}, ${0.13 * opts.shadow * a})`;
    ctx.lineWidth = lw * 2.2;
    ctx.beginPath();
    for (const leg of sp.legs) {
      const k = leg.footZ / Math.max(1, sp.z);
      ctx.moveTo(leg.hipW.x + off.x, leg.hipW.y + off.y);
      ctx.lineTo(leg.kneeW.x + off.x * 1.6, leg.kneeW.y + off.y * 1.6);
      ctx.lineTo(leg.endW.x + off.x * k, leg.endW.y + off.y * k);
    }
    ctx.stroke();
    ctx.fillStyle = `rgba(${SHADOW_RGB}, ${0.1 * opts.shadow * a})`;
    shapePath(ctx, skin.body, {x: geo.abd.x + off.x, y: geo.abd.y + off.y}, geo.abdR.x, geo.abdR.y, geo.abdAngle);
    ctx.fill();
    shapePath(ctx, skin.body, {x: geo.ceph.x + off.x, y: geo.ceph.y + off.y}, geo.cephR.x, geo.cephR.y, sp.heading);
    ctx.fill();
  }

  function drawLeg(ctx, sp, leg, lw, opts) {
    const skin = sp.skin;
    const s = sp.scale;
    const color = skin.colors.legs[leg.group];
    ctx.beginPath();
    ctx.moveTo(leg.hipW.x, leg.hipW.y);
    ctx.lineTo(leg.kneeW.x, leg.kneeW.y);
    ctx.lineTo(leg.endW.x, leg.endW.y);
    stroke(ctx, skin, color, lw, s, opts);
    const femur = Math.atan2(leg.kneeW.y - leg.hipW.y, leg.kneeW.x - leg.hipW.x);
    for (const p of [leg.hipW, leg.kneeW]) {
      jointPath(ctx, skin.joints, p, 2.2 * s, femur);
      ctx.fillStyle = skin.colors.eye;
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2 * s;
      ctx.stroke();
    }
    // Feet: solid when planted, hollow and larger while stepping.
    jointPath(ctx, skin.joints, leg.endW, (leg.stepping ? 2.8 : 2) * s, femur);
    if (leg.stepping) {
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2 * s;
      ctx.stroke();
    } else {
      ctx.fillStyle = skin.colors.ink;
      ctx.fill();
    }
  }

  function drawEyes(ctx, sp, geo, opts) {
    const skin = sp.skin;
    const s = sp.scale;
    const dot = (p, r, color) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    };
    const glint = (p, r) => dot({x: p.x - r * 0.33, y: p.y - r * 0.38}, Math.max(0.4, r * 0.34), '#ffffff');
    const glow = (on, blur) => {
      ctx.shadowColor = on ? skin.colors.accent : 'transparent';
      ctx.shadowBlur = on ? blur * opts.px * s : 0;
    };
    switch (skin.eyes) {
      case 'pair':
        for (const side of [-1, 1]) {
          const e = at(sp, 14 * s, side * 3.2 * s);
          dot(e, 2.4 * s, skin.colors.eye);
          glint(e, 2.4 * s);
        }
        break;
      case 'quad':
        for (const k of [-1.5, -0.5, 0.5, 1.5]) {
          const e = at(sp, (14.2 - Math.abs(k) * 1.3) * s, k * 2.7 * s);
          dot(e, 1.55 * s, skin.colors.eye);
          glint(e, 1.55 * s);
        }
        break;
      case 'visor': {
        const rx = geo.cephR.x;
        const ry = geo.cephR.y;
        ctx.save();
        ctx.translate(geo.ceph.x, geo.ceph.y);
        ctx.rotate(sp.heading);
        ctx.fillStyle = skin.colors.eye;
        ctx.beginPath();
        ctx.roundRect(rx * 0.32, -ry * 0.74, rx * 0.5, ry * 1.48, 2.2 * s);
        ctx.fill();
        ctx.restore();
        glow(true, 6);
        for (const side of [-1, 1]) dot(at(sp, 6 * s + rx * 0.57, side * ry * 0.38), 1.5 * s, skin.colors.accent);
        glow(false, 0);
        break;
      }
      case 'cyclops': {
        const e = at(sp, 6 * s + geo.cephR.x * 0.42, 0);
        const r = geo.cephR.y * 0.5;
        dot(e, r, skin.colors.eye);
        ctx.beginPath();
        ctx.arc(e.x, e.y, r * 0.62, 0, Math.PI * 2);
        ctx.strokeStyle = skin.colors.accent;
        ctx.lineWidth = 1.1 * s;
        glow(skin.glow > 0, 8);
        ctx.stroke();
        glow(false, 0);
        glint(e, r);
        break;
      }
    }
  }

  function drawSpider(ctx, sp, rawOpts = DEFAULT_DRAW) {
    const opts = typeof rawOpts === 'number'
      ? {...DEFAULT_DRAW, alpha: rawOpts}
      : {...DEFAULT_DRAW, ...rawOpts};
    if (opts.alpha <= 0.01) return;
    const skin = sp.skin;
    const s = sp.scale;
    const geo = bodyGeometry(sp);
    const lw = 1.7 * s * skin.legWidth;
    ctx.save();
    ctx.globalAlpha = opts.alpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Plumb-vertical rappel/ascend thread from far above (1:1 from scene.ts lines 566-576)
    if (sp.rappel) {
      const tip = sp.mode === 'ascend' ? sp.pos : sp.spinnerets;
      ctx.strokeStyle = `rgba(40, 44, 90, ${0.18 * opts.alpha})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(tip.x + 0.9, sp.rappel.anchor.y);
      ctx.lineTo(tip.x + 0.9, tip.y);
      ctx.stroke();
      ctx.strokeStyle = `rgba(210, 222, 250, ${0.92 * opts.alpha})`;
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(tip.x, sp.rappel.anchor.y);
      ctx.lineTo(tip.x, tip.y);
      ctx.stroke();
    }

    if (opts.shadow > 0) drawShadow(ctx, sp, geo, opts, lw);

    // Rest targets: where each foot would like to stand (8 blueprint '×' crosses)
    ctx.strokeStyle = skin.colors.ink;
    ctx.globalAlpha = 0.45 * opts.alpha;
    ctx.lineWidth = 0.9 * s;
    ctx.beginPath();
    const c = 2.8 * s;
    for (const leg of sp.legs) {
      const r = sp.restWorld(leg);
      ctx.moveTo(r.x - c, r.y - c);
      ctx.lineTo(r.x + c, r.y + c);
      ctx.moveTo(r.x + c, r.y - c);
      ctx.lineTo(r.x - c, r.y + c);
    }
    ctx.stroke();
    ctx.globalAlpha = opts.alpha;

    // Steps in flight: dashed arcs bulging away from the body
    ctx.setLineDash([3 * s, 3 * s]);
    ctx.lineWidth = 1.1 * s;
    for (const leg of sp.legs) {
      if (!leg.stepping) continue;
      const mx = (leg.stepFrom.x + leg.stepTo.x) / 2;
      const my = (leg.stepFrom.y + leg.stepTo.y) / 2;
      const ox = mx - sp.pos.x;
      const oy = my - sp.pos.y;
      const ol = Math.hypot(ox, oy) || 1;
      const bulge = Math.hypot(leg.stepTo.x - leg.stepFrom.x, leg.stepTo.y - leg.stepFrom.y) * 0.35;
      ctx.strokeStyle = skin.colors.legs[leg.group];
      ctx.beginPath();
      ctx.moveTo(leg.stepFrom.x, leg.stepFrom.y);
      ctx.quadraticCurveTo(mx + (ox / ol) * bulge, my + (oy / ol) * bulge, leg.stepTo.x, leg.stepTo.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    for (const leg of sp.legs) drawLeg(ctx, sp, leg, lw, opts);

    // Body plates
    ctx.fillStyle = skin.colors.fill;
    shapePath(ctx, skin.body, geo.abd, geo.abdR.x, geo.abdR.y, geo.abdAngle);
    ctx.fill();
    stroke(ctx, skin, skin.colors.ink, 1.4 * s, s, opts);
    ctx.fillStyle = skin.colors.fill;
    shapePath(ctx, skin.body, geo.ceph, geo.cephR.x, geo.cephR.y, sp.heading);
    ctx.fill();
    stroke(ctx, skin, skin.colors.ink, 1.4 * s, s, opts);

    // Construction lines: the body axis and an inner plate
    ctx.save();
    ctx.globalAlpha = 0.55 * opts.alpha;
    ctx.strokeStyle = skin.colors.ink;
    ctx.lineWidth = 0.8 * s;
    ctx.setLineDash([2.5 * s, 2.5 * s]);
    ctx.beginPath();
    const tail = rotate({x: -geo.abdR.x * 1.15, y: 0}, geo.abdAngle);
    ctx.moveTo(geo.abd.x + tail.x, geo.abd.y + tail.y);
    ctx.lineTo(geo.pedicel.x, geo.pedicel.y);
    const nose = at(sp, 24 * s, 0);
    ctx.lineTo(nose.x, nose.y);
    ctx.stroke();
    ctx.setLineDash([]);
    shapePath(ctx, skin.body, geo.abd, geo.abdR.x * 0.55, geo.abdR.y * 0.55, geo.abdAngle);
    ctx.stroke();
    ctx.restore();

    // Pedicel: the waist joint
    jointPath(ctx, skin.joints, geo.pedicel, 1.8 * s, sp.heading);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = skin.colors.ink;
    ctx.lineWidth = 1.2 * s;
    ctx.stroke();

    drawEyes(ctx, sp, geo, opts);

    // Velocity vector
    const v = {x: sp.vel.x * 0.11, y: sp.vel.y * 0.11};
    const vl = Math.hypot(v.x, v.y);
    if (vl > 4 * s) {
      const tip = {x: sp.pos.x + v.x, y: sp.pos.y + v.y};
      const ux = v.x / vl;
      const uy = v.y / vl;
      ctx.beginPath();
      ctx.moveTo(sp.pos.x, sp.pos.y);
      ctx.lineTo(tip.x, tip.y);
      ctx.moveTo(tip.x - ux * 4 * s - uy * 2.6 * s, tip.y - uy * 4 * s + ux * 2.6 * s);
      ctx.lineTo(tip.x, tip.y);
      ctx.lineTo(tip.x - ux * 4 * s + uy * 2.6 * s, tip.y - uy * 4 * s - ux * 2.6 * s);
      stroke(ctx, skin, skin.colors.accent, 1.2 * s, s, opts);
    }

    ctx.restore();
  }

  // ── Dragline Silk & Attachment Discs (1:1 from src/scene/trail.ts) ──────
  class Dragline {
    constructor() {
      this.anchors = [];
      this.fadeAfter = 3.2;
      this.fadeDuration = 2.6;
      this.lastHeading = 0;
    }

    reset() {
      this.anchors = [];
    }

    attach(p, time) {
      this.anchors.push({p: {...p}, t: time});
      if (this.anchors.length > 600) this.anchors.splice(0, this.anchors.length - 600);
    }

    update(spider, time) {
      if (spider.mode === 'rappel' || spider.mode === 'ascend') return;
      const tip = spider.spinnerets;
      const last = this.anchors[this.anchors.length - 1];
      if (!last) {
        this.attach(tip, time);
        this.lastHeading = spider.heading;
        return;
      }
      if (spider.mode !== 'walk') return;
      const turned = Math.abs(Math.atan2(Math.sin(spider.heading - this.lastHeading), Math.cos(spider.heading - this.lastHeading)));
      if (dist(last.p, tip) > 120 || (turned > 0.65 && dist(last.p, tip) > 12)) {
        this.attach(tip, time);
        this.lastHeading = spider.heading;
      }
      while (this.anchors.length > 2 && time - this.anchors[1].t > this.fadeAfter + this.fadeDuration) {
        this.anchors.shift();
      }
    }

    draw(ctx, spider, time, alpha = 1) {
      if (!this.anchors.length || alpha <= 0.01) return;
      const pts = [...this.anchors.map(a => ({p: a.p, t: a.t})), {p: spider.spinnerets, t: time}];
      ctx.save();
      ctx.lineCap = 'round';
      for (let i = 1; i < pts.length; i++) {
        const age = time - pts[i - 1].t;
        const fade = (age < this.fadeAfter ? 1 : Math.max(0, 1 - (age - this.fadeAfter) / this.fadeDuration)) * alpha;
        if (fade <= 0) continue;
        const a = pts[i - 1].p;
        const b = pts[i].p;
        ctx.strokeStyle = `rgba(40, 44, 90, ${(0.18 * fade).toFixed(3)})`;
        ctx.lineWidth = 1.35;
        ctx.beginPath();
        ctx.moveTo(a.x + 0.9, a.y + 1.4);
        ctx.lineTo(b.x + 0.9, b.y + 1.4);
        ctx.stroke();
        ctx.strokeStyle = `rgba(200, 208, 236, ${(0.85 * fade).toFixed(3)})`;
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(210, 216, 240, 0.85)';
      for (let i = 0; i < this.anchors.length; i++) {
        const age = time - this.anchors[i].t;
        const fade = (age < this.fadeAfter ? 1 : Math.max(0, 1 - (age - this.fadeAfter) / this.fadeDuration)) * alpha;
        if (fade <= 0) continue;
        ctx.globalAlpha = fade * 0.82;
        ctx.beginPath();
        ctx.arc(this.anchors[i].p.x, this.anchors[i].p.y, 1.7, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // ── Fading Footprints Trail (踩的脚印: stamped whenever a foot lands) ───
  class FootprintTrail {
    constructor(fadeAfter = 2.4, fadeDuration = 2.0) {
      this.prints = [];
      this.fadeAfter = fadeAfter;
      this.fadeDuration = fadeDuration;
    }

    reset() {
      this.prints = [];
    }

    stamp(leg, spider, time) {
      const angle = Math.atan2(leg.endW.y - leg.kneeW.y, leg.endW.x - leg.kneeW.x);
      this.prints.push({
        x: leg.foot.x,
        y: leg.foot.y,
        angle,
        group: leg.group,
        scale: spider.scale,
        color: spider.skin.colors.legs[leg.group],
        ink: spider.skin.colors.ink,
        t: time
      });
      if (this.prints.length > 96) this.prints.shift();
    }

    prune(time) {
      while (this.prints.length && time - this.prints[0].t > this.fadeAfter + this.fadeDuration) {
        this.prints.shift();
      }
    }

    draw(ctx, time, alpha = 1) {
      if (!this.prints.length || alpha <= 0.01) return;
      ctx.save();
      ctx.lineCap = 'round';
      for (const fp of this.prints) {
        const age = time - fp.t;
        const fade = (age < this.fadeAfter ? 1 : Math.max(0, 1 - (age - this.fadeAfter) / this.fadeDuration)) * alpha;
        if (fade <= 0.01) continue;
        const pop = age < 0.18 ? easeOutCubic(age / 0.18) : 1;
        const s = fp.scale;
        ctx.save();
        ctx.translate(fp.x, fp.y);
        ctx.rotate(fp.angle);

        // Subtle landing ripple during the first 300ms of footfall
        if (age < 0.3) {
          const ru = age / 0.3;
          ctx.globalAlpha = (1 - ru) * 0.42 * alpha;
          ctx.strokeStyle = fp.color;
          ctx.lineWidth = 0.9 * s;
          ctx.beginPath();
          ctx.arc(0, 0, (2.2 + ru * 5.2) * s, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Blueprint tarsal pad + twin claw marks
        ctx.globalAlpha = fade * 0.52 * pop;
        ctx.fillStyle = fp.color;
        ctx.beginPath();
        ctx.arc(-0.6 * s, 0, 1.55 * s, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = fade * 0.65 * pop;
        ctx.fillStyle = fp.ink;
        ctx.beginPath();
        ctx.arc(1.7 * s, -1.15 * s, 0.85 * s, 0, Math.PI * 2);
        ctx.arc(1.7 * s, 1.15 * s, 0.85 * s, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    }
  }

  // ── Scenario 1: 做同款 #preview Stage (1:1 Rig + Random Roaming + Cursor Curiosity) ──
  function createPreviewStage(canvas, getTargets) {
    const ctx = canvas.getContext('2d');
    const rng = mulberry32((Date.now() ^ 0x5f3759df) >>> 0);
    const dragline = new Dragline();
    const footprints = new FootprintTrail(2.2, 1.8);
    let rafId = 0;
    let lastTime = 0;
    let simTime = 0;
    let active = false;
    let pendingSpawn = false;
    let waitSpawnTime = 0;
    let exiting = false;
    let exitAlpha = 1;
    let spider = null;
    let wanderAt = 0;
    let lastScrollTop = null;
    let mouse = null;
    let mouseAt = -100;
    let width = 0;
    let height = 0;
    let dpr = 1;

    function onPointerMove(e) {
      if (!active) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (x >= 0 && x <= rect.width && y >= 0 && y <= rect.height) {
        mouse = {x, y};
        mouseAt = simTime;
      }
    }

    function resize() {
      const rect = canvas.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      const pw = Math.round(width * dpr);
      const ph = Math.round(height * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
    }

    function getRoamRect(info = getTargets?.() || null) {
      if (info?.tiles?.length >= 1) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const t of info.tiles) {
          minX = Math.min(minX, t.x);
          minY = Math.min(minY, t.y);
          maxX = Math.max(maxX, t.x + t.w);
          maxY = Math.max(maxY, t.y + t.h);
        }
        const padX = 14;
        const padY = 12;
        return {
          x: minX + padX,
          y: minY + padY,
          w: Math.max(40, maxX - minX - padX * 2),
          h: Math.max(40, maxY - minY - padY * 2),
          tiles: info.tiles
        };
      }
      const box = info?.subject || {x: width * 0.14, y: height * 0.14, w: width * 0.72, h: height * 0.72};
      const padX = Math.min(28, box.w * 0.16);
      const padY = Math.min(26, box.h * 0.16);
      return {
        x: box.x + padX,
        y: box.y + padY,
        w: Math.max(36, box.w - padX * 2),
        h: Math.max(36, box.h - padY * 2),
        tiles: null
      };
    }

    function spawnSpider(info) {
      pendingSpawn = false;
      simTime = 0;
      lastScrollTop = typeof info?.scrollTop === 'number' ? info.scrollTop : null;
      dragline.reset();
      footprints.reset();
      const roam = getRoamRect(info);
      const start = {
        x: roam.x + roam.w * (0.3 + rng() * 0.4),
        y: roam.y + roam.h * (0.28 + rng() * 0.44)
      };
      const scale = clamp(Math.min(width, height) / 400, 0.74, 0.94);
      const skin = {
        ...SKINS[0],
        scale,
        colors: {
          ...SKINS[0].colors,
          ink: '#5bb4ff',
          fill: 'rgba(63, 156, 240, 0.28)'
        }
      };
      spider = new Spider(start, skin, Math.PI / 2);
      spider.onStep = leg => footprints.stamp(leg, spider, simTime);
      spider.rappelTo({x: start.x, y: -32}, start, 0.85);
      wanderAt = 0.9;
    }

    function pickRandomGoal(roam) {
      if (roam.tiles?.length >= 1 && rng() < 0.84) {
        const tile = roam.tiles[Math.floor(rng() * roam.tiles.length)];
        return {
          x: tile.x + tile.w * (0.2 + rng() * 0.6),
          y: tile.y + tile.h * (0.2 + rng() * 0.6)
        };
      }
      return {
        x: roam.x + rng() * roam.w,
        y: roam.y + rng() * roam.h
      };
    }

    function clearCanvas() {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    function tick(now) {
      rafId = 0;
      if (!active && !exiting) {
        clearCanvas();
        return;
      }
      if (!lastTime) lastTime = now;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      resize();

      const info = getTargets?.() || null;

      if (pendingSpawn) {
        waitSpawnTime += dt;
        const ready = width >= 48 && height >= 48 && (!info?.loading || waitSpawnTime >= 0.35);
        if (ready) spawnSpider(info);
        else {
          rafId = requestAnimationFrame(tick);
          return;
        }
      }

      simTime += dt;

      if (spider) {
        // Shift silk anchors, footprints, and spider with gallery scroll so everything moves naturally with frames
        if (typeof info?.scrollTop === 'number') {
          if (lastScrollTop !== null) {
            const dy = info.scrollTop - lastScrollTop;
            if (Math.abs(dy) > 0.1) {
              for (const fp of footprints.prints) fp.y -= dy;
              for (const a of dragline.anchors) a.p.y -= dy;
              spider.pos.y -= dy;
              spider.goal.y -= dy;
              if (spider.rappel) {
                spider.rappel.from.y -= dy;
                spider.rappel.to.y -= dy;
              }
              for (const leg of spider.legs) {
                leg.foot.y -= dy;
                leg.stepFrom.y -= dy;
                leg.stepTo.y -= dy;
              }
              spider.solveLegs();
            }
          }
          lastScrollTop = info.scrollTop;
        } else {
          lastScrollTop = null;
        }

        if (active && spider.mode === 'walk') {
          const roam = getRoamRect(info);
          const stageEl = canvas.parentElement;
          const scanning = Boolean(stageEl?.classList?.contains('scanning') || stageEl?.querySelector?.('.preview.scanning'));
          spider.speedLimit = (scanning ? 275 : 220) * (spider.scale / 1.15);
          // If scrolling pushed spider outside the visible gallery viewport, let it trot smoothly into the newly visible frames
          if (spider.pos.y < roam.y - 14 || spider.pos.y > roam.y + roam.h + 14) {
            spider.goal = pickRandomGoal(roam);
            wanderAt = simTime + 1.3 + rng() * 1.2;
          } else {
            spider.goal = {
              x: clamp(spider.goal.x, roam.x, roam.x + roam.w),
              y: clamp(spider.goal.y, roam.y, roam.y + roam.h)
            };
          }
          const pointerActive = mouse && simTime - mouseAt < 3.5;
          if (pointerActive && mouse) {
            const target = {
              x: clamp(mouse.x, roam.x, roam.x + roam.w),
              y: clamp(mouse.y, roam.y, roam.y + roam.h)
            };
            const d = dist(spider.pos, target);
            if (d > 56 * spider.scale) spider.goal = target;
            else spider.goal = {...spider.pos};
            spider.face = Math.atan2(mouse.y - spider.pos.y, mouse.x - spider.pos.x);
            wanderAt = simTime + 1.5;
          } else {
            spider.face = null;
            if (simTime >= wanderAt) {
              wanderAt = simTime + (scanning ? 1.35 : 1.8) + rng() * 1.9;
              spider.goal = pickRandomGoal(roam);
            }
          }
        }

        spider.update(dt);
        dragline.update(spider, simTime);
        footprints.prune(simTime);

        if (exiting) {
          const u = spider.rappel ? clamp(spider.rappel.t / spider.rappel.dur, 0, 1) : 1;
          exitAlpha = u > 0.68 ? clamp((1 - u) / 0.32, 0, 1) : 1;
          if (u >= 1) {
            exiting = false;
            spider = null;
            dragline.reset();
            footprints.reset();
            clearCanvas();
            return;
          }
        }
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      if (spider) {
        dragline.draw(ctx, spider, simTime, exitAlpha);
        footprints.draw(ctx, simTime, exitAlpha);
        drawSpider(ctx, spider, {shadow: 1, light: {x: 0.42, y: 0.78}, px: dpr, alpha: exitAlpha});
      }
      rafId = requestAnimationFrame(tick);
    }

    return {
      start() {
        if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        if (active && !exiting && (spider || pendingSpawn)) return;
        resize();
        active = true;
        exiting = false;
        exitAlpha = 1;
        mouse = null;
        mouseAt = -100;
        pendingSpawn = true;
        waitSpawnTime = 0;
        spider = null;
        lastTime = 0;
        window.addEventListener('pointermove', onPointerMove, {passive: true});
        if (!rafId) rafId = requestAnimationFrame(tick);
      },
      stop(immediate = false) {
        active = false;
        pendingSpawn = false;
        window.removeEventListener('pointermove', onPointerMove);
        if (immediate || !spider) {
          exiting = false;
          spider = null;
          dragline.reset();
          footprints.reset();
          if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
          clearCanvas();
          return;
        }
        exiting = true;
        spider.ascendTo(-30, 0.88);
        if (!rafId) rafId = requestAnimationFrame(tick);
      },
      isActive: () => Boolean(active && spider && !exiting),
      resize
    };
  }

  // ── Scenario 2: Host Webpage Random Crawl + Footprints + Live Tag Recognition (on「重新扫描」) ──
  function runPageCrawl(options = {}) {
    if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (globalThis.__shizhenPageCrawlStop) globalThis.__shizhenPageCrawlStop();

    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;
    if (vw < 200 || vh < 200) return;

    const rng = mulberry32((Date.now() ^ 0x9e3779b9) >>> 0);
    const IGNORE_TAGS = new Set(['HTML', 'BODY', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'META', 'LINK', 'HEAD', 'BR', 'HR', 'CANVAS']);
    const CONTAINER_TAGS = new Set(['MAIN', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'NAV', 'ASIDE', 'UL', 'OL', 'FORM', 'TABLE', 'TBODY', 'TR']);

    const classifyEl = el => {
      if (!el || !el.tagName || IGNORE_TAGS.has(el.tagName)) return null;
      if (el.closest?.('[data-shizhen-spider]')) return null;
      const tag = el.tagName.toLowerCase();
      if (tag === 'img' || tag === 'video' || tag === 'svg' || tag === 'picture') return 'media';
      if (/^h[1-6]$/.test(tag)) return 'heading';
      if (tag === 'button' || tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'label' ||
          el.getAttribute('role') === 'button' || el.getAttribute('role') === 'tab') return 'control';
      if (tag === 'a') return 'link';
      if (CONTAINER_TAGS.has(el.tagName)) return null;
      return 'text';
    };

    const inspectElement = el => {
      const category = classifyEl(el);
      if (!category) return null;
      const r = el.getBoundingClientRect();
      if (r.width < 16 || r.height < 11) return null;
      if (r.bottom < 10 || r.top > vh - 10 || r.right < 10 || r.left > vw - 10) return null;
      if (category !== 'media' && (r.width > vw * 0.88 && r.height > vh * 0.38)) return null;
      if ((el.tagName === 'DIV' || el.tagName === 'SPAN') && el.children.length > 3 && r.height > 72) return null;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.08) return null;

      const tag = el.tagName.toLowerCase();
      let textRange = null;
      let visualRect = r;
      if (category !== 'media' && tag !== 'input' && tag !== 'select' && typeof Range === 'function') {
        const rawText = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!rawText && category === 'text') return null;
        try {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let firstNode = null, lastNode = null;
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            if (!n.data.trim()) continue;
            if (!firstNode) firstNode = n;
            lastNode = n;
          }
          if (firstNode && lastNode) {
            const range = document.createRange();
            range.setStart(firstNode, 0);
            range.setEnd(lastNode, lastNode.data.length);
            textRange = range;
            const tr = range.getBoundingClientRect();
            if (category !== 'control' && tr.width >= 14 && tr.height >= 10 && tr.width <= r.width + 8) {
              visualRect = tr;
            }
          }
        } catch { /* ignore */ }
      }

      const padX = category === 'media' || category === 'control' ? 0 : 4;
      const padY = category === 'media' || category === 'control' ? 0 : 2;
      const left = Math.max(4, visualRect.left - padX);
      const top = Math.max(4, visualRect.top - padY);
      const right = Math.min(vw - 4, visualRect.right + padX);
      const bottom = Math.min(vh - 4, visualRect.bottom + padY);
      const w = right - left, h = bottom - top;
      if (w < 16 || h < 10) return null;

      let badge = `<${tag}>`;
      if (tag === 'img') {
        const nw = el.naturalWidth || Math.round(r.width);
        const nh = el.naturalHeight || Math.round(r.height);
        badge = `<img> ${nw}×${nh}`;
      } else if (tag === 'video') badge = '<video>';
      else if (tag === 'svg') badge = '<svg>';
      else if (tag === 'input') badge = `<input:${el.type || 'text'}>`;

      return {
        el,
        tag,
        category,
        badge,
        textRange,
        rect: {x: left, y: top, w, h},
        center: {x: left + w * (0.3 + rng() * 0.4), y: top + h * (0.35 + rng() * 0.3)}
      };
    };

    // Collect viewport elements as optional random magnets so random roaming naturally discovers diverse tags
    const elementPool = [];
    const QUERY = 'h1, h2, h3, h4, img, video, button, input, select, [role="tab"], [role="button"], a, span, p, li, strong, label, figcaption, div';
    for (const el of document.querySelectorAll(QUERY)) {
      if ((el.tagName === 'DIV' || el.tagName === 'P' || el.tagName === 'LI') && el.querySelector('h1, h2, h3, img, video, p, button, input')) continue;
      const info = inspectElement(el);
      if (!info) continue;
      if (info.category === 'media' && (info.rect.w < 44 || info.rect.h < 36)) continue;
      elementPool.push(info);
      if (elementPool.length >= 160) break;
    }

    // CSS Custom Highlight API for live text highlighting
    const HL_TEXT = 'shizhen-spider-text';
    const HL_HEAD = 'shizhen-spider-head';
    let hlStyle = null;
    let textHighlight = null, headHighlight = null;
    if (typeof Highlight === 'function' && CSS?.highlights) {
      textHighlight = new Highlight();
      headHighlight = new Highlight();
      CSS.highlights.set(HL_TEXT, textHighlight);
      CSS.highlights.set(HL_HEAD, headHighlight);
      hlStyle = document.createElement('style');
      hlStyle.setAttribute('data-shizhen-spider', 'highlight-style');
      hlStyle.textContent =
        `::highlight(${HL_TEXT}){background-color:rgba(244,180,0,0.26);text-decoration:underline 1.5px rgba(63,156,240,0.72)}` +
        `::highlight(${HL_HEAD}){background-color:rgba(255,79,134,0.22);text-decoration:underline 2px rgba(255,79,134,0.82)}`;
      (document.head || document.documentElement).append(hlStyle);
    }

    const canvas = document.createElement('canvas');
    canvas.setAttribute('data-shizhen-spider', 'page-crawl');
    canvas.setAttribute('aria-hidden', 'true');
    Object.assign(canvas.style, {
      position: 'fixed',
      inset: '0',
      width: '100vw',
      height: '100vh',
      zIndex: '2147483645',
      pointerEvents: 'none'
    });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);
    (document.documentElement || document.body).append(canvas);

    const isLightPage = (() => {
      const bg = getComputedStyle(document.body).backgroundColor || getComputedStyle(document.documentElement).backgroundColor;
      const m = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/);
      if (!m || (m[4] !== undefined && parseFloat(m[4]) < 0.1)) return true;
      return (0.299 * +m[1] + 0.587 * +m[2] + 0.114 * +m[3]) > 135;
    })();

    const ctx = canvas.getContext('2d');
    const roam = {x: 68, y: 64, w: Math.max(140, vw - 136), h: Math.max(140, vh - 140)};

    // Pick a lively random landing spot in the upper half of the viewport
    const startCandidates = elementPool.filter(e => e.center.y > 70 && e.center.y < vh * 0.48);
    const startSpot = startCandidates.length
      ? startCandidates[Math.floor(rng() * startCandidates.length)].center
      : {x: roam.x + roam.w * (0.28 + rng() * 0.44), y: roam.y + roam.h * (0.18 + rng() * 0.25)};

    const baseBlueprint = skinById(options.skin || 'blueprint');
    const skin = {
      ...baseBlueprint,
      scale: options.scale ?? 1.08,
      colors: isLightPage
        ? {...baseBlueprint.colors}
        : {...baseBlueprint.colors, ink: '#60b5ff', fill: 'rgba(63, 156, 240, 0.28)'}
    };

    const spider = new Spider(startSpot, skin, Math.PI / 2);
    const dragline = new Dragline();
    const footprints = new FootprintTrail(2.6, 2.2);
    let simTime = 0;
    let wanderAt = 0;
    let mouse = null;
    let mouseAt = -100;
    const totalDuration = options.duration ?? 14.5;
    let exiting = false;
    let exitAlpha = 1;
    let probeAccum = 0;
    let rafId = 0;
    let lastTime = 0;
    const visitedEls = new WeakSet();
    const highlighted = [];

    spider.onStep = leg => footprints.stamp(leg, spider, simTime);
    spider.rappelTo({x: startSpot.x, y: -36}, startSpot, 0.88);
    wanderAt = 0.92;

    globalThis.__shizhenSpiderDebug = () => ({
      legSteps: spider.legs.map(l => l.stepCount),
      totalSteps: spider.steps,
      footprints: footprints.prints.length,
      silkAnchors: dragline.anchors.length,
      highlightedCount: highlighted.length,
      tags: [...new Set(highlighted.map(h => h.tag))],
      pos: {...spider.pos},
      goal: {...spider.goal},
      vel: {...spider.vel}
    });

    const onKey = e => { if (e.key === 'Escape') cleanup(); };
    const onPointerMove = e => {
      mouse = {x: e.clientX, y: e.clientY};
      mouseAt = simTime;
    };
    window.addEventListener('keydown', onKey, {passive: true});
    window.addEventListener('pointermove', onPointerMove, {passive: true});

    function cleanup() {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointermove', onPointerMove);
      canvas.remove();
      hlStyle?.remove();
      if (CSS?.highlights) {
        CSS.highlights.delete(HL_TEXT);
        CSS.highlights.delete(HL_HEAD);
      }
      if (globalThis.__shizhenPageCrawlStop === cleanup) delete globalThis.__shizhenPageCrawlStop;
    }
    globalThis.__shizhenPageCrawlStop = cleanup;

    const paletteFor = cat => {
      if (cat === 'media') return {stroke: '#3f9cf0', fill: 'rgba(63, 156, 240, 0.13)', chipBg: 'rgba(13, 27, 42, 0.9)', chipText: '#7dd3fc'};
      if (cat === 'heading') return {stroke: '#ff4f86', fill: 'rgba(255, 79, 134, 0.12)', chipBg: 'rgba(54, 12, 32, 0.9)', chipText: '#fecdd3'};
      if (cat === 'control') return {stroke: '#f4b400', fill: 'rgba(244, 180, 0, 0.14)', chipBg: 'rgba(56, 38, 4, 0.9)', chipText: '#fde68a'};
      if (cat === 'link') return {stroke: '#14b8a6', fill: 'rgba(20, 184, 166, 0.12)', chipBg: 'rgba(8, 51, 46, 0.9)', chipText: '#99f6e4'};
      return {stroke: '#3f9cf0', fill: 'rgba(63, 156, 240, 0.09)', chipBg: 'rgba(15, 23, 42, 0.88)', chipText: '#bae6fd'};
    };

    function registerHit(info) {
      if (!info || (info.el && visitedEls.has(info.el))) return;
      if (info.el) visitedEls.add(info.el);
      highlighted.push({
        el: info.el,
        tag: info.tag,
        rect: info.rect,
        badge: info.badge,
        category: info.category,
        age: 0
      });
      if (highlighted.length > 48) highlighted.shift();
      if (info.textRange) {
        if (info.category === 'heading') headHighlight?.add(info.textRange);
        else textHighlight?.add(info.textRange);
      }
    }

    function probeUnderFeet() {
      const pts = [spider.pos];
      for (const leg of spider.legs) {
        if (!leg.stepping) pts.push(leg.endW);
      }
      for (const pt of pts) {
        if (!pt || pt.x < 2 || pt.x > vw - 2 || pt.y < 2 || pt.y > vh - 2) continue;
        const stack = document.elementsFromPoint(pt.x, pt.y);
        for (const el of stack) {
          if (el === canvas || el.closest?.('[data-shizhen-spider]')) continue;
          if (visitedEls.has(el)) break;
          const info = inspectElement(el);
          if (info) {
            registerHit(info);
            break;
          }
        }
      }
    }

    // Pick lively random destinations (1:1 Idle feel: brisk sprints across random angles & distances!)
    function pickRandomPageGoal() {
      const unvisited = elementPool.filter(item =>
        item.el && !visitedEls.has(item.el) &&
        dist(spider.pos, item.center) > 95 &&
        dist(spider.pos, item.center) < 460
      );
      if (unvisited.length && rng() < 0.68) {
        const pick = unvisited[Math.floor(rng() * unvisited.length)];
        return {
          x: clamp(pick.center.x + (rng() - 0.5) * 36, roam.x, roam.x + roam.w),
          y: clamp(pick.center.y + (rng() - 0.5) * 24, roam.y, roam.y + roam.h)
        };
      }
      // Pure free-form random wander (like Idle.update in lulu38m/spider-crawler)
      for (let attempt = 0; attempt < 5; attempt++) {
        const cand = {
          x: roam.x + rng() * roam.w,
          y: roam.y + rng() * roam.h
        };
        if (dist(spider.pos, cand) > 110) return cand;
      }
      return {x: roam.x + rng() * roam.w, y: roam.y + rng() * roam.h};
    }

    function frame(now) {
      rafId = 0;
      if (!lastTime) lastTime = now;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      simTime += dt;

      if (!exiting && simTime >= totalDuration && spider.mode === 'walk') {
        exiting = true;
        spider.ascendTo(-36, 0.92);
      }

      // 1:1 Idle.update behavior: approach active pointer politely & face it, otherwise wander randomly!
      if (!exiting && spider.mode === 'walk') {
        spider.speedLimit = 300;
        const pointerActive = mouse && simTime - mouseAt < 2.8;
        if (pointerActive && mouse) {
          const target = {
            x: clamp(mouse.x, roam.x, roam.x + roam.w),
            y: clamp(mouse.y, roam.y, roam.y + roam.h)
          };
          const d = dist(spider.pos, target);
          if (d > 72) spider.goal = target;
          else spider.goal = {...spider.pos};
          spider.face = Math.atan2(mouse.y - spider.pos.y, mouse.x - spider.pos.x);
          wanderAt = simTime + 1.4;
        } else {
          spider.face = null;
          if (simTime >= wanderAt) {
            const next = pickRandomPageGoal();
            const travelTime = dist(spider.pos, next) / 260;
            // Let the spider sprint to its random goal, settle its feet, pause briefly (~0.5-1.1s), then dart again!
            wanderAt = simTime + clamp(travelTime + 0.55 + rng() * 0.75, 1.35, 3.2);
            spider.goal = next;
          }
        }
      }

      spider.update(dt);
      dragline.update(spider, simTime);
      footprints.prune(simTime);

      if (!exiting && spider.mode === 'walk') {
        probeAccum += dt;
        if (probeAccum >= 0.045) {
          probeAccum = 0;
          probeUnderFeet();
        }
      }

      if (exiting) {
        const u = spider.rappel ? clamp(spider.rappel.t / spider.rappel.dur, 0, 1) : 1;
        exitAlpha = u > 0.65 ? clamp((1 - u) / 0.35, 0, 1) : 1;
        if (u >= 1) {
          cleanup();
          return;
        }
      }

      for (const h of highlighted) h.age += dt;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, vw, vh);

      // 1. Recognized DOM elements & collision-free <tag> badges
      const placedChips = [];
      for (const h of highlighted) {
        const pal = paletteFor(h.category);
        const pop = easeOutCubic(clamp(h.age / 0.22, 0, 1));
        const freshFade = h.age < 2.8 ? 1 : clamp(1 - (h.age - 2.8) / 2.4, 0.28, 1);
        const a = pop * freshFade * exitAlpha;
        const r = h.rect;
        const sweep = easeOutCubic(clamp(h.age / 0.32, 0.2, 1));

        ctx.save();
        ctx.globalAlpha = a;
        ctx.fillStyle = pal.fill;
        ctx.beginPath();
        ctx.roundRect(r.x, r.y, Math.max(8, r.w * sweep), r.h, 6);
        ctx.fill();

        ctx.strokeStyle = pal.stroke;
        ctx.lineWidth = h.category === 'media' ? 1.7 : 1.2;
        ctx.beginPath();
        ctx.roundRect(r.x + 0.5, r.y + 0.5, Math.max(4, r.w - 1), Math.max(4, r.h - 1), 6);
        ctx.stroke();

        const chipAlpha = h.category === 'media' ? 0.95 : clamp(1 - (h.age - 1.9) / 0.9, 0, 1);
        if (chipAlpha > 0.04) {
          ctx.font = '600 10px ui-monospace, "SF Mono", Menlo, monospace';
          const tw = ctx.measureText(h.badge).width;
          const cw = tw + 10, ch = 16;
          const candidatesPos = h.category === 'media'
            ? [{x: r.x + 6, y: r.y + 6}]
            : [
                {x: r.x, y: r.y - ch - 3},
                {x: r.x + r.w - cw, y: r.y - ch - 3},
                {x: r.x + r.w + 5, y: r.y + (r.h - ch) * 0.5},
                {x: r.x + r.w - cw - 4, y: r.y + 3}
              ];
          const chosen = candidatesPos
            .map(p => ({x: clamp(p.x, 6, vw - cw - 6), y: clamp(p.y, 4, vh - ch - 6)}))
            .find(p =>
              !placedChips.some(o =>
                p.x < o.x + o.w + 6 && p.x + cw + 6 > o.x &&
                p.y < o.y + o.h + 4 && p.y + ch + 4 > o.y
              ) &&
              !highlighted.some(other =>
                other !== h &&
                p.x < other.rect.x + other.rect.w && p.x + cw > other.rect.x &&
                p.y < other.rect.y + other.rect.h && p.y + ch > other.rect.y
              )
            );
          if (chosen) {
            placedChips.push({x: chosen.x, y: chosen.y, w: cw, h: ch});
            ctx.globalAlpha = pop * chipAlpha * exitAlpha;
            ctx.fillStyle = pal.chipBg;
            ctx.beginPath();
            ctx.roundRect(chosen.x, chosen.y, cw, ch, 4);
            ctx.fill();
            ctx.strokeStyle = pal.stroke;
            ctx.lineWidth = 0.85;
            ctx.stroke();
            ctx.fillStyle = pal.chipText;
            ctx.textBaseline = 'middle';
            ctx.fillText(h.badge, chosen.x + 5, chosen.y + ch * 0.53);
          }
        }
        ctx.restore();
      }

      // 2. 1:1 Dragline silk thread + attachment discs
      dragline.draw(ctx, spider, simTime, exitAlpha);

      // 3. Fading footprints (踩的脚印)
      footprints.draw(ctx, simTime, exitAlpha);

      // 4. 1:1 Technical-diagram Spider Rig
      if (exitAlpha > 0.01) {
        drawSpider(ctx, spider, {shadow: 1, light: {x: 0.42, y: 0.78}, px: dpr, alpha: exitAlpha});
      }

      // 5. Compact bottom-right status pill
      if (highlighted.length > 0 || spider.steps > 0) {
        ctx.save();
        ctx.globalAlpha = exitAlpha * 0.92;
        const label = `拾帧巡检 · ${spider.steps} 步 · 已识别 ${highlighted.length} 个标签元素 · Esc 退出`;
        ctx.font = '550 11.5px -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif';
        const lw2 = ctx.measureText(label).width + 24;
        const lx = vw - lw2 - 18, ly = vh - 40;
        ctx.fillStyle = 'rgba(13, 27, 42, 0.88)';
        ctx.beginPath();
        ctx.roundRect(lx, ly, lw2, 28, 999);
        ctx.fill();
        ctx.strokeStyle = 'rgba(63, 156, 240, 0.55)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#e0f2fe';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, lx + 12, ly + 14.5);
        ctx.restore();
      }

      rafId = requestAnimationFrame(frame);
    }

    rafId = requestAnimationFrame(frame);
  }

  globalThis.shizhenSpider = Object.freeze({
    Spider,
    SilkSpider: Spider,
    SKINS,
    skinById,
    Dragline,
    FootprintTrail,
    drawSpider,
    createPreviewStage,
    runPageCrawl
  });
})();
