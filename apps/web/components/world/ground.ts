import {
  AdditiveBlending,
  Box3,
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DynamicDrawUsage,
  Frustum,
  Group,
  HalfFloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  LineSegments,
  Matrix4,
  Mesh,
  NoBlending,
  NormalBlending,
  OrthographicCamera,
  type PerspectiveCamera,
  PlaneGeometry,
  Points,
  RedFormat,
  Scene,
  ShaderMaterial,
  type ShaderMaterialParameters,
  UnsignedByteType,
  type Vector2,
  Vector3,
  Vector4,
  type WebGLRenderer,
  WebGLRenderTarget,
} from "three";
import type { Parts } from "./land";

/** What every part of the valley needs to know. The parts share these, so one change reaches all. */
export type Air = {
  /** How much light a kilometre of ground air takes away. */
  haze: { value: number };
  /** 0 is dusk and 1 is day. */
  day: { value: number };
  time: { value: number };
  /** The direction of the evening sun over the ground. */
  sunset: { value: Vector2 };
  /** From 0 to 1 while the lamps of small streets go on. */
  lit: { value: number };
  /** From 0 to 1 while the land appears. */
  shown: { value: number };
  /** Pixels for each point of a lamp. */
  ratio: { value: number };
};

/**
 * Fine dust takes light away along the way, about 3 m² for every gram, and clean air a little by
 * itself. So hills disappear in the picture at much the same values as outside.
 */
export const hazeFrom = (pm25: number) => 0.01 + 0.003 * Math.min(Math.max(pm25, 0), 400);

/** The share of light that arrives from a point. The dust lies low, so hilltops stand out of it. */
export const SEEN = `
uniform float haze, day, shown;
float seen(vec3 p){
  const float layer = 1.5;
  float low = exp(-max(p.y, 0.) / layer), high = exp(-max(cameraPosition.y, 0.) / layer);
  float rise = cameraPosition.y - p.y;
  float mean = abs(rise) < .02 ? low : layer * (low - high) / rise;
  return shown * exp(-haze * clamp(mean, 0., 1.) * distance(p, cameraPosition));
}`;

const GROUND_VERTEX = `
attribute vec2 cell, tile; uniform sampler2D ground; uniform vec4 land; uniform float tiles;
varying vec2 spot, clear; varying vec3 at;
${SEEN}
void main(){
  spot = (tile + cell) / tiles;
  at = vec3(land.x + spot.x * land.z, texture2D(ground, spot).r, land.y + spot.y * land.w);
  // The land ends somewhere, so it fades into the haze before that.
  vec2 rim = min(spot, 1. - spot);
  clear = vec2(seen(at), shown * smoothstep(0., .13, min(rim.x, rim.y)));
  gl_Position = projectionMatrix * viewMatrix * vec4(at, 1.);
}`;
const GROUND_FRAGMENT = `
uniform sampler2D painted, wet; uniform float day; uniform vec2 sunset;
varying vec2 spot, clear; varying vec3 at;
void main(){
  vec4 paint = texture2D(painted, spot);
  float a = clear.x * clear.y;
  // Water mirrors the evening sky: the glow lies on it below the sun, and the rest is dark.
  vec3 way = normalize(at - cameraPosition);
  float below = max(dot(normalize(way.xz), sunset), 0.);
  float glow = (.60 * pow(below, 60.) + .24 * pow(below, 5.)) * exp(way.y * 3.);
  vec3 mirror = mix(vec3(.078, .108, .138), vec3(.80, .44, .26), glow) * dot(paint.rgb, vec3(3.));
  paint.rgb = mix(paint.rgb, mirror, smoothstep(.3, .7, texture2D(wet, spot).r) * (1. - day));
  // Towns light up the dust above them.
  vec3 lit = vec3(1., .58, .27) * paint.a * (1. - a) * .20 * (1. - day);
  gl_FragColor = vec4(paint.rgb * a + lit * clear.y, a);
}`;

/** The colours of the land from above. They change only with the theme, so they are painted once. */
const PAINT_FRAGMENT = `
uniform sampler2D ground, wet, glow; uniform vec4 land; uniform float cells, day, hundred; uniform vec2 sunset;
varying vec2 spot;
float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1,0)), f.x), mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y);
}
float high(vec2 p){ return texture2D(ground, p).r; }
void main(){
  vec3 at = vec3(land.x + spot.x * land.z, high(spot), land.y + spot.y * land.w);
  float d = 1. / cells, km = land.z * d;
  float east = high(spot + vec2(d, 0.)), west = high(spot - vec2(d, 0.));
  float south = high(spot + vec2(0., d)), north = high(spot - vec2(0., d));
  vec3 n = normalize(vec3(west - east, 2. * km, north - south));
  float steep = 1. - n.y, slope = smoothstep(.02, .22, steep);
  // Rock breaks up into gullies that the height data is too coarse to hold. They run downhill.
  vec2 down = normalize(n.xz + 1e-4), along = vec2(-down.y, down.x);
  vec2 rock2 = vec2(dot(at.xz, along) * 7., dot(at.xz, down) * 1.6) + noise(at.xz * 1.7) * 2.;
  float crack = noise(rock2) + noise(rock2 * 2.3 + 7.) * .6 - .8;
  n = normalize(n + vec3(along.x, 0., along.y) * crack * slope * .8);
  float w = 5. * d;
  float around = (high(spot + vec2(w, w)) + high(spot + vec2(-w, w)) + high(spot + vec2(w, -w)) + high(spot - vec2(w, w))) * .25;
  float open = clamp(1. - (around - at.y) * .55, .35, 1.2);

  vec3 plain = mix(vec3(.060, .078, .092), vec3(.735, .755, .690), day);
  vec3 rock = mix(vec3(.112, .108, .126), vec3(.790, .735, .665), day);
  vec3 base = mix(plain, rock, smoothstep(.015, .16, steep + max(at.y, 0.) * .05));
  base *= .86 + .28 * noise(at.xz * .9) + crack * .13 * slope;

  // Dusk: what is left of the sun comes from behind the hills. Day: a clear morning.
  vec3 toSun = normalize(mix(vec3(sunset.x, .32, sunset.y), vec3(.62, .62, .48), day));
  vec3 sunlight = mix(vec3(3.0, 1.30, .66), vec3(.92, .86, .74), day);
  vec3 skylight = mix(vec3(.95, 1.22, 1.62), vec3(.46, .54, .62), day) * (.55 + .45 * n.y);
  vec3 color = base * (skylight * open + sunlight * max(dot(n, toSun), 0.));
  // The last light catches the edges that face away from you. You stand on the side of the night.
  vec3 toEye = normalize(vec3(-sunset.x, .1, -sunset.y));
  color += vec3(.95, .42, .20) * pow(1. - max(dot(n, toEye), 0.), 4.) * steep * .55 * (1. - day);
  // By day it looks like a relief model, with a line for every 100 metres.
  float level = at.y / hundred, thin = fwidth(level);
  float line = (1. - smoothstep(thin * .5, thin * 1.5, abs(fract(level - .5) - .5))) * smoothstep(.6, .2, thin) * step(.05, at.y);
  color = mix(color, vec3(.42, .36, .30), line * .16 * day);

  float town = texture2D(glow, spot).r;
  color += vec3(1., .60, .28) * town * town * .26 * (1. - day);

  float s = .0007;
  float water = smoothstep(.30, .70, (texture2D(wet, spot).r * 2. + texture2D(wet, spot + vec2(s, 0.)).r + texture2D(wet, spot - vec2(s, 0.)).r + texture2D(wet, spot + vec2(0., s)).r + texture2D(wet, spot - vec2(0., s)).r) / 6.);
  float ripple = noise(at.xz * vec2(9., 26.)) - .5;
  vec3 mirror = mix(vec3(.333), vec3(.78, .86, .89), day) * (1. + mix(.07, .28, day) * ripple);
  gl_FragColor = vec4(mix(color, mirror, water), town);
}`;

const LAMP_VERTEX = `
attribute vec2 kind; uniform float time, ratio, lit; varying vec4 light;
${SEEN}
void main(){
  vec4 view = viewMatrix * vec4(position, 1.);
  float far = max(-view.z, .1);
  float size = mix(38., 19., kind.x) * ratio / far;
  // Lamps smaller than a pixel would flicker, so they get dimmer instead of smaller.
  float drawn = clamp(size, 1.6, 7.);
  float dim = min(size * size / (drawn * drawn), 1.);
  float blink = .82 + .18 * sin(time * (.6 + kind.y * 2.4) + kind.y * 80.);
  vec3 warm = mix(vec3(1., .66, .34), vec3(1., .86, .66), step(.62, fract(kind.y * 7.)));
  light = vec4(mix(warm, vec3(.82, .92, 1.), step(.93, fract(kind.y * 13.))), 1.) * seen(position) * blink * mix(1., .62, kind.x) * dim * mix(1., lit, step(.7, kind.x));
  gl_PointSize = drawn;
  gl_Position = projectionMatrix * view;
}`;
const LAMP_FRAGMENT = `
varying vec4 light;
void main(){ gl_FragColor = light * smoothstep(.5, .12, length(gl_PointCoord - .5)); }`;

const STREET_VERTEX = `
attribute float rank; uniform float lit; varying float ink;
${SEEN}
void main(){
  ink = seen(position) * mix(mix(.20, .055, rank), mix(.62, .22, rank), day) * mix(1., lit, step(.7, rank));
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.);
}`;
const STREET_FRAGMENT = `
uniform float day; varying float ink;
void main(){ gl_FragColor = vec4(mix(vec3(1., .63, .32), vec3(1.), day) * ink, ink * day); }`;

function texture(data: Uint8Array | Uint16Array, side: number, type: 1009 | 1016) {
  const made = new DataTexture(data, side, side, RedFormat, type);
  made.minFilter = made.magFilter = LinearFilter;
  made.unpackAlignment = 1;
  made.needsUpdate = true;
  return made;
}

/** One square piece of the grid, which is drawn once for every tile in the picture. */
function grid(side: number, tiles: InstancedBufferAttribute) {
  const corners = side + 1;
  const cells = new Float32Array(corners * corners * 2);
  for (let i = 0; i < corners * corners; i++) {
    cells[i * 2] = (i % corners) / side;
    cells[i * 2 + 1] = Math.floor(i / corners) / side;
  }
  const faces = new Uint16Array(side * side * 6);
  for (let i = 0, o = 0; o < faces.length; i += (i + 2) % corners ? 1 : 2) {
    faces[o++] = i;
    faces[o++] = i + corners;
    faces[o++] = i + 1;
    faces[o++] = i + 1;
    faces[o++] = i + corners;
    faces[o++] = i + corners + 1;
  }
  const shape = new InstancedBufferGeometry();
  shape.setAttribute("cell", new BufferAttribute(cells, 2));
  shape.setAttribute("tile", tiles);
  shape.setIndex(new BufferAttribute(faces, 1));
  return shape;
}

export type Ground = {
  group: Group;
  /** Takes the place of the land before. It has to be painted then. */
  lay: (parts: Parts) => void;
  /** Paints the land for a theme, in steps. There are none when it is painted for it already. */
  paint: (renderer: WebGLRenderer, day: number) => (() => void)[];
  /** Gets the painting ready in the background. Otherwise the first one holds up the page. */
  prepare: (renderer: WebGLRenderer) => Promise<unknown>;
  /** Before each drawing: leaves out what can't be seen. */
  cull: (camera: PerspectiveCamera) => void;
};

const TILES = 8;

/** The land with its water, streets and lamps. There is none until it is laid. */
export function createGround(air: Air, coarse: boolean): Ground {
  // A processor paints it smaller, and strip by strip.
  const [side, strips] = coarse ? [1024, 4] : [2048, 1];
  const painted = new WebGLRenderTarget(side, side, { depthBuffer: false });
  painted.scissorTest = true;
  painted.texture.generateMipmaps = true;
  painted.texture.minFilter = LinearMipmapLinearFilter;
  painted.texture.anisotropy = 8;
  const none = () => ({ value: null as DataTexture | null });
  const maps = { ground: none(), wet: none(), glow: none() };
  const land = new Vector4();
  const uniforms = {
    ...air,
    ...maps,
    painted: { value: painted.texture },
    land: { value: land },
    tiles: { value: TILES },
    cells: { value: 1 },
    /** The height of a hundred metres. */
    hundred: { value: 1 },
  };
  const material = (settings: ShaderMaterialParameters) =>
    new ShaderMaterial({ transparent: true, premultipliedAlpha: true, uniforms, ...settings });
  const seen = new InstancedBufferAttribute(new Float32Array(TILES * TILES * 2), 2);
  seen.setUsage(DynamicDrawUsage);
  const shape = grid(coarse ? 25 : 70, seen);

  const easel = new Scene();
  easel.add(
    new Mesh(
      new PlaneGeometry(2, 2),
      new ShaderMaterial({
        blending: NoBlending,
        depthTest: false,
        uniforms,
        vertexShader:
          "varying vec2 spot; void main(){ spot = uv; gl_Position = vec4(position.xy, 0., 1.); }",
        fragmentShader: PAINT_FRAGMENT,
      }),
    ),
  );
  const above = new OrthographicCamera();

  // Haze makes the land see-through, so its nearest parts are found first. Then no hill shows
  // through another one, and what the haze takes away is always the sky.
  const nearest = new Mesh(
    shape,
    material({
      vertexShader: GROUND_VERTEX,
      fragmentShader: "void main(){ gl_FragColor = vec4(0.); }",
      colorWrite: false,
    }),
  );
  const surface = new Mesh(
    shape,
    material({ vertexShader: GROUND_VERTEX, fragmentShader: GROUND_FRAGMENT, depthWrite: false }),
  );
  const streets = new LineSegments(
    new BufferGeometry(),
    material({
      vertexShader: STREET_VERTEX,
      fragmentShader: STREET_FRAGMENT,
      depthWrite: false,
      blending: NormalBlending,
    }),
  );
  const lamps = new Points(
    new BufferGeometry(),
    material({
      vertexShader: LAMP_VERTEX,
      fragmentShader: LAMP_FRAGMENT,
      depthWrite: false,
      blending: AdditiveBlending,
    }),
  );
  const group = new Group();
  [nearest, surface, streets, lamps].forEach((part, i) => {
    part.renderOrder = i;
    part.frustumCulled = false;
    group.add(part);
  });

  let tiles: Box3[] = [];
  const [frustum, matrix] = [new Frustum(), new Matrix4()];
  let paintedFor = -1;
  let latest = 0;
  return {
    group,
    lay(parts) {
      const { left, top, wide, high } = parts;
      Object.values(maps).forEach(({ value }) => value?.dispose());
      maps.ground.value = texture(parts.relief, parts.size, HalfFloatType);
      maps.glow.value = texture(parts.glow, Math.sqrt(parts.glow.length), UnsignedByteType);
      const water = texture(parts.water, parts.wet, UnsignedByteType);
      water.minFilter = LinearMipmapLinearFilter;
      water.generateMipmaps = true;
      maps.wet.value = water;
      land.set(left, top, wide, high);
      uniforms.cells.value = parts.size;
      uniforms.hundred.value = parts.taller / 10;
      const refill = (
        part: LineSegments | Points,
        lists: Record<string, [Float32Array, number]>,
      ) => {
        part.geometry.dispose();
        for (const [name, [list, width]] of Object.entries(lists))
          part.geometry.setAttribute(name, new BufferAttribute(list, width));
      };
      refill(streets, { position: [parts.streets, 3], rank: [parts.ranks, 1] });
      refill(lamps, { position: [parts.lamps, 3], kind: [parts.kinds, 2] });
      lamps.geometry.setDrawRange(0, Math.floor(parts.lamps.length / (coarse ? 9 : 3)));
      tiles = Array.from({ length: TILES * TILES }, (_, i) => {
        const [x, z] = [
          left + ((i % TILES) / TILES) * wide,
          top + (Math.floor(i / TILES) / TILES) * high,
        ];
        return new Box3(new Vector3(x, -9, z), new Vector3(x + wide / TILES, 24, z + high / TILES));
      });
      paintedFor = -1;
    },
    paint(renderer, day) {
      if (paintedFor === day || !tiles.length) return [];
      const mine = ++latest;
      return Array.from({ length: strips }, (_, i) => () => {
        if (mine !== latest) return; // somebody changed the theme or the land again meanwhile
        paintedFor = i === strips - 1 ? day : -1;
        air.day.value = day;
        painted.scissor.set(0, (i * side) / strips, side, side / strips);
        renderer.setRenderTarget(painted);
        renderer.render(easel, above);
        renderer.setRenderTarget(null);
      });
    },
    prepare(renderer) {
      renderer.setRenderTarget(painted); // a program that draws on the screen is another one
      const ready = renderer.compileAsync(easel, above);
      renderer.setRenderTarget(null);
      return ready;
    },
    cull(camera) {
      lamps.visible = air.day.value < 1;
      matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(matrix);
      shape.instanceCount = 0;
      tiles.forEach((box, i) => {
        if (frustum.intersectsBox(box))
          seen.setXY(shape.instanceCount++, i % TILES, Math.floor(i / TILES));
      });
      seen.needsUpdate = true;
    },
  };
}
