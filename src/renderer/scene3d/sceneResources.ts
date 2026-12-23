import * as THREE from 'three';

const pendingRelease = new WeakMap<HTMLCanvasElement, () => void>();

export function scheduleContextRelease(canvas: HTMLCanvasElement, release: (() => void) | null): void {
  if (!release) {
    pendingRelease.delete(canvas);
    return;
  }
  pendingRelease.set(canvas, release);
  queueMicrotask(() => {
    if (pendingRelease.get(canvas) !== release) return;
    pendingRelease.delete(canvas);
    release();
  });
}

export function disposeSceneGraph(root: THREE.Object3D, ownedTextures: readonly THREE.Texture[] = []): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set(ownedTextures);
  root.traverse(object => {
    if (object instanceof THREE.InstancedMesh) object.dispose();
    if (!(object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points)) return;
    geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
  });
  for (const material of materials) {
    for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
    if (material instanceof THREE.ShaderMaterial) {
      for (const uniform of Object.values(material.uniforms)) if (uniform.value instanceof THREE.Texture) textures.add(uniform.value);
    }
    material.dispose();
  }
  for (const geometry of geometries) geometry.dispose();
  for (const texture of textures) texture.dispose();
  root.clear();
}
