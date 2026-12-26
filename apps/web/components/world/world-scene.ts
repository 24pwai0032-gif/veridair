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
import { springs } from "@/components/three/springs";
import { createStage } from "@/components/three/stage";
import { KM_LAT, kmLon, type Spot } from "@/lib/world/geo";
import { type Air, createGround, hazeFrom, SEEN } from "./ground";
import { chance, heightAt, type Parts } from "./land";

export type Beacon = Spot & {
  id: string;
  /** From 0 to 1, the tallest. */
  tall: number;
  color: string | null;
  alert: boolean;
  /** An estimate and not a measurement, so its column is an empty glass. */
  hollow?: boolean;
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
  /** Columns further left than this fade away, because the page's text is there. */
  left: number;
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
/**
 * The top of a column in pixels, and whether it stands yet. A column that is behind the page's text
 * or the camera has no place in the picture. Its tip is then where the text ends.
 */
export type Tip = { id: string; x: number; y: number; hidden: boolean; stands: boolean };

const FOV = 30;
/** The furthest the camera stands from the middle. The land reaches 38 km. */
const MOST_KM = 40;
/** The picture is taller than the window, because it moves up a little as the page scrolls. */
export const TALL = 1.3;
const RAD = Math.PI / 180;
const CLEAN = hazeFrom(0);
/** The haze that closes over a land before another one takes its place. */
const FOG = 1.2;

const BESIDE = `
uniform float left;
float beside(vec4 at){ return left > 0. ? smoothstep(left - .07, left + .03, at.x / at.w * .5 + .5) : 1.; }`;

const TUBE = `
attribute vec3 spot, tint, mood; uniform float unit;
varying vec3 color; varying float up, picked, clear, side, hollow, reach;
${SEEN}
${BESIDE}
void main(){
  up = position.y + .5; hollow = max(-mood.y, 0.); reach = length(position.xz);
  float wide = unit * (1. + mood.x * .3);
  vec3 p = spot + vec3(position.x * wide, up * mood.z, position.z * wide);
  side = normalize(normalMatrix * normal).x; color = tint; picked = mood.x;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
  clear = mix(seen(p), 1., .6) * beside(gl_Position);
}`;
const TUBE_FRAGMENT = `
varying vec3 color; varying float up, picked, clear, side, hollow; uniform float day, glow;
void main(){
  // A rod of light in the category's colour, inside a tube of clear glass. An estimate is only a
  // dashed outline in that colour.
  float x = abs(side), rise = pow(up, 1.6), full = 1. - hollow;
  float core = exp(-x * x * 15.) * full, rim = smoothstep(.80, 1., x), foot = smoothstep(0., .04, up);
  float shine = exp(-pow((side + .62) * 11., 2.)) * full;
  float dash = smoothstep(.20, .26, abs(fract(up * 7. + .1) - .5)) * smoothstep(.55, .9, x) * hollow;
  vec3 soft = mix(color, vec3(1.), .30);
  vec3 night = soft * (.05 + .10 * rise) + mix(soft, vec3(1.), .55 * rise) * core * (.10 + .85 * rise)
    + vec3(.62, .84, .94) * (rim * full * (.20 + .20 * rise + .2 * picked) + shine * .10)
    + mix(color, vec3(1.), .4) * dash * (.75 + .25 * picked);
  float rod = smoothstep(.50, .40, x) * full, round = sqrt(max(1. - pow(x / .5, 2.), 0.));
  vec3 filled = mix(color * .80, mix(color, vec3(1.), .28), round);
  vec3 tone = mix(mix(vec3(.93, .97, .98), vec3(.30, .47, .53), rim), filled, rod);
  tone = mix(tone, vec3(1.), shine * .9);
  tone = mix(tone, color * .7, dash);
  float ink = clamp(mix(.20 + .42 * rim * full, .50 + .42 * rise, rod) + .55 * shine + .10 * picked + dash, 0., 1.);
  gl_FragColor = mix(vec4(night * (.9 + .35 * picked), 0.), vec4(tone * ink, ink), day) * clear * glow * foot;
}`;
const CAP_FRAGMENT = `
varying vec3 color; varying float up, picked, clear, side, hollow, reach; uniform float day, glow;
void main(){
  float hot = exp(-side * side * 5.), ring = mix(1., smoothstep(.72, .86, reach), hollow);
  vec3 lamp = mix(color, vec3(1.), (.10 + .5 * hot) * (1. - day * .75));
  gl_FragColor = vec4(lamp, 1.) * min(clear * 1.7, 1.) * glow * ring;
}`;
const HALO = `
attribute vec3 spot, tint, mood; uniform float unit;
varying vec2 at; varying vec3 color, state; varying float clear;
${SEEN}
${BESIDE}
void main(){
  at = position.xy * 2.; color = mix(tint, vec3(1.), .16); state = vec3(mood.x, max(mood.y, 0.), mood.z);
#ifdef FLAT
  vec3 p = spot + vec3(position.x, 0., position.y) * unit * 24. + vec3(0., .02, 0.);
  clear = seen(p);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
#else
  vec3 p = spot + vec3(0., mood.z, 0.);
  clear = mix(seen(p), 1., .4);
  gl_Position = projectionMatrix * (viewMatrix * vec4(p, 1.) + vec4(position.xy * unit * (15. + 5. * mood.x), 0., 0.));
#endif
  clear *= beside(projectionMatrix * viewMatrix * vec4(p, 1.)) * (1. - .55 * max(-mood.y, 0.));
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
/** How much of the land to show where there are no places: about a city, seen from one end. */
const CITY: Flat[] = [
  { x: -7.6, z: 0 },
  { x: 7.6, z: 0 },
];
/** How many kilometres to each side of the middle are in the picture at least: with a town about as
 *  much as a city, and without one enough for a single place. */
const LEAST = { town: 7.6, places: 1.6 };
/** The places near a town that have to be in the picture: this many, and no further away. */
const FIT = { most: 8, km: 17 };

/** How much of a town the land hides from a camera on one side of it, from 0 to 1. */
function hiddenFrom(turn: number, rise: (x: number, z: number) => number) {
  const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
  const at = (across: number, near: number) =>
    rise(across * cos - near * sin, across * sin + near * cos);
  let hidden = 0;
  const sides = [-6, 0, 6];
  for (const across of sides)
    for (const near of sides) {
      const foot = at(across, near);
      // Up along the line of sight. The camera is about 5 km up.
      for (let up = 0.06; up < 1; up += 0.06)
        if (at(across * (1 - up), near + (MOST_KM - near) * up) > foot + (5 - foot) * up) {
          hidden++;
          break;
        }
    }
  return hidden / sides.length ** 2;
}

/** The side to look from: places spread out, high ground behind them, and none in the way. */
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
    const score = apart * 2.2 + Math.min(hills / 27, 1.6) + cos * 0.12 - 4 * hiddenFrom(turn, rise);
    if (score > best.score) best = { turn, score };
  }
  return best.turn;
}

export type World = {
  fly: (view: View) => void;
  show: (look: Partial<Look>) => void;
  /** The places to mark. New ones rise out of the ground. The view shows all of them or, if it is
   *  given a town, that and the places near it. */
  mark: (beacons: Beacon[], town?: Spot | null) => void;
  /** Hides the land in haze, until there is another one. */
  leave: () => void;
  /** Puts other land there, or the same with more streets. For `origin` see createWorld(). */
  lay: (parts: Parts, origin: Spot) => void;
  /** Turn by hand, in pixels. */
  drag: (pixels: number) => void;
  focus: (lens: Lens | null) => void;
  dispose: () => void;
};

type Hooks = {
  /** Every column's tip in pixels, for each frame. */
  onTips: (tips: Tip[], still: boolean) => void;
  /** The horizon as a share of the window's height, and how far the evening sun is from the middle. */
  onSky: (horizon: number, sun: number) => void;
  /** Where the middle of the lens is in pixels. */
  onLens: (x: number, y: number) => void;
  /** Which land is there now. */
  onLand: (origin: Spot) => void;
  onDrawn: () => void;
};

/**
 * The valley in 3D. `from` is the place at the middle of the land's own measures (see prepare()),
 * and the places to mark can lie anywhere on the land.
 */
export function createWorld(
  box: HTMLElement,
  land: Parts,
  from: Spot,
  first: { view: View; look: Look; lens: Lens | null; alarm: string; line: string; none: string },
  { onTips, onSky, onLens, onLand, onDrawn }: Hooks,
): World | null {
  const look = { ...first.look };
  let [parts, origin] = [land, from];
  const at = (x: number, z: number) =>
    heightAt(parts, (x - parts.left) / parts.wide, (z - parts.top) / parts.high);
  const air: Air = {
    haze: { value: 0.5 }, // it lifts as the valley appears
    day: { value: look.day ? 1 : 0 },
    time: { value: 0 },
    sunset: { value: new Vector2() },
    ratio: { value: 1 },
    lit: { value: 0 },
    shown: { value: 0 },
  };
  const shared = {
    ...air,
    unit: { value: 0.2 },
    glow: { value: 1 },
    left: { value: 0 },
    dust: { value: 0 },
    alarm: { value: new Color(first.alarm) },
    line: { value: new Color(first.line) },
  };

  let asked: { beacons: Beacon[]; town: Spot | null } = { beacons: [], town: null };
  let { beacons, town } = asked; // what stands there, while the land may be about to change
  let known = "";
  let flat: Flat[] = [];
  let middle: Flat = { x: 0, z: 0 };
  let around: Flat[] = []; // what has to be in the picture, from its middle
  let next: [Parts, Spot] | null = null;
  let hidden = false;
  /** The sun goes down behind the highest hills. */
  let west = 0;
  let side = 0;
  let want = first.view;
  let extra = 0; // turned by hand
  let lens = first.lens;
  let before = 0;
  const tip = new Vector3();
  // Everything that glides to its goal: the view, where it looks, the lens and the state of the air.
  const now = {
    ...first.view,
    aimX: 0,
    aimZ: 0,
    lensX: lens?.x ?? 0,
    lensY: lens?.y ?? 0,
    risen: 0,
    haze: 0.5,
    dust: 0,
    lit: 0,
    shown: 0,
    lift: 0,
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

  const nameOf = ({ beacons, town }: typeof asked) =>
    JSON.stringify([town, beacons.map((b) => [b.id, b.lat, b.lon])]);
  /** Puts everything that was asked for on the land that is there now. */
  const settle = () => {
    known = nameOf(asked);
    ({ beacons, town } = asked);
    const place = ({ lat, lon }: Spot): Flat => ({
      x: (lon - origin.lon) * kmLon(origin.lat),
      z: (origin.lat - lat) * KM_LAT,
    });
    flat = beacons.map(place);
    const home = town && place(town);
    const near = ({ x, z }: Flat) => Math.hypot(x - home!.x, z - home!.z);
    const fit = home
      ? [home, ...flat.filter((s) => near(s) < FIT.km).sort((a, b) => near(a) - near(b))].slice(
          0,
          FIT.most + 1,
        )
      : flat;
    const half = (all: number[]) => (all.length ? (Math.min(...all) + Math.max(...all)) / 2 : 0);
    middle = { x: half(fit.map((s) => s.x)), z: half(fit.map((s) => s.z)) };
    const spots = fit.map((s) => ({ x: s.x - middle.x, z: s.z - middle.z }));
    around = spots.length ? spots : CITY;
    const best = bestSide(spots, (x, z) => at(x + middle.x, z + middle.z));
    side = best + 2 * Math.PI * Math.round((side - best) / (2 * Math.PI)); // the shorter way
    each = { spot: list(beacons.length), tint: list(beacons.length), mood: list(beacons.length) };
    for (const { geometry } of [tubes, caps, pools, halos]) {
      geometry.dispose();
      Object.assign(geometry.attributes, each);
      geometry.instanceCount = beacons.length;
    }
    now.risen = 0;
  };
  const paintBeacons = () => {
    beacons.forEach((b, i) => {
      const color = new Color(b.color ?? first.none).convertLinearToSRGB();
      each.tint.setXYZ(i, color.r, color.g, color.b);
    });
    each.tint.needsUpdate = true;
  };
  /** Changes the land, which nobody sees when it is new, because the haze hides it. */
  const change = () => {
    const [other, place] = next!;
    const same = place.lat === origin.lat && place.lon === origin.lon;
    [parts, origin, next] = [other, place, null];
    west = bestSide([], at);
    air.sunset.value.set(Math.sin(west), -Math.cos(west));
    ground.lay(parts);
    onLand(origin);
    now.lit = 0;
    if (same && !hidden) return;
    hidden = false;
    settle();
    paintBeacons();
    // It arrives with a little turn.
    [now.turn, now.aimX, now.aimZ] = [want.turn + side + extra + 0.2, middle.x, middle.z];
  };

  /** Where the camera stands, looking in a direction. Lengths are in kilometres. */
  const stand = (
    view: Pick<typeof now, "aimX" | "aimZ" | "room" | "near" | "y" | "horizon">,
    turn: number,
    size: { width: number; height: number },
  ) => {
    const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
    const least = town ? LEAST.town : LEAST.places;
    const across = Math.max(...around.map((s) => Math.abs(s.x * cos + s.z * sin)), least);
    const depth = Math.max(...around.map((s) => s.x * -sin + s.z * cos), 0); // to the camera
    // On a slim screen the lens gets wider, because from further back the land would end.
    const room = (view.room * size.width) / 2;
    const long = size.height / 2 / Math.tan((FOV / 2) * RAD);
    const pixels = Math.min(long, (room * MOST_KM) / across); // for one unit, one unit away
    const far = Math.max((across * pixels) / room + depth * 0.3, 9) / view.near;
    const eye = ((view.y - view.horizon) * (size.height / TALL) * far) / pixels;
    return { x: view.aimX - sin * far, z: view.aimZ + cos * far, eye, far, pixels };
  };
  /** How much higher than usual the camera has to be, to see over the hills in front of it. */
  const liftOver = ({ x, z, eye }: ReturnType<typeof stand>, aim: Flat) => {
    const foot = at(aim.x, aim.z);
    let high = eye;
    for (let way = 0.2; way < 1; way += 0.04) {
      const hill = at(aim.x + (x - aim.x) * way, aim.z + (z - aim.z) * way) + 0.1;
      high = Math.max(high, foot + (hill - foot) / way);
    }
    return Math.min(high, eye * 2) - eye;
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
      if (next && (!hidden || quick || now.shown < 0.03)) change();
      const followed = look.follow ? beacons.findIndex((b) => b.id === look.picked) : -1;
      const aim = flat[followed] ?? middle;
      const goal = { ...want, turn: want.turn + side + extra, aimX: aim.x, aimZ: aim.z };
      // The best side has no hills in the way, but the visitor may choose another one.
      const free = extra !== 0 || (town && followed >= 0);
      const moving = glide(
        {
          ...goal,
          lift: free ? liftOver(stand(goal, goal.turn, size), aim) : 0,
          lensX: lens?.x ?? now.lensX,
          lensY: lens?.y ?? now.lensY,
          risen: hidden ? 0 : 1,
          haze: hidden ? FOG : hazeFrom(look.dust),
          dust: Math.min(look.dust / 160, 1),
          lit: 1,
          shown: hidden ? 0 : 1,
        },
        passed,
      );
      air.haze.value = now.haze;
      air.day.value = look.day ? 1 : 0;
      air.time.value = seconds;
      air.ratio.value = windowHigh / 560;
      air.lit.value = now.lit;
      air.shown.value = now.shown;
      shared.glow.value = now.glow * Math.min(now.risen * 4, 1);
      shared.dust.value = now.dust;
      shared.left.value = now.left;

      const sway = look.live && !quick ? Math.sin(seconds * 0.07) * 0.05 : 0;
      const a = now.turn + sway;
      const { x, z, eye, far, pixels } = stand(now, a, size);
      const least = at(x, z) + 0.3;
      // From higher up the horizon goes up too, so the places stay where they are in the picture.
      const horizon = now.y - ((eye + now.lift) * pixels) / (far * windowHigh);
      camera.fov = (2 * Math.atan(size.height / 2 / pixels)) / RAD;
      camera.position.set(x, Math.max(eye + now.lift, least), z);
      camera.rotation.set(0, -a, 0);
      // The camera stays level and its lens is shifted, so columns are upright wherever they are.
      camera.setViewOffset(
        size.width,
        size.height,
        (0.5 - now.x) * size.width,
        size.height / 2 - horizon * windowHigh,
        size.width,
        size.height,
      );
      camera.updateMatrixWorld();
      onSky(horizon, (Math.tan(west - a) * pixels) / size.width);

      shared.unit.value = far * 0.0052;
      const tips = beacons.map((b, i) => {
        const spot = flat[i]!;
        const y = at(spot.x, spot.z);
        const height = Math.max(eye, least) * 1.32 * now.risen * b.tall;
        each.spot.setXYZ(i, spot.x, y, spot.z);
        const kind = b.hollow ? -1 : b.alert ? 1 : 0;
        each.mood.setXYZ(i, b.id === look.picked ? 1 : 0, kind, height);
        tip.set(spot.x, y + height, spot.z).project(camera);
        const x = ((tip.x + 1) / 2) * size.width;
        const high = ((1 - tip.y) / 2) * size.height - 12;
        const free = now.left * size.width;
        const hidden = x < free || tip.z > 1;
        return { id: b.id, x: hidden ? free : x, y: high, hidden, stands: now.risen > 0.2 };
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
    prepare: (renderer) => ground.prepare(renderer),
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

  const ground = createGround(air, stage.software);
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
  next = [land, from];
  hidden = true; // like any other land, the first one appears out of the haze
  change();
  now.turn = want.turn + side;
  stage.start();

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
    mark(all, middle = null) {
      asked = { beacons: all, town: middle };
      if (hidden) return; // they belong to the land that is on its way
      if (nameOf(asked) !== known) settle();
      beacons = all;
      paintBeacons();
      stage.refresh();
    },
    leave() {
      hidden = true;
      extra = 0;
      stage.refresh(true);
    },
    lay(...other) {
      next = other;
      if (stage.still) change();
      stage.refresh(!stage.still);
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
