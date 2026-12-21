import assert from 'node:assert/strict';
import test from 'node:test';
import { WeatherBackdropEngine } from '../assets/session/lib/backdrop-engine.js';

function fakeCanvas(drawLog) {
  const gradient = () => ({ addColorStop() {} });
  const context = {
    save() {}, restore() {}, scale() {}, clearRect() {}, fillRect() {},
    beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {}, arc() {}, bezierCurveTo() {},
    createLinearGradient: gradient, createRadialGradient: gradient,
  };
  const plate = { style: {} };
  const canvas = {
    width: 0, height: 0,
    parentElement: {
      getBoundingClientRect: () => ({ width: 400, height: 180 }),
      querySelector: (selector) => selector === '.wp-card-plate' ? plate : null,
    },
    getContext: () => {
      drawLog.push('draw');
      return context;
    },
  };
  return { canvas, plate };
}

function engineEnvironment(reducedMotion = false) {
  const names = ['window', 'document', 'IntersectionObserver', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const originals = new Map(names.map((name) => [name, globalThis[name]]));
  const callbacks = new Map();
  const listeners = new Map();
  const observers = [];
  const motionListeners = new Set();
  const motionQuery = {
    matches: reducedMotion,
    addEventListener: (name, listener) => { if (name === 'change') motionListeners.add(listener); },
    removeEventListener: (name, listener) => { if (name === 'change') motionListeners.delete(listener); },
    change(matches) { this.matches = matches; for (const listener of motionListeners) listener({ matches }); },
  };
  let nextId = 1;
  globalThis.window = { devicePixelRatio: 1, matchMedia: () => motionQuery };
  globalThis.document = {
    hidden: false,
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name, listener) => { if (listeners.get(name) === listener) listeners.delete(name); },
  };
  globalThis.requestAnimationFrame = (callback) => {
    const id = nextId++;
    callbacks.set(id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => callbacks.delete(id);
  globalThis.IntersectionObserver = class {
    constructor(callback) { this.callback = callback; this.targets = new Set(); this.disconnected = false; observers.push(this); }
    observe(target) { this.targets.add(target); }
    unobserve(target) { this.targets.delete(target); }
    disconnect() { this.targets.clear(); this.disconnected = true; }
    trigger(target, isIntersecting) { this.callback([{ target, isIntersecting }]); }
  };
  return {
    callbacks, listeners, observers, motionQuery, motionListeners,
    step(now) {
      const pending = [...callbacks.values()];
      callbacks.clear();
      for (const callback of pending) callback(now);
    },
    visibility(hidden) {
      globalThis.document.hidden = hidden;
      listeners.get('visibilitychange')?.();
    },
    cleanup() {
      for (const [name, value] of originals) {
        if (value === undefined) delete globalThis[name];
        else globalThis[name] = value;
      }
    },
  };
}

test('one engine shares RAF and unregistering the final card stops immediately', (t) => {
  const env = engineEnvironment();
  const engine = new WeatherBackdropEngine({ calmFps: 30 });
  t.after(() => { engine.destroy(); env.cleanup(); });
  const draws = [];
  const rain = fakeCanvas(draws);
  const clear = fakeCanvas(draws);
  const unregisterRain = engine.register(rain.canvas, 'rain');
  const unregisterClear = engine.register(clear.canvas, 'clear');
  assert.equal(engine.cards.size, 2);
  assert.equal(env.callbacks.size, 1);
  assert.equal(env.observers[0].targets.size, 2);
  assert.equal(rain.plate.style.animationPlayState, 'running');
  unregisterRain();
  assert.equal(engine.cards.size, 1);
  assert.equal(env.callbacks.size, 1);
  assert.equal(rain.plate.style.animationPlayState, 'paused');
  unregisterClear();
  assert.equal(engine.cards.size, 0);
  assert.equal(env.callbacks.size, 0);
  assert.equal(clear.plate.style.animationPlayState, 'paused');
  engine.destroy();
  assert.equal(env.listeners.size, 0);
  assert.equal(env.observers[0].disconnected, true);
});

test('offscreen and hidden cards retain zero animation callbacks', (t) => {
  const env = engineEnvironment();
  const engine = new WeatherBackdropEngine({ calmFps: 30 });
  t.after(() => { engine.destroy(); env.cleanup(); });
  const draws = [];
  const { canvas, plate } = fakeCanvas(draws);
  engine.register(canvas, 'alert');
  assert.equal(env.callbacks.size, 1);
  env.observers[0].trigger(canvas, false);
  assert.equal(env.callbacks.size, 0);
  assert.equal(plate.style.animationPlayState, 'paused');
  env.step(100);
  assert.equal(draws.length, 1);
  env.observers[0].trigger(canvas, true);
  assert.equal(env.callbacks.size, 1);
  env.visibility(true);
  assert.equal(env.callbacks.size, 0);
  assert.equal(plate.style.animationPlayState, 'paused');
  env.visibility(false);
  assert.equal(env.callbacks.size, 1);
});

test('reduced motion draws one static frame without scheduling RAF', (t) => {
  const env = engineEnvironment(true);
  const engine = new WeatherBackdropEngine({ calmFps: 30 });
  t.after(() => { engine.destroy(); env.cleanup(); });
  const staticCard = fakeCanvas([]);
  engine.register(staticCard.canvas, 'clear');
  assert.equal(env.callbacks.size, 0);
  assert.equal(staticCard.plate.style.animationPlayState, 'paused');
});

test('runtime reduced-motion changes stop and resume the shared engine', (t) => {
  const env = engineEnvironment();
  const engine = new WeatherBackdropEngine({ calmFps: 30 });
  t.after(() => { engine.destroy(); env.cleanup(); });
  const { canvas, plate } = fakeCanvas([]);
  engine.register(canvas, 'clear');
  assert.equal(env.callbacks.size, 1);
  env.motionQuery.change(true);
  assert.equal(engine.reducedMotion, true);
  assert.equal(env.callbacks.size, 0);
  assert.equal(plate.style.animationPlayState, 'paused');
  env.motionQuery.change(false);
  assert.equal(engine.reducedMotion, false);
  assert.equal(env.callbacks.size, 1);
  assert.equal(plate.style.animationPlayState, 'running');
  engine.destroy();
  assert.equal(env.motionListeners.size, 0);
});

test('shared loop draws visible cards at no more than 30fps in calm mode', (t) => {
  const env = engineEnvironment();
  const engine = new WeatherBackdropEngine({ calmFps: 30 });
  t.after(() => { engine.destroy(); env.cleanup(); });
  const draws = [];
  const first = fakeCanvas(draws);
  const second = fakeCanvas(draws);
  engine.register(first.canvas, 'clear');
  engine.register(second.canvas, 'rain');
  assert.equal(draws.length, 2);
  env.step(10);
  assert.equal(draws.length, 2);
  assert.equal(env.callbacks.size, 1);
  env.step(34);
  assert.equal(draws.length, 4);
  env.step(50);
  assert.equal(draws.length, 4);
  env.step(68);
  assert.equal(draws.length, 6);
  env.observers[0].trigger(second.canvas, false);
  env.step(102);
  assert.equal(draws.length, 7);
  assert.equal(env.callbacks.size, 1);
});
