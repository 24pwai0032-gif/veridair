import {
  AdditiveBlending,
  Color,
  ExtrudeGeometry,
  Mesh,
  NormalBlending,
  PlaneGeometry,
  ShaderMaterial,
  Shape,
  Vector2,
  Vector3,
} from "three";
import { createStage } from "./stage";

/** Something for a label to follow, in the display's own units. Its height counts in lifts. */
export type Anchor = { id: string; at: [x: number, y: number, z: number] };
/** Where an anchor is on the canvas, and whether something hides it. */
export type Tip = { id: string; x: number; y: number; hidden?: boolean };

export type Look = { day: boolean; calm: string; alarm: string; truth: string; line: string };
export type Hooks = {
  /** Where every anchor is on the canvas, for each frame. */
  onTips: (tips: Tip[]) => void;
  onDrawn: () => void;
};
/** What every 3D view of a page can do. */
export type Made<T> = {
  show: (data: T, look: Look) => void;
  /** Turn by hand, in pixels to the right and down. */
  drag: (across: number, down: number) => void;
  /** The thing under the pointer, as its place in the data. */
  pick?: (x: number, y: number) => number | null;
  light?: (index: number | null) => void;
  dispose: () => void;
};
export type Create<T> = (box: HTMLElement, hooks: Hooks) => Made<T> | null;

export type Frame = {
  /** Half the width and the depth of the slab that everything stands on. */
  half: [x: number, z: number];
  turn: number;
  /** Free space around it, in pixels, on a canvas of this width. */
  pad: (width: number) => { left: number; right: number; top: number; bottom: number };
  /** Where the horizon would be, as a share of the canvas from its top. Higher looks down more. */
  horizon: number;
  /** The distance of the camera, in widths of the slab. */
  far: number;
};

const FOV = 30;
const RAD = Math.PI / 180;
const MOST_TURN = 0.7;
const THICK = 0.02; // of the slab, for each unit of its half width

/** What all materials of a display know. */
export type Light = {
  day: { value: number };
  time: { value: number };
  /** From 0 to 1 while the display rises. */
  grow: { value: number };
  /** Height of everything that is as tall as 1. */
  lift: { value: number };
  slab: { value: Vector2 };
  alarm: { value: Color };
  calm: { value: Color };
};

export const COMMON = `
uniform float day, time, grow, lift; uniform vec2 slab; uniform vec3 alarm, calm;
const vec3 EMBER = vec3(.95, .52, .30), RIM = vec3(.86, .95, .98);
// Text needs a pale red at night. Light can be hotter.
vec3 hot(){ return mix(vec3(1., .33, .20), alarm, day); }
// Things rise one after the other, from left to right.
float rising(float x){ float g = clamp(grow * 1.9 - (x / slab.x * .5 + .5) * .9, 0., 1.); return 1. - pow(1. - g, 3.); }`;

/** Reflections end where the slab does. */
export const MIRRORED = `
float mirrored(vec3 p){
  vec3 eye = cameraPosition, on = eye + (p - eye) * (eye.y / max(eye.y - p.y, .001));
  vec2 inside = step(abs(on.xz), slab - .08);
  return inside.x * inside.y * .34 * exp(p.y * 1.1 / max(lift, .001));
}`;

const PLATE = `
varying vec3 n, p, toEye;
void main(){ n = normal; p = position; toEye = cameraPosition - position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.); }`;
const PLATE_FRAGMENT = `
${COMMON}
varying vec3 n, p, toEye;
void main(){
  vec3 v = normalize(toEye), m = normalize(n);
  vec2 at = p.xz / slab;
  float glance = pow(1. - max(dot(v, m), 0.), 4.);
  // The evening sky, mirrored in polished stone.
  float glow = exp(-pow((at.x - .28 + v.x * .8) * 1.6, 2.)) * (.35 + .65 * smoothstep(1., -1., at.y));
  if (m.y > .6) {
    vec2 rim = abs(at);
    float line = smoothstep(.0, 1., 1. - min((1. - rim.x) * slab.x, (1. - rim.y) * slab.y) / .10);
    vec3 night = mix(vec3(.035, .055, .070), EMBER * .42, glow * (.32 + .5 * glance)) + RIM * line * .16;
    vec3 noon = mix(vec3(.86, .91, .93), vec3(1.), glow * .7 + line);
    float ink = mix(.70, .62, day);
    gl_FragColor = vec4(mix(night, noon, day) * ink, ink);
  } else {
    // Light enters at the top edge of the glass and fades on its way down.
    float down = -p.y / (max(slab.x, slab.y) * THICK), lit = .5 + .5 * smoothstep(-1., 1., at.x);
    vec3 night = RIM * (.75 * exp(-down * 7.) + .13 + .10 * lit) + EMBER * .16 * glow;
    vec3 noon = mix(vec3(.60, .73, .78), vec3(1.), .55 * exp(-down * 6.) + .20 * lit);
    gl_FragColor = vec4(mix(night, noon, day) * .92, .92);
  }
  gl_FragColor *= smoothstep(0., .25, grow);
}`;

const SHADE = `
${COMMON}
varying vec2 at; varying vec4 place;
void main(){
  at = position.xy * 2. * (slab + slab.x * .34);
  vec3 p = vec3(at.x, -slab.x * .10, at.y);
  gl_Position = place = projectionMatrix * viewMatrix * vec4(p, 1.);
}`;
const SHADE_FRAGMENT = `
${COMMON}
varying vec2 at; varying vec4 place;
void main(){
  vec2 edge = 1. - abs(place.xy / place.w); // the shadow ends before the picture does
  vec2 out_ = max(abs(at) - slab * .86, 0.) / (slab.x * .13);
  float a = exp(-dot(out_, out_)) * mix(.72, .20, day) * smoothstep(0., .4, grow);
  a *= smoothstep(0., .14, min(edge.x, edge.y));
  gl_FragColor = vec4(vec3(.05, .13, .17) * a * day, a);
}`;

const PANE = `
${COMMON}
uniform float level; varying vec2 at; varying vec3 toEye;
void main(){
  at = position.xy * 2.;
  vec3 p = vec3(at.x * slab.x, level * lift, at.y * slab.y);
  toEye = cameraPosition - p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`;
const PANE_FRAGMENT = `
${COMMON}
uniform vec3 tint; varying vec2 at; varying vec3 toEye;
void main(){
  vec2 rim = (1. - abs(at)) * slab, wide = fwidth(rim);
  float edge = 1. - smoothstep(.8, 2., min(rim.x / wide.x, rim.y / wide.y));
  float glance = pow(1. - abs(normalize(toEye).y), 2.);
  // Light slides over the pane where it leans towards the evening.
  float slant = at.x * 1.3 + at.y * .5;
  float sheen = .5 * exp(-pow((slant - .35) * 3.4, 2.)) + .35 * exp(-pow((slant + .75) * 6., 2.));
  float shown = smoothstep(.55, 1., grow);
  vec3 light = RIM * (.030 + .07 * glance + .09 * sheen) + tint * .035;
  vec3 night = light + mix(RIM, tint, .45) * edge * .85;
  float ink = .10 + .16 * sheen + .75 * edge;
  vec3 noon = mix(vec3(1.), tint, .12 + .60 * edge) * ink;
  gl_FragColor = mix(vec4(night, .10 + .3 * edge), vec4(noon, ink), day) * shown;
}`;

/** A slab with round corners. Its top is at 0. */
function slabShape([x, z]: [number, number], thick: number) {
  const r = Math.min(0.5, x / 3, z / 3);
  const shape = new Shape();
  shape.moveTo(-x + r, -z);
  shape.lineTo(x - r, -z).quadraticCurveTo(x, -z, x, -z + r);
  shape.lineTo(x, z - r).quadraticCurveTo(x, z, x - r, z);
  shape.lineTo(-x + r, z).quadraticCurveTo(-x, z, -x, z - r);
  shape.lineTo(-x, -z + r).quadraticCurveTo(-x, -z, -x + r, -z);
  return new ExtrudeGeometry(shape, {
    depth: thick,
    bevelEnabled: false,
    curveSegments: 5,
  }).rotateX(Math.PI / 2);
}

/**
 * A sculpture made of data. It stands on a slab of polished glass, in the same evening light as the
 * valley behind the page. The camera stays level and its lens is shifted, so uprights stay upright.
 */
export function createDisplay(
  box: HTMLElement,
  { onTips, onDrawn }: Hooks,
  { alive = false, rises = 1.5 }: { alive?: boolean; rises?: number } = {},
) {
  const light: Light = {
    day: { value: 0 },
    time: { value: 0 },
    grow: { value: 0 },
    lift: { value: 1 },
    slab: { value: new Vector2(1, 1) },
    alarm: { value: new Color() },
    calm: { value: new Color() },
  };
  let frame: Frame | null = null;
  let anchors: Anchor[] = [];
  /** The tops that have to fit, as [x, height, z]. The height counts in lifts. */
  let tops: [number, number, number][] = [];
  let extra = 0;
  let turned = 0;
  let started: number | null = null;
  const size = { width: 1, height: 1 };
  let moved: (seconds: number, canvas: typeof size) => boolean | void = () => {};
  const point = new Vector3();

  const stage = createStage(box, {
    fov: FOV,
    reach: 400,
    onDrawn,
    onFrame(seconds, camera, { width, height }) {
      if (!frame) return "rest";
      Object.assign(size, { width, height });
      const quick = stage?.still ?? true;
      started ??= seconds;
      light.grow.value = quick ? 1 : Math.min((seconds - started) / rises, 1);
      light.time.value = seconds;
      const goal = frame.turn + extra;
      turned = quick || Math.abs(goal - turned) < 0.001 ? goal : turned + (goal - turned) * 0.16;

      const { half, horizon, far } = frame;
      const pad = frame.pad(width);
      const away = half[0] * 2 * far;
      // Fitted for the first view, so nothing grows or shrinks while somebody turns it.
      const fit = (turn: number) => {
        const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
        const seen = (x: number, z: number) => ({
          across: x * cos - z * sin,
          depth: away - x * sin - z * cos,
        });
        const corners = [-1, 1].flatMap((i) => [-1, 1].map((j) => seen(i * half[0], j * half[1])));
        const sides = corners.map((c) => c.across / c.depth);
        const [left, right] = [Math.min(...sides), Math.max(...sides)];
        return { seen, left, right, near: Math.min(...corners.map((c) => c.depth)) };
      };
      const home = fit(frame.turn);
      const pixels = (width - pad.left - pad.right) / (home.right - home.left);
      const sky = horizon * height;
      const eye = ((height - pad.bottom - sky) * home.near) / pixels;
      light.lift.value = Math.min(
        ...tops.map(([x, tall, z]) => {
          const room = eye - ((pad.top - sky) * home.seen(x, z).depth) / pixels;
          return room / Math.max(tall, 0.01);
        }),
        half[0],
      );
      const now = fit(turned);
      const middle = (pad.left + width - pad.right) / 2 - ((now.left + now.right) / 2) * pixels;
      camera.fov = (2 * Math.atan(height / 2 / pixels)) / RAD;
      camera.position.set(Math.sin(turned) * away, eye, Math.cos(turned) * away);
      camera.rotation.set(0, turned, 0);
      camera.setViewOffset(width, height, width / 2 - middle, height / 2 - sky, width, height);
      camera.updateMatrixWorld();
      const busy = moved(seconds, size);
      const { value: lift } = light.lift;
      onTips(anchors.map(({ id, at: [x, y, z] }) => ({ id, ...spot(x, y * lift, z) })));
      if (busy || light.grow.value < 1 || turned !== goal) return "now";
      return alive && !quick ? 40 : "rest";
    },
  });
  if (!stage) return null;
  const { camera } = stage;

  /** Where a point is on the canvas. */
  const spot = (x: number, y: number, z: number) => {
    point.set(x, y, z).project(camera);
    return { x: ((point.x + 1) / 2) * size.width, y: ((1 - point.y) / 2) * size.height };
  };

  const material = (
    vertexShader: string,
    fragmentShader: string,
    {
      glow = false,
      writes = false,
      ...rest
    }: Partial<ShaderMaterial> & Record<string, unknown> = {},
  ) =>
    new ShaderMaterial({
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: Boolean(writes),
      blending: glow ? AdditiveBlending : NormalBlending,
      vertexShader,
      fragmentShader,
      ...rest,
      uniforms: { ...light, ...(rest.uniforms as object) },
    });

  const shade = new Mesh(new PlaneGeometry(), material(SHADE, SHADE_FRAGMENT, { side: 2 }));
  shade.renderOrder = -1;
  const plate = new Mesh(
    slabShape([1, 1], THICK),
    material(PLATE, PLATE_FRAGMENT, { defines: { THICK } }),
  );
  plate.frustumCulled = shade.frustumCulled = false;
  stage.scene.add(shade, plate);
  /** A sheet of glass as large as the slab. Its height counts in lifts. */
  const pane = (level: { value: number }, tint: { value: Color }) => {
    const made = new Mesh(
      new PlaneGeometry(),
      material(PANE, PANE_FRAGMENT, { side: 2, uniforms: { level, tint } }),
    );
    made.renderOrder = 5;
    made.frustumCulled = false;
    stage.scene.add(made);
    return made;
  };
  camera.rotation.order = "YXZ";

  let running = false;
  return {
    light,
    material,
    pane,
    spot,
    camera,
    still: stage.still,
    scene: stage.scene,
    /** Called after the camera moved, before each drawing. True asks for another one. */
    onMove: (call: typeof moved) => (moved = call),
    /** Puts new things on the slab. Everything rises again. */
    set(next: Frame, look: Look, { tall, labels }: { tall: typeof tops; labels: Anchor[] }) {
      const [x, z] = next.half;
      if (light.slab.value.x !== x || light.slab.value.y !== z) {
        plate.geometry.dispose();
        plate.geometry = slabShape(next.half, Math.max(x, z) * THICK);
        light.slab.value.set(x, z);
      }
      if (!frame) turned = next.turn;
      frame = next;
      tops = tall;
      anchors = labels;
      light.day.value = look.day ? 1 : 0;
      light.alarm.value.set(look.alarm).convertLinearToSRGB();
      light.calm.value.set(look.calm).convertLinearToSRGB();
      if (running) return stage.refresh(true);
      running = true;
      stage.start();
    },
    again: () => (started = null),
    refresh: () => stage.refresh(true),
    drag(pixels: number) {
      extra = Math.min(Math.max(extra - pixels * 0.005, -MOST_TURN), MOST_TURN);
      stage.refresh(true);
    },
    dispose: () => stage.dispose(),
  };
}
