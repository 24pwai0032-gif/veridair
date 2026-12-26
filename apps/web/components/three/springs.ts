/** A critically damped spring: numbers start and stop softly, also when their goal changes. */
export function springs<K extends string>(now: Record<K, number>, seconds: number) {
  const speed = Object.fromEntries(Object.keys(now).map((k) => [k, 0])) as Record<K, number>;
  /** Moves everything towards its goal. False once nothing moves any more. */
  return (goal: Record<K, number>, passed: number) => {
    let moving = false;
    const x = (2 / seconds) * passed;
    const fade = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    for (const key of Object.keys(now) as K[]) {
      const gap = now[key] - goal[key];
      if (passed && Math.abs(gap) + Math.abs(speed[key]) > 0.0005) {
        const step = (speed[key] + (2 / seconds) * gap) * passed;
        speed[key] = (speed[key] - (2 / seconds) * step) * fade;
        now[key] = goal[key] + (gap + step) * fade;
        moving = true;
      } else {
        speed[key] = 0;
        now[key] = goal[key];
      }
    }
    return moving;
  };
}
