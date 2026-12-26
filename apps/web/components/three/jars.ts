import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  Points,
  TorusGeometry,
} from "three";
import { chance } from "@/components/world/land";
import { type Anchor, COMMON, createDisplay, type Create, type Frame, MIRRORED } from "./display";

export type Jar = {
  x: number;
  /** Dust and brown gas in it, from 0 to 1. */
  dust: number;
  gas: number;
  /** The light in its foot. Null for a jar without current air. */
  color: string | null;
  alert: boolean;
};
export type Jars = { jars: Jar[]; radius: number; frame: Frame; labels: Anchor[] };

const GRAINS = 150; // in the dustiest jar

const PLACE = `
${COMMON}
attribute vec4 spot; attribute vec4 tint; uniform float radius, mirror;
varying vec3 color, p; varying vec4 state; varying float up, side;
vec3 place(vec3 at, float wide){
  float shown = rising(spot.x);
  up = at.y; state = spot; color = tint.rgb;
  // The one under the pointer is lifted off the shelf a little.
  float y = (at.y * mix(.4, 1., shown) + .035 * tint.a * step(0., mirror)) * lift;
  return vec3(spot.x + at.x * radius * wide, y * mirror, at.z * radius * wide);
}`;
const WALL = `
${PLACE}
void main(){
  p = place(vec3(position.x, position.y + .5, position.z), 1.);
  side = normalize(normalMatrix * normal).x;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`;
const WALL_FRAGMENT = `
${COMMON}
${MIRRORED}
varying vec3 color, p; varying vec4 state; varying float up, side; uniform float mirror, inner;
void main(){
  float x = abs(side), rim = smoothstep(.74, 1., x);
  // A window, and the evening on the other side, mirrored in the glass.
  float pane = smoothstep(-.80, -.72, side) * smoothstep(-.44, -.52, side) * smoothstep(.10, .16, up) * smoothstep(.93, .88, up);
  float thin = exp(-pow((side - .56) * 16., 2.));
  float foot = exp(-up * 5.5);
  // The gas hangs in slow curls, thicker towards the foot.
  float curl = sin(up * 9. + side * 2.4 + state.x * 2. + time * .22) * sin(up * 4.3 - side * 1.7 - time * .15);
  float gas = state.z * (1. - rim * .4) * smoothstep(1.02, .45, up) * (.78 + .30 * curl);
  vec3 smoke = mix(vec3(.68, .30, .08), vec3(.62, .33, .10), day);
  vec3 night = vec3(.62, .84, .94) * (rim * .48 + thin * .22 + .025) + RIM * pane * (.10 + .16 * up)
    + EMBER * smoothstep(.1, 1., side) * .16 + color * foot * (.42 + .4 * rim);
  float shade = .10 + .25 * rim;
  if (inner > .5) { night *= .45; shade *= .5; }
  vec3 noon = mix(vec3(.93, .98, 1.), vec3(.22, .42, .49), rim * .8);
  noon = mix(mix(noon, vec3(1.), pane * .9), color, foot * .55);
  float solid = clamp(.12 + .52 * rim + .45 * pane + .20 * thin + .45 * foot, 0., 1.) * (inner > .5 ? .4 : 1.);
  vec4 glass = mix(vec4(night, shade), vec4(noon * solid, solid), day);
  float cloud = min(gas * mix(.95, .85, day), .9) * (1. - inner);
  gl_FragColor = vec4(smoke * cloud, cloud) + glass * (1. - cloud * .6);
  gl_FragColor *= mirror < 0. ? mirrored(p) * 1.3 : 1.;
}`;

const LIP = `
${PLACE}
void main(){
  float bold = 1. + spot.w * 1.2;
  vec3 ring = vec3(position.x, position.y, position.z);
  ring.xz *= 1. + (length(position.xz) - 1.) * (bold - 1.);
  p = place(vec3(ring.x, 1. + ring.y * bold * radius / lift, ring.z), 1.);
  side = normalize(normalMatrix * normal).x;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`;
const LIP_FRAGMENT = `
${COMMON}
varying vec3 color, p; varying vec4 state; varying float up, side;
void main(){
  // A sensor that drifts has a glowing rim.
  float a = mix(.75, .9, day), beat = .72 + .28 * sin(time * 2.6);
  vec3 tone = mix(RIM * (.55 + .45 * side * side), vec3(.36, .55, .61), day);
  gl_FragColor = vec4(mix(tone, mix(hot(), vec3(1.), .15) * beat, state.w) * a, a);
}`;

const FOOT = `
${PLACE}
void main(){
  p = place(vec3(position.x, (position.y + .5) * .035, position.z), 1.03);
  up = position.y + .5; side = normal.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`;
const FOOT_FRAGMENT = `
${COMMON}
${MIRRORED}
varying vec3 color, p; varying vec4 state; varying float up, side; uniform float mirror;
void main(){
  vec3 tone = mix(color, vec3(1.), (.18 + .30 * step(.5, side)) * (1. - day * .6));
  gl_FragColor = vec4(tone, 1.) * (mirror < 0. ? mirrored(p) * 1.6 : 1.);
}`;

const GRAIN = `
${COMMON}
attribute vec4 seed; uniform float radius, ratio;
varying float a; varying vec3 color; attribute vec3 tint;
void main(){
  float t = time * (.10 + .12 * seed.w), turn = seed.x * 6.283 + t * (seed.w > .5 ? 1. : -1.);
  float far = sqrt(seed.y) * .84;
  float y = .06 + .88 * fract(seed.z + .02 * sin(t * 2. + seed.x * 40.) + time * .004 * (seed.w - .4));
  vec3 p = vec3(position.x + cos(turn) * far * radius, y * lift * rising(position.x), sin(turn) * far * radius);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
  gl_PointSize = (1.6 + 3.2 * fract(seed.w * 7.3)) * ratio;
  color = mix(tint, vec3(1.), .1) * exp(-y * 4.);
  a = (.35 + .65 * fract(seed.w * 3.7)) * smoothstep(.02, .10, y) * smoothstep(.97, .88, y) * smoothstep(.3, 1., grow);
}`;
const GRAIN_FRAGMENT = `
${COMMON}
varying float a; varying vec3 color;
void main(){
  float d = smoothstep(.5, .16, length(gl_PointCoord - .5)) * a;
  gl_FragColor = vec4(mix(vec3(.98, .78, .56) + color * .5, vec3(.40, .29, .18), day) * d, d * mix(.35, 1., day));
}`;

/** A shelf of glass jars. Each holds the air that a sensor measures now. */
export const createJars: Create<Jars> = (box, hooks) => {
  const display = createDisplay(box, hooks, { alive: true });
  if (!display) return null;
  const { light, material, scene, spot } = display;
  const own = { radius: { value: 1 }, ratio: { value: 1 } };
  const repeat = (source: BufferGeometry) => {
    const made = new InstancedBufferGeometry();
    made.index = source.index;
    Object.assign(made.attributes, source.attributes);
    return made;
  };
  const wall = repeat(new CylinderGeometry(1, 1, 1, 44, 1, true));
  const foot = repeat(new CylinderGeometry(1, 1, 1, 44, 1));
  const lip = repeat(new TorusGeometry(1, 0.03, 8, 52).rotateX(Math.PI / 2));
  const faces = (mirror: number, inner = 0) => ({
    uniforms: { ...own, mirror: { value: mirror }, inner: { value: inner } },
  });
  const grains = new Points(
    new BufferGeometry(),
    material(GRAIN, GRAIN_FRAGMENT, { uniforms: own }),
  );
  const parts = [
    new Mesh(wall, material(WALL, WALL_FRAGMENT, { ...faces(-1), side: DoubleSide })),
    new Mesh(foot, material(FOOT, FOOT_FRAGMENT, { ...faces(-1), side: DoubleSide })),
    new Mesh(foot, material(FOOT, FOOT_FRAGMENT, faces(1))),
    new Mesh(wall, material(WALL, WALL_FRAGMENT, { ...faces(1, 1), side: BackSide })),
    grains,
    new Mesh(wall, material(WALL, WALL_FRAGMENT, faces(1))),
    new Mesh(lip, material(LIP, LIP_FRAGMENT, faces(1))),
  ];
  parts.forEach((part, i) => {
    part.renderOrder = 1 + i;
    part.frustumCulled = false;
    scene.add(part);
  });
  display.onMove((_, { width }) => {
    own.ratio.value = Math.min(devicePixelRatio, 2) * Math.min(Math.max(width / 1000, 0.8), 1.2);
  });

  let data: Jars | null = null;
  let lit: number | null = null;
  let line = "";
  let each: { spot: InstancedBufferAttribute; tint: InstancedBufferAttribute } | null = null;
  const color = new Color();
  const fill = () => {
    data?.jars.forEach((jar, i) => {
      color.set(jar.color ?? line).convertLinearToSRGB();
      if (!jar.color) color.multiplyScalar(0.35);
      each!.spot.setXYZW(i, jar.x, jar.dust, jar.gas, jar.alert ? 1 : 0);
      each!.tint.setXYZW(i, color.r, color.g, color.b, i === lit ? 1 : 0);
    });
    if (each) each.spot.needsUpdate = each.tint.needsUpdate = true;
  };
  return {
    show(next, look) {
      line = look.line;
      const count = next.jars.length;
      const moved = !data || data.jars.map((j) => j.x).join() !== next.jars.map((j) => j.x).join();
      data = next;
      own.radius.value = next.radius;
      if (each?.spot.count !== count) {
        each = {
          spot: new InstancedBufferAttribute(new Float32Array(count * 4), 4),
          tint: new InstancedBufferAttribute(new Float32Array(count * 4), 4),
        };
        for (const geometry of [wall, foot, lip]) {
          geometry.dispose();
          Object.assign(geometry.attributes, each);
          geometry.instanceCount = count;
        }
      }
      fill();
      const random = chance(5);
      const [homes, seeds, tints]: [number[], number[], number[]] = [[], [], []];
      for (const jar of next.jars) {
        color.set(jar.color ?? line).convertLinearToSRGB();
        for (let i = 0; i < Math.round(jar.dust * GRAINS); i++) {
          homes.push(jar.x, 0, 0);
          seeds.push(random(), random(), random(), random());
          tints.push(color.r, color.g, color.b);
        }
      }
      grains.geometry.dispose();
      const set = (name: string, list: number[], size: number) =>
        grains.geometry.setAttribute(name, new BufferAttribute(Float32Array.from(list), size));
      set("position", homes, 3);
      set("seed", seeds, 4);
      set("tint", tints, 3);
      if (moved) display.again();
      const [x] = next.frame.half;
      display.set(next.frame, look, {
        tall: [
          [-x, 1.06, 0],
          [x, 1.06, 0],
        ],
        labels: next.labels,
      });
    },
    drag: display.drag,
    pick(x, y) {
      if (!data) return null;
      const { value: lift } = light.lift;
      const index = data.jars.findIndex((jar) => {
        const [left, right] = [-1.1, 1.1].map((s) => spot(jar.x + s * own.radius.value, 0, 0));
        return x > left!.x && x < right!.x && y > spot(jar.x, lift, 0).y - 8 && y < left!.y + 56;
      });
      return index < 0 ? null : index;
    },
    light(index) {
      if (index === lit) return;
      lit = index;
      fill();
      display.refresh();
    },
    dispose: display.dispose,
  };
};
