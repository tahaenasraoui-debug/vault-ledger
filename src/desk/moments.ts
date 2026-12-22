import * as THREE from "three";
import type { LedgerDocument } from "../vault/types";
import { paintDom } from "./paint-dom";
import { Paper } from "./paper";
import { stamp as stampProp } from "./props";
import { rustle, thump } from "./sound";

/**
 * Short 3D moments played over the working ledger. They sit on a canvas that ignores the pointer
 * and start only after the change is saved, so nothing ever waits for one.
 */
export interface Moments {
  /** A crumpled receipt flies in, flattens, and slides into the place `target` gives. */
  add(document: LedgerDocument, target: () => DOMRect | null, onLanded: () => void): void;
  /** The stamp comes down on the middle of the box. */
  stamp(box: DOMRect, onContact: () => void): void;
  /** The element, as it looks now, crumples and is tossed. Remove it right after calling this. */
  crumple(element: HTMLElement, document: LedgerDocument): void;
}

interface Actor {
  mesh: THREE.Object3D;
  /** Set on its first frame, so time the page spends updating the ledger is not lost from it. */
  start: number | null;
  seconds: number;
  /** `t` is in seconds. */
  move(t: number): void;
  end(): void;
}

const CAMERA_DISTANCE = 2400;
/** How far up the screen something moves for each pixel it is lifted off it. */
const LEAN = 0.55;
/** The angle of the stamp, shared with the mark it leaves in styles.css. */
const STAMP_ANGLE = THREE.MathUtils.degToRad(8);

const part = (t: number, from: number, to: number) => THREE.MathUtils.clamp((t - from) / (to - from), 0, 1);
const easeOut = (x: number) => 1 - (1 - x) ** 3;
const easeInOut = (x: number) => x * x * (3 - 2 * x);
const mix = THREE.MathUtils.lerp;

/** Throws when WebGL is missing or only emulated on the processor. */
export function createMoments(): Moments {
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, failIfMajorPerformanceCaveat: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const canvas = renderer.domElement;
  canvas.className = "moments";
  canvas.setAttribute("aria-hidden", "true");
  canvas.hidden = true;
  document.body.append(canvas);

  // One unit is one CSS pixel, and z = 0 is the surface of the screen.
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  camera.position.z = CAMERA_DISTANCE;
  const lean = new THREE.Matrix4().set(1, 0, 0, 0, 0, 1, LEAN, LEAN * CAMERA_DISTANCE, 0, 0, 1, 0, 0, 0, 0, 1);
  const surface = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), new THREE.ShadowMaterial({ opacity: 0.28 }));
  // Just behind the screen, so a sheet lying flat is never level with its own shadow.
  surface.position.z = -3;
  surface.receiveShadow = true;
  const lamp = new THREE.DirectionalLight(0xfff4e0, 2.3);
  lamp.castShadow = true;
  lamp.shadow.mapSize.set(1024, 1024);
  lamp.shadow.radius = 5;
  lamp.shadow.normalBias = 1.5;
  Object.assign(lamp.shadow.camera, { left: -600, right: 600, top: 600, bottom: -600, near: 1, far: 3200 });
  scene.add(surface, lamp, lamp.target, new THREE.HemisphereLight(0xffffff, 0xdfe6e0, 2.3));

  // The models are built standing on a desk, so tip them to stand on the screen instead.
  const standing = (mesh: THREE.Object3D) => {
    const group = new THREE.Group();
    mesh.rotation.x = Math.PI / 2;
    group.add(mesh);
    scene.add(group);
    return group;
  };
  const stampModel = stampProp().mesh;
  stampModel.scale.setScalar(105);
  const stampGroup = standing(stampModel);
  stampGroup.rotation.z = STAMP_ANGLE;
  const STAMP_BASE = 0.59 * 105;

  function fit() {
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    renderer.setSize(innerWidth, innerHeight);
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(innerHeight / 2 / CAMERA_DISTANCE));
    camera.aspect = innerWidth / innerHeight;
    camera.near = CAMERA_DISTANCE - 1600;
    camera.far = CAMERA_DISTANCE + 900;
    camera.updateProjectionMatrix();
    camera.projectionMatrix.multiply(lean);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  }
  const toWorld = (x: number, y: number) => new THREE.Vector2(x - innerWidth / 2, innerHeight / 2 - y);
  const centre = (box: DOMRect) => toWorld(box.left + box.width / 2, box.top + box.height / 2);

  let actors: Actor[] = [];
  let frame = 0;

  function draw(now: number) {
    for (const actor of actors) actor.move(actor.start === null ? 0 : Math.max(0, (now - actor.start) / 1000));
    const lead = actors.at(-1)!.mesh.position;
    lamp.target.position.set(lead.x, lead.y, 0);
    lamp.position.set(lead.x - 500, lead.y + 800, 1500);
    renderer.render(scene, camera);
  }

  function tick(now: number) {
    frame = 0;
    for (const actor of actors) actor.start ??= now;
    for (const actor of actors.filter((a) => now - a.start! >= a.seconds * 1000)) finish(actor);
    if (actors.length === 0) {
      canvas.hidden = true;
      return;
    }
    draw(now);
    frame = requestAnimationFrame(tick);
  }

  function finish(actor: Actor) {
    actor.move(actor.seconds);
    actors = actors.filter((a) => a !== actor);
    actor.end();
  }

  function play(actor: Omit<Actor, "start">) {
    if (actors.length === 0) fit();
    actors.push({ ...actor, start: null });
    canvas.hidden = false;
    // Draw at once, so an element that is about to be removed never leaves a gap.
    draw(0);
    if (!frame) frame = requestAnimationFrame(tick);
  }

  const discard = (group: THREE.Object3D, paper: Paper) => () => {
    scene.remove(group);
    paper.dispose();
  };

  function add(doc: LedgerDocument, target: () => DOMRect | null, onLanded: () => void) {
    if (renderer.getContext().isContextLost()) return;
    let box = target();
    if (!box) return;
    const paper = new Paper(doc, 1, Math.random, { footer: doc.invoice_number ?? "" });
    paper.mesh.scale.setScalar(135);
    const group = standing(paper.mesh);
    const from = toWorld(innerWidth * 0.62, innerHeight + 90);
    const spin = 2.5 + Math.random();
    let opened = false;
    play({
      mesh: group,
      seconds: 0.95,
      move(t) {
        box = target() ?? box!;
        const row = centre(box);
        // Flattens just beside its row, then slides into it.
        const rest = toWorld(Math.min(innerWidth - 110, box.left + box.width * 0.62), THREE.MathUtils.clamp(box.top + box.height / 2, 150, innerHeight - 150));
        const flight = easeOut(part(t, 0, 0.42));
        const slide = easeInOut(part(t, 0.58, 0.95));
        group.position.set(mix(mix(from.x, rest.x, flight), row.x - box.width * 0.3, slide), mix(mix(from.y, rest.y, flight), row.y, slide), 8 + 260 * Math.sin(Math.PI * part(t, 0, 0.5)));
        group.rotation.set(0, spin * (1 - flight), spin * (1 - flight) + 0.07 * (1 - slide));
        paper.crumple = 1 - easeInOut(part(t, 0.24, 0.5));
        paper.update();
        group.scale.set(mix(1, 0.5, slide), mix(1, 0.12, slide), 1);
        paper.fade(1 - part(t, 0.84, 0.95));
        if (!opened && t > 0.24) {
          opened = true;
          rustle(0.7);
        }
      },
      end() {
        discard(group, paper)();
        onLanded();
      },
    });
  }

  function stamp(box: DOMRect, onContact: () => void) {
    if (renderer.getContext().isContextLost()) return onContact();
    // Confirming twice quickly restarts the one stamp.
    for (const running of actors.filter((a) => a.mesh === stampGroup)) finish(running);
    const at = centre(box);
    let landed = false;
    const land = () => {
      if (landed) return;
      landed = true;
      thump(1);
      onContact();
    };
    stampGroup.visible = true;
    play({
      mesh: stampGroup,
      seconds: 0.75,
      move(t) {
        const down = part(t, 0, 0.2) ** 2;
        const away = part(t, 0.36, 0.75) ** 2;
        const lift = 420 * (1 - down) + 520 * away;
        stampGroup.position.set(at.x + 130 * (1 - down) + (innerWidth / 2 - at.x + 260) * away, at.y, STAMP_BASE + lift);
        // The handle gives a little under the hand.
        const press = Math.sin(Math.PI * part(t, 0.2, 0.34));
        stampModel.scale.set(105 * (1 + 0.05 * press), 105 * (1 - 0.14 * press), 105 * (1 + 0.05 * press));
        stampGroup.position.z -= STAMP_BASE * 0.14 * press;
        if (t >= 0.2) land();
      },
      end() {
        land();
        stampGroup.visible = false;
      },
    });
  }

  function crumple(element: HTMLElement, doc: LedgerDocument) {
    if (renderer.getContext().isContextLost()) return;
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    const texture = new THREE.CanvasTexture(paintDom(element, Math.min(devicePixelRatio, 1.5), box));
    texture.colorSpace = THREE.SRGBColorSpace;
    const paper = new Paper(doc, 0, Math.random, { texture, width: box.width, height: box.height, radius: 74, curl: 0, columns: 14, rows: 22 });
    const group = standing(paper.mesh);
    const at = centre(box);
    const side = at.x > 60 ? -1 : 1;
    rustle(1);
    play({
      mesh: group,
      seconds: 0.9,
      move(t) {
        const squeeze = easeInOut(part(t, 0, 0.4));
        const toss = part(t, 0.4, 0.9);
        paper.crumple = squeeze;
        paper.light(squeeze);
        paper.update();
        const height = innerHeight / 2 + at.y + 260;
        group.position.set(at.x + side * innerWidth * 0.38 * toss, at.y + 420 * toss - (height + 420) * toss ** 2, 1 + 110 * squeeze + 120 * Math.sin(Math.PI * toss));
        group.rotation.set(0, 0.5 * squeeze - side * 1.5 * toss, 0.7 * squeeze - side * 6 * toss);
      },
      end: discard(group, paper),
    });
  }

  // Compile the shaders now, out of sight, so the first moment does not stutter.
  fit();
  const sample: LedgerDocument = {
    vendor_name: "", invoice_number: null, transaction_date: "2026-01-01", currency: "", net_amount: 0, tax_amount: 0, total_amount: 0,
    tax_rate_percent: null, expense_category: "Other", confidence_score: 1, raw_notes: null,
  };
  const paper = new Paper(sample, 1, Math.random);
  const group = standing(paper.mesh);
  renderer.render(scene, camera);
  discard(group, paper)();
  stampGroup.visible = false;

  return { add, stamp, crumple };
}
