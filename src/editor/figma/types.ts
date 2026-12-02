// The parts of Figma's kiwi Message that paste reads (field names as in fig.kiwi; enums decode as their names).
// Everything is optional: kiwi leaves out fields at their defaults.

export type Guid = { sessionID: number; localID: number };
export type Vector = { x: number; y: number };
export type Matrix = { m00: number; m01: number; m02: number; m10: number; m11: number; m12: number };
export type Color = { r: number; g: number; b: number; a: number };
export type NumberValue = { value?: number; units?: "RAW" | "PIXELS" | "PERCENT" };

/** A 4x4 matrix, m<row><column> like Matrix. */
export type Matrix4 = Record<`m${0 | 1 | 2 | 3}${0 | 1 | 2 | 3}`, number>;

/** One function of a freeform 3D transform. Angles in degrees, lengths in px. */
export type TransformFn = {
  type?: "NONE" | "MATRIX_3D" | "PERSPECTIVE" | "TRANSLATE_Z" | "ROTATE_X" | "ROTATE_Y" | "ROTATE_Z";
  value?: { matrix3d?: Matrix4; perspective?: number; rotateAngle?: number; translateValue?: number };
};

/** A layer's 3D transform: the fixed order (perspective, translateZ, rotateX, rotateY, rotateZ) or a function list. */
export type Transform3d = {
  type?: "NONE" | "FIXED_ORDER" | "FREEFORM";
  value?: {
    fixedOrderTransform3d?: {
      perspective?: number;
      translateZ?: number;
      rotateX?: number;
      rotateY?: number;
      rotateZ?: number;
    };
    transformFunctions?: TransformFn[];
  };
  backfaceHidden?: boolean;
};

/** A frame's camera over its children. */
export type Scene3d = {
  perspective?: number;
  perspectiveOrigin?: { x?: NumberValue; y?: NumberValue };
  preserve3d?: boolean;
};

export type Paint = {
  type?: string;
  color?: Color;
  opacity?: number;
  visible?: boolean;
  blendMode?: string;
  stops?: { color: Color; position: number }[];
  transform?: Matrix;
  image?: { hash?: Uint8Array; name?: string; dataBlob?: number };
  imageThumbnail?: { hash?: Uint8Array; dataBlob?: number };
  imageScaleMode?: string;
  scale?: number;
  thumbHash?: Uint8Array;
  originalImageWidth?: number;
  originalImageHeight?: number;
};

export type Effect = {
  type?: string;
  color?: Color;
  offset?: Vector;
  radius?: number;
  spread?: number;
  visible?: boolean;
};

export type Path = { windingRule?: string; commandsBlob?: number; styleID?: number };

export type GridTrackSizing = { type?: string; value?: number };
export type GridTrackSize = { minSizing?: GridTrackSizing; maxSizing?: GridTrackSizing };

export type ComponentPropValue = { boolValue?: boolean; textValue?: TextData; guidValue?: Guid };

export type TextData = { characters?: string; characterStyleIDs?: number[]; styleOverrideTable?: NodeChange[] };

export type NodeChange = {
  guid?: Guid;
  parentIndex?: { guid: Guid; position: string };
  type?: string;
  name?: string;
  description?: string;
  visible?: boolean;
  locked?: boolean;
  opacity?: number;
  blendMode?: string;
  size?: Vector;
  transform?: Matrix;
  transform3d?: Transform3d;
  scene3d?: Scene3d;
  mask?: boolean;
  internalOnly?: boolean;
  resizeToFit?: boolean;
  frameMaskDisabled?: boolean;
  isStateGroup?: boolean;
  overrideKey?: Guid;
  // Paint
  fillPaints?: Paint[];
  strokePaints?: Paint[];
  strokeWeight?: number;
  strokeAlign?: string;
  dashPattern?: number[];
  borderStrokeWeightsIndependent?: boolean;
  borderTopWeight?: number;
  borderRightWeight?: number;
  borderBottomWeight?: number;
  borderLeftWeight?: number;
  effects?: Effect[];
  cornerRadius?: number;
  rectangleCornerRadiiIndependent?: boolean;
  rectangleTopLeftCornerRadius?: number;
  rectangleTopRightCornerRadius?: number;
  rectangleBottomLeftCornerRadius?: number;
  rectangleBottomRightCornerRadius?: number;
  fillGeometry?: Path[];
  strokeGeometry?: Path[];
  vectorData?: { styleOverrideTable?: (NodeChange & { styleID?: number })[] };
  arcData?: { startingAngle?: number; endingAngle?: number; innerRadius?: number };
  // Auto layout
  stackMode?: string;
  stackSpacing?: number;
  stackCounterSpacing?: number;
  stackPadding?: number;
  stackHorizontalPadding?: number;
  stackVerticalPadding?: number;
  stackPaddingRight?: number;
  stackPaddingBottom?: number;
  stackPrimarySizing?: string;
  stackCounterSizing?: string;
  stackPrimaryAlignItems?: string;
  stackCounterAlignItems?: string;
  stackJustify?: string;
  stackCounterAlign?: string;
  stackChildPrimaryGrow?: number;
  stackChildAlignSelf?: string;
  stackPositioning?: string;
  stackWrap?: string;
  // Grid auto layout (stackMode GRID): tracks are maps keyed by GUID, ordered by position; children anchor to a
  // row and a column track by GUID and span a number of them.
  gridRows?: { entries?: { id?: Guid; position?: string }[] };
  gridColumns?: { entries?: { id?: Guid; position?: string }[] };
  gridRowGap?: number;
  gridColumnGap?: number;
  gridRowsSizing?: { entries?: { id?: Guid; trackSize?: GridTrackSize }[] };
  gridColumnsSizing?: { entries?: { id?: Guid; trackSize?: GridTrackSize }[] };
  gridRowAnchor?: Guid;
  gridColumnAnchor?: Guid;
  gridRowSpan?: number;
  gridColumnSpan?: number;
  gridChildHorizontalAlign?: string;
  gridChildVerticalAlign?: string;
  horizontalConstraint?: string;
  verticalConstraint?: string;
  // Text
  textData?: TextData;
  fontName?: { family?: string; style?: string; postscript?: string };
  fontSize?: number;
  lineHeight?: NumberValue;
  letterSpacing?: NumberValue;
  textAlignHorizontal?: string;
  textAlignVertical?: string;
  textAutoResize?: string;
  textCase?: string;
  textDecoration?: string;
  /** In a styleOverrideTable: the style id characters point at (characterStyleIDs). */
  styleID?: number;
  /** A link on the text, or on the characters an override covers. */
  hyperlink?: { url?: string; guid?: Guid; openInNewTab?: boolean };
  // Components
  symbolData?: { symbolID?: Guid; symbolOverrides?: NodeChange[] };
  derivedSymbolData?: NodeChange[];
  guidPath?: { guids?: Guid[] };
  overriddenSymbolID?: Guid;
  componentPropDefs?: { id?: Guid; name?: string; type?: string; isDeleted?: boolean }[];
  componentPropRefs?: { defID?: Guid; componentPropNodeField?: string; isDeleted?: boolean }[];
  componentPropAssignments?: { defID?: Guid; value?: ComponentPropValue }[];
};

export type FigmaMessage = {
  type?: string;
  nodeChanges?: NodeChange[];
  blobs?: { bytes: Uint8Array | Record<string, number> }[];
  pasteFileKey?: string;
};
