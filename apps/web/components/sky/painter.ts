/**
 * Draws the sky, inside a worker. The first WebGL context starts the graphics driver, which takes
 * from 300 ms to over a second, and every question to the driver waits its turn. None of that
 * belongs on the page's thread.
 */
import { compiled, isSoftware } from "@/lib/graphics";
import { FRAGMENT, SKY, VERTEX } from "./shader";

type Look = {
  haze: number;
  day: number;
  /** How far the evening sun is from the middle, in window widths. */
  sun: number;
  /** The size of the window. */
  width: number;
  height: number;
  /** Whether the clouds stand still, because panels lie over them or nobody can see them. */
  rest: boolean;
};
/** The first message brings the canvas. Later ones bring only what changed. */
export type ToPainter = Partial<Look> & { canvas?: OffscreenCanvas; still?: boolean };
/** What became of the sky, and whether the processor had to draw it. */
export type FromPainter = { sky: "drawn" | "impossible" | "lost"; software: boolean };

const FRAME_MS = 50; // clouds are slow, so 20 frames a second is plenty
const STILL_AT = 40; // the moment shown when nothing may move
const SETTLED = 80; // frames until the dust has reached its level
const want: Look = { haze: 0, day: 0, sun: 0, width: 1, height: 1, rest: false };
let changed = () => {};

const tell = (sky: FromPainter["sky"], software = false) =>
  postMessage({ sky, software } satisfies FromPainter);

addEventListener("message", ({ data }: MessageEvent<ToPainter>) => {
  const { canvas, still = false, ...look } = data;
  Object.assign(want, look);
  if (canvas) void start(canvas, still);
  else changed();
});

async function start(canvas: OffscreenCanvas, reduced: boolean) {
  const gl = canvas.getContext("webgl", { antialias: false, alpha: false, depth: false });
  if (!gl) return tell("impossible");
  canvas.addEventListener("webglcontextlost", () => tell("lost"));
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!(await compiled(gl, program))) return tell("impossible");
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, "p");
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  const at = (name: string) => gl.getUniformLocation(program, name);
  const [size, time, haze, day] = [at("size"), at("time"), at("haze"), at("day")];
  const sun = at("sun");

  const software = isSoftware(gl);
  const still = reduced || software;
  const shown = { haze: want.haze, day: want.day };
  const draw = (seconds: number) => {
    // Clouds have no fine detail, so a small picture stretched over the screen looks the same.
    const width = Math.round(Math.min(still ? 320 : 720, want.width));
    const height = Math.round((width * want.height * SKY.tall) / want.width);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    gl.uniform2f(size, width, height);
    gl.uniform1f(time, seconds);
    gl.uniform1f(haze, shown.haze);
    gl.uniform1f(day, shown.day);
    gl.uniform1f(sun, want.sun);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  if (still) {
    const show = () => {
      Object.assign(shown, { haze: want.haze, day: want.day });
      draw(STILL_AT);
    };
    // Several changes that arrive together need only one drawing.
    let later: ReturnType<typeof setTimeout> | undefined;
    changed = () => {
      later ??= setTimeout(() => {
        later = undefined;
        show();
        tell("drawn", software);
      }, 100);
    };
    show();
  } else {
    let timer: ReturnType<typeof setInterval> | undefined;
    let seconds = STILL_AT;
    let calm = 0; // frames without a change
    const step = () => {
      if (want.rest) calm++;
      else [calm, seconds] = [0, seconds + FRAME_MS / 1000];
      shown.haze += (want.haze - shown.haze) * 0.05;
      shown.day += (want.day - shown.day) * 0.25;
      draw(seconds);
      if (calm < SETTLED) return;
      clearInterval(timer);
      timer = undefined;
    };
    changed = () => {
      calm = 0;
      timer ??= setInterval(step, FRAME_MS);
    };
    step();
    changed();
  }
  tell("drawn", software);
}
