import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Mesh,
  PlaneGeometry,
  Points,
  RedFormat,
  ShaderMaterial,
  type Texture,
  TextureLoader,
  Vector2,
  Vector3,
} from "three";
import type { Create } from "@/components/three/display";
import { springs } from "@/components/three/springs";
import { createStage } from "@/components/three/stage";
import { categoryOf } from "@/lib/world/bands";
import type { Spot } from "@/lib/world/geo";
import { sunOver } from "@/lib/world/sun";
import type { WorldNow } from "@/lib/world/types";

export type GlobeData = {
  /** The squares with live sensors, or null until they are known. */
  lights: WorldNow["lights"] | null;
  /** What the pointer can find, and whether to mark that nobody measures there. */
  cities: (Spot & { silent: boolean })[];
  /** The place in front. */
  place: Spot;
};

const FOV = 20;
const RAD = Math.PI / 180;
/** The globe's radius, as a share of its box. The rest is for the air around it. */
const RADIUS = 0.4;
/** How far from a city the pointer still finds it, in pixels. */
const NEAR = 16;

/** On a globe with a radius of 1, with the North Pole on top. */
const pointAt = ({ lat, lon }: Spot, into = new Vector3()) =>
  into.set(
    Math.cos(lat * RAD) * Math.sin(lon * RAD),
    Math.sin(lat * RAD),
    Math.cos(lat * RAD) * Math.cos(lon * RAD),
  );

const EARTH = `
varying vec2 spot; varying vec3 n;
void main(){
  spot = uv;
  float lon = (uv.x * 2. - 1.) * 3.14159265, lat = (uv.y - .5) * 3.14159265;
  n = vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon));
  gl_Position = projectionMatrix * viewMatrix * vec4(n, 1.);
}`;
const EARTH_FRAGMENT = `
uniform sampler2D relief; uniform vec3 sun; varying vec2 spot; varying vec3 n;
void main(){
  float tone = texture2D(relief, spot).r, land = smoothstep(.10, .28, tone);
  vec3 up = normalize(n), v = normalize(cameraPosition - up);
  float high = dot(up, sun), noon = smoothstep(-.10, .50, high);
  vec3 sea = mix(vec3(.040, .062, .078), vec3(.070, .128, .158), noon);
  vec3 ground = mix(vec3(.225, .262, .282), vec3(.420, .400, .350), noon) * (tone * 1.7 - .42);
  vec3 color = mix(sea, max(ground, 0.), land);
  // Where the sun rises or sets, its light is as warm as in the valley.
  color += vec3(.50, .22, .10) * exp(-pow((high - .04) * 7., 2.)) * mix(.16, .52 * tone + .1, land);
  color += vec3(.95, .74, .50) * (1. - land) * noon * pow(max(dot(up, normalize(v + sun)), 0.), 50.) * .30;
  // Close to the rim, there is more air to look through.
  float rim = pow(1. - max(dot(up, v), 0.), 3.);
  color = mix(color, mix(vec3(.13, .19, .23), vec3(.52, .72, .78), noon), rim * .85);
  gl_FragColor = vec4(color, 1.);
}`;

/** The air that stands out around the globe. */
const AIR = `
varying vec3 at;
void main(){
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 above = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  at = (right * position.x + above * position.y) * 2.5;
  gl_Position = projectionMatrix * viewMatrix * vec4(at, 1.);
}`;
const AIR_FRAGMENT = `
uniform vec3 sun; varying vec3 at;
void main(){
  float d = max(length(at) - 1., 0.), noon = smoothstep(-.35, .75, dot(normalize(at), sun));
  float a = (exp(-d * 26.) * .62 + exp(-d * 8.) * .13) * (1. - smoothstep(.16, .25, d));
  gl_FragColor = vec4(mix(vec3(.20, .30, .36), vec3(.60, .82, .88), noon) * a, a * .5);
}`;

/** Lights, rings and marks lie flat on the ground, so they fade towards the rim. */
const DOT = `
attribute vec3 tint; attribute float size; uniform float unit, born;
varying vec3 color; varying float a, wide;
void main(){
  float facing = dot(position, normalize(cameraPosition - position));
  color = tint; a = smoothstep(.02, .25, facing) * born; wide = size * unit;
  gl_PointSize = wide;
  gl_Position = facing > 0. ? projectionMatrix * viewMatrix * vec4(position, 1.) : vec4(2., 2., 2., 1.);
}`;
const LIGHT_FRAGMENT = `
varying vec3 color; varying float a, wide;
void main(){
  float d = length(gl_PointCoord - .5) * 2.;
  float core = smoothstep(.42, .30, d), glow = exp(-d * d * 5.) * .20 * (1. - smoothstep(.8, 1., d));
  vec3 lamp = mix(color, vec3(1.), .16);
  gl_FragColor = vec4(lamp * (core * .92 + glow), core * .92) * a;
}`;
/** `size` counts the pixels across. A dark line on both sides keeps a ring clear of what it is on. */
const RING_FRAGMENT = `
varying vec3 color; varying float a, wide; uniform float line, filled;
void main(){
  float r = length(gl_PointCoord - .5) * wide, end = wide * .5 - 2. * line;
  float ring = 1. - smoothstep(line * .5, line, abs(r - end));
  float shade = (1. - smoothstep(line * .8, line * 2.2, abs(r - end))) * .55;
  float middle = filled * (1. - smoothstep(end * .42, end * .42 + line, r));
  float ink = max(ring, middle);
  gl_FragColor = vec4(color * ink, max(ink, shade)) * a;
}`;

/** Loads the picture of the land first, so that the globe is complete when it appears. */
export async function loadGlobe(): Promise<Create<GlobeData>> {
  const url = new URL("./land/globe.webp", import.meta.url).href;
  const relief = await new TextureLoader().loadAsync(url);
  relief.format = RedFormat;
  return (box, hooks) => createGlobe(relief, box, hooks);
}

function createGlobe(
  relief: Texture,
  box: HTMLElement,
  { onTips, onDrawn }: Parameters<Create<GlobeData>>[1],
): ReturnType<Create<GlobeData>> {
  let data: GlobeData | null = null;
  let spots: Vector3[] = [];
  let radius = 1; // in pixels
  let before = 0;
  let quick = true; // follows the pointer at once
  const size = new Vector2(1, 1);
  const goal = { lat: 0, lon: 0, born: 0 };
  const now = { ...goal };
  const glide = springs(now, 1.1);
  const point = new Vector3();
  const shared = { sun: { value: new Vector3() }, unit: { value: 1 }, line: { value: 1 } };
  /** The lights and rings go on once they are known. The mark of the place is there from the start. */
  const born = { value: 0 };

  const stage = createStage(box, {
    fov: FOV,
    onDrawn,
    onFrame(seconds, camera, { width, height }) {
      size.set(width, height);
      radius = RADIUS * Math.min(width, height);
      const passed = stage?.still ? 0 : Math.min(seconds - before, 0.05);
      before = seconds;
      const held = quick ? { lat: goal.lat, lon: goal.lon } : null;
      const moving = glide(goal, passed);
      Object.assign(now, held);
      born.value = now.born;
      const far = 1 / Math.sin(Math.atan((radius / (height / 2)) * Math.tan((FOV / 2) * RAD)));
      pointAt(now, camera.position).multiplyScalar(far);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      const sharp = stage?.scale ?? 1;
      shared.unit.value = sharp * Math.min(Math.max(radius / 170, 0.8), 1.3);
      shared.line.value = sharp;
      pointAt(sunOver(Date.now()), shared.sun.value);
      if (data) onTips([{ id: "place", ...onCanvas(pointAt(data.place, point)) }]);
      return moving ? "now" : "rest";
    },
  });
  if (!stage) return null;
  const { camera, scene } = stage;

  const onCanvas = (at: Vector3) => {
    const hidden = at.dot(camera.position) < 1.15; // it is behind the globe, or close to its rim
    at.project(camera);
    return { x: ((at.x + 1) / 2) * size.x, y: ((1 - at.y) / 2) * size.y, hidden };
  };

  const material = (vertexShader: string, fragmentShader: string, uniforms = {}) =>
    new ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: { ...shared, ...uniforms },
      transparent: true,
      premultipliedAlpha: true,
      depthTest: false,
      depthWrite: false,
    });
  relief.anisotropy = 8;
  const earth = material(EARTH, EARTH_FRAGMENT, { relief: { value: relief } });
  const dots = (fragment: string, uniforms = {}) =>
    new Points(new BufferGeometry(), material(DOT, fragment, uniforms));
  const lights = dots(LIGHT_FRAGMENT, { born });
  const rings = dots(RING_FRAGMENT, { filled: { value: 0 }, born });
  const found = dots(RING_FRAGMENT, { filled: { value: 0 }, born: { value: 1 } });
  const mark = dots(RING_FRAGMENT, { filled: { value: 1 }, born: { value: 1 } });
  [
    new Mesh(new PlaneGeometry(1, 1), material(AIR, AIR_FRAGMENT)),
    new Mesh(new PlaneGeometry(1, 1, 128, 64), earth),
    rings,
    lights,
    mark,
    found,
  ].forEach((part, i) => {
    part.renderOrder = i;
    part.frustumCulled = false;
    scene.add(part);
  });
  found.visible = false;

  type Dot = { at: Spot; color: Color; size: number };
  const fill = (part: Points, all: Dot[]) => {
    const [at, tint] = [new Float32Array(all.length * 3), new Float32Array(all.length * 3)];
    all.forEach((dot, i) => {
      pointAt(dot.at, point).toArray(at, i * 3);
      dot.color.toArray(tint, i * 3);
    });
    part.geometry.dispose();
    part.geometry = new BufferGeometry();
    part.geometry.setAttribute("position", new BufferAttribute(at, 3));
    part.geometry.setAttribute("tint", new BufferAttribute(tint, 3));
    const sizes = Float32Array.from(all, (dot) => dot.size);
    part.geometry.setAttribute("size", new BufferAttribute(sizes, 1));
  };
  const plain = (css: string) => new Color(css).convertLinearToSRGB();
  const [white, soft] = [plain("#fff"), plain("#c9d6da")];

  let running = false;
  return {
    show(next) {
      const old = data;
      data = next;
      if (next.lights !== old?.lights) {
        goal.born = next.lights ? 1 : 0;
        const colors = new Map<string, Color>();
        const colorOf = (css: string) => {
          if (!colors.has(css)) colors.set(css, plain(css));
          return colors.get(css)!;
        };
        fill(
          lights,
          (next.lights ?? []).map(([lon, lat, sensors, , pm25]) => ({
            at: { lat, lon },
            color: colorOf(categoryOf(pm25).color),
            size: 6.5 + Math.min(Math.sqrt(sensors), 6) * 0.9,
          })),
        );
      }
      if (next.cities !== old?.cities) {
        spots = next.cities.map((city) => pointAt(city));
        const silent = next.cities.filter((city) => city.silent);
        fill(
          rings,
          silent.map((at) => ({ at, color: soft, size: 9 })),
        );
      }
      if (next.place !== old?.place) {
        fill(mark, [{ at: next.place, color: white, size: 20 }]);
        // A little south of the place, because more people live around the middle of the globe.
        goal.lat = next.place.lat * 0.72;
        goal.lon = now.lon + (((next.place.lon - now.lon + 540) % 360) - 180); // the shorter way
        quick = false;
        if (!old) [now.lat, now.lon] = [goal.lat * 0.5, goal.lon - 70]; // it turns as it appears
      }
      if (running) return stage.refresh(true);
      running = true;
      stage.start();
    },
    drag(across, down) {
      const turn = 1 / radius / RAD;
      goal.lat = Math.min(Math.max(goal.lat + down * turn, -75), 75);
      goal.lon -= (across * turn) / Math.max(Math.cos(goal.lat * RAD), 0.4);
      quick = true;
      stage.refresh(true);
    },
    pick(x, y) {
      // Where the line of sight meets the globe.
      const way = point.set((x / size.x) * 2 - 1, 1 - (y / size.y) * 2, 0.5).unproject(camera);
      way.sub(camera.position).normalize();
      const along = way.dot(camera.position);
      const inside = along * along - camera.position.lengthSq() + 1;
      if (inside < 0) return null;
      const hit = way.multiplyScalar(-along - Math.sqrt(inside)).add(camera.position);
      let best = { index: -1, close: Math.cos(NEAR / radius) };
      spots.forEach((spot, index) => {
        const close = spot.dot(hit);
        if (close > best.close) best = { index, close };
      });
      return best.index < 0 ? null : best.index;
    },
    light(index) {
      const city = index === null ? undefined : data?.cities[index];
      if (!city && !found.visible) return;
      found.visible = Boolean(city);
      if (city) fill(found, [{ at: city, color: white, size: 15 }]);
      stage.refresh(true);
    },
    dispose() {
      stage.dispose();
      relief.dispose();
    },
  };
}
