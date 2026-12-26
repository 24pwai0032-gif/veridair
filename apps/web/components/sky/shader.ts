export const VERTEX = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`;

/** The picture is this many windows tall, with the horizon this many windows from its top. */
export const SKY = { tall: 1.85, horizon: 0.75 };

/**
 * The sky over the valley, just after sunset or on a clear morning. The valley is drawn in front of
 * it (components/world), and whatever the haze takes away there shows this picture instead. `haze`
 * (0 to 1) is the measured dust and `sun` is how far the sun is from the middle, in window widths.
 */
export const FRAGMENT = `
precision highp float;
uniform vec2 size; uniform float time, haze, day, sun;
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
float cloud(vec2 p){ return fbm(p + 1.3 * vec2(fbm(p * .7 + 3.1), fbm(p * .7 + 8.7))); }
void main(){
  vec2 uv = gl_FragCoord.xy / size;
  float wide = size.x / size.y * ${SKY.tall.toFixed(2)};
  float above = uv.y * ${SKY.tall.toFixed(2)} - ${(SKY.tall - SKY.horizon).toFixed(2)}, up = max(above, 0.);
  // What is left of the sun, behind the hills. The far side of the sky is already night.
  float across = (uv.x - .57 - sun) * wide;
  vec2 off = vec2(across * .62, above * 1.45);
  float warm = exp(-3.2 * length(off)), near = exp(-9. * length(off));

  vec3 dusk = mix(vec3(.268,.262,.322), vec3(.098,.146,.206), smoothstep(0., .28, up));
  dusk = mix(dusk, vec3(.036,.060,.094), smoothstep(.16, .74, up));
  dusk += vec3(.50,.205,.050) * warm * warm * 1.2 + vec3(.30,.15,.06) * near;
  vec3 morning = mix(vec3(.905,.925,.920), vec3(.650,.780,.850), smoothstep(0., .46, up));
  morning = mix(morning, vec3(.420,.630,.765), smoothstep(.26, .95, up)) + vec3(.07,.04,.0) * warm;

  // A deck of clouds in true perspective: long bands at the horizon, wide shapes overhead.
  vec2 deck = vec2(across, 1.5) / (up + .055) * .34 + vec2(time * .010, time * -.014);
  float d = cloud(deck);
  float lit = clamp((d - cloud(deck + vec2(.04, .22))) * 3.8 + .40, 0., 1.);
  float cover = smoothstep(.36, .66, d) * smoothstep(.0, .12, up);
  vec3 duskCloud = mix(vec3(.034,.050,.074), vec3(.250,.285,.335), lit * lit * (.35 + .65 * smoothstep(.06, .42, up)));
  duskCloud += vec3(.98,.40,.12) * warm * warm * (.05 + 1.25 * lit * lit);
  vec3 dayCloud = mix(vec3(.715,.790,.830), vec3(.995,.995,.990), lit);
  vec3 color = mix(mix(dusk, duskCloud, cover * .90), mix(morning, dayCloud, cover * .90), day);

  // Dust dulls the sky from the ground up.
  float bank = .86 + .28 * noise(vec2(uv.x * 2.6 + time * .015, uv.y * 4.));
  float dust = haze * clamp(exp(-up * mix(9., 2.4, haze)) * bank, 0., 1.);
  vec3 dustColor = mix(vec3(.205,.172,.155) + vec3(.40,.170,.050) * warm, vec3(.855,.810,.735), day);
  color = mix(color, dustColor, dust * .78);

  // Below the horizon the same air goes on, darker towards your feet.
  color = mix(color, mix(vec3(.040,.054,.070), vec3(.775,.815,.815), day), smoothstep(0., -.30, above));
  color += (hash(gl_FragCoord.xy + fract(time)) - .5) * .012;
  gl_FragColor = vec4(color, 1.);
}`;
