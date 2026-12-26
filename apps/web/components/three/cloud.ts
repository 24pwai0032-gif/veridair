import { BufferAttribute, BufferGeometry, Color, Line, Points } from "three";
import { type Anchor, COMMON, createDisplay, type Create, type Frame, MIRRORED } from "./display";

/** One hour: where it stands, and how far off it was before and after. 1 is the largest error. */
export type Hour = { x: number; z: number; before: number; after: number };
export type Cloud = {
  hours: Hour[];
  /** Show the errors after calibration. */
  after: boolean;
  /** Most hours lie between two panes of glass this far from the truth, before and after. */
  within: [before: number, after: number];
  /** The colour of the reference. */
  frame: Frame;
  /** Their heights count in errors. "high" and "low" stay with the panes. */
  labels: Anchor[];
};

/** The height of the truth, and of the largest error above it. */
const [MIDDLE, REACH] = [0.54, 0.46];
const levelOf = (error: number) => MIDDLE + REACH * error;

const PLACE = `
${COMMON}
attribute vec2 error; uniform float after, mirror, within;
varying vec3 p; varying float off;
vec3 place(){
  float e = mix(error.x, error.y, after);
  off = abs(e) / within;
  return vec3(position.x, (${MIDDLE} + ${REACH} * e) * lift * rising(position.x) * mirror, position.z);
}`;
const DOT = `
${PLACE}
uniform float ratio, big;
void main(){
  p = place();
  vec4 view = viewMatrix * vec4(p, 1.);
  gl_Position = projectionMatrix * view;
  // The nearer ones are larger. The second number is the size in the middle.
  gl_PointSize = big * ratio * length(cameraPosition.xz) / max(-view.z, .1) * smoothstep(0., .3, grow);
}`;
const DOT_FRAGMENT = `
${COMMON}
${MIRRORED}
varying vec3 p; varying float off; uniform float mirror, halo;
void main(){
  vec2 at = (gl_PointCoord - .5) * 2.;
  float d = length(at), bad = smoothstep(.92, 1.10, off);
  vec3 tone = mix(mix(calm, vec3(1.), .16 * day), mix(hot(), EMBER, .35 * (1. - day)), bad);
  if (halo > .5) {
    float shine = exp(-d * d * 5.) * (1. - smoothstep(.8, 1., d)) * (.13 + .30 * bad) * (1. - day);
    gl_FragColor = vec4(tone * shine, 0.);
    return;
  }
  if (d > 1.) discard;
  // A bead of glass, lit from the upper left.
  vec3 n = vec3(at.x, -at.y, sqrt(1. - d * d));
  float lamp = max(dot(n, normalize(vec3(-.45, .75, .6))), 0.);
  vec3 bead = tone * (.38 + .62 * lamp) + pow(lamp, 24.) * .8 + tone * pow(1. - n.z, 2.) * .35;
  float ink = smoothstep(1., .86, d) * (mirror < 0. ? mirrored(p) : 1.);
  gl_FragColor = vec4(bead * ink, ink);
}`;
const THREAD = `
${PLACE}
void main(){ p = place(); gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); }`;
const THREAD_FRAGMENT = `
${COMMON}
varying vec3 p; varying float off;
void main(){
  float a = mix(.20, .30, day);
  gl_FragColor = vec4(mix(calm, vec3(1.), .3 * (1. - day)) * a, a * day);
}`;

/** Hours of readings between two panes of glass, which close in as the sensor gets calibrated. */
export const createCloud: Create<Cloud> = (box, hooks) => {
  const display = createDisplay(box, hooks, { rises: 1.8 });
  if (!display) return null;
  const { light, material, scene, spot, still } = display;
  const own = {
    after: { value: 0 },
    within: { value: 1 },
    ratio: { value: 1 },
  };
  const geometry = new BufferGeometry();
  const beads = (mirror: number, halo: number, big: number, more = {}) =>
    new Points(
      geometry,
      material(DOT, DOT_FRAGMENT, {
        ...more,
        uniforms: {
          ...own,
          mirror: { value: mirror },
          halo: { value: halo },
          big: { value: big },
        },
      }),
    );
  const thread = new Line(
    geometry,
    material(THREAD, THREAD_FRAGMENT, { uniforms: { ...own, mirror: { value: 1 } } }),
  );
  [beads(-1, 0, 8), thread, beads(1, 0, 9, { writes: true }), beads(1, 1, 34)].forEach(
    (part, i) => {
      part.renderOrder = [1, 2, 3, 7][i]!;
      part.frustumCulled = false;
      scene.add(part);
    },
  );
  const levels = { high: { value: 1 }, low: { value: 0 } };
  const truth = { value: new Color() };
  display.pane(levels.low, light.calm);
  display.pane({ value: MIDDLE }, truth);
  display.pane(levels.high, light.calm);

  let data: Cloud | null = null;
  let labels: Anchor[] = [];
  let before = 0;
  display.onMove((seconds, { width }) => {
    if (!data) return;
    own.ratio.value = Math.min(devicePixelRatio, 2) * Math.min(Math.max(width / 820, 0.55), 1.15);
    const goal = data.after ? 1 : 0;
    const passed = Math.min(seconds - before, 0.05);
    before = seconds;
    const gap = goal - own.after.value;
    const near = still || Math.abs(gap) < 0.002;
    own.after.value = near ? goal : own.after.value + gap * (1 - Math.exp(-passed * 3.2));
    const [a, b] = data.within;
    own.within.value = a + (b - a) * own.after.value;
    levels.high.value = levelOf(own.within.value);
    levels.low.value = levelOf(-own.within.value);
    for (const { id, at } of labels) {
      if (id === "high") at[1] = levels.high.value;
      if (id === "low") at[1] = levels.low.value;
    }
    return !near;
  });

  return {
    show(next, look) {
      if (data?.hours !== next.hours) {
        const list = (size: number, of: (hour: Hour) => number[]) =>
          new BufferAttribute(Float32Array.from(next.hours.flatMap(of)), size);
        geometry.dispose();
        geometry.setAttribute(
          "position",
          list(3, (h) => [h.x, 0, h.z]),
        );
        geometry.setAttribute(
          "error",
          list(2, (h) => [h.before, h.after]),
        );
        own.after.value = next.after ? 1 : 0;
        display.again();
      }
      data = next;
      truth.value.set(look.truth).convertLinearToSRGB();
      labels = next.labels.map(({ id, at: [x, y, z] }) => ({ id, at: [x, levelOf(y), z] }));
      const [x, z] = next.frame.half;
      display.set(next.frame, look, {
        tall: [
          [-x, 1, -z],
          [x, 1, -z],
        ],
        labels,
      });
    },
    drag: display.drag,
    pick(x, y) {
      if (!data) return null;
      const { value: lift } = light.lift;
      const { value: after } = own.after;
      let best = { index: -1, far: 14 };
      data.hours.forEach((h, index) => {
        const at = spot(h.x, levelOf(h.before + (h.after - h.before) * after) * lift, h.z);
        const far = Math.hypot(at.x - x, at.y - y);
        if (far < best.far) best = { index, far };
      });
      return best.index < 0 ? null : best.index;
    },
    dispose: display.dispose,
  };
};
