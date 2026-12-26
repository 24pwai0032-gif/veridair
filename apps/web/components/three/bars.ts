import {
  BoxGeometry,
  Color,
  DoubleSide,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  PlaneGeometry,
} from "three";
import { type Anchor, COMMON, createDisplay, type Create, type Frame, MIRRORED } from "./display";

export type Bar = { x: number; z: number; tall: number; color: string };
export type Bars = {
  bars: Bar[];
  /** The width and the depth of every bar. */
  wide: [number, number];
  frame: Frame;
  labels: Anchor[];
  /** Show the limit, a sheet of glass at 1. */
  limit: boolean;
};

const BAR = `
${COMMON}
attribute vec4 spot; attribute vec3 tint; uniform vec2 wide; uniform float mirror;
varying vec3 color, n, p; varying vec2 face; varying float up, high, lit;
void main(){
  high = max(spot.z * lift, .012 * slab.x) * rising(spot.x);
  p = vec3(spot.x + position.x * wide.x, (position.y + .5) * high * mirror, spot.y + position.z * wide.y);
  color = tint; n = normal; face = uv; up = position.y + .5; lit = spot.w;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`;
const BAR_FRAGMENT = `
${COMMON}
${MIRRORED}
varying vec3 color, n, p; varying vec2 face; varying float up, high, lit; uniform float mirror, sheet;
void main(){
  vec2 rim = min(face, 1. - face) / fwidth(face);
  float over = sheet * smoothstep(-.01, .01, abs(p.y) - lift);
  float hot = max(over, lit);
  vec3 soft = mix(color, vec3(1.), .16);
  vec4 night, noon;
  if (n.y > .5) {
    float edge = 1. - smoothstep(.7, 2., min(rim.x, rim.y));
    // What stays under the limit is calm, so that the days above it stand out.
    float calm = 1. - .26 * sheet * (1. - hot);
    night = vec4(mix(soft, vec3(1.), .10 + .45 * edge + .30 * lit) * calm, 1.);
    noon = vec4(mix(color, vec3(1.), .12 + .5 * edge), 1.);
  } else {
    float edge = 1. - smoothstep(.6, 1.7, rim.x);
    float side = abs(n.z) > .5 ? 1. : .62; // the front catches more light
    float glow = pow(up, 2.2);
    vec3 body = soft * (.055 + .30 * glow + .34 * hot * (.4 + .6 * up)) * side;
    body += EMBER * .05 * (n.x > .5 ? 1. : .4) + RIM * edge * (.10 + .26 * up + .25 * hot);
    float ink = .52 + .40 * glow;
    night = vec4(mix(body, soft * side, .10 + .20 * hot), max(ink, hot * .9));
    vec3 paint = mix(color * .80, color, up) * (side * .30 + .70);
    float solid = mix(.62, .96, max(up, hot));
    noon = vec4(mix(paint, vec3(1.), .10 + .45 * edge) * solid, solid);
  }
  gl_FragColor = mix(night, noon, day) * (mirror < 0. ? mirrored(p) : 1.);
}`;

/** Light on the sheet where a bar has broken through it. */
const BREAK = `
${COMMON}
attribute vec4 spot; attribute vec3 tint; uniform vec2 wide;
varying vec2 at; varying vec3 color; varying float a;
void main(){
  vec2 reach = wide * .5 + max(wide.x, wide.y) * 1.1;
  at = position.xy * 2. * reach; color = tint;
  a = step(1., spot.z) * smoothstep(.55, 1., grow);
  gl_Position = projectionMatrix * viewMatrix * vec4(spot.x + at.x, lift, spot.y + at.y, 1.);
}`;
const BREAK_FRAGMENT = `
${COMMON}
varying vec2 at; varying vec3 color; varying float a; uniform vec2 wide;
void main(){
  float d = length(max(abs(at) - wide * .5, 0.)) / max(wide.x, wide.y);
  float shine = (.75 * exp(-d * 8.) + .26 * exp(-d * 2.4)) * (1. - smoothstep(.7, 1.1, d)) * a;
  gl_FragColor = vec4(mix(color, vec3(1.), .2) * shine * mix(1., .5, day), shine * day * .5);
}`;

/** Bars on a slab, like a city seen from a hill. */
export const createBars: Create<Bars> = (box, hooks) => {
  const display = createDisplay(box, hooks);
  if (!display) return null;
  const { light, material, scene, spot, camera } = display;
  const own = { wide: { value: [1, 1] }, sheet: { value: 0 } };
  const repeat = (source: BoxGeometry | PlaneGeometry) => {
    const made = new InstancedBufferGeometry();
    made.index = source.index;
    Object.assign(made.attributes, source.attributes);
    return made;
  };
  const block = repeat(new BoxGeometry());
  const solid = new Mesh(
    block,
    material(BAR, BAR_FRAGMENT, { writes: true, uniforms: { ...own, mirror: { value: 1 } } }),
  );
  const mirror = new Mesh(
    block,
    material(BAR, BAR_FRAGMENT, { side: DoubleSide, uniforms: { ...own, mirror: { value: -1 } } }),
  );
  const breaks = new Mesh(
    repeat(new PlaneGeometry()),
    material(BREAK, BREAK_FRAGMENT, { uniforms: own }),
  );
  const limit = display.pane({ value: 1 }, light.alarm);
  [mirror, solid, breaks].forEach((mesh, i) => {
    mesh.renderOrder = [1, 2, 6][i]!;
    mesh.frustumCulled = false;
    scene.add(mesh);
  });

  let data: Bars | null = null;
  let order: number[] = [];
  let lit: number | null = null;
  let sorted = NaN;
  let each: { spot: InstancedBufferAttribute; tint: InstancedBufferAttribute } | null = null;
  const color = new Color();
  /** Bars are a little see-through, so the ones at the back have to be drawn first. */
  const fill = () => {
    if (!data || !each) return;
    const [sin, cos] = [Math.sin(camera.rotation.y), Math.cos(camera.rotation.y)];
    const near = data.bars.map((b) => b.x * sin + b.z * cos);
    order = data.bars.map((_, i) => i).sort((a, b) => near[a]! - near[b]!);
    order.forEach((from, i) => {
      const bar = data!.bars[from]!;
      each!.spot.setXYZW(i, bar.x, bar.z, bar.tall, from === lit ? 1 : 0);
      color.set(bar.color).convertLinearToSRGB();
      each!.tint.setXYZ(i, color.r, color.g, color.b);
    });
    each.spot.needsUpdate = each.tint.needsUpdate = true;
  };
  display.onMove(() => {
    if (Math.abs(camera.rotation.y - sorted) < 0.03) return;
    sorted = camera.rotation.y;
    fill();
  });

  return {
    show(next, look) {
      const same = data?.bars === next.bars;
      data = next;
      own.wide.value = next.wide;
      own.sheet.value = next.limit ? 1 : 0;
      const count = next.bars.length;
      if (each?.spot.count !== count) {
        each = {
          spot: new InstancedBufferAttribute(new Float32Array(count * 4), 4),
          tint: new InstancedBufferAttribute(new Float32Array(count * 3), 3),
        };
        for (const geometry of [block, breaks.geometry]) {
          geometry.dispose();
          Object.assign(geometry.attributes, each);
          geometry.instanceCount = count;
        }
      }
      limit.visible = breaks.visible = next.limit;
      sorted = NaN;
      if (!same) display.again();
      display.set(next.frame, look, {
        tall: next.bars.map((b) => [b.x, Math.max(b.tall, next.limit ? 1.1 : 0), b.z]),
        labels: next.labels,
      });
    },
    drag: display.drag,
    pick(x, y) {
      if (!data) return null;
      const [half, lift] = [data.wide[0] / 2, light.lift.value];
      for (const i of [...order].reverse()) {
        const bar = data.bars[i]!;
        const [left, right] = [-half, half].map((dx) => spot(bar.x + dx, 0, bar.z));
        const top = spot(bar.x, bar.tall * lift, bar.z).y;
        if (x > left!.x - 1 && x < right!.x + 1 && y > top - 6 && y < left!.y + 4) return i;
      }
      return null;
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
