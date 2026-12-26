/*
 * Cropping in the browser. The draw and encode steps are adapted from the image transform of
 * UploadCN (https://uploadcn.dev), MIT License, Copyright (c) 2026 UploadCN contributors.
 */
import type { Picture, Size } from './read-picture'

/** A part of the upright, turned picture, in its own pixels. */
export type Area = Size & { x: number; y: number }
export type Point = { x: number; y: number }
/** Clockwise quarter turns, in degrees. */
export type Rotation = 0 | 90 | 180 | 270
export const MAX_ZOOM = 4

export const turnedSize = ({ width, height }: Size, rotation: Rotation): Size => rotation % 180 ? { width: height, height: width } : { width, height }

/** The frame inside the crop box, with room around it to see what is left out. */
export function frameSize(box: Size, aspect: number, margin: number): Size {
  const width = Math.max(1, Math.min(box.width - margin * 2, (box.height - margin * 2) * aspect))
  return { width, height: width / aspect }
}

/**
 * How the picture sits in the box. `scale` is what "cover" does to it; `base` is the zoom at which it
 * just fills the frame (shown to people as 100%); `maxZoom` stops before the frame holds too few pixels.
 */
export function placement(picture: Size, box: Size, frame: Size, rotation: Rotation, sharp: Size) {
  const scale = Math.max(box.width / picture.width, box.height / picture.height)
  const turned = turnedSize(picture, rotation)
  const base = Math.max(frame.width / (turned.width * scale), frame.height / (turned.height * scale))
  const held = { width: frame.width / (scale * base), height: frame.height / (scale * base) }
  const maxZoom = Math.min(MAX_ZOOM, Math.max(1, Math.min(held.width / sharp.width, held.height / sharp.height)))
  return { scale, base, maxZoom, turned }
}

/** Keeps the frame on the picture. `zoom` is relative to `base`. */
export function clampPosition(position: Point, frame: Size, { scale, base, turned }: ReturnType<typeof placement>, zoom: number): Point {
  const limit = (picture: number, window: number) => Math.max(0, (picture * scale * base * zoom - window) / 2)
  const clamp = (value: number, max: number) => Math.min(max, Math.max(-max, value))
  return { x: clamp(position.x, limit(turned.width, frame.width)), y: clamp(position.y, limit(turned.height, frame.height)) }
}

/**
 * The framing that puts the middle of `lead` in the middle of the frame, at its height where the
 * picture is sharp enough: how a small square follows a wide frame. `clampPosition` still applies.
 */
export function centredOn(lead: Area, frame: Size, { scale, base, maxZoom, turned }: ReturnType<typeof placement>) {
  const zoom = Math.min(maxZoom, Math.max(1, frame.height / lead.height / (scale * base)))
  const factor = scale * base * zoom
  return { zoom, position: { x: (turned.width / 2 - lead.x - lead.width / 2) * factor, y: (turned.height / 2 - lead.y - lead.height / 2) * factor } }
}

/** The part of the picture the frame shows. */
export function framedArea(position: Point, frame: Size, { scale, base, turned }: ReturnType<typeof placement>, zoom: number): Area {
  const factor = scale * base * zoom
  const width = frame.width / factor
  const height = frame.height / factor
  return { x: turned.width / 2 - (position.x + frame.width / 2) / factor, y: turned.height / 2 - (position.y + frame.height / 2) / factor, width, height }
}

/** Draws the framed part onto the whole canvas. The previews and the saved file both come from here. */
export function drawCrop(canvas: HTMLCanvasElement, picture: Picture, area: Area, rotation: Rotation, background: string | null) {
  const context = canvas.getContext('2d')
  if (!context) return
  context.imageSmoothingQuality = 'high'
  context.setTransform(1, 0, 0, 1, 0, 0)
  context.clearRect(0, 0, canvas.width, canvas.height)
  if (background) {
    context.fillStyle = background
    context.fillRect(0, 0, canvas.width, canvas.height)
  }
  const turned = turnedSize(picture, rotation)
  context.scale(canvas.width / area.width, canvas.height / area.height)
  context.translate(turned.width / 2 - area.x, turned.height / 2 - area.y)
  context.rotate(rotation * Math.PI / 180)
  context.drawImage(picture.bitmap, -picture.width / 2, -picture.height / 2)
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) => new Promise<Blob>((resolve, reject) =>
  canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('The picture could not be prepared. Try another one.')), type, quality))

/**
 * The file that is sent: at most `output` pixels, never enlarged, without any of the original's
 * metadata. JPEG unless some of it stays see-through. Loses quality, then size, to fit `maxBytes`.
 */
export async function cropToFile(picture: Picture, area: Area, rotation: Rotation, output: Size, white: boolean, maxBytes: number, name: string): Promise<File> {
  const canvas = document.createElement('canvas')
  const fit = Math.min(1, Math.max(1, Math.round(area.width)) / output.width)
  const paint = (scale: number, background: string | null) => {
    canvas.width = Math.max(1, Math.round(output.width * fit * scale))
    canvas.height = Math.max(1, Math.round(output.height * fit * scale))
    drawCrop(canvas, picture, area, rotation, background)
  }
  let seeThrough = false
  if (picture.transparent && !white) {
    paint(1, null)
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    for (let alpha = 3; alpha < data.length && !seeThrough; alpha += 4) seeThrough = data[alpha] < 250
  }
  const type = seeThrough ? 'image/png' : 'image/jpeg'
  // PNG has no quality setting, so only a smaller size helps it.
  const tries = seeThrough ? [[1, 1], [1, 0.75], [1, 0.5], [1, 0.35]] : [[0.9, 1], [0.8, 1], [0.7, 1], [0.6, 1], [0.6, 0.75], [0.6, 0.5]]
  let blob: Blob | null = null
  for (const [quality, scale] of tries) {
    paint(scale, seeThrough ? null : '#fff')
    blob = await toBlob(canvas, type, quality)
    if (blob.size <= maxBytes) break
  }
  return new File([blob!], `${name}.${seeThrough ? 'png' : 'jpg'}`, { type })
}
