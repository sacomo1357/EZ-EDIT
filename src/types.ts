export type MediaKind = "video" | "image" | "audio";

export interface MediaItem {
  id: string;
  path: string;
  name: string;
  kind: MediaKind;
  /** seconds; 0 for images */
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  hasVideo: boolean;
  /** absolute path of a cached thumbnail (jpeg) or the image itself */
  thumbnail?: string;
  /** horizontal sprite of `filmstripCount` frames spread evenly over the video (cache file) */
  filmstrip?: string;
  filmstripCount?: number;
  /** set when the source file can no longer be found */
  offline?: boolean;
  /** low-resolution editing copy (cache file); the preview plays it in proxy mode, export always uses `path` */
  proxy?: string;
  /** all-intra low-res copy (cache file) the preview steps through for reverse / very fast / ramped clips */
  scrub?: string;
  /** folder (bin) of the resource panel this item lives in; unset = top level */
  bin?: string;
}

/** A folder in the resource panel. */
export interface Bin {
  id: string;
  name: string;
}

export type TrackKind = "main" | "overlay" | "audio";

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  hidden: boolean;
  muted: boolean;
  locked: boolean;
}

/** "adjustment": a full-frame layer without media; its colour settings are applied to everything below it */
export type ClipType = "video" | "image" | "audio" | "text" | "adjustment" | "compound";

/**
 * Content of a compound clip: a small timeline of its own. Clip times are relative to the compound's own
 * zero; the compound shows the window [in, in + duration] of it.
 */
export interface CompoundContent {
  tracks: Track[];
  clips: Clip[];
}

/** Canvas-space transform. x/y are offsets of the anchor point from the canvas centre in project pixels. */
export interface Transform {
  x: number;
  y: number;
  /** uniform scale */
  scale: number;
  /** per-axis stretch multiplied onto `scale` (1 = uniform). Optional in files saved before it existed. */
  scaleX: number;
  scaleY: number;
  /** degrees, clockwise */
  rotation: number;
  /** anchor point inside the clip box, 0..1 (0.5 = centre) */
  anchorX: number;
  anchorY: number;
  /** 0..1 */
  opacity: number;
}

export interface AudioProps {
  volumeDb: number;
  fadeIn: number;
  fadeOut: number;
}

export type TextAlign = "left" | "center" | "right";

export interface TextProps {
  text: string;
  fontFamily: string;
  fontSize: number;
  color: string;
  align: TextAlign;
  bold: boolean;
  italic: boolean;
  strokeColor: string;
  strokeWidth: number;
  bgEnabled: boolean;
  bgColor: string;
  bgOpacity: number;
  bgPadding: number;
  bgRadius: number;
  /** drop shadow (optional in files saved before it existed) */
  shadowEnabled?: boolean;
  shadowColor?: string;
  /** 0..1 */
  shadowOpacity?: number;
  /** direction the shadow falls, degrees: 0 = right, 90 = down */
  shadowAngle?: number;
  /** px at scale 1 */
  shadowDistance?: number;
  shadowBlur?: number;
  /** fixed text-area width in px (lines wrap to it); unset = fit to the text */
  boxWidth?: number;
  /** minimum text-area height in px (text is vertically centred); unset = fit to the text */
  boxHeight?: number;
  /** letter spacing in px at scale 1 (optional, 0 = normal) */
  letterSpacing?: number;
  /** circular arc curvature -100..100 (0 = straight, + = arch up, - = smile down) */
  curve?: number;
}

/** An effect a plugin provides, set on a clip. `id` is "<pluginId>:<effectId>"; `params` follow the effect's declared schema. */
export interface ClipFx {
  id: string;
  params: Record<string, number | boolean | string>;
  off?: boolean;
}

export interface Clip {
  id: string;
  trackId: string;
  type: ClipType;
  mediaId?: string;
  /** timeline position, seconds */
  start: number;
  /** source in-point, seconds */
  in: number;
  /** length on the timeline, seconds */
  duration: number;
  transform: Transform;
  audio: AudioProps;
  text?: TextProps;
  /** video clip whose audio was extracted to an audio track */
  audioDetached?: boolean;
  /** audio clip extracted from this video clip (lets the extraction be undone with "restore") */
  linkedVideoId?: string;
  /** disabled clips stay on the timeline but are neither shown nor heard (V) */
  disabled?: boolean;
  /** animated properties; times are clip-local seconds (0 = clip start) */
  keyframes?: Partial<Record<KfProp, Keyframe[]>>;
  /** preset motion layered on top of the transform/keyframes (optional in older files) */
  anim?: ClipAnim;
  /**
   * Transition into this clip from the clip that ends exactly at its start on the same track.
   * Centred on the cut: the previous clip runs on for duration/2 and this one starts duration/2 early
   * (extra source frames when the media has them, otherwise held first/last frames).
   */
  transIn?: ClipTransition;
  /** layer blend mode against everything below (optional; "normal" when unset) */
  blend?: BlendMode;
  /** temporal motion blur (optional; off when unset) */
  motionBlur?: ClipMotionBlur;
  /** shape mask on the clip's own box (before the transform) */
  mask?: ClipMask;
  /** chroma key (video / image clips) */
  chroma?: ClipChroma;
  /** colour correction (video / image clips, and the whole content of an adjustment layer) */
  color?: ClipColor;
  /** one-click look laid on top of the colour correction (lib/filters.ts) */
  filter?: ClipFilter;
  /** plugin effects, applied in order after the clip's own picture is drawn */
  fx?: ClipFx[];
  /** playback speed of a video / audio clip (optional; normal speed when unset) */
  speed?: ClipSpeed;
  /** compound clips only: the grouped clips (the picture is composited like a full-canvas layer) */
  compound?: CompoundContent;
  name?: string;
}

/** A preset look by id (see FILTERS in lib/filters.ts); `intensity` 0..100. */
export interface ClipFilter {
  id: string;
  intensity: number;
}

/** All sliders are -100..100 (0 = neutral) except sharpen / vignette (0..100). */
export interface ClipColor {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  saturation: number;
  /** + warmer, - cooler */
  temperature: number;
  /** + magenta, - green */
  tint: number;
  sharpen: number;
  vignette: number;
  /** film grain 0..100 (missing in older projects = 0) */
  grain?: number;
  /** external 3D LUT (.cube / .3dl); `intensity` 0..100 */
  lut?: { path: string; name: string; intensity: number };
  /** per-hue-band hue / saturation / lightness (see lib/grade.ts) */
  hsl?: Partial<Record<HslBand, HslAdjust>>;
  /** tone curves: luma (all channels) and R / G / B */
  curves?: ClipCurves;
  /** colour wheels: shadows / midtones / highlights / offset */
  wheels?: ClipWheels;
}

export type HslBand = "red" | "orange" | "yellow" | "green" | "cyan" | "blue" | "purple" | "magenta";

/** each -100..100 */
export interface HslAdjust {
  h: number;
  s: number;
  l: number;
}

/** 0..1 on both axes, sorted by x; the first / last point are the end points */
export interface CurvePoint {
  x: number;
  y: number;
}

export type CurveChannel = "luma" | "r" | "g" | "b";
export type ClipCurves = Partial<Record<CurveChannel, CurvePoint[]>>;

/** `x`/`y`: puck position on the wheel, -1..1 (y up); `lum` -100..100 */
export interface ColorWheel {
  x: number;
  y: number;
  lum: number;
}

export type WheelRange = "shadows" | "midtones" | "highlights" | "offset";
export type ClipWheels = Partial<Record<WheelRange, ColorWheel>>;

export interface ClipSpeed {
  /** 0.1..100; 0 = freeze frame (the clip shows the single source frame at `in`) */
  rate: number;
  /** keep the voice pitch while the speed changes */
  keepPitch: boolean;
  reverse?: boolean;
  /**
   * Speed ramp: relative speed over the clip (x = 0..1 of its length, v = relative speed, 0.1..10), piecewise
   * linear. Only its shape counts — the clip still plays the same source window in the same time, the ramp just
   * redistributes the speed inside it (`rate` stays the average).
   */
  curve?: SpeedPoint[];
}

export interface SpeedPoint {
  x: number;
  v: number;
}

export type BlendMode = "normal" | "multiply" | "screen" | "overlay" | "darken" | "lighten" | "add" | "softlight" | "hardlight" | "difference";

export interface ClipMotionBlur {
  enabled: boolean;
  /** shutter angle in degrees, 0..360 (180 = standard half-frame shutter) */
  shutterAngle: number;
  /** blend strength 0..100 */
  blend: number;
}

export type MaskShape = "split" | "mirror" | "circle" | "rect";

/** All lengths are in the clip's own box units (project px at scale 1); the mask moves with the clip. */
export interface ClipMask {
  shape: MaskShape;
  /** mask centre, offset from the box centre */
  x: number;
  y: number;
  /** full size (ignored by "split"; "mirror" uses only the height = band width) */
  w: number;
  h: number;
  /** degrees, clockwise */
  rotation: number;
  /** edge softness: width of the fade across the edge, px */
  feather: number;
  /** rect only: corner rounding 0..1 (1 = as round as the shape allows) */
  round: number;
  /** show what is outside the shape instead of inside */
  invert: boolean;
}

export interface ClipChroma {
  enabled: boolean;
  /** key colour, #rrggbb */
  color: string;
  /** 0..100: how far from the key colour still gets removed */
  strength: number;
  /** 0..100: keeps this much of the darkness where the screen is shaded (shadows stay) */
  shadow: number;
  /** 0..100 (missing = 0): pulls the key colour's spill out of the edges that stay visible */
  despill?: number;
}

export type TransitionType =
  | "dissolve"
  | "dipBlack"
  | "slideL"
  | "slideR"
  | "slideU"
  | "slideD"
  | "zoomIn"
  | "zoomOut"
  | "wipeR"
  | "wipeL";

export interface ClipTransition {
  type: TransitionType;
  /** seconds, centred on the cut */
  duration: number;
}

export type AnimEdgeType = "fade" | "zoomIn" | "zoomOut" | "slideL" | "slideR" | "slideU" | "slideD" | "spin" | "pop";
export type AnimComboType = "pulse" | "swing" | "float" | "shake" | "spin" | "blink";

export interface ClipAnim {
  /** entrance; plays over the first `duration` seconds */
  in?: { type: AnimEdgeType; duration: number };
  /** exit; plays over the last `duration` seconds */
  out?: { type: AnimEdgeType; duration: number };
  /** loop for the clip's whole length; `period` = seconds per cycle */
  combo?: { type: AnimComboType; period: number };
}

export type MaskKfProp = "maskX" | "maskY" | "maskW" | "maskH" | "maskRot" | "maskFeather";
/** Colour sliders that can be keyframed: `color.<field of ClipColor>` */
export type ColorKfProp =
  | "color.exposure"
  | "color.contrast"
  | "color.highlights"
  | "color.shadows"
  | "color.saturation"
  | "color.temperature"
  | "color.tint"
  | "color.sharpen"
  | "color.vignette"
  | "color.grain";
export type KfProp = "x" | "y" | "scale" | "scaleX" | "scaleY" | "rotation" | "opacity" | "volumeDb" | MaskKfProp | ColorKfProp;

/** Easing of the segment that starts at a keyframe. "custom" uses `bezier`. */
export type Ease = "linear" | "in" | "out" | "inout" | "hold" | "custom";

export interface Keyframe {
  id: string;
  /** clip-local seconds */
  t: number;
  v: number;
  ease: Ease;
  /** cubic-bezier control points [x1, y1, x2, y2] when ease is "custom" */
  bezier?: [number, number, number, number];
}

export type AspectPreset = "16:9" | "9:16" | "1:1";

export interface Project {
  version: 1;
  name: string;
  aspect: AspectPreset;
  width: number;
  height: number;
  fps: number;
  media: MediaItem[];
  /** resource panel folders (optional in files saved before bins existed) */
  bins?: Bin[];
  /** display order, top to bottom: overlays…, main, audio… */
  tracks: Track[];
  clips: Clip[];
  /** timeline markers (optional in files saved before markers existed) */
  markers?: Marker[];
}

export interface Marker {
  id: string;
  /** seconds */
  time: number;
}

export type Tool = "select" | "razor";
export type PreviewZoom = "fit" | 0.5 | 1;
