import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type DragEvent, type ReactNode, type RefObject } from 'react'
import { AlertCircle, XIcon } from 'lucide-react'
import { PictureCrop } from './picture-crop'
import './picture-upload.css'
import { SheetGrab } from '@/components/shell/sheet-grab'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useIsMobile } from '@/libs/hooks/use-mobile'
import { centredOn, clampPosition, cropToFile, drawCrop, framedArea, frameSize, placement, type Area, type Point, type Rotation } from '@/libs/picture-upload/crop'
import { readPicture, type Picture, type Size } from '@/libs/picture-upload/read-picture'
import { cn } from '@/libs/utils'

/** The most the server takes. A crop is normally far smaller. */
const MAX_SENT_BYTES = 10 * 1024 * 1024
const SLOW_AFTER_MS = 8000
/** Room left around the frame, so people see what is cut off. */
const MARGIN = 26
const APPLE = /Mac|iPhone|iPad/

export type PictureFrame = {
  key: string
  /** Read out as the name of the crop area. */
  name: string
  /** On the switch between frames, when there is more than one. */
  label: string
  /** One line beside the switch, saying where this version is shown. */
  shownOn?: string
  /** 'square' has the rounded corners of a workspace picture. */
  shape: 'round' | 'rect' | 'square'
  /** Room around the frame in the crop box, where the usual room does not fit. */
  margin?: { desktop: number; phone: number }
  /** The key of an earlier frame. Until the person moves this one, it stays in the middle of that one. */
  follows?: string
  /** The file made from this frame: at most twice the size Zentra saves. */
  output: Size
  /** Zoom stops where the frame would hold fewer pixels of the picture than this. */
  sharp: Size
}

export type PictureKind = {
  title: string
  saveLabel: string
  minimum: Size
  /** Styles the window for this kind of picture. */
  className?: string
  frames: [PictureFrame, ...PictureFrame[]]
}

export type UploadOptions = { signal: AbortSignal; onProgress: (sent: number) => void }

export type PreviewContext = {
  /** The chosen part as it will look, drawn at this CSS size. */
  draw: (width: number, height?: number, frameKey?: string) => ReactNode
  phone: boolean
  /** The key of the frame being placed. */
  frame: string
  /** Some of the picture can be seen through. */
  transparent: boolean
}

type Framing = { position: Point; zoom: number }
const START: Framing = { position: { x: 0, y: 0 }, zoom: 1 }
const moved = ({ position, zoom }: Framing) => zoom !== 1 || Math.abs(position.x) > 0.5 || Math.abs(position.y) > 0.5

function saveMessage(cause: unknown) {
  const message = cause instanceof Error ? cause.message : ''
  // A transport failure gets the design's connection copy; a server answer keeps its own words.
  if (!message || /could not reach|network|failed to fetch/i.test(message)) return 'Couldn’t save your picture. Check your connection and try again.'
  return message
}

function CropCanvas({ picture, area, rotation, white, width, height }: { picture: Picture; area: Area; rotation: Rotation; white: boolean; width: number; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    canvas.width = Math.round(width * window.devicePixelRatio)
    canvas.height = Math.round(height * window.devicePixelRatio)
    drawCrop(canvas, picture, area, rotation, white ? '#fff' : null)
  })
  return <canvas ref={ref} />
}

export function PictureUploadWindow({ kind, open, initialFiles, onOpenChange, returnFocus, placeholder, previews, onSave }: {
  kind: PictureKind
  open: boolean
  /** Chosen or dropped on the page already: one picture opens straight at the crop. */
  initialFiles: File[]
  onOpenChange: (open: boolean) => void
  returnFocus: RefObject<HTMLElement | null>
  /** The place the picture will fill, shown before there is one. */
  placeholder: ReactNode
  previews: (context: PreviewContext) => ReactNode
  onSave: (files: Record<string, File>, options: UploadOptions) => Promise<void>
}) {
  const phone = useIsMobile()
  const [picture, setPicture] = useState<Picture | null>(null)
  const [reading, setReading] = useState(initialFiles.length === 1)
  const [choosing, setChoosing] = useState(false)
  const [error, setError] = useState('')
  const [frameKey, setFrameKey] = useState(kind.frames[0].key)
  const [framings, setFramings] = useState<Record<string, Framing>>({})
  const [rotation, setRotation] = useState<Rotation>(0)
  const [white, setWhite] = useState(false)
  const [box, setBox] = useState<Size>({ width: 0, height: 0 })
  const [saving, setSaving] = useState<{ sent: number; slow: boolean } | null>(null)
  const [saveError, setSaveError] = useState('')
  const [asking, setAsking] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [spoken, setSpoken] = useState('')
  const reads = useRef(0)
  const dragDepth = useRef(0)
  const upload = useRef<AbortController | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const browseRef = useRef<HTMLButtonElement>(null)
  const areaRef = useRef<HTMLElement | null>(null)
  const [boxRef] = useState(() => measure(setBox))

  const step = reading && !picture ? 'reading' : choosing || !picture ? 'choose' : 'crop'
  const frame = kind.frames.find((item) => item.key === frameKey) ?? kind.frames[0]

  function view(item: PictureFrame): { size: Size; place: ReturnType<typeof placement>; zoom: number; position: Point; area: Area } | null {
    if (!picture || !box.width || !box.height) return null
    const size = frameSize(box, item.output.width / item.output.height, item.margin?.[phone ? 'phone' : 'desktop'] ?? MARGIN)
    const place = placement(picture, box, size, rotation, item.sharp)
    const lead = kind.frames.find((other) => other.key === item.follows)
    const framing = framings[item.key] ?? (lead ? centredOn(view(lead)!.area, size, place) : START)
    const zoom = Math.min(framing.zoom, place.maxZoom)
    const position = clampPosition(framing.position, size, place, zoom)
    return { size, place, zoom, position, area: framedArea(position, size, place, zoom) }
  }
  const shown = view(frame)

  const update = (change: (framing: Framing) => Partial<Framing>) => {
    setSaveError('')
    // A frame that was following starts from where it is now.
    const current: Framing = shown ? { position: shown.position, zoom: shown.zoom } : START
    setFramings((all) => {
      const from = all[frame.key] ?? current
      return { ...all, [frame.key]: { ...from, ...change(from) } }
    })
  }

  const take = useCallback(async (files: File[]) => {
    if (upload.current || !files.length) return
    const read = ++reads.current
    setError('')
    if (files.length > 1) {
      setReading(false)
      setChoosing(true)
      setError('Drop one picture at a time.')
      return
    }
    setReading(true)
    const result = await readPicture(files[0], kind.minimum)
    if (read !== reads.current) {
      if ('picture' in result) { result.picture.bitmap.close(); URL.revokeObjectURL(result.picture.url) }
      return
    }
    setReading(false)
    if ('error' in result) {
      setChoosing(true)
      setError(result.error)
      return
    }
    setPicture(result.picture)
    setFramings({})
    setRotation(0)
    setWhite(false)
    setSaveError('')
    setChoosing(false)
  }, [kind.minimum])

  // What was picked or dropped on the page, before the window was there. Read once it is mounted.
  useEffect(() => {
    let wanted = true
    void Promise.resolve().then(() => { if (wanted) void take(initialFiles) })
    return () => { wanted = false }
  }, [initialFiles, take])

  useEffect(() => {
    if (!picture) return
    return () => { picture.bitmap.close(); URL.revokeObjectURL(picture.url) }
  }, [picture])

  useEffect(() => {
    if (!open) return
    const paste = (event: ClipboardEvent) => {
      const files = [...(event.clipboardData?.files ?? [])]
      if (!files.length) return
      event.preventDefault()
      void take(files)
    }
    document.addEventListener('paste', paste)
    return () => document.removeEventListener('paste', paste)
  }, [open, take])

  // "Choose another" and a refused file both land on Browse.
  // A frame later: when the focused button is taken away, the dialog puts focus on itself on the next frame.
  useEffect(() => {
    if (step !== 'choose') return
    const next = requestAnimationFrame(() => browseRef.current?.focus())
    return () => cancelAnimationFrame(next)
  }, [step, error])

  // A following frame has a framing of its own only once it was moved.
  const dirty = picture !== null && (rotation !== 0 || kind.frames.some(({ key, follows }) => framings[key] && (follows || moved(framings[key]))))

  function requestClose() {
    if (saving) return
    if (dirty) setAsking(true)
    else onOpenChange(false)
  }

  function turn() {
    setSaveError('')
    setRotation((current) => (current + 90) % 360 as Rotation)
    // The same spot stays in the middle: the offset turns with the picture.
    setFramings((all) => Object.fromEntries(Object.entries(all).map(([key, { position, zoom }]) => [key, { zoom, position: { x: -position.y, y: position.x } }])))
    setSpoken(`Turned ${(rotation + 90) % 360} degrees`)
  }

  function reset() {
    setSaveError('')
    setFramings({})
    setRotation(0)
    setSpoken('Reset')
  }

  async function save() {
    if (!picture) return
    const controller = new AbortController()
    upload.current = controller
    setSaveError('')
    setSaving({ sent: 0, slow: false })
    setSpoken('Uploading your picture')
    const slow = window.setTimeout(() => {
      setSaving((current) => current && { ...current, slow: true })
      setSpoken('Still uploading on a slow connection')
    }, SLOW_AFTER_MS)
    try {
      const files: Record<string, File> = {}
      for (const item of kind.frames) files[item.key] = await cropToFile(picture, view(item)!.area, rotation, item.output, white, MAX_SENT_BYTES, item.key)
      if (controller.signal.aborted) return
      await onSave(files, {
        signal: controller.signal,
        onProgress: (sent) => {
          if (controller.signal.aborted) return
          setSaving((current) => current && { ...current, sent })
          if (sent >= 1) { window.clearTimeout(slow); setSpoken('Upload finished, preparing your picture') }
        },
      })
      if (!controller.signal.aborted) onOpenChange(false)
    } catch (cause) {
      if (!controller.signal.aborted) setSaveError(saveMessage(cause))
    } finally {
      window.clearTimeout(slow)
      if (upload.current === controller) {
        upload.current = null
        setSaving(null)
      }
    }
  }

  function cancelUpload() {
    upload.current?.abort()
    upload.current = null
    setSaving(null)
    setSpoken('Upload cancelled')
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])]
    event.target.value = ''
    void take(files)
  }

  const drag = {
    onDragEnter(event: DragEvent) {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      dragDepth.current += 1
      setDragging(true)
    },
    onDragOver(event: DragEvent) {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave() {
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setDragging(false)
    },
    onDrop(event: DragEvent) {
      event.preventDefault()
      dragDepth.current = 0
      setDragging(false)
      void take([...(event.dataTransfer?.files ?? [])])
    },
  }

  const draw: PreviewContext['draw'] = (width, height = width, key = frame.key) => {
    const item = kind.frames.find((candidate) => candidate.key === key) ?? frame
    const area = view(item)?.area
    return picture && area ? <CropCanvas picture={picture} area={area} rotation={rotation} white={white} width={width} height={height} /> : null
  }

  const description = step !== 'crop' ? 'Choose a picture, then place it.' : phone ? 'Drag the picture to place it. Pinch or use the slider to zoom.' : 'Drag the picture to place it. Scroll or use the slider to zoom.'
  const sending = saving && saving.sent < 1
  const progress = saving && <div className="pic-progress">
    <p>{saving.sent >= 1 ? 'Getting your picture ready…' : `${saving.slow ? 'Slow connection. Still sending…' : 'Sending your picture…'} ${Math.floor(saving.sent * 100)}%`}</p>
    <div className="pic-bar" role="progressbar" aria-label="Upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(saving.sent * 100)}><span style={{ transform: `scaleX(${saving.sent})` }} /></div>
  </div>
  const failure = saveError && <p role="alert" className="pic-error"><AlertCircle aria-hidden="true" />{saveError}</p>
  const saveText = saving ? 'Saving…' : saveError ? 'Try again' : kind.saveLabel
  const another = () => phone ? inputRef.current?.click() : setChoosing(true)
  // The first picture is still here; what was said about a later one is not about it.
  const back = () => { setError(''); setChoosing(false) }
  const large = phone ? 'h-11 w-full' : undefined

  const body = <>
    <div className="pic-body">
      {step === 'reading' && <div className="pic-reading" aria-busy="true"><Skeleton className="pic-reading-box" /><span className="sr-only">Opening your picture</span></div>}
      {step === 'choose' && <div className="pic-choose">
        <div className="pic-place" data-dragging={dragging || undefined}>{placeholder}</div>
        <div className="pic-choose-text">
          <h3>{dragging ? 'Drop it to start' : error ? 'Choose another picture' : phone ? 'Choose a picture' : 'Drop a picture here'}</h3>
          {error && <p role="alert" className="pic-error"><AlertCircle aria-hidden="true" />{error}</p>}
          <p className="pic-hint"><span>PNG, JPEG or WebP, up to 10 MB.</span><span>At least {kind.minimum.width} × {kind.minimum.height} pixels.</span></p>
          <div className="pic-browse">
            <Button ref={browseRef} type="button" size="lg" className={large} onClick={() => inputRef.current?.click()}>Browse files</Button>
            {!phone && <span>or paste with {APPLE.test(navigator.userAgent) ? '⌘V' : 'Ctrl+V'}</span>}
          </div>
        </div>
      </div>}
      {step === 'crop' && picture && <>
        <div className="pic-left">
          {kind.frames.length > 1 && <div className="pic-frames">
            <ToggleGroup aria-label="Which version" spacing={0} value={[frame.key]} onValueChange={([next]) => { if (next) setFrameKey(String(next)) }} className="pic-switch">
              {kind.frames.map((item) => <ToggleGroupItem key={item.key} value={item.key} disabled={Boolean(saving)}>{item.label}</ToggleGroupItem>)}
            </ToggleGroup>
            {frame.shownOn && <p>{frame.shownOn}</p>}
          </div>}
          {/* One per picture and frame: what the hand did to an earlier picture must not count for the next. */}
          <PictureCrop
            key={`${picture.url} ${frame.key}`}
            boxRef={boxRef}
            areaRef={areaRef}
            url={picture.url}
            behind={picture.transparent ? white ? 'white' : 'checks' : undefined}
            name={frame.name}
            shape={frame.shape}
            following={Boolean(frame.follows) && !framings[frame.key]}
            frame={shown?.size ?? null}
            position={shown?.position ?? START.position}
            zoom={shown?.zoom ?? 1}
            base={shown?.place.base ?? 1}
            maxZoom={shown?.place.maxZoom ?? 1}
            rotation={rotation}
            phone={phone}
            disabled={Boolean(saving)}
            onPosition={(position) => update(() => ({ position }))}
            onZoom={(zoom) => update(() => ({ zoom: Math.round(zoom * 1000) / 1000 }))}
            onZoomTo={(zoom) => update((from) => ({ zoom, position: { x: from.position.x * zoom / from.zoom, y: from.position.y * zoom / from.zoom } }))}
            onTurn={turn}
            onReset={reset}
            onSay={setSpoken}
          />
        </div>
        <div className="pic-previews" data-busy={saving ? '' : undefined}>
          {picture.transparent && <ToggleGroup aria-label="Behind the picture" spacing={0} value={[white ? 'white' : 'clear']} onValueChange={([next]) => { if (next) setWhite(next === 'white') }} className="pic-switch">
            <ToggleGroupItem value="clear" disabled={Boolean(saving)}>See-through</ToggleGroupItem>
            <ToggleGroupItem value="white" disabled={Boolean(saving)}>White</ToggleGroupItem>
          </ToggleGroup>}
          {previews({ draw, phone, frame: frame.key, transparent: picture.transparent })}
        </div>
      </>}
    </div>
    <div className="pic-footer">
      {phone ? <>
        {progress}
        {failure}
        {saving
          ? <Button type="button" variant="outline" className={large} disabled={!sending} onClick={cancelUpload}>Cancel</Button>
          : step === 'crop' && <>
            <Button type="button" className={large} onClick={() => void save()}>{saveText}</Button>
            <Button type="button" variant="outline" className={large} onClick={another}>Choose another</Button>
          </>}
        {step === 'choose' && picture && <Button type="button" variant="outline" className={large} onClick={back}>Back to your crop</Button>}
      </> : <>
        {failure}
        <div className="pic-actions">
          {progress || (step === 'crop'
            ? <Button type="button" variant="ghost" size="lg" onClick={another}>Choose another</Button>
            : step === 'choose' && picture && <Button type="button" variant="ghost" size="lg" onClick={back}>Back to your crop</Button>)}
          <Button type="button" variant="outline" size="lg" className="ml-auto" disabled={Boolean(saving) && !sending} onClick={saving ? cancelUpload : requestClose}>Cancel</Button>
          {step === 'crop' && <Button type="button" size="lg" disabled={Boolean(saving) || !shown} onClick={() => void save()}>{saveText}</Button>}
        </div>
      </>}
    </div>
    <p className="sr-only" role="status">{spoken}</p>
    <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={onFileChange} />
  </>

  const close = <Button type="button" variant="ghost" size="icon" className={phone ? 'pic-close size-11' : 'pic-close'} aria-label="Close" disabled={Boolean(saving)} onClick={requestClose}><XIcon aria-hidden="true" /></Button>
  const change = (next: boolean) => { if (!next) requestClose() }
  const initialFocus = () => browseRef.current ?? areaRef.current ?? true

  return <>
    {phone
      ? <Sheet open={open} onOpenChange={change}>
        <SheetContent side="bottom" layer="dialog" showCloseButton={false} initialFocus={initialFocus} finalFocus={returnFocus} className={cn('pic-window pic-sheet motion-reduce:transition-none', kind.className)} {...drag}>
          <SheetGrab onDismiss={requestClose} />
          <div className="pic-header"><SheetTitle>{kind.title}</SheetTitle><SheetDescription className="sr-only">{description}</SheetDescription>{close}</div>
          {body}
        </SheetContent>
      </Sheet>
      : <Dialog open={open} onOpenChange={change}>
        <DialogContent layer="nested" showCloseButton={false} initialFocus={initialFocus} finalFocus={returnFocus} className={cn('pic-window pic-dialog motion-reduce:data-open:animate-none motion-reduce:data-closed:animate-none', kind.className)} data-dragging={dragging || undefined} {...drag}>
          <div className="pic-header"><div><DialogTitle>{kind.title}</DialogTitle><DialogDescription className={step === 'crop' ? undefined : 'sr-only'}>{description}</DialogDescription></div>{close}</div>
          {body}
        </DialogContent>
      </Dialog>}
    <AlertDialog open={asking} onOpenChange={setAsking}>
      <AlertDialogContent nestedBackdrop>
        <AlertDialogHeader><AlertDialogTitle>Discard this picture?</AlertDialogTitle><AlertDialogDescription>Your crop hasn’t been saved and will be lost.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className={phone ? 'h-11' : undefined}>Keep editing</AlertDialogCancel>
          <AlertDialogAction className={phone ? 'h-11' : undefined} variant="destructive" onClick={() => { setAsking(false); onOpenChange(false) }}>Discard</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}

/** A ref that follows the crop box's size: it changes with the screen and is zero until laid out. */
function measure(set: (change: (size: Size) => Size) => void) {
  return (node: HTMLDivElement | null) => {
    if (!node) return
    const observer = new ResizeObserver(() => {
      const next = { width: node.clientWidth, height: node.clientHeight }
      set((size) => size.width === next.width && size.height === next.height ? size : next)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }
}
