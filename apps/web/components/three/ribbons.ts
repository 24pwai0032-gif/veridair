import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, Points } from "three";
import { type Anchor, COMMON, createDisplay, type Create, type Frame, MIRRORED } from "./display";

/** One line of values, where 1 is the limit. */
export type Ribbon = { z: number; points: { x: number; value: number }[] };
export type Ribbons = { ribbons: Ribbon[]; wide: number; frame: Frame; labels: Anchor[] };

const STEPS = 6; // between two points, for a soft line

const RIBBON = `
${COMMON}
attribute float top, part; uniform float mirror;
varying vec3 p; varying float y, high, side;
void main(){
  float up = rising(position.x);
  p = vec3(position.x, position.y * lift * up * mirror, position.z);
  y = position.y * up; high = top * up; side = part;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`;
const RIBBON_FRAGMENT = `
${COMMON}
${MIRRORED}
varying vec3 p; varying float y, high, side; uniform float mirror;
void main(){
  float over = smoothstep(.985, 1.015, y), bad = smoothstep(.9, 1.1, high);
  vec3 tone = mix(calm, hot(), over);
  float up = clamp(y / max(high, .01), 0., 1.);
  vec4 night, noon;
  if (side < .5) {
    night = vec4(mix(tone, vec3(1.), .25 + .20 * over), 1.);
    noon = vec4(mix(tone, vec3(1.), .18), 1.);
  } else {
    float lip = smoothstep(.10, 0., (high - y) * lift);
    float glow = pow(up, 2.4), front = side < 1.5 ? 1. : .55;
    vec3 body = tone * (.07 + .42 * glow + (.10 + .16 * up) * over) * front + EMBER * .05 * bad + mix(tone, vec3(1.), .4) * lip * .5;
    night = vec4(body, .40 + .42 * glow + .18 * over);
    float solid = .34 + .50 * glow + .16 * over;
    noon = vec4(mix(tone, vec3(1.), .30 - .22 * up) * (front * .35 + .65) * solid, solid);
  }
  gl_FragColor = mix(night, noon, day) * (mirror < 0. ? mirrored(p) : 1.);
}`;

/** Light on the sheet where a ribbon has come through it. */
const BREAK = `
${COMMON}
attribute float top; varying float off, a; uniform float wide;
void main(){
  off = position.y; a = smoothstep(1., 1.12, top * rising(position.x));
  gl_Position = projectionMatrix * viewMatrix * vec4(position.x, lift, position.z + off, 1.);
}`;
const BREAK_FRAGMENT = `
${COMMON}
varying float off, a; uniform float wide;
void main(){
  float d = max(abs(off) - wide * .5, 0.);
  float shine = (.75 * exp(-d * 5.) + .25 * exp(-d * 1.5)) * smoothstep(2.4, 1.6, abs(off)) * a;
  gl_FragColor = vec4(hot() * shine * mix(1., .5, day), shine * day * .5);
}`;

const END = `
${COMMON}
attribute float top; uniform float ratio; varying float bad;
void main(){
  bad = smoothstep(.98, 1.02, top);
  gl_Position = projectionMatrix * viewMatrix * vec4(position.x, top * lift * rising(position.x), position.z, 1.);
  gl_PointSize = 54. * ratio * smoothstep(.8, 1., grow);
}`;
const END_FRAGMENT = `
${COMMON}
varying float bad;
void main(){
  float d = length(gl_PointCoord - .5) * 2.;
  vec3 tone = mix(calm, hot(), bad);
  float core = smoothstep(.20, .16, d), halo = exp(-d * d * 7.) * .6 * (1. - smoothstep(.8, 1., d));
  float ring = smoothstep(.05, .0, abs(d - .30)) * .5;
  gl_FragColor = mix(vec4(vec3(core) + tone * (halo + ring), core), vec4(tone * max(core, ring), max(core, ring)) , day);
}`;

/** Values over time as bands of light. The limit is a sheet of glass that a bad sensor breaks through. */
export const createRibbons: Create<Ribbons> = (box, hooks) => {
  const display = createDisplay(box, hooks, { rises: 2 });
  if (!display) return null;
  const { light, material, scene, spot } = display;
  const own = { wide: { value: 1 }, ratio: { value: Math.min(devicePixelRatio, 2) } };
  const band = new BufferGeometry();
  const solid = new Mesh(
    band,
    material(RIBBON, RIBBON_FRAGMENT, {
      writes: true,
      side: DoubleSide,
      uniforms: { mirror: { value: 1 } },
    }),
  );
  const mirror = new Mesh(
    band,
    material(RIBBON, RIBBON_FRAGMENT, { side: DoubleSide, uniforms: { mirror: { value: -1 } } }),
  );
  const breaks = new Mesh(
    new BufferGeometry(),
    material(BREAK, BREAK_FRAGMENT, { side: DoubleSide, uniforms: own }),
  );
  const ends = new Points(
    new BufferGeometry(),
    material(END, END_FRAGMENT, { depthTest: false, uniforms: own }),
  );
  [mirror, solid, breaks, ends].forEach((part, i) => {
    part.renderOrder = [1, 2, 6, 7][i]!;
    part.frustumCulled = false;
    scene.add(part);
  });

  display.pane({ value: 1 }, light.alarm);

  let data: Ribbons | null = null;
  const build = ({ ribbons, wide }: Ribbons) => {
    const at: number[] = [];
    const tops: number[] = [];
    const parts: number[] = [];
    const index: number[] = [];
    const glowAt: number[] = [];
    const glowTops: number[] = [];
    const glowIndex: number[] = [];
    const strip = (rows: number[][], list: number[], from: number, wideBy: number) => {
      for (let i = 0; i + 1 < rows.length; i++) {
        const a = from + i * wideBy;
        list.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    };
    const soft = (points: Ribbon["points"]) =>
      points.flatMap((p, i) => {
        const next = points[i + 1];
        if (!next) return [[p.x, p.value]];
        return Array.from({ length: STEPS }, (_, k) => {
          const t = k / STEPS;
          const s = t * t * (3 - 2 * t);
          return [p.x + (next.x - p.x) * t, p.value + (next.value - p.value) * s];
        });
      });
    // From the back to the front, because they are a little see-through.
    for (const { z, points } of [...ribbons].sort((a, b) => a.z - b.z)) {
      const line = soft(points);
      const [front, back] = [z + wide / 2, z - wide / 2];
      const add = (side: number, one: (p: number[]) => number[][]) => {
        const from = at.length / 3;
        for (const p of line)
          for (const v of one(p)) {
            at.push(...v);
            tops.push(p[1]!);
            parts.push(side);
          }
        strip(line, index, from, 2);
      };
      add(1, ([x, y]) => [
        [x!, y!, back],
        [x!, 0, back],
      ]);
      add(1, ([x, y]) => [
        [x!, y!, front],
        [x!, 0, front],
      ]);
      add(0, ([x, y]) => [
        [x!, y!, front],
        [x!, y!, back],
      ]);
      for (const [x, y] of [line[0]!, line.at(-1)!]) {
        const from = at.length / 3;
        for (const [height, deep] of [
          [y!, front],
          [y!, back],
          [0, front],
          [0, back],
        ]) {
          at.push(x!, height!, deep!);
          tops.push(y!);
          parts.push(2);
        }
        index.push(from, from + 1, from + 2, from + 1, from + 3, from + 2);
      }
      const from = glowAt.length / 3;
      for (const [x, y] of line)
        for (const off of [-2.4, 2.4]) {
          glowAt.push(x!, off, z);
          glowTops.push(y!);
        }
      strip(line, glowIndex, from, 2);
    }
    const set = (
      to: BufferGeometry,
      lists: Record<string, [number[], number]>,
      order?: number[],
    ) => {
      to.dispose();
      for (const [name, [list, size]] of Object.entries(lists))
        to.setAttribute(name, new BufferAttribute(Float32Array.from(list), size));
      if (order) to.setIndex(order);
    };
    set(band, { position: [at, 3], top: [tops, 1], part: [parts, 1] }, index);
    set(breaks.geometry, { position: [glowAt, 3], top: [glowTops, 1] }, glowIndex);
    const last = ribbons.map(({ z, points }) => ({ z, ...points.at(-1)! }));
    set(ends.geometry, {
      position: [last.flatMap(({ x, z }) => [x, 0, z]), 3],
      top: [last.map((p) => p.value), 1],
    });
  };

  return {
    show(next, look) {
      if (data?.ribbons !== next.ribbons) {
        build(next);
        display.again();
      }
      data = next;
      own.wide.value = next.wide;
      display.set(next.frame, look, {
        tall: next.ribbons.flatMap(({ z, points }) =>
          points.map(({ x, value }) => [x, Math.max(value, 1.1), z] as [number, number, number]),
        ),
        labels: next.labels,
      });
    },
    drag: display.drag,
    /** The point under the pointer: the ribbon's number × 10,000, and the point's own. */
    pick(x, y) {
      if (!data) return null;
      const { value: lift } = light.lift;
      const front = data.ribbons.map((r, i) => ({ ...r, i })).sort((a, b) => b.z - a.z);
      for (const { points, z, i } of front) {
        const near = points
          .map((p, at) => ({ at, p, off: Math.abs(spot(p.x, 0, z).x - x) }))
          .sort((a, b) => a.off - b.off)[0];
        if (!near || near.off > 14) continue;
        const [top, foot] = [near.p.value * lift, 0].map((h) => spot(near.p.x, h, z).y);
        if (y > top! - 10 && y < foot! + 4) return i * 10_000 + near.at;
      }
      return null;
    },
    dispose: display.dispose,
  };
};
