import {
  type InstancedBufferGeometry,
  type Mesh,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
} from "three";
import { finished, idle, isSoftware, prefersStill, quiet } from "@/lib/graphics";

export type Stage = {
  scene: Scene;
  camera: PerspectiveCamera;
  /** True when the scene only moves if asked to. */
  still: boolean;
  /** True without a graphics card, when the processor has to draw. */
  software: boolean;
  /** The canvas's own pixels for each pixel of the page. */
  scale: number;
  /** Prepare the scene in the background, then draw it. Call once, when everything is in it. */
  start: () => void;
  /** Draw again, at once or when there is time. Needed only while the scene rests. */
  refresh: (now?: boolean) => void;
  dispose: () => void;
};

/** When the next frame is due: at once, after some milliseconds, or only when asked for. */
export type Next = "now" | number | "rest";

type Options = {
  fov: number;
  /** How far the camera sees. */
  reach?: number;
  /** The most pixels for each point of the page. Large pictures need fewer. */
  sharp?: number;
  /** Called before each frame with the seconds passed. Still scenes always get the same moment. */
  onFrame: (
    seconds: number,
    camera: PerspectiveCamera,
    size: { width: number; height: number },
  ) => Next;
  /** What has to be done before the next drawing, such as painting a texture, in short steps. */
  jobs?: (renderer: WebGLRenderer) => (() => void)[];
  /** Gets the programs of the jobs ready in the background, as the stage does for the scene. */
  prepare?: (renderer: WebGLRenderer) => Promise<unknown>;
  /** Draws the scene, for anything that takes more than one look at it. */
  render?: (renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera) => void;
  /** Called once, when the first frame can be seen. */
  onDrawn?: () => void;
};

/** A transparent 3D canvas that draws only while it can be seen. Null when there is no WebGL. */
export function createStage(
  box: HTMLElement,
  { fov, reach = 80, sharp = 2, onFrame, jobs = () => [], prepare, render, onDrawn }: Options,
): Stage | null {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  } catch {
    return null;
  }
  // Asking for errors makes the browser finish compiling at once, which holds up the page.
  renderer.debug.checkShaderErrors = process.env.NODE_ENV !== "production";
  const software = isSoftware(renderer.getContext());
  const still = software || prefersStill();
  renderer.setPixelRatio(software ? 0.75 : Math.min(devicePixelRatio, sharp));
  renderer.domElement.setAttribute("aria-hidden", "true");
  renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
  box.prepend(renderer.domElement);

  const scene = new Scene();
  const camera = new PerspectiveCamera(fov, 1, 0.1, reach);
  const size = { width: 1, height: 1 };
  let frame = 0;
  let visible = true;
  let gone = false;
  let drawn = false;
  let fits = true;
  let last = 0;
  let gap = 0;
  let compiling: Promise<unknown> = Promise.resolve();
  let later: Promise<void> | undefined;

  /**
   * While the processor draws, nothing else reaches the screen. So whatever takes it long is done
   * step by step, and a click waits for one of them at most.
   */
  const inSteps = async (steps: (() => void)[]) => {
    for (const step of steps) {
      if (gone) return;
      step();
      await finished(renderer.getContext() as WebGL2RenderingContext);
    }
  };
  /** Only drawing makes a program ready, but a single pixel of each part is enough. */
  const tryouts = () => {
    const parts: Mesh[] = [];
    scene.traverse((part) => "material" in part && parts.push(part as Mesh));
    return parts.map((part) => () => {
      const shape = part.geometry as InstancedBufferGeometry;
      const { visible } = part;
      const { instanceCount } = shape;
      part.visible = true;
      if (instanceCount === 0) shape.instanceCount = 1;
      part.layers.enable(1);
      camera.layers.set(1);
      renderer.setScissorTest(true);
      renderer.setScissor(0, 0, 1, 1);
      renderer.render(scene, camera);
      renderer.setScissorTest(false);
      camera.layers.set(0);
      part.layers.disable(1);
      if (instanceCount === 0) shape.instanceCount = 0;
      part.visible = visible;
    });
  };

  const draw = (now: number) => {
    if (!fits) {
      fits = true;
      renderer.setSize(size.width, size.height, false);
      camera.aspect = size.width / size.height;
      camera.updateProjectionMatrix();
    }
    const next = onFrame(still ? 12 : 12 + now / 1000, camera, size);
    for (const job of jobs(renderer)) job();
    if (render) render(renderer, scene, camera);
    else renderer.render(scene, camera);
    if (!drawn)
      void finished(renderer.getContext() as WebGL2RenderingContext).then(
        () => !gone && onDrawn?.(),
      );
    drawn = true;
    return next;
  };
  const loop = (now: number) => {
    frame = requestAnimationFrame(loop);
    if (now - last < gap) return;
    last = now;
    const next = draw(now);
    if (next === "rest") cancelAnimationFrame(frame);
    // A little less than asked, because frames come only when the screen is ready for one.
    gap = typeof next === "number" ? next - 6 : 0;
  };
  const refresh = () => {
    cancelAnimationFrame(frame);
    gap = 0;
    if (visible && !document.hidden) frame = requestAnimationFrame(still ? draw : loop);
  };
  const resized = new ResizeObserver(() => {
    size.width = box.clientWidth || 1;
    size.height = box.clientHeight || 1;
    fits = false; // resizing empties the canvas, so that waits for the drawing that fills it again
    refresh();
    // Also out of sight, or a full-page screenshot can leave the old picture there, stretched.
    if (!visible) frame = requestAnimationFrame(draw);
  });
  const seen = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? true;
    refresh();
  });

  return {
    scene,
    camera,
    still,
    software,
    scale: renderer.getPixelRatio(),
    start() {
      compiling = (async () => {
        await idle();
        if (gone) return;
        if (software) await inSteps([...jobs(renderer), ...tryouts()]);
        else await Promise.all([renderer.compileAsync(scene, camera), prepare?.(renderer)]);
        if (gone) return;
        resized.observe(box);
        seen.observe(box);
        document.addEventListener("visibilitychange", refresh);
        renderer.domElement.addEventListener("webglcontextrestored", refresh);
      })();
    },
    refresh(now) {
      if (!drawn) return;
      if (now || !software) return refresh();
      later ??= quiet()
        .then(() => inSteps(visible ? jobs(renderer) : []))
        .then(() => {
          later = undefined;
          if (!gone) refresh();
        });
    },
    dispose() {
      gone = true;
      cancelAnimationFrame(frame);
      resized.disconnect();
      seen.disconnect();
      document.removeEventListener("visibilitychange", refresh);
      renderer.domElement.remove();
      // Three.js keeps asking about shaders that are still compiling, so nothing may be thrown away
      // before they finish. Then losing the context frees everything at once. The next page matters
      // more than tidying up after this one, so this also waits for a quiet moment.
      void compiling
        .catch(() => {})
        .then(idle)
        .then(() => {
          renderer.dispose();
          renderer.forceContextLoss();
        });
    },
  };
}
