import * as CANNON from "cannon-es";
import * as THREE from "three";
import type { LedgerDocument } from "../vault/types";
import { boxToQuad, type Point } from "./homography";
import { paintDom } from "./paint-dom";
import { BALL_RADIUS, Paper, SHEET_HEIGHT, SHEET_WIDTH } from "./paper";
import { book, mug, pencil, stamp, type Prop } from "./props";
import { rustle, thump } from "./sound";

export interface DeskOptions {
  /** The live app, laid out at full size behind the scene. */
  app: HTMLElement;
  /** Where the scene's canvas and controls go. */
  stage: HTMLElement;
  openButton: HTMLButtonElement;
  hint: HTMLElement;
  receipts: LedgerDocument[];
  /** The ledger row a receipt belongs to, if it has one. */
  rowFor(receipt: LedgerDocument): HTMLElement | null;
}

interface Item {
  body: CANNON.Body;
  mesh: THREE.Object3D;
  paper: Paper | null;
  crumpleTo: number;
  held: boolean;
  /** Set once a person has let go of it, so receipts that merely fall on the book do not open it. */
  thrown: boolean;
}

const STEP = 1 / 60;
const DROP_SECONDS = 1.15;
const HOLD_HEIGHT = 1.7;
const HINT = `Throw them, ${matchMedia("(pointer: coarse)").matches ? "tap" : "click"} to crumple, or drop one on the book.`;

/** Runs the desk until someone opens the ledger. Resolves to the receipt they dropped on it, if any. */
export async function openDesk(options: DeskOptions): Promise<LedgerDocument | null> {
  await document.fonts.ready;
  for (;;) {
    const result = await runDesk(options);
    if (result !== "resized") return result;
  }
}

function seeded(seed: number) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

function runDesk({ app, stage, openButton, hint, receipts, rowFor }: DeskOptions): Promise<LedgerDocument | null | "resized"> {
  const random = seeded(20261222);
  const between = (low: number, high: number) => low + random() * (high - low);
  const aspect = innerWidth / innerHeight;
  const wide = aspect > 1;
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;

  // Throws when WebGL is missing or only emulated on the processor; the caller then skips the scene.
  const renderer = new THREE.WebGLRenderer({ antialias: true, failIfMajorPerformanceCaveat: true, powerPreference: "high-performance" });
  let pixelRatio = Math.min(devicePixelRatio, 1.75);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const canvas = renderer.domElement;
  canvas.setAttribute("aria-hidden", "true");
  stage.prepend(canvas);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(dark ? 0x1d4a37 : 0x3b8a66);

  // The page has the window's proportions, so the end of the camera drop is exactly the screen.
  const pageWidth = Math.sqrt(13 * aspect);
  const pageHeight = pageWidth / aspect;
  const scale = Math.min(2, 2048 / Math.max(innerWidth, innerHeight));
  const pageTexture = new THREE.CanvasTexture(paintDom(app, scale));
  pageTexture.colorSpace = THREE.SRGBColorSpace;
  pageTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const ledger = book(pageWidth, pageHeight, pageTexture);
  scene.add(ledger.mesh);

  // How much desk is in view, and where the camera stands to see it.
  const reach = wide ? { x: pageWidth / 2 + 3.4, z: pageHeight / 2 + 1.7 } : { x: pageWidth / 2 + 0.9, z: pageHeight / 2 + 2.3 };
  const camera = new THREE.PerspectiveCamera(32, aspect, 0.1, 80);
  const halfTan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const distance = Math.max(reach.z * 0.92, reach.x / aspect) / halfTan;
  const target = new THREE.Vector3(wide ? -1.5 : 0, 0, wide ? 0 : -1.2);
  const tilt = THREE.MathUtils.degToRad(wide ? 58 : 66);
  camera.position.set(target.x, Math.sin(tilt) * distance, target.z + Math.cos(tilt) * distance);
  camera.lookAt(target);
  camera.updateMatrixWorld();

  const desk = new THREE.Mesh(new THREE.PlaneGeometry(90, 90).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: dark ? 0x2f6b51 : 0x4fa37c, roughness: 1 }));
  desk.receiveShadow = true;
  scene.add(desk, new THREE.HemisphereLight(0xffffff, dark ? 0x173b2c : 0x6fae8e, dark ? 0.9 : 1.7));
  const lamp = new THREE.DirectionalLight(dark ? 0xffdfae : 0xfff4e0, dark ? 1.9 : 2.3);
  lamp.position.set(-7, 13, -4);
  lamp.castShadow = true;
  lamp.shadow.mapSize.set(2048, 2048);
  lamp.shadow.radius = 5;
  lamp.shadow.normalBias = 0.03;
  Object.assign(lamp.shadow.camera, { left: -11, right: 11, top: 9, bottom: -9, near: 1, far: 34 });
  scene.add(lamp);

  // Physics
  const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -22, 0), allowSleep: true });
  world.defaultContactMaterial.friction = 0.45;
  world.defaultContactMaterial.restitution = 0.3;
  const fixed = (shape: CANNON.Shape, x: number, y: number, z: number, turn?: [CANNON.Vec3, number]) => {
    const body = new CANNON.Body({ mass: 0, shape, position: new CANNON.Vec3(x, y, z) });
    if (turn) body.quaternion.setFromAxisAngle(...turn);
    world.addBody(body);
  };
  const up = new CANNON.Vec3(0, 1, 0);
  fixed(new CANNON.Plane(), 0, 0, 0, [new CANNON.Vec3(1, 0, 0), -Math.PI / 2]);
  fixed(new CANNON.Box(new CANNON.Vec3(pageWidth / 2 + ledger.rim, ledger.top / 2, pageHeight / 2 + ledger.rim)), 0, ledger.top / 2, 0);
  // Walls just inside the view, so nothing can be thrown out of reach.
  const deskAt = (x: number, y: number) => {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(x, y), camera);
    return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3())!;
  };
  // On wide windows the left wall also keeps white paper out from behind the white headline.
  const words = stage.querySelector(".desk-words")!.getBoundingClientRect();
  const wall = { left: deskAt(wide ? (words.right / innerWidth) * 2 - 1 : -0.94, -0.55).x, right: deskAt(wide ? 0.86 : 0.94, -0.55).x, back: deskAt(0, wide ? 0.93 : 0.45).z, front: deskAt(0, -0.95).z };
  fixed(new CANNON.Plane(), wall.left, 0, 0, [up, Math.PI / 2]);
  fixed(new CANNON.Plane(), wall.right, 0, 0, [up, -Math.PI / 2]);
  fixed(new CANNON.Plane(), 0, 0, wall.back, [up, 0]);
  fixed(new CANNON.Plane(), 0, 0, wall.front, [up, Math.PI]);

  const items: Item[] = [];
  const flatShape = () => new CANNON.Box(new CANNON.Vec3(SHEET_WIDTH / 2, 0.035, SHEET_HEIGHT / 2));
  const ballShape = () => new CANNON.Sphere(BALL_RADIUS * 0.92);

  function addItem(mesh: THREE.Object3D, shape: CANNON.Shape, mass: number, paper: Paper | null, x: number, y: number, z: number, turn?: number) {
    const body = new CANNON.Body({ mass, shape, position: new CANNON.Vec3(x, y, z), linearDamping: paper ? 0.25 : 0.1, angularDamping: paper ? 0.5 : 0.3, sleepSpeedLimit: 0.25, sleepTimeLimit: 0.4 });
    // Paper tumbles in; solid objects are set down upright.
    if (turn === undefined) body.quaternion.setFromEuler(between(-0.25, 0.25), between(-0.7, 0.7), between(-0.25, 0.25));
    else body.quaternion.setFromEuler(0, turn, 0);
    const item: Item = { body, mesh, paper, crumpleTo: paper?.crumple ?? 0, held: false, thrown: false };
    body.addEventListener("collide", (event: { contact: CANNON.ContactEquation }) => {
      const speed = Math.abs(event.contact.getImpactVelocityAlongNormal());
      if (speed < 2.5) return;
      if (paper) rustle(Math.min(1, speed / 14) * 0.6);
      else thump(Math.min(1, speed / 12));
    });
    world.addBody(body);
    scene.add(mesh);
    items.push(item);
  }

  // Everything drops in around the book.
  const spot = (index: number, count: number): [number, number] => {
    const angle = (index / count) * Math.PI * 2 + between(-0.15, 0.15);
    const x = Math.cos(angle) * (pageWidth / 2 + (wide ? 1.35 : 0.2)) + between(-0.3, 0.3);
    const z = Math.sin(angle) * (pageHeight / 2 + (wide ? 1.0 : 1.5)) + between(-0.2, 0.2);
    return [THREE.MathUtils.clamp(x, wall.left + 1, wall.right - 1), THREE.MathUtils.clamp(z, wall.back + 1, wall.front - 1)];
  };
  const shown = wide ? receipts : receipts.slice(-6);
  shown.forEach((receipt, i) => {
    const paper = new Paper(receipt, i % 3 === 1 ? 1 : 0, random);
    const [x, z] = spot(i, shown.length);
    addItem(paper.mesh, paper.crumple ? ballShape() : flatShape(), 0.5, paper, x, 2.5 + i * 0.5, z);
  });
  const right = pageWidth / 2 + ledger.rim;
  const front = pageHeight / 2 + ledger.rim;
  const props: [Prop, x: number, z: number, turn: number][] = wide
    ? [[stamp(), right + 0.85, 0.1, 0.35], [mug(), right - 0.7, -front - 0.75, -0.5], [pencil(), 0.4, front + 0.6, -0.14]]
    : [[stamp(), 0.5, front + 0.6, 0.2], [pencil(), 0, -front - 0.45, 0.12]];
  for (const [prop, x, z, turn] of props) addItem(prop.mesh, prop.shape, prop.mass, null, x, prop.height + 0.05, z, turn);

  // Grabbing
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const holdPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -HOLD_HEIGHT);
  const holdAt = new THREE.Vector3();
  let held: Item | null = null;
  let pressed = { x: 0, y: 0, at: 0 };

  function aim(event: PointerEvent) {
    pointer.set((event.clientX / innerWidth) * 2 - 1, 1 - (event.clientY / innerHeight) * 2);
    raycaster.setFromCamera(pointer, camera);
  }
  function itemUnder(event: PointerEvent): Item | null {
    aim(event);
    const hit = raycaster.intersectObjects(items.map((i) => i.mesh), true)[0];
    if (!hit) return null;
    return items.find((i) => { for (let o: THREE.Object3D | null = hit.object; o; o = o.parent) if (o === i.mesh) return true; return false; }) ?? null;
  }
  const overPage = (p: { x: number; z: number }) => Math.abs(p.x) < pageWidth / 2 && Math.abs(p.z) < pageHeight / 2;

  function crumple(item: Item) {
    if (!item.paper) return;
    item.crumpleTo = item.crumpleTo ? 0 : 1;
    item.body.removeShape(item.body.shapes[0]);
    item.body.addShape(item.crumpleTo ? ballShape() : flatShape());
    if (!item.crumpleTo) item.body.quaternion.setFromEuler(0, between(-0.6, 0.6), 0);
    item.body.position.y += 0.3;
    item.body.velocity.set(between(-1, 1), 6, between(-1, 1));
    item.body.angularVelocity.set(between(-5, 5) * item.crumpleTo, between(-2, 2), between(-5, 5) * item.crumpleTo);
    rustle(1);
  }

  const onDown = (event: PointerEvent) => {
    if (dropping) return finish();
    if (event.button !== 0) return;
    held = itemUnder(event);
    if (!held) return;
    canvas.setPointerCapture(event.pointerId);
    pressed = { x: event.clientX, y: event.clientY, at: performance.now() };
    held.held = true;
    raycaster.ray.intersectPlane(holdPlane, holdAt);
    canvas.style.cursor = "grabbing";
    wake();
  };
  const onMove = (event: PointerEvent) => {
    if (dropping) return;
    if (!held) {
      if (event.pointerType === "mouse") canvas.style.cursor = itemUnder(event) ? "grab" : "";
      return;
    }
    aim(event);
    raycaster.ray.intersectPlane(holdPlane, holdAt);
    hint.textContent = held.paper && overPage(holdAt) ? "Let go to open the ledger." : HINT;
  };
  const onUp = (event: PointerEvent) => {
    if (!held) return;
    const item = held;
    held = null;
    item.held = false;
    canvas.style.cursor = "";
    hint.textContent = HINT;
    const still = Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 6 && performance.now() - pressed.at < 300;
    if (still) return crumple(item);
    item.thrown = true;
    const speed = item.body.velocity.length();
    if (speed > 22) item.body.velocity.scale(22 / speed, item.body.velocity);
    // A hard throw spins.
    item.body.angularVelocity.set(item.body.velocity.z * 0.4, between(-3, 3), -item.body.velocity.x * 0.4);
  };

  // The camera drop
  let dropping: { at: number; receipt: Item | null; from: THREE.Vector3; turn: THREE.Quaternion; row: THREE.Vector3 | null } | null = null;
  const above = camera.clone();
  above.position.set(0, ledger.top + pageHeight / 2 / halfTan, 0);
  above.up.set(0, 0, -1);
  above.lookAt(0, 0, 0);

  function drop(item: Item | null) {
    if (dropping) return;
    let row: THREE.Vector3 | null = null;
    const element = item?.paper ? rowFor(item.paper.document) : null;
    if (element) {
      element.scrollIntoView({ block: "center" });
      pageTexture.image = paintDom(app, scale);
      pageTexture.needsUpdate = true;
      const box = element.getBoundingClientRect();
      row = new THREE.Vector3(((box.left + box.width / 2) / innerWidth - 0.5) * pageWidth, ledger.top + 0.05, ((box.top + box.height / 2) / innerHeight - 0.5) * pageHeight);
    }
    held = null;
    dropping = { at: performance.now(), receipt: item, from: camera.position.clone(), turn: camera.quaternion.clone(), row };
    stage.classList.add("leaving");
    // Clear the page, so nothing sits between the camera and the ledger.
    for (const other of items) {
      if (other === item || !overPage(other.body.position)) continue;
      const side = Math.sign(other.body.position.x) || 1;
      other.body.wakeUp();
      other.body.velocity.set(side * 16, 5, 0);
    }
    if (item?.paper) {
      item.crumpleTo = 0;
      world.removeBody(item.body);
      rustle(1);
    }
    thump(0.7);
    wake();
  }

  function moveCamera(progress: number) {
    const { from, turn } = dropping!;
    const eased = progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2;
    camera.position.lerpVectors(from, above.position, eased);
    camera.quaternion.slerpQuaternions(turn, above.quaternion, eased);
    camera.updateMatrixWorld();
    ledger.shade.opacity = 0.32 * (1 - eased);

    // The live app rides on the page and takes over from its painted copy.
    const corner = (x: number, z: number): Point => {
      const p = new THREE.Vector3((x * pageWidth) / 2, ledger.top, (z * pageHeight) / 2).project(camera);
      return [((p.x + 1) / 2) * innerWidth, ((1 - p.y) / 2) * innerHeight];
    };
    app.style.transform = boxToQuad(innerWidth, innerHeight, [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)]);
    app.style.opacity = String(THREE.MathUtils.smoothstep(progress, 0.6, 0.92));
  }

  // Frames. Rendering stops once everything has come to rest.
  let frame = 0;
  let last = 0;
  let owed = 0;
  let slowFrames = 0;
  let done: (result: LedgerDocument | null | "resized") => void;

  function wake() {
    if (frame) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }

  function tick(now: number) {
    frame = 0;
    const elapsed = Math.min(0.05, (now - last) / 1000);
    // Drop to fewer pixels when the graphics card cannot keep up.
    slowFrames = now - last > 24 ? slowFrames + 1 : Math.max(0, slowFrames - 1);
    if (slowFrames > 25 && pixelRatio > 1) {
      pixelRatio = Math.max(1, pixelRatio * 0.75);
      renderer.setPixelRatio(pixelRatio);
      slowFrames = 0;
    }
    last = now;

    if (held) {
      held.body.wakeUp();
      const { position, velocity, angularVelocity } = held.body;
      velocity.set((holdAt.x - position.x) * 16, (HOLD_HEIGHT - position.y) * 16, (holdAt.z - position.z) * 16);
      angularVelocity.scale(0.86, angularVelocity);
    }
    for (owed += elapsed; owed >= STEP; owed -= STEP) world.step(STEP);

    let busy = held !== null || dropping !== null;
    for (const item of items) {
      if (item.paper && item.paper.crumple !== item.crumpleTo) {
        const change = elapsed * 5;
        item.paper.crumple = item.crumpleTo ? Math.min(1, item.paper.crumple + change) : Math.max(0, item.paper.crumple - change);
        busy = true;
      }
      item.paper?.update();
      if (dropping?.receipt === item) continue;
      item.mesh.position.copy(item.body.position);
      item.mesh.quaternion.copy(item.body.quaternion);
      if (item.body.sleepState !== CANNON.Body.SLEEPING) busy = true;
      if (!dropping && item.thrown && item.paper && !item.held && overPage(item.body.position) && item.body.position.y < ledger.top + 0.6 && Math.abs(item.body.velocity.y) < 6) drop(item);
    }

    if (dropping) {
      const progress = Math.min(1, (now - dropping.at) / 1000 / DROP_SECONDS);
      if (dropping.receipt?.paper) settle(dropping.receipt, progress);
      moveCamera(progress);
      if (progress === 1) return finish();
    }
    renderer.render(scene, camera);
    if (busy) wake();
  }

  const flat = new THREE.Quaternion();
  /** The dropped receipt flattens and sinks into its own row. */
  function settle(item: Item, progress: number) {
    const pull = Math.min(1, progress * 2.2);
    const { row } = dropping!;
    item.mesh.position.lerp(row ?? new THREE.Vector3(item.mesh.position.x, ledger.top + 0.05, item.mesh.position.z), 0.16);
    item.mesh.quaternion.slerp(flat, 0.2);
    item.mesh.scale.setScalar(Math.max(0.001, 1 - pull ** 3));
  }

  const onKey = (event: KeyboardEvent) => { if (dropping && !event.repeat) { event.preventDefault(); finish(); } };
  const onOpen = () => drop(null);
  let resizing = 0;
  const onResize = () => {
    clearTimeout(resizing);
    resizing = window.setTimeout(() => close("resized"), 200);
  };
  const onLost = (event: Event) => { event.preventDefault(); close(null); };

  function finish() {
    close(dropping?.receipt?.paper?.document ?? null);
  }

  function close(result: LedgerDocument | null | "resized") {
    cancelAnimationFrame(frame);
    clearTimeout(resizing);
    frame = -1;
    removeEventListener("resize", onResize);
    removeEventListener("keydown", onKey, true);
    openButton.removeEventListener("click", onOpen);
    app.style.transform = app.style.opacity = "";
    stage.classList.remove("leaving");
    canvas.remove();
    for (const item of items) item.paper?.dispose();
    scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      object.geometry.dispose();
      (object.material as THREE.Material).dispose();
    });
    pageTexture.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    done(result);
  }

  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onUp);
  canvas.addEventListener("webglcontextlost", onLost, { once: true });
  addEventListener("resize", onResize);
  addEventListener("keydown", onKey, true);
  openButton.addEventListener("click", onOpen);
  hint.textContent = HINT;
  wake();
  return new Promise((resolve) => (done = resolve));
}
