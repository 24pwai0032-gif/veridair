/** Without a graphics card every frame is drawn by the processor, so scenes stay still there. */
export function isSoftware(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  return /swiftshader|llvmpipe|software|basic render/i.test(name);
}

/** Starting WebGL slows everything else down for a moment, so let the page finish loading first. */
export async function loaded() {
  if (document.readyState !== "complete")
    await new Promise((done) => addEventListener("load", done, { once: true }));
  await idle();
}

/** Wait for a program to compile without holding up the page, where the browser can say when. */
export async function compiled(gl: WebGLRenderingContext, program: WebGLProgram) {
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  while (
    parallel &&
    !gl.isContextLost() &&
    !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)
  )
    await new Promise((done) => setTimeout(done, 16));
  return Boolean(gl.getProgramParameter(program, gl.LINK_STATUS));
}

/** Once the graphics card is done with what it was sent. A scene's first picture takes a moment. */
export async function finished(gl: WebGL2RenderingContext) {
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  const late = performance.now() + 3000;
  while (
    fence &&
    !gl.isContextLost() &&
    gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED &&
    performance.now() < late
  )
    await new Promise((done) => setTimeout(done, 16));
  gl.deleteSync(fence);
}

export const prefersStill = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Let clicks, keys and the first paint go before heavy set-up. */
export const idle = () =>
  new Promise<void>((done) => {
    if ("requestIdleCallback" in window) requestIdleCallback(() => done(), { timeout: 2000 });
    else setTimeout(done, 50);
  });

/**
 * Once the screen shows what a click changed, with time for another click. Without a graphics card
 * a drawing holds up both. The second frame starts only when the first is ready to show.
 */
export const quiet = () =>
  new Promise<void>((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 400))),
  );

/** Called by the sky once its worker has opened WebGL, or can't. */
export let wake = () => {};
const awake = new Promise<void>((done) => (wake = done));

/**
 * When a 3D view or a map may start. The first WebGL context on a page is the slow one, and the sky
 * opens it off the page's thread, so everything else waits for that, but never for long.
 */
export async function graphicsReady() {
  await Promise.race([awake, new Promise((done) => setTimeout(done, 3000))]);
  await idle();
}
