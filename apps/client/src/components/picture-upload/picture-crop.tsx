/*
 * The crop area and its controls, adapted from the image cropper of UploadCN
 * (https://uploadcn.dev/docs/components/image-cropper), MIT License, Copyright (c) 2026 UploadCN contributors.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type Ref } from 'react'
import { Minus, Plus, RotateCw } from 'lucide-react'
import Cropper from 'react-easy-crop'
import 'react-easy-crop/react-easy-crop.css'
import { Button } from '@/components/ui/button'
import type { Point, Rotation } from '@/libs/picture-upload/crop'

const ZOOM_STEP = 0.1
/** Pixels an arrow key moves the picture; a fifth of this with Shift. */
const MOVE_STEP = 10
const MOVES: Record<string, string> = { ArrowUp: 'Moved up', ArrowDown: 'Moved down', ArrowLeft: 'Moved left', ArrowRight: 'Moved right' }

const percent = (zoom: number) => `${Math.round(zoom * 100)}%`

export function PictureCrop({ boxRef, areaRef, url, behind, name, shape, following, frame, position, rotation, zoom, base, maxZoom, phone, disabled, onPosition, onZoom, onZoomTo, onTurn, onReset, onSay }: {
  /** Measures the box the picture is moved in. */
  boxRef: Ref<HTMLDivElement>
  /** The focusable frame, once the picture is on screen. */
  areaRef: { current: HTMLElement | null }
  url: string
  /** For a see-through picture: what shows through it, so a dark one stays visible. */
  behind?: 'checks' | 'white'
  name: string
  shape: 'round' | 'rect' | 'square'
  /** Placed by another frame: only the person's own hand moves it, not the library keeping it in bounds. */
  following: boolean
  frame: { width: number; height: number } | null
  position: Point
  rotation: Rotation
  /** 1 is the smallest size that still fills the frame. */
  zoom: number
  base: number
  maxZoom: number
  phone: boolean
  disabled: boolean
  onPosition: (position: Point) => void
  /** Scroll and pinch: the library has already moved the picture to stay under the pointer. */
  onZoom: (zoom: number) => void
  /** Keys, slider and buttons: zooms about the middle of the frame. */
  onZoomTo: (zoom: number) => void
  onTurn: () => void
  onReset: () => void
  onSay: (message: string) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  // The library says the picture loaded before React has drawn the crop area, so the focus waits for
  // the render that follows; then one frame more, after the dialog has had its say about focus.
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    if (!loaded) return
    const next = requestAnimationFrame(() => {
      areaRef.current = box.current?.querySelector<HTMLElement>('[role="application"]') ?? null
      areaRef.current?.focus()
    })
    return () => cancelAnimationFrame(next)
  }, [loaded, areaRef])
  /** The person has dragged, pinched, scrolled or arrowed the picture here. Turning and Reset give it back. */
  const touched = useRef(false)
  const touch = () => { touched.current = true }
  const turn = () => { touched.current = false; onTurn() }
  const reset = () => { touched.current = false; onReset() }
  const zoomTo = (next: number) => {
    const clamped = Math.round(Math.min(maxZoom, Math.max(1, next)) * 100) / 100
    onZoomTo(clamped)
    onSay(`Zoom ${percent(clamped)}`)
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    if (event.key === '+' || event.key === '=') zoomTo(zoom + ZOOM_STEP)
    else if (event.key === '-' || event.key === '_') zoomTo(zoom - ZOOM_STEP)
    else if (event.key === 'r' || event.key === 'R') turn()
    else if (event.key === '0') reset()
    else if (MOVES[event.key]) return onSay(MOVES[event.key])
    else return
    event.preventDefault()
  }
  const control = phone ? 'size-11' : undefined

  return <div className="pic-crop">
    <div ref={boxRef} className="pic-box" data-sheet-swipe-ignore="" data-behind={behind} data-shape={shape} onPointerDownCapture={touch} onWheelCapture={touch} onKeyDownCapture={(event) => { if (MOVES[event.key]) touch() }} onKeyDown={onKeyDown} inert={disabled || undefined}>
      <div ref={box} className="pic-box-inner">
        {frame && <Cropper
          image={url}
          crop={position}
          zoom={base * zoom}
          rotation={rotation}
          aspect={frame.width / frame.height}
          cropSize={frame}
          cropShape={shape === 'round' ? 'round' : 'rect'}
          minZoom={base}
          maxZoom={base * maxZoom}
          objectFit="cover"
          showGrid={false}
          keyboardStep={MOVE_STEP}
          disableAutomaticStylesInjection
          onCropChange={(next) => { if (!following || touched.current) onPosition(next) }}
          onZoomChange={(next) => { if (!following || touched.current) onZoom(next / base) }}
          onMediaLoaded={() => setLoaded(true)}
          cropperProps={{ role: 'application', 'aria-label': `${name}. Arrow keys move, plus and minus zoom, R turns, 0 resets.` }}
          mediaProps={{ draggable: false }}
        />}
      </div>
    </div>
    <div className="pic-controls">
      <Button type="button" variant="ghost" size="icon" className={control} aria-label="Zoom out" disabled={disabled || zoom <= 1} onClick={() => zoomTo(zoom - ZOOM_STEP)}><Minus aria-hidden="true" /></Button>
      <input
        type="range"
        className="pic-zoom"
        aria-label="Zoom"
        aria-valuetext={percent(zoom)}
        min={1}
        max={maxZoom}
        step={0.01}
        value={zoom}
        disabled={disabled || maxZoom <= 1}
        style={{ '--pic-fill': percent(maxZoom > 1 ? (zoom - 1) / (maxZoom - 1) : 0) } as React.CSSProperties}
        onChange={(event) => zoomTo(Number(event.target.value))}
      />
      <Button type="button" variant="ghost" size="icon" className={control} aria-label="Zoom in" disabled={disabled || zoom >= maxZoom} onClick={() => zoomTo(zoom + ZOOM_STEP)}><Plus aria-hidden="true" /></Button>
      <span className="pic-divider" aria-hidden="true" />
      <Button type="button" variant="ghost" size="icon" className={control} aria-label="Turn a quarter" disabled={disabled} onClick={turn}><RotateCw aria-hidden="true" /></Button>
      {!phone && <Button type="button" variant="ghost" disabled={disabled} onClick={reset}>Reset</Button>}
    </div>
  </div>
}
