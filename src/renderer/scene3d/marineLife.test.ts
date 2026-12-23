import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { activeRoadAt } from '../../engine/canyonNetwork';
import { MarineLifeSystem } from './marineLife';

describe('marine life', () => {
  it('scatters only nearby schools on boost or sonar, then returns them toward calm', () => {
    const life = new MarineLifeSystem(new THREE.Scene());
    const player = { x: 260, y: 20 };
    life.update(1, player, false, false, false);
    expect(life.getSchoolScatter(0)).toBe(0);
    life.update(1.1, player, true, false, false);
    const scattered = life.getSchoolScatter(0);
    expect(scattered).toBeGreaterThan(0.3);
    expect(life.getSchoolScatter(1)).toBe(0);
    life.update(2, player, false, false, false);
    expect(life.getSchoolScatter(0)).toBeLessThan(scattered);
    life.update(3, player, false, true, false);
    expect(life.getSchoolScatter(0)).toBeGreaterThan(scattered);
    life.dispose();
  });

  it('puffs ink on a near ping and only once per close headlight approach', () => {
    const life = new MarineLifeSystem(new THREE.Scene());
    const octopus = life.getOctopusPosition(0);
    const approach = { ...octopus, x: octopus.x - 10 };
    life.update(1, approach, false, false, false, false);
    expect(life.getOctopusInkAlpha(0)).toBe(0);
    life.update(1.1, approach, false, false, false);
    expect(life.getOctopusInkAlpha(0)).toBeGreaterThan(0.2);
    life.update(7, approach, false, false, false);
    expect(life.getOctopusInkAlpha(0)).toBe(0);
    life.update(7.1, approach, false, true, false);
    expect(life.getOctopusInkAlpha(0)).toBeGreaterThan(0.2);
    expect(life.getOctopusInkAlpha(1)).toBe(0);
    life.dispose();
  });

  it('perches each octopus along the water-facing side of a seamount', () => {
    const life = new MarineLifeSystem(new THREE.Scene());
    for (const index of [0, 1, 2]) {
      const { x, y } = life.getOctopusPosition(index);
      expect(activeRoadAt(x, y)?.side).toBe('SOUTH');
    }
    life.dispose();
  });

  it('keeps schools and ink static in reduced motion and releases shared resources once', () => {
    const scene = new THREE.Scene();
    const life = new MarineLifeSystem(scene);
    const schools: THREE.InstancedMesh[] = [];
    scene.traverse((object) => {
      if (object instanceof THREE.InstancedMesh && object.count === 45) schools.push(object);
    });
    expect(schools).toHaveLength(3);
    const school = schools[0]!;
    const geometry = vi.spyOn(school.geometry, 'dispose');
    const material = vi.spyOn(school.material as THREE.Material, 'dispose');
    life.update(1, { x: 260, y: 20 }, true, true, true);
    const first = school.instanceMatrix.array.slice();
    life.update(3, { x: 270, y: 25 }, true, true, true);
    expect(school.instanceMatrix.array).toEqual(first);
    expect(life.getSchoolScatter(0)).toBe(0);
    expect(life.getOctopusInkAlpha(0)).toBe(0);
    life.dispose();
    life.dispose();
    expect(scene.children).toHaveLength(0);
    expect(geometry).toHaveBeenCalledOnce();
    expect(material).toHaveBeenCalledOnce();
  });
});
