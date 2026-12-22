import {
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  ExtrudeGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  PointLight,
  Points,
  ShaderMaterial,
  Shape,
} from "three";
import { createStage } from "./stage";

const COUNT = 9000;

/** The path that readings settle on after calibration. */
const CURVE = `float curve(float x){ return .42 * sin(x * .95 + .6) + .2 * sin(x * 2.1 - .4); }`;

function readings() {
  const seeds = new Float32Array(COUNT * 4);
  let state = 5;
  const random = () => (state = (state * 16_807) % 2_147_483_647) / 2_147_483_647;
  for (let i = 0; i < seeds.length; i++) seeds[i] = random();
  const shape = new BufferGeometry();
  shape.setAttribute("position", new BufferAttribute(new Float32Array(COUNT * 3), 3));
  shape.setAttribute("seed", new BufferAttribute(seeds, 4));
  const points = new Points(
    shape,
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        time: { value: 0 },
        ratio: { value: 1 },
        raw: { value: new Color("#c69a6d") },
        clean: { value: new Color("#dffbfb") },
        range: { value: new Color("#6fc6cf") },
      },
      // Left of the gate a reading is scattered. Right of it, it sits on the line, or in its range.
      vertexShader: `attribute vec4 seed; uniform float time, ratio; uniform vec3 raw, clean, range;
        varying vec3 tint; varying float a;
        ${CURVE}
        void main(){
          float u = fract(seed.x + time * .018);
          float x = mix(-8.5, 8.5, u);
          float g = smoothstep(-.7, 1.1, x);
          float s = seed.w * 6.283;
          vec3 loose = vec3(x, curve(x) * .5 + (seed.y - .5) * 3.8 + .28 * sin(time * .5 + s * 4.), (seed.z - .5) * 3.6 + .25 * cos(time * .4 + s * 6.));
          float spread = seed.y < .42 ? 0. : (seed.y - .71) * 2.3;
          vec3 tidy = vec3(x, curve(x) + spread * (.72 + .12 * sin(x)), (seed.z - .5) * .16);
          vec4 view = modelViewMatrix * vec4(mix(loose, tidy, g), 1.);
          bool core = seed.y < .42;
          tint = mix(raw * (.6 + .7 * seed.w), core ? clean : range, g);
          float ends = smoothstep(0., .12, u) * (1. - smoothstep(.9, 1., u));
          a = ends * mix(.25 + .5 * seed.w, core ? .95 : .34, g);
          gl_PointSize = ratio * mix(14. + 24. * seed.z, core ? 22. : 13., g) / -view.z;
          gl_Position = projectionMatrix * view;
        }`,
      fragmentShader: `varying vec3 tint; varying float a;
        void main(){
          gl_FragColor = vec4(tint, a * smoothstep(.5, .12, length(gl_PointCoord - .5)));
          #include <colorspace_fragment>
        }`,
    }),
  );
  points.frustumCulled = false;
  return points;
}

/** The logo's two brackets, stood up in the stream as a gate. */
function gate() {
  const half = (side: 1 | -1) => {
    const [out, inner, arm, tall] = [1.62, 1.4, 0.62, 1.62];
    const outline: [number, number][] = [
      [arm, tall],
      [out, tall],
      [out, -tall],
      [arm, -tall],
      [arm, -tall + 0.22],
      [inner, -tall + 0.22],
      [inner, tall - 0.22],
      [arm, tall - 0.22],
    ];
    const shape = new Shape();
    outline.forEach(([x, y], i) => (i ? shape.lineTo(x * side, y) : shape.moveTo(x * side, y)));
    shape.closePath();
    const bevel = { bevelThickness: 0.035, bevelSize: 0.035, bevelSegments: 4 };
    return new Mesh(
      new ExtrudeGeometry(shape, { depth: 0.3, bevelEnabled: true, ...bevel }).translate(
        0,
        0,
        -0.15,
      ),
      new MeshStandardMaterial({ color: "#cfdcdd", metalness: 0.35, roughness: 0.45 }),
    );
  };
  const group = new Group();
  group.add(half(1), half(-1));
  group.rotation.y = Math.PI / 2;
  return group;
}

export function createStream(box: HTMLElement): (() => void) | null {
  const points = readings();
  const world = new Group();
  world.add(gate(), points);
  let lean = 0;
  let aim = 0;
  const stage = createStage(box, {
    fov: 32,
    onResize: (camera, width, height) => {
      const wide = width / height;
      world.position.x = wide > 1.6 ? 1.9 : 0; // clear of the headline
      camera.position.set(0, 0.7, Math.max(9.2, 13 / Math.max(wide, 0.75)));
      camera.lookAt(0, 0, 0);
      (points.material as ShaderMaterial).uniforms.ratio!.value = Math.max(height / 480, 0.8);
    },
    onFrame(seconds) {
      lean += (aim - lean) * 0.05;
      world.rotation.set(0.02, -0.56 + lean + Math.sin(seconds * 0.2) * 0.05, 0);
      (points.material as ShaderMaterial).uniforms.time!.value = seconds;
    },
  });
  if (!stage) return null;
  const ember = new PointLight("#ff9a55", 9, 14);
  ember.position.set(-4.4, -1.4, 3.4);
  const cold = new DirectionalLight("#cfeef2", 2.6);
  cold.position.set(4, 5, 5);
  stage.scene.add(world, new AmbientLight("#8fa6ad", 1.1), cold, ember);
  stage.start();
  const follow = (e: PointerEvent) => {
    aim = (e.clientX / innerWidth - 0.5) * 0.35;
  };
  addEventListener("pointermove", follow, { passive: true });
  return () => {
    removeEventListener("pointermove", follow);
    stage.dispose();
  };
}
