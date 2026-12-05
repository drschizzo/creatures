import * as THREE from 'three';

/**
 * Photo-studio environment for image-based lighting, modelled on the film's look: a large soft
 * box above and in front (broad, soft highlights and a smooth top-to-bottom falloff), a strip
 * light behind for the rims, a light-grey cyclorama and a darker floor. Rendered once into a
 * PMREM, so every material gets soft area lighting and matching reflections.
 */
export function buildStudio(renderer: THREE.WebGLRenderer, opts: { softbox: number; strip: number; walls: THREE.Color }) {
  const scene = new THREE.Scene();
  const mat = (c: THREE.Color | number, i = 1) => new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(i), side: THREE.BackSide });

  // Cyclorama: a sphere graded from light (top) to dark (bottom).
  const dome = new THREE.SphereGeometry(20, 48, 24);
  const col: number[] = [];
  const p = dome.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i) / 20;
    const k = THREE.MathUtils.smoothstep(y, -0.6, 0.8);
    const c = opts.walls.clone().multiplyScalar(0.12 + 0.55 * k);
    col.push(c.r, c.g, c.b);
  }
  dome.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  scene.add(new THREE.Mesh(dome, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));

  const panel = (w: number, h: number, intensity: number, pos: THREE.Vector3, tint = 0xffffff) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat(tint, intensity));
    m.material.side = THREE.DoubleSide;
    m.position.copy(pos);
    m.lookAt(0, 0, 0);
    scene.add(m);
  };
  // Key softbox: big, above and slightly left in front.
  panel(14, 10, opts.softbox, new THREE.Vector3(-4, 11, 6), 0xfff3e6);
  // Front fill card, dimmer.
  panel(16, 6, opts.softbox * 0.18, new THREE.Vector3(2, 1, 14), 0xf4f6ff);
  // Back strip for rim light.
  panel(3, 14, opts.strip, new THREE.Vector3(7, 4, -10));
  panel(3, 14, opts.strip * 0.6, new THREE.Vector3(-8, 3, -9));

  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(scene, 0.02);
  pmrem.dispose();
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
  });
  return rt.texture;
}
