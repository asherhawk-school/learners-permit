import { describe, it, expect } from 'vitest';
import { buildMap } from '../src/world/mapData';
import { compileWorld } from '../src/world/world';

describe('world compile', () => {
  it('builds the town', () => {
    const t0 = performance.now();
    const { mb } = buildMap();
    const w = compileWorld(mb);
    const dt = performance.now() - t0;
    const conn = w.lanes.filter((l) => l.kind === 'connector').length;
    const dead = w.lanes.filter((l) => l.drivable && l.kind !== 'connector' && l.next.length === 0);
    console.log(`roads ${w.roads.length} junctions ${w.junctions.length} lanes ${w.lanes.length} connectors ${conn} crosswalks ${w.crosswalks.length} pedEdges ${w.pedEdges.length} obstacles ${w.obstacles.length} in ${dt.toFixed(0)}ms`);
    console.log('dead-end drivable lanes:', dead.length, dead.slice(0, 30).map((l) => `${l.road?.name}#${l.road?.id}/${l.kind}/item${l.item}@${l.pts[l.pts.length-1].x.toFixed(0)},${l.pts[l.pts.length-1].z.toFixed(0)}`).join('\n'));
    const noStart = w.lanes.filter((l) => l.drivable && l.kind !== 'connector' && l.prev.length === 0);
    console.log('no-entry drivable lanes:', noStart.length, noStart.slice(0, 30).map((l) => `${l.road?.name}#${l.road?.id}/${l.kind}@${l.pts[0].x.toFixed(0)},${l.pts[0].z.toFixed(0)}`).join('\n'));
    const short = w.roads.filter((r) => r.len < 5);
    console.log('short roads', short.map((r) => `${r.name} ${r.len.toFixed(1)}`));
    expect(w.roads.length).toBeGreaterThan(100);
  });
});
