// ============================================================================
// Shared TypeScript Types for PDF MCQ Annotator
// ============================================================================

export type ShapeType = "svg-path" | "svg-code" | "symbol";

export type ToolId = "select" | "pen" | "highlighter" | "eraser" | "stamp" | "text";

export type FontFamilyId = "hand" | "sans" | "mono" | "serif";

export type BorderStyleId = "none" | "solid" | "dashed" | "dotted";

export type TextAlignId = "left" | "center" | "right";

export type SaveStatus = "saved" | "dirty" | "saving" | "error" | "conflict" | "corrupt";

export type ConflictResolution = "keep-local" | "use-disk" | "keep-both";

export type ExportMode = "update-marked" | "append-marked" | "new-copy" | "replace";

export interface ShapeDef {
  id: string;
  name: string;
  type: ShapeType;
  key: string;
  color: string;
  size: number;
  strokeWidth?: number;
  opacity?: number;
  path?: string;
  svgCode?: string;
  symbol?: string;
  viewBox?: string;
  fill?: string;
  builtin?: boolean;
}

export interface ShapeTemplate {
  label: string;
  name: string;
  type: ShapeType;
  symbol?: string;
  path?: string;
  viewBox?: string;
  color: string;
  size: number;
  strokeWidth?: number;
  key: string;
}

export interface IconReplacementPreset {
  label: string;
  type: ShapeType;
  path?: string;
  viewBox?: string;
  strokeWidth?: number;
  symbol?: string;
  fill?: string;
}

export interface ShapeIconPatch {
  type: ShapeType;
  path?: string;
  svgCode?: string;
  symbol?: string;
  viewBox?: string;
  strokeWidth?: number;
  fill?: string;
}

export interface ShapeRenderOverrides {
  color?: string;
  strokeWidth?: number;
  opacity?: number;
  pixelSize?: number;
}

export interface TextStyle {
  fontFamily: FontFamilyId;
  fontSize: number;
  color: string;
  backgroundColor: string;
  bgTransparent: boolean;
  bgOpacity: number;
  borderColor: string;
  borderStyle: BorderStyleId;
  borderWidth: number;
  borderRadius: number;
  textAlign: TextAlignId;
  bold: boolean;
  italic: boolean;
  opacity: number;
  padding: number;
  width?: number;
}

export interface PluginSettings {
  storageFolder: string;
  annotationModeDefault: boolean;
  textboxKey: string;
  selectKey: string;
  penKey: string;
  highlighterKey: string;
  eraserKey: string;
  penColor: string;
  penWidth: number;
  highlighterColor: string;
  highlighterWidth: number;
  highlighterOpacity: number;
  showStatsBadge: boolean;
  shapes: ShapeDef[];
  defaultTextStyle: TextStyle;
  _calligraphicIconsV113?: boolean;
}

export type HotkeyField =
  | "textboxKey"
  | "selectKey"
  | "penKey"
  | "highlighterKey"
  | "eraserKey";

export interface ShapeSnapshot {
  type: ShapeType;
  path: string;
  svgCode: string;
  symbol: string;
  viewBox: string;
  fill: string;
}

export interface StampItem {
  id: string;
  shapeId: string;
  x: number;
  y: number;
  size: number;
  color: string;
  strokeWidth: number;
  opacity: number;
  rotation: number;
  shapeSnapshot: ShapeSnapshot;
}

export interface TextItem extends TextStyle {
  id: string;
  x: number;
  y: number;
  width: number;
  text: string;
}

export type StrokePoint = [number, number];

export interface StrokeItem {
  id: string;
  tool: "pen" | "highlighter";
  color: string;
  width: number;
  opacity: number;
  points: StrokePoint[];
}

export interface PageAnnotations {
  stamps: StampItem[];
  texts: TextItem[];
  strokes: StrokeItem[];
}

export interface AnnotationDoc {
  version: number;
  pdfPath: string;
  updatedAt: string;
  pages: Record<string, PageAnnotations>;
}

export interface ValidationResult {
  ok: boolean;
  doc?: AnnotationDoc;
  reason?: string;
}

export interface ConflictInfo {
  sidecarPath: string;
  diskRaw: string;
  diskDoc: AnnotationDoc | null;
  diskValid: boolean;
  diskReason?: string;
  detectedAt: string;
}

export interface DocumentStateEvent {
  pdfPath: string;
  status: SaveStatus;
  error?: string;
  conflict?: ConflictInfo | null;
  reloaded?: boolean;
}

export interface RenameResult {
  ok: boolean;
  migrated: boolean;
  conflict: boolean;
  backupPath?: string;
  error?: string;
}

export interface FolderValidationResult {
  ok: boolean;
  normalized: string;
  error?: string;
}

export interface FolderMigrationResult {
  ok: boolean;
  fromFolder: string;
  toFolder: string;
  moved: number;
  conflicts: string[];
  rolledBack: boolean;
  error?: string;
}

export interface CursorState {
  pageNum: string | null;
  nx: number;
  ny: number;
  inside: boolean;
}

export interface SelectionState {
  kind: "stamp" | "text";
  pageNum: string;
  id: string;
}

export interface ToolbarPos {
  left: number;
  top: number;
}

export type DrawingState =
  | {
      mode: "draw";
      pageNum: string;
      stroke: StrokeItem;
      activePathEl: SVGPathElement | null;
      pointerId: number;
    }
  | {
      mode: "erase";
      pageNum: string;
      erasedAny: boolean;
      pointerId: number;
    };

export interface PageOverlayEntry {
  pageEl: HTMLElement;
  overlayEl: HTMLDivElement;
  svgEl: SVGSVGElement;
  resizeObserver: ResizeObserver;
}

export interface HistoryEntry {
  kind: "page" | "multi";
  pages: Record<string, PageAnnotations | null>;
}

export interface TextInspectorCallbacks {
  onChange: (patch: Partial<TextStyle>) => void;
  onDelete: () => void;
  onSaveDefault: (styleObj: TextItem) => void;
  onClose?: () => void;
}
