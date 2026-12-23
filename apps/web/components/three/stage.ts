import { type Camera, PerspectiveCamera, Scene, WebGLRenderer } from "three";
import { idle, isSoftware, prefersStill, quiet } from "@/lib/graphics";

export type Stage = {
  scene: Scene;
  camera: PerspectiveCamera;
  /** True when the scene only moves if asked to. */
  still: boolean;
  /** Prepare the scene in the background, then draw it. Call once, when everything is in it. */
  start: () => void;
  /** Draw again, at once or when there is time. Needed only when the scene is still. */
  refresh: (now?: boolean) => void;
  dispose: () => void;
};

type Options = {
  fov: number;
  /** Called before each frame with the seconds passed. Still scenes always get the same moment. */
  onFrame: (seconds: number, camera: Camera, size: { width: number; height: number }) => void;
  onResize?: (camera: PerspectiveCamera, width: number, height: number) => void;
  /** Called once, after the first frame. */
  onDrawn?: () => void;
};

/** A transparent 3D canvas that draws only while it can be seen. Null when there is no WebGL. */
export function createStage(
  box: HTMLElement,
  { fov, onFrame, onResize, onDrawn }: Options,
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
  renderer.setPixelRatio(software ? 0.75 : Math.min(devicePixelRatio, 1.75));
  renderer.domElement.setAttribute("aria-hidden", "true");
  renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
  box.prepend(renderer.domElement);

  const scene = new Scene();
  const camera = new PerspectiveCamera(fov, 1, 0.1, 80);
  const size = { width: 1, height: 1 };
  let frame = 0;
  let visible = true;
  let gone = false;
  let drawn = false;
  let fits = true;
  let compiling: Promise<unknown> = Promise.resolve();
  let later: Promise<void> | undefined;
  const fit = () => {
    fits = true;
    renderer.setSize(size.width, size.height, false);
    camera.aspect = size.width / size.height;
    onResize?.(camera, size.width, size.height);
    camera.updateProjectionMatrix();
  };
  const draw = (now: number) => {
    if (!fits) fit();
    onFrame(still ? 12 : 12 + now / 1000, camera, size);
    renderer.render(scene, camera);
    if (!drawn) onDrawn?.();
    drawn = true;
  };
  const loop = (now: number) => {
    draw(now);
    frame = requestAnimationFrame(loop);
  };
  const refresh = () => {
    cancelAnimationFrame(frame);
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
    start() {
      compiling = (async () => {
        await idle();
        if (gone) return;
        await renderer.compileAsync(scene, camera);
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
      later ??= quiet().then(() => {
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
