/** A small made-up network: one sensor that reads high in damp air, beside its reference. */
export function networkCsv(days: number): string {
  const rows = ["timestamp,sensor,value,pollutant,unit,site,lat,lon,reference,temp_c,rh_pct"];
  const end = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  let seed = 7;
  const noise = () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return seed / 2_147_483_647 - 0.5;
  };
  for (let i = days * 24; i > 0; i--) {
    const at = new Date(end - i * 3_600_000);
    const hour = at.getUTCHours();
    const truth = 22 + 9 * Math.sin((hour / 12) * Math.PI) + 6 * Math.sin(i / 37) + 2 * noise();
    const damp = 60 + 25 * Math.sin(i / 53) + 4 * noise();
    const sensor = 1.3 * truth * (1 + Math.max(0, damp - 60) / 80) + 3 + 2 * noise();
    const temp = 20 + 8 * Math.sin(((hour - 9) / 12) * Math.PI);
    const place = "pm25,ug/m3,Test yard,34.01,71.54";
    const weather = `${temp.toFixed(1)},${damp.toFixed(1)}`;
    rows.push(`${at.toISOString()},Yard PM,${sensor.toFixed(2)},${place},false,${weather}`);
    rows.push(`${at.toISOString()},Yard reference,${truth.toFixed(2)},${place},true,${weather}`);
  }
  return rows.join("\n");
}
