import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  NormalBlending,
  PlaneGeometry,
  Points,
  RingGeometry,
  ShaderMaterial,
  Vector3,
} from "three";
import { createStage } from "./stage";

export type Place = {
  id: string;
  lat: number;
  lon: number;
  /** 24-hour PM2.5. Null draws a stub, because an unknown isn't zero. */
  value: number | null;
  color: string | null;
  alert: boolean;
};
export type ValleyColors = {
  line: string;
  ground: string;
  alert: string;
  none: string;
  day: boolean;
};

const HALF = { x: 4.3, z: 2.3 };
const TALLEST = 2.7;

/** Sites keep their true positions relative to each other, turned so that north is away. */
function layout(places: Place[]) {
  const mid = (key: "lat" | "lon") => {
    const all = places.map((p) => p[key]);
    return (Math.min(...all) + Math.max(...all)) / 2;
  };
  const [lat0, lon0] = [mid("lat"), mid("lon")];
  const squeeze = Math.cos((lat0 * Math.PI) / 180);
  const flat = places.map((p) => ({ x: (p.lon - lon0) * squeeze, z: lat0 - p.lat }));
  const reach = Math.max(
    ...flat.map((p) => Math.max(Math.abs(p.x) / HALF.x, Math.abs(p.z) / HALF.z)),
    1e-6,
  );
  return flat.map((p) => ({ x: p.x / reach, z: p.z / reach }));
}

/** The turn, close to straight on, that leaves the most room on screen between columns. */
function clearest(spots: { x: number; z: number }[]) {
  let best = { turn: 0, score: -Infinity };
  for (let step = -12; step <= 12; step++) {
    const turn = step * 0.05;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    // Nearer columns spread out from the middle, as the camera sees them.
    const across = spots
      .map(({ x, z }) => (x * cos + z * sin) / (1 - (z * cos - x * sin) * 0.064))
      .sort((a, b) => a - b);
    const gap = Math.min(...across.slice(1).map((x, i) => x - across[i]!), 1.4);
    const score = gap - Math.abs(turn) * 0.4;
    if (score > best.score) best = { turn, score };
  }
  return best.turn;
}

const rough = (x: number, z: number) =>
  Math.sin(x * 0.9 + 1.3) * Math.cos(z * 1.1) * 0.5 +
  Math.sin(x * 2.1 + z * 1.7) * 0.25 +
  Math.sin(x * 4.3 - z * 3.1) * 0.1;

/** Flat in the middle, hills around it. An illustration, not a survey. */
function ground(x: number, z: number) {
  const out = Math.hypot(x / 6.2, z / 4.2);
  const rim = Math.min(Math.max((out - 0.72) / 0.6, 0), 1);
  return rim * rim * (1.9 + 1.3 * rough(x, z)) + 0.05 * rough(x * 2, z * 2);
}

const FADE = `float fade = 1. - smoothstep(.45, 1., length(spot.xz / vec2(8.2, 5.6)));`;

/** Building the ground takes a while, so the caller does it in a moment of its own. */
export function terrain(colors: ValleyColors) {
  const shape = new PlaneGeometry(20, 14, 150, 105).rotateX(-Math.PI / 2);
  const at = shape.getAttribute("position");
  for (let i = 0; i < at.count; i++) at.setY(i, ground(at.getX(i), at.getZ(i)));
  const material = new ShaderMaterial({
    transparent: true,
    side: DoubleSide,
    uniforms: {
      line: { value: new Color(colors.line) },
      ground: { value: new Color(colors.ground) },
    },
    vertexShader: `varying vec3 spot; varying vec4 clip;
      void main(){ spot = position; clip = projectionMatrix * modelViewMatrix * vec4(position, 1.); gl_Position = clip; }`,
    // The ground also fades towards the edges of the picture, so turning it never shows a hard cut.
    fragmentShader: `varying vec3 spot; varying vec4 clip; uniform vec3 line, ground;
      float mark(float v, float w){ float d = abs(fract(v - .5) - .5) / max(fwidth(v), 1e-4); return 1. - min(d / w, 1.); }
      void main(){
        ${FADE}
        vec2 at = clip.xy / clip.w * .5 + .5;
        fade *= smoothstep(0., .18, at.y) * smoothstep(0., .06, at.x) * smoothstep(0., .06, 1. - at.x);
        float contour = mark(spot.y * 5.5, 1.2) * smoothstep(.06, .3, spot.y);
        float grid = max(mark(spot.x, 1.), mark(spot.z, 1.)) * (1. - smoothstep(.05, .35, spot.y));
        float ink = contour * .55 + grid * .13;
        gl_FragColor = vec4(mix(ground, line, ink), fade * (.44 + ink * .5));
        #include <colorspace_fragment>
      }`,
  });
  return new Mesh(shape, material);
}

/** Glass: bright at its edges and its top, nearly clear in the middle. */
function glass(color: Color, height: number, day: boolean) {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    uniforms: {
      color: { value: color },
      height: { value: height },
      picked: { value: 0 },
      day: { value: day ? 1 : 0 },
    },
    vertexShader: `varying vec3 n, eye; varying float up; uniform float height;
      void main(){
        vec4 view = modelViewMatrix * vec4(position, 1.);
        n = normalize(normalMatrix * normal); eye = normalize(-view.xyz);
        up = position.y / height + .5;
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: `varying vec3 n, eye; varying float up; uniform vec3 color; uniform float picked, day;
      void main(){
        float edge = pow(1. - abs(dot(normalize(n), normalize(eye))), 1.6);
        float glow = pow(up, 2.2);
        vec3 pane = mix(vec3(.80, .92, .94), color, .3 + .6 * glow);
        vec3 light = mix(pane, vec3(1.), (edge * .4 + picked * .1) * (1. - day * .6));
        float a = .07 + edge * .42 + glow * .5 + picked * .14 + day * .14;
        gl_FragColor = vec4(light, a * smoothstep(-.02, .3, up + .12));
        #include <colorspace_fragment>
      }`,
  });
}

function paintDust(material: ShaderMaterial, day: boolean) {
  material.uniforms.tint!.value.set(day ? "#8a6a48" : "#d9b48c");
  material.blending = day ? NormalBlending : AdditiveBlending;
}

/** Dust hangs around each site in proportion to its measured value. */
function dust(spots: { x: number; z: number; value: number | null }[], day: boolean) {
  const seeds: number[] = [];
  const homes: number[] = [];
  let state = 11;
  const random = () => (state = (state * 16_807) % 2_147_483_647) / 2_147_483_647;
  for (const { x, z, value } of spots) {
    const count = Math.min(Math.round((value ?? 0) * 9), 700);
    for (let i = 0; i < count; i++) {
      const [turn, far] = [random() * Math.PI * 2, 0.25 + 1.55 * random() ** 0.8];
      homes.push(x + Math.cos(turn) * far, 0.1 + random() ** 1.5 * 2.3, z + Math.sin(turn) * far);
      seeds.push(random());
    }
  }
  const shape = new BufferGeometry();
  shape.setAttribute("position", new BufferAttribute(new Float32Array(homes), 3));
  shape.setAttribute("seed", new BufferAttribute(new Float32Array(seeds), 1));
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { time: { value: 0 }, tint: { value: new Color() } },
    vertexShader: `attribute float seed; uniform float time; varying float a;
        void main(){
          vec3 p = position;
          float s = seed * 6.283;
          p += .22 * vec3(sin(time * .31 + s * 3.), sin(time * .23 + s * 5.), cos(time * .27 + s * 7.));
          vec4 view = modelViewMatrix * vec4(p, 1.);
          gl_PointSize = (12. + 26. * seed) / -view.z;
          a = .16 + .5 * seed * seed;
          gl_Position = projectionMatrix * view;
        }`,
    fragmentShader: `varying float a; uniform vec3 tint;
        void main(){
          float d = length(gl_PointCoord - .5);
          gl_FragColor = vec4(tint, a * smoothstep(.5, .05, d));
          #include <colorspace_fragment>
        }`,
  });
  paintDust(material, day);
  return new Points(shape, material);
}

export type Valley = {
  pick: (id: string | null) => void;
  paint: (colors: ValleyColors) => void;
  dispose: () => void;
};

export type Tip = { id: string; x: number; y: number };

/**
 * Build the scene. `place` receives every column's tip on screen, in pixels, for each frame.
 * `still` is true when no other frame follows by itself.
 */
export function createValley(
  box: HTMLElement,
  places: Place[],
  colors: ValleyColors,
  land: ReturnType<typeof terrain>,
  place: (tips: Tip[], still: boolean) => void,
  onDrawn: () => void,
): Valley | null {
  const spots = layout(places);
  const top = Math.max(...places.map((p) => p.value ?? 0), 35);
  const columns = places.map((p, i) => {
    const { x, z } = spots[i]!;
    const height = p.value == null ? 0.25 : Math.max((p.value / top) * TALLEST, 0.2);
    const color = new Color(p.color ?? colors.none);
    const group = new Group();
    group.position.set(x, ground(x, z), z);
    const body = glass(color, height, colors.day);
    const pillar = new Mesh(new CylinderGeometry(0.2, 0.2, height, 6, 1, true), body);
    pillar.position.y = height / 2;
    const cap = new Mesh(
      new CylinderGeometry(0.2, 0.2, 0.035, 6),
      new MeshBasicMaterial({ color }),
    );
    cap.position.y = height;
    const ring = new Mesh(
      new RingGeometry(0.34, 0.37, 48).rotateX(-Math.PI / 2),
      new MeshBasicMaterial({
        color: p.alert ? colors.alert : colors.line,
        transparent: true,
        opacity: 0.8,
        side: DoubleSide,
        forceSinglePass: true,
      }),
    );
    ring.position.y = 0.04;
    group.add(pillar, cap, ring);
    return { ...p, group, body, cap, ring, tip: new Vector3(x, height + 0.3, z) };
  });
  const cloud = dust(
    places.map((p, i) => ({ ...spots[i]!, value: p.value })),
    colors.day,
  );
  const world = new Group();
  world.add(land, ...columns.map((c) => c.group), cloud);

  const front = clearest(spots);
  let turn = front;
  let aim = front;
  let distance = 11;
  let picked: string | null = null;
  const tip = new Vector3();
  const stage = createStage(box, {
    fov: 34,
    onDrawn,
    onResize: (_, width, height) => {
      // Narrow boxes need more distance to keep every site in view.
      distance = Math.max(12.4, 18.5 / Math.max(width / height, 0.5));
    },
    onFrame(seconds, camera, size) {
      turn += (aim - turn) * 0.08;
      if (Math.abs(aim - turn) < 0.0005) turn = aim;
      world.rotation.y = turn + Math.sin(seconds * 0.12) * 0.1;
      camera.position.set(0, distance * 0.46, distance * 0.89);
      camera.lookAt(0, 1.25, 0);
      cloud.material.uniforms.time!.value = seconds;
      world.updateMatrixWorld();
      camera.updateMatrixWorld();
      const tips = columns.map((c) => {
        const beat = c.alert ? (seconds * 0.55) % 1 : 0;
        c.ring.scale.setScalar((c.id === picked ? 1.3 : 1) + beat * 0.9);
        c.ring.material.opacity = c.alert ? 0.9 * (1 - beat) + 0.1 : 0.6;
        c.body.uniforms.picked!.value = c.id === picked ? 1 : 0;
        tip.copy(c.tip).applyMatrix4(world.matrixWorld).project(camera);
        return {
          id: c.id,
          x: ((tip.x + 1) / 2) * size.width,
          y: ((1 - tip.y) / 2) * size.height,
        };
      });
      place(tips, stage?.still ?? true);
    },
  });
  if (!stage) return null;
  stage.scene.add(world);
  stage.start();

  let from: number | null = null;
  const down = (e: PointerEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    from = e.clientX;
    box.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    if (from == null) return;
    aim = Math.min(Math.max(aim + (e.clientX - from) * 0.006, front - 1.1), front + 1.1);
    turn = aim;
    from = e.clientX;
    stage.refresh(true);
  };
  const up = () => (from = null);
  box.addEventListener("pointerdown", down);
  box.addEventListener("pointermove", move);
  box.addEventListener("pointerup", up);
  box.addEventListener("pointercancel", up);
  return {
    pick(id) {
      picked = id;
      stage.refresh();
    },
    paint(next) {
      land.material.uniforms.line!.value.set(next.line);
      land.material.uniforms.ground!.value.set(next.ground);
      for (const c of columns) {
        c.body.uniforms.day!.value = next.day ? 1 : 0;
        c.body.uniforms.color!.value.set(c.color ?? next.none);
        c.cap.material.color.set(c.color ?? next.none);
        c.ring.material.color.set(c.alert ? next.alert : next.line);
      }
      paintDust(cloud.material, next.day);
      stage.refresh();
    },
    dispose() {
      box.removeEventListener("pointerdown", down);
      box.removeEventListener("pointermove", move);
      box.removeEventListener("pointerup", up);
      box.removeEventListener("pointercancel", up);
      stage.dispose();
    },
  };
}
