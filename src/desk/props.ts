import * as CANNON from "cannon-es";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

export interface Prop {
  mesh: THREE.Object3D;
  shape: CANNON.Shape;
  mass: number;
  height: number;
}

function part(geometry: THREE.BufferGeometry, color: number, y = 0, roughness = 0.45): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness }));
  mesh.position.y = y;
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

export function stamp(): Prop {
  const mesh = new THREE.Group();
  const handle = new THREE.LatheGeometry(
    [[0, 0.95], [0.2, 0.93], [0.3, 0.78], [0.27, 0.6], [0.15, 0.4], [0.14, 0.1], [0.3, -0.12]].map(([x, y]) => new THREE.Vector2(x, y)).reverse(),
    24,
  );
  mesh.add(part(handle, 0xcf5546), part(new RoundedBoxGeometry(1.3, 0.34, 0.8, 4, 0.1), 0x1c3557, -0.3), part(new RoundedBoxGeometry(1.2, 0.14, 0.7, 2, 0.04), 0x7d2a20, -0.52));
  return { mesh, shape: new CANNON.Box(new CANNON.Vec3(0.65, 0.59, 0.4)), mass: 2.5, height: 0.6 };
}

export function pencil(): Prop {
  const mesh = new THREE.Group();
  const add = (geometry: THREE.BufferGeometry, color: number, x: number) => {
    geometry.rotateZ(-Math.PI / 2);
    const piece = part(geometry, color);
    piece.position.x = x;
    mesh.add(piece);
  };
  add(new THREE.CylinderGeometry(0.17, 0.17, 2.5, 6), 0xf0b93a, 0);
  add(new THREE.CylinderGeometry(0.05, 0.17, 0.4, 12), 0xf3dcb0, 1.45);
  add(new THREE.CylinderGeometry(0.005, 0.05, 0.13, 12), 0x14263d, 1.71);
  add(new THREE.CylinderGeometry(0.175, 0.175, 0.2, 16), 0xb9c4c0, -1.35);
  add(new THREE.CylinderGeometry(0.16, 0.165, 0.28, 16), 0xe58a7d, -1.58);
  return { mesh, shape: new CANNON.Box(new CANNON.Vec3(1.7, 0.16, 0.16)), mass: 0.8, height: 0.2 };
}

export function mug(): Prop {
  const mesh = new THREE.Group();
  const wall = [[0, -0.55], [0.5, -0.55], [0.58, -0.47], [0.6, 0.52], [0.56, 0.57], [0.5, 0.52], [0.48, -0.4], [0, -0.42]];
  const body = part(new THREE.LatheGeometry(wall.map(([x, y]) => new THREE.Vector2(x, y)), 36), 0xf3f6ee);
  const coffee = part(new THREE.CircleGeometry(0.49, 32).rotateX(-Math.PI / 2), 0x4a2c1c, 0.3, 0.2);
  const handle = part(new THREE.TorusGeometry(0.28, 0.085, 12, 24, Math.PI * 1.15).rotateZ(-Math.PI * 0.575), 0xf3f6ee);
  handle.position.x = 0.56;
  mesh.add(body, coffee, handle);
  return { mesh, shape: new CANNON.Cylinder(0.6, 0.55, 1.12, 14), mass: 2, height: 0.57 };
}

/** The ledger: a hardback pad whose page has the proportions of the window. */
export function book(width: number, height: number, page: THREE.Texture) {
  const mesh = new THREE.Group();
  const rim = 0.16;
  const top = 0.52;
  mesh.add(part(new RoundedBoxGeometry(width + rim * 2, 0.16, height + rim * 2, 3, 0.07), 0xb8402f, 0.08));
  // The page block, a few sheets fanned so the edge reads as paper.
  for (let i = 0; i < 5; i++) {
    const sheets = part(new THREE.BoxGeometry(width - (i % 2) * 0.03, 0.068, height - ((i + 1) % 2) * 0.03), i % 2 ? 0xdfe9d6 : 0xf6faf1, 0.19 + i * 0.07, 0.9);
    mesh.add(sheets);
  }
  // Cloth tape over the bound edge at the top.
  const tape = part(new RoundedBoxGeometry(width + rim * 2, 0.46, 0.2, 3, 0.07), 0xb8402f, 0.27);
  tape.position.z = -height / 2 - 0.09;
  mesh.add(tape);

  const plane = new THREE.PlaneGeometry(width, height).rotateX(-Math.PI / 2);
  const paper = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ map: page, toneMapped: false }));
  paper.position.y = top;
  // The page is unlit so it matches the screen exactly; this lets it still catch shadows.
  const shade = new THREE.Mesh(plane, new THREE.ShadowMaterial({ opacity: 0.32 }));
  shade.position.y = top + 0.004;
  shade.receiveShadow = true;
  mesh.add(paper, shade);
  return { mesh, top, rim, shade: shade.material, paper: paper.material };
}
