export const VERTEX = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`;

/**
 * A cloud deck seen in perspective, so it recedes to the horizon. `haze` (0 to 1) is the measured
 * dust: it rises from the ground, dulls the sky and hides the distance, as it does outside.
 */
export const FRAGMENT = `
precision highp float;
uniform vec2 size; uniform float time, haze, day;
float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1,0)), f.x), mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y);
}
float fbm(vec2 p){
  float sum = 0., amp = .5;
  for (int i = 0; i < 5; i++){ sum += amp * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; amp *= .5; }
  return sum;
}
float cloud(vec2 p){ return fbm(p + 1.5 * vec2(fbm(p * .6 + 3.1), fbm(p * .6 + 8.7))); }
void main(){
  vec2 uv = gl_FragCoord.xy / size;
  float wide = size.x / size.y;
  float up = uv.y * .8 + .22;
  vec2 ground = vec2((uv.x - .5) * wide / up, 1. / up) * 1.75;
  ground += vec2(time * .010, time * .016);
  float d = cloud(ground);
  float lit = clamp((d - cloud(ground + vec2(.13, -.20))) * 3.6 + .40, 0., 1.);
  float cover = smoothstep(.34, .70, d);

  float low = exp(-uv.y * 4.2);
  float sun = exp(-3.2 * length((uv - vec2(.74, .10)) * vec2(wide * .62, 1.7)));
  vec3 nightSky = mix(vec3(.075,.118,.137), vec3(.20,.275,.29), low);
  nightSky += vec3(.40,.19,.08) * sun;
  vec3 nightCloud = mix(vec3(.040,.062,.073), vec3(.330,.392,.405), lit);
  nightCloud += vec3(.42,.19,.07) * sun * (.25 + lit);
  vec3 daySky = mix(vec3(.66,.78,.83), vec3(.89,.93,.93), low) + vec3(.10,.05,.0) * sun;
  vec3 dayCloud = mix(vec3(.74,.81,.84), vec3(.98,.99,.99), lit);
  vec3 color = mix(mix(nightSky, nightCloud, cover), mix(daySky, dayCloud, cover), day);

  float bank = noise(vec2(uv.x * 3. + time * .02, uv.y * 5. - time * .006));
  float dust = haze * clamp(exp(-uv.y * mix(4.5, 1.1, haze)) * (.72 + .5 * bank), 0., 1.);
  vec3 dustColor = mix(vec3(.270,.212,.160), vec3(.86,.79,.69), day);
  color = mix(color, dustColor + .13 * vec3(1.,.55,.25) * sun * (1. - day), dust * .82);
  // White text has to stay readable over the brightest cloud.
  float bright = dot(color, vec3(.3, .59, .11));
  color *= mix(min(1., (.24 + .28 * max(bright - .24, 0.)) / max(bright, .24)), 1., day);
  color += (hash(gl_FragCoord.xy + fract(time)) - .5) * .012;
  gl_FragColor = vec4(color, 1.);
}`;
