import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  NormalBlending,
  PlaneGeometry,
  Points,
  ShaderMaterial,
  Vector2,
  Vector3,
} from "three";
import { createStage } from "@/components/three/stage";
import { type Air, createGround, hazeFrom, SEEN } from "./ground";
import { chance, heightAt, kmBetween, type Parts, type Spot } from "./land";

export type Beacon = Spot & {
  id: string;
  /** From 0 to 1, the tallest. */
  tall: number;
  color: string | null;
  alert: boolean;
};

/** Where the camera stands. Lengths are shares of the window, so a view fits every screen. */
export type View = {
  /** Turned away from the network's best side, in radians. */
  turn: number;
  /** How near it comes. 1 shows the whole network in the room it has. */
  near: number;
  /** Where the horizon lies, from the top. */
  horizon: number;
  /** Where the middle of the network lies, from the left and the top. */
  x: number;
  y: number;
  /** The width the network may take. */
  room: number;
  /** How bright the columns are, from 0 to 1. */
  glow: number;
};

/** What the scene shows besides the view. */
export type Look = {
  /** The dust in the air in µg/m³. */
  dust: number;
  day: boolean;
  picked: string | null;
  /** Whether the camera goes to the picked place instead of the middle. */
  follow: boolean;
  /** Whether the picture keeps moving by itself. */
  live: boolean;
};

/** A part of the picture without dust: its middle as shares of the window, and its size in pixels. */
export type Lens = { x: number; y: number; width: number; height: number; clear: number };
export type Tip = { id: string; x: number; y: number };

const FOV = 30;
/** The furthest the camera stands from the middle. The land reaches 38 km. */
const MOST_KM = 40;
/** The picture is taller than the window, because it moves up a little as the page scrolls. */
export const TALL = 1.3;
const RAD = Math.PI / 180;
const CLEAN = hazeFrom(0);

const TUBE = `
attribute vec3 spot, tint, mood; uniform float unit;
varying vec3 color; varying float up, picked, clear, side;
${SEEN}
void main(){
  up = position.y + .5;
  float wide = unit * (1. + mood.x * .3);
  vec3 p = spot + vec3(position.x * wide, up * mood.z, position.z * wide);
  side = normalize(normalMatrix * normal).x; color = tint; picked = mood.x;
  clear = mix(seen(p), 1., .6);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`;
const TUBE_FRAGMENT = `
varying vec3 color; varying float up, picked, clear, side; uniform float day, glow;
void main(){
  // A rod of light in the category's colour, inside a tube of clear glass.
  float x = abs(side), rise = pow(up, 1.6);
  float core = exp(-x * x * 15.), rim = smoothstep(.80, 1., x), foot = smoothstep(0., .04, up);
  float shine = exp(-pow((side + .62) * 11., 2.));
  vec3 soft = mix(color, vec3(1.), .30);
  vec3 night = soft * (.05 + .10 * rise) + mix(soft, vec3(1.), .55 * rise) * core * (.10 + .85 * rise)
    + vec3(.62, .84, .94) * (rim * (.20 + .20 * rise + .2 * picked) + shine * .10);
  float rod = smoothstep(.50, .40, x), round = sqrt(max(1. - pow(x / .5, 2.), 0.));
  vec3 filled = mix(color * .80, mix(color, vec3(1.), .28), round);
  vec3 tone = mix(mix(vec3(.93, .97, .98), vec3(.30, .47, .53), rim), filled, rod);
  tone = mix(tone, vec3(1.), shine * .9);
  float ink = clamp(mix(.20 + .42 * rim, .50 + .42 * rise, rod) + .55 * shine + .10 * picked, 0., 1.);
  gl_FragColor = mix(vec4(night * (.9 + .35 * picked), 0.), vec4(tone * ink, ink), day) * clear * glow * foot;
}`;
const CAP_FRAGMENT = `
varying vec3 color; varying float up, picked, clear, side; uniform float day, glow;
void main(){
  float hot = exp(-side * side * 5.);
  vec3 lamp = mix(color, vec3(1.), (.10 + .5 * hot) * (1. - day * .75));
  gl_FragColor = vec4(lamp, 1.) * mix(clear, 1., .6) * glow;
}`;
const HALO = `
attribute vec3 spot, tint, mood; uniform float unit;
varying vec2 at; varying vec3 color, state; varying float clear;
${SEEN}
void main(){
  at = position.xy * 2.; color = mix(tint, vec3(1.), .16); state = mood;
#ifdef FLAT
  vec3 p = spot + vec3(position.x, 0., position.y) * unit * 24. + vec3(0., .02, 0.);
  clear = seen(p);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
#else
  vec3 p = spot + vec3(0., mood.z, 0.);
  clear = mix(seen(p), 1., .4);
  gl_Position = projectionMatrix * (viewMatrix * vec4(p, 1.) + vec4(position.xy * unit * (15. + 5. * mood.x), 0., 0.));
#endif
}`;
const HALO_FRAGMENT = `
varying vec2 at; varying vec3 color, state; varying float clear; uniform float day, time, glow; uniform vec3 alarm, line;
void main(){
  float d = length(at);
#ifdef FLAT
  float pool = exp(-d * d * 8.) * (1. - smoothstep(.8, 1., d)) * (1. - day * .5);
  float w = fwidth(d);
  float ring = 1. - smoothstep(w * .6, w * 1.4, abs(d - .16 - .05 * state.x));
  float beat = fract(time * .42);
  float wave = state.y * (1. - smoothstep(w, w * 2.2, abs(d - .16 - beat * .66))) * (1. - beat);
  float shade = exp(-d * d * 90.) * day * .34;
  vec3 mark = mix(line, alarm, state.y);
  vec3 light = color * pool * .55 + (mark * ring * .7 + alarm * wave) * (1. - day);
  float ink = clamp(ring * .8 + wave, 0., 1.) * day;
  gl_FragColor = (vec4(light * (1. - day * .35), shade) + vec4(mark * ink, ink)) * clear * glow;
#else
  float a = (exp(-d * d * 6.) * .20 + exp(-d * d * 90.) * .50) * (1. - smoothstep(.7, 1., d)) * (1. - day * .8);
  gl_FragColor = vec4(color * a * (1. + .5 * state.x), 0.) * clear * glow;
#endif
}`;

const MOTES = `
attribute float seed; uniform float time, ratio, dust; varying float a;
${SEEN}
void main(){
  float s = seed * 6.283;
  vec3 p = position + vec3(sin(time * .11 + s * 3.) * .5 + mod(time * .05 + seed * 9., 3.), .14 * sin(time * .17 + s * 5.), .5 * cos(time * .13 + s * 7.));
  vec4 view = viewMatrix * vec4(p, 1.);
  float far = max(-view.z, .4);
  gl_PointSize = seed < dust ? min((14. + 26. * fract(seed * 91.)) * ratio / far, 11.) : 0.;
  a = (.05 + .28 * fract(seed * 37.)) * smoothstep(.4, 3., far) * seen(p);
  gl_Position = projectionMatrix * view;
}`;
const MOTES_FRAGMENT = `
varying float a; uniform float day;
void main(){
  float d = smoothstep(.5, .1, length(gl_PointCoord - .5)) * a;
  gl_FragColor = vec4(mix(vec3(.95, .74, .52), vec3(.52, .42, .30), day) * d, d * day);
}`;

type Flat = { x: number; z: number };
/** How much of the land to show where there are no places: about a city. */
const TOWN: Flat[] = [
  { x: -7.6, z: 0 },
  { x: 7.6, z: 0 },
];

/** The side to look from: places spread out, with high ground behind them. */
function bestSide(spots: Flat[], rise: (x: number, z: number) => number) {
  let best = { turn: 0, score: -Infinity };
  const reach = Math.max(...spots.map((s) => Math.hypot(s.x, s.z)), 1);
  for (let turn = -Math.PI; turn < Math.PI; turn += Math.PI / 36) {
    const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
    const across = spots.map(({ x, z }) => (x * cos + z * sin) / reach).sort((a, b) => a - b);
    const gaps = across.slice(1).map((x, i) => Math.min(x - across[i]!, 0.35));
    const apart = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
    let hills = 0;
    for (let far = 14; far <= 30; far += 2)
      for (const side of [-0.3, 0, 0.3])
        hills += Math.max(rise(Math.sin(turn + side) * far, -Math.cos(turn + side) * far), 0);
    // A little north keeps places without hills the way maps show them.
    const score = apart * 2.2 + Math.min(hills / 27, 1.6) + cos * 0.12;
    if (score > best.score) best = { turn, score };
  }
  return best.turn;
}

/** A critically damped spring: numbers start and stop softly, also when their goal changes. */
function springs<K extends string>(now: Record<K, number>, seconds: number) {
  const speed = Object.fromEntries(Object.keys(now).map((k) => [k, 0])) as Record<K, number>;
  /** Moves everything towards its goal. False once nothing moves any more. */
  return (goal: Record<K, number>, passed: number) => {
    let moving = false;
    const x = (2 / seconds) * passed;
    const fade = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    for (const key of Object.keys(now) as K[]) {
      const gap = now[key] - goal[key];
      if (passed && Math.abs(gap) + Math.abs(speed[key]) > 0.0005) {
        const step = (speed[key] + (2 / seconds) * gap) * passed;
        speed[key] = (speed[key] - (2 / seconds) * step) * fade;
        now[key] = goal[key] + (gap + step) * fade;
        moving = true;
      } else {
        speed[key] = 0;
        now[key] = goal[key];
      }
    }
    return moving;
  };
}

export type World = {
  fly: (view: View) => void;
  show: (look: Partial<Look>) => void;
  /** The places to mark. New ones rise out of the ground. */
  mark: (beacons: Beacon[]) => void;
  /** Turn by hand, in pixels. */
  drag: (pixels: number) => void;
  focus: (lens: Lens | null) => void;
  dispose: () => void;
};

type Hooks = {
  /** Every column's tip in pixels, for each frame. */
  onTips: (tips: Tip[], still: boolean) => void;
  /** Where the horizon is from the top in pixels, and how far the evening sun is from the middle. */
  onSky: (horizon: number, sun: number) => void;
  /** Where the middle of the lens is in pixels. */
  onLens: (x: number, y: number) => void;
  onDrawn: () => void;
};

/**
 * The valley in 3D. `origin` is the place at the middle of the land's own measures (see prepare()),
 * and the places to mark can lie anywhere on the land.
 */
export function createWorld(
  box: HTMLElement,
  parts: Parts,
  origin: Spot,
  first: { view: View; look: Look; lens: Lens | null; alarm: string; line: string; none: string },
  { onTips, onSky, onLens, onDrawn }: Hooks,
): World | null {
  const look = { ...first.look };
  const { left, top, wide, high } = parts;
  const at = (x: number, z: number) => heightAt(parts, (x - left) / wide, (z - top) / high);
  // The sun goes down behind the highest hills.
  const west = bestSide([], at);
  const air: Air = {
    haze: { value: 0.5 }, // it lifts as the valley appears
    day: { value: look.day ? 1 : 0 },
    time: { value: 0 },
    sunset: { value: new Vector2(Math.sin(west), -Math.cos(west)) },
    ratio: { value: 1 },
  };
  const shared = {
    ...air,
    unit: { value: 0.2 },
    glow: { value: 1 },
    dust: { value: 0 },
    alarm: { value: new Color(first.alarm) },
    line: { value: new Color(first.line) },
  };

  let beacons: Beacon[] = [];
  let flat: Flat[] = [];
  let middle: Flat = { x: 0, z: 0 };
  let side = west;
  let want = first.view;
  let extra = 0; // turned by hand
  let lens = first.lens;
  let before = 0;
  const tip = new Vector3();
  // Everything that glides to its goal: the view, where it looks, the lens and the state of the air.
  const now = {
    ...first.view,
    turn: first.view.turn + side,
    aimX: 0,
    aimZ: 0,
    lensX: lens?.x ?? 0,
    lensY: lens?.y ?? 0,
    risen: 0,
    haze: 0.5,
    dust: 0,
  };
  const glide = springs(now, 0.75);

  const list = (count = 0) =>
    new InstancedBufferAttribute(new Float32Array(Math.max(count, 1) * 3), 3);
  let each = { spot: list(), tint: list(), mood: list() };
  const material = (vertexShader: string, fragmentShader: string, defines = {}) =>
    new ShaderMaterial({
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: false,
      blending: NormalBlending,
      uniforms: shared,
      vertexShader,
      fragmentShader,
      defines,
    });
  const repeat = (source: BufferGeometry) => {
    const made = new InstancedBufferGeometry();
    made.index = source.index;
    Object.assign(made.attributes, source.attributes, each);
    made.instanceCount = 0;
    return made;
  };

  const glass = { x: 0, y: 0 };
  const stage = createStage(box, {
    fov: FOV,
    reach: 110,
    sharp: 1.25,
    onDrawn,
    onFrame(seconds, camera, size) {
      const windowHigh = size.height / TALL;
      const quick = stage?.still ?? true;
      const passed = quick ? 0 : Math.min(seconds - before, 0.05);
      before = seconds;
      const followed = look.follow ? beacons.findIndex((b) => b.id === look.picked) : -1;
      const aim = flat[followed] ?? middle;
      const moving = glide(
        {
          ...want,
          turn: want.turn + side + extra,
          aimX: aim.x,
          aimZ: aim.z,
          lensX: lens?.x ?? now.lensX,
          lensY: lens?.y ?? now.lensY,
          risen: 1,
          haze: hazeFrom(look.dust),
          dust: Math.min(look.dust / 160, 1),
        },
        passed,
      );
      air.haze.value = now.haze;
      air.day.value = look.day ? 1 : 0;
      air.time.value = seconds;
      air.ratio.value = windowHigh / 560;
      shared.glow.value = now.glow;
      shared.dust.value = now.dust;

      const sway = look.live && !quick ? Math.sin(seconds * 0.07) * 0.05 : 0;
      const a = now.turn + sway;
      const [sin, cos] = [Math.sin(a), Math.cos(a)];
      const around = flat.length
        ? flat.map((s) => ({ x: s.x - middle.x, z: s.z - middle.z }))
        : TOWN;
      const across = Math.max(...around.map((s) => Math.abs(s.x * cos + s.z * sin)), 1.6);
      const depth = Math.max(...around.map((s) => s.x * -sin + s.z * cos), 0); // to the camera
      // On a slim screen the lens gets wider, because from further back the land would end.
      const room = (now.room * size.width) / 2;
      const long = size.height / 2 / Math.tan((FOV / 2) * RAD);
      const pixels = Math.min(long, (room * MOST_KM) / across); // for one unit, one unit away
      const far = Math.max((across * pixels) / room + depth * 0.3, 9) / now.near;
      camera.fov = (2 * Math.atan(size.height / 2 / pixels)) / RAD;
      const [x, z] = [now.aimX - sin * far, now.aimZ + cos * far];
      const eye = Math.max(((now.y - now.horizon) * windowHigh * far) / pixels, at(x, z) + 0.3);
      camera.position.set(x, eye, z);
      camera.rotation.set(0, -a, 0);
      // The camera stays level and its lens is shifted, so columns are upright wherever they are.
      camera.setViewOffset(
        size.width,
        size.height,
        (0.5 - now.x) * size.width,
        size.height / 2 - now.horizon * windowHigh,
        size.width,
        size.height,
      );
      camera.updateMatrixWorld();
      onSky(now.horizon * windowHigh, (Math.tan(west - a) * pixels) / size.width);

      shared.unit.value = far * 0.0052;
      const tips = beacons.map((b, i) => {
        const spot = flat[i]!;
        const y = at(spot.x, spot.z);
        const height = eye * 1.32 * now.risen * b.tall;
        each.spot.setXYZ(i, spot.x, y, spot.z);
        each.mood.setXYZ(i, b.id === look.picked ? 1 : 0, b.alert ? 1 : 0, height);
        tip.set(spot.x, y + height, spot.z).project(camera);
        return {
          id: b.id,
          x: ((tip.x + 1) / 2) * size.width,
          y: ((1 - tip.y) / 2) * size.height - 12,
        };
      });
      each.spot.needsUpdate = each.mood.needsUpdate = true;
      onTips(tips, quick);
      if (lens) {
        // It hangs in the air, so it floats a little.
        const float = look.live && !quick ? Math.sin(seconds * 0.6) * 5 : 0;
        glass.x = Math.round(now.lensX * size.width - lens.width / 2);
        glass.y = Math.round(now.lensY * windowHigh - lens.height / 2 + float);
        onLens(glass.x, glass.y);
      }
      // Slow drifting looks the same at half the frames, and costs half as much.
      return moving ? "now" : look.live ? 40 : "rest";
    },
    jobs: (renderer) => ground.paint(renderer, look.day ? 1 : 0),
    render(renderer, scene, camera) {
      ground.cull(camera);
      renderer.render(scene, camera);
      if (!lens?.clear) return;
      // The same view once more, only inside the lens and through clean air.
      renderer.setScissorTest(true);
      const bottom = box.clientHeight - glass.y - lens.height;
      renderer.setScissor(glass.x, bottom, lens.width, lens.height);
      const { haze, dust } = { haze: air.haze.value, dust: shared.dust.value };
      air.haze.value += (CLEAN - haze) * lens.clear;
      shared.dust.value *= 1 - lens.clear;
      renderer.render(scene, camera);
      [air.haze.value, shared.dust.value] = [haze, dust];
      renderer.setScissorTest(false);
    },
  });
  if (!stage) return null;

  const ground = createGround(parts, air, stage.software);
  const tubes = new Mesh(
    repeat(new CylinderGeometry(1, 1, 1, 28, 1, true)),
    material(TUBE, TUBE_FRAGMENT),
  );
  const caps = new Mesh(
    repeat(new CylinderGeometry(1, 1, 0.022, 28, 1).translate(0, 0.489, 0)),
    material(TUBE, CAP_FRAGMENT),
  );
  const pools = new Mesh(repeat(new PlaneGeometry()), material(HALO, HALO_FRAGMENT, { FLAT: 1 }));
  const halos = new Mesh(repeat(new PlaneGeometry()), material(HALO, HALO_FRAGMENT));
  halos.material.depthTest = false;

  const random = chance(11);
  const seeds = Float32Array.from({ length: 1400 }, random);
  const homes = Float32Array.from({ length: seeds.length * 3 }, (_, i) =>
    i % 3 === 1 ? 0.1 + random() ** 1.6 * 3.4 : (random() - 0.5) * 34,
  );
  const cloud = new BufferGeometry();
  cloud.setAttribute("position", new BufferAttribute(homes, 3));
  cloud.setAttribute("seed", new BufferAttribute(seeds, 1));
  const motes = new Points(cloud, material(MOTES, MOTES_FRAGMENT));

  stage.scene.add(ground.group);
  [pools, tubes, caps, halos, motes].forEach((part, i) => {
    part.renderOrder = 4 + i;
    part.frustumCulled = false;
    stage.scene.add(part);
  });
  stage.camera.rotation.order = "YXZ";
  stage.start();

  let known = "";
  return {
    fly(view) {
      if (view === want) return; // keep what was turned by hand
      want = view;
      extra = 0;
      stage.refresh(true);
    },
    show(part) {
      Object.assign(look, part);
      stage.refresh();
    },
    mark(next) {
      beacons = next;
      const names = JSON.stringify(next.map((b) => [b.id, b.lat, b.lon]));
      if (names !== known) {
        known = names;
        now.risen = 0;
        flat = next.map((b) => ({
          x: kmBetween(origin, { lat: origin.lat, lon: b.lon }) * Math.sign(b.lon - origin.lon),
          z: kmBetween(origin, { lat: b.lat, lon: origin.lon }) * Math.sign(origin.lat - b.lat),
        }));
        const half = (all: number[]) =>
          all.length ? (Math.min(...all) + Math.max(...all)) / 2 : 0;
        middle = { x: half(flat.map((s) => s.x)), z: half(flat.map((s) => s.z)) };
        const best = bestSide(
          flat.map((s) => ({ x: s.x - middle.x, z: s.z - middle.z })),
          at,
        );
        side = best + 2 * Math.PI * Math.round((side - best) / (2 * Math.PI)); // the shorter way
        each = { spot: list(next.length), tint: list(next.length), mood: list(next.length) };
        for (const { geometry } of [tubes, caps, pools, halos]) {
          geometry.dispose();
          Object.assign(geometry.attributes, each);
          geometry.instanceCount = next.length;
        }
      }
      next.forEach((b, i) => {
        const color = new Color(b.color ?? first.none).convertLinearToSRGB();
        each.tint.setXYZ(i, color.r, color.g, color.b);
      });
      each.tint.needsUpdate = true;
      stage.refresh();
    },
    drag(pixels) {
      extra += pixels * 0.004;
      stage.refresh(true);
    },
    focus(next) {
      if (!lens && next) [now.lensX, now.lensY] = [next.x, next.y];
      lens = next;
      stage.refresh(true);
    },
    dispose: () => stage.dispose(),
  };
}
