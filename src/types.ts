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

export type ClipType = "video" | "image" | "audio" | "text";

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
  name?: string;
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

export type KfProp = "x" | "y" | "scale" | "scaleX" | "scaleY" | "rotation" | "opacity" | "volumeDb";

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
