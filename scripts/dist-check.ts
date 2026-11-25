// 距離計算の検証(松山城を仮の現在地とする)
import { haversineKm, fmtKm } from '../src/lib/distance.ts';
import { loadPointsForCheck } from './load-points.ts';
import assert from 'node:assert/strict';
assert.equal(haversineKm({ lat: 0, lon: 0 }, { lat: 0, lon: 0 }), 0);
assert(Math.abs(haversineKm({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }) - 111.195) < 0.01);
assert.equal(fmtKm(12.34), '12.3 km');
assert.equal(fmtKm(123.4), '123 km');

const here = { lat: 33.8417, lon: 132.7656 }; // 松山
for (const p of loadPointsForCheck()) {
  const km = haversineKm(here, p);
  console.log(`${p.name}: ${fmtKm(km)} (${km.toFixed(1)} km)`);
}
