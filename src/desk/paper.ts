import * as THREE from "three";
import { ACCOUNTS, formatAmount } from "../ledger";
import type { LedgerDocument } from "../vault/types";

export const SHEET_WIDTH = 1.25;
export const SHEET_HEIGHT = 1.95;
export const BALL_RADIUS = 0.42;

export interface PaperOptions {
  /** What is printed on it. A receipt for the document by default. */
  texture?: THREE.Texture;
  width?: number;
  height?: number;
  /** Size of the ball it crumples into. */
  radius?: number;
  /** How far the ends lift. */
  curl?: number;
  columns?: number;
  rows?: number;
  /** The last line of the receipt. */
  footer?: string;
}

/** A receipt that can be anything between a flat sheet and a crumpled ball. */
export class Paper {
  readonly mesh = new THREE.Group();
  /** 0 is flat, 1 is a ball. */
  crumple: number;
  private shown = -1;
  /** 1 when printed side up, -1 when face down. The ends always curl away from the desk. */
  private facing = 1;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly sheet: Float32Array;
  private readonly ball: Float32Array;
  private readonly front: THREE.MeshStandardMaterial;
  private readonly back: THREE.MeshStandardMaterial;

  constructor(readonly document: LedgerDocument, crumple: number, random: () => number, options: PaperOptions = {}) {
    const { width = SHEET_WIDTH, height = SHEET_HEIGHT, radius: ballRadius = BALL_RADIUS, columns = 9, rows = 14 } = options;
    const map = options.texture ?? printReceipt(document, options.footer ?? "Sample receipt");
    this.crumple = crumple;
    this.geometry = new THREE.PlaneGeometry(width, height, columns, rows);
    this.geometry.rotateX(-Math.PI / 2);
    this.sheet = new Float32Array(this.geometry.attributes.position.array);
    this.ball = new Float32Array(this.sheet.length);
    const curl = options.curl ?? 0.05 + random() * 0.09;
    const wave = curl === 0 ? 0 : 0.015;
    for (let i = 0; i < this.sheet.length; i += 3) {
      const u = this.sheet[i] / width + 0.5;
      const v = this.sheet[i + 2] / height + 0.5;
      // Receipts come off a roll, so their ends lift.
      this.sheet[i + 1] = curl * (2 * v - 1) ** 2 * 1.6 + wave * Math.sin(u * 7 + v * 5);
      const around = u * Math.PI * 2;
      const up = v * Math.PI;
      const radius = ballRadius * (0.72 + random() * 0.42);
      this.ball[i] = Math.cos(around) * Math.sin(up) * radius;
      this.ball[i + 1] = Math.cos(up) * radius;
      this.ball[i + 2] = Math.sin(around) * Math.sin(up) * radius;
    }
    this.front = new THREE.MeshStandardMaterial({ map, emissiveMap: map, roughness: 0.95, flatShading: true });
    this.back = new THREE.MeshStandardMaterial({ color: 0xf1efe6, roughness: 0.95, flatShading: true, side: THREE.BackSide });
    for (const material of [this.front, this.back]) {
      const side = new THREE.Mesh(this.geometry, material);
      side.castShadow = side.receiveShadow = true;
      material.shadowSide = THREE.DoubleSide;
      this.mesh.add(side);
    }
    this.update();
  }

  /** Moves the vertices when the crumpling, or the side facing up, changed. */
  update() {
    const facing = new THREE.Vector3(0, 1, 0).applyQuaternion(this.mesh.quaternion).y < 0 ? -1 : 1;
    const turned = Math.abs(facing - this.facing) > 0.001;
    if (!turned && Math.abs(this.shown - this.crumple) < 0.001) return;
    if (turned) this.facing += Math.sign(facing - this.facing) * Math.min(0.25, Math.abs(facing - this.facing));
    this.shown = this.crumple;
    const position = this.geometry.attributes.position as THREE.BufferAttribute;
    const array = position.array as Float32Array;
    for (let i = 0; i < array.length; i++) {
      const flat = i % 3 === 1 ? this.sheet[i] * this.facing : this.sheet[i];
      array[i] = flat + (this.ball[i] - flat) * this.crumple;
    }
    position.needsUpdate = true;
    this.geometry.computeBoundingSphere();
  }

  /** At 0 the print glows exactly as it looks on screen; at 1 it is paper under the lamp. */
  light(amount: number) {
    this.front.color.setScalar(amount);
    this.front.emissive.setScalar(1 - amount);
  }

  fade(opacity: number) {
    for (const material of [this.front, this.back]) {
      material.transparent = opacity < 1;
      material.opacity = opacity;
    }
    for (const side of this.mesh.children) side.castShadow = opacity > 0.5;
  }

  dispose() {
    this.geometry.dispose();
    this.front.map?.dispose();
    this.front.dispose();
    this.back.dispose();
  }
}

function printReceipt(doc: LedgerDocument, footer: string): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 500;
  const ctx = canvas.getContext("2d")!;
  const font = (weight: number, size: number) => (ctx.font = `${weight} ${size}px "Libre Franklin Variable", sans-serif`);
  ctx.fillStyle = "#fdfcf6";
  ctx.fillRect(0, 0, 320, 500);
  ctx.fillStyle = "#14263d";

  // Vendor, wrapped to the paper.
  font(750, 34);
  let y = 54;
  let line = "";
  let lines = 1;
  for (const word of doc.vendor_name.split(" ")) {
    if (lines < 3 && line && ctx.measureText(`${line} ${word}`).width > 276) {
      ctx.fillText(line, 22, y);
      y += 37;
      lines++;
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  ctx.fillText(line, 22, y, 276);

  font(450, 21);
  ctx.fillText(doc.transaction_date.split("-").reverse().join("/"), 22, y + 34);
  const row = (label: string, value: string, at: number) => {
    ctx.textAlign = "left";
    ctx.fillText(label, 22, at);
    ctx.textAlign = "right";
    ctx.fillText(value, 298, at, 190);
    ctx.textAlign = "left";
  };
  const rule = (at: number) => ctx.fillRect(22, at, 276, 2);
  rule(236);
  row(ACCOUNTS[doc.expense_category].name, formatAmount(doc.net_amount), 272);
  row("Tax", formatAmount(doc.tax_amount), 304);
  rule(326);
  font(750, doc.total_amount >= 1000 ? 32 : 38);
  row(doc.currency, formatAmount(doc.total_amount), 376);
  font(450, 18);
  ctx.fillText(footer, 22, 462, 276);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}
