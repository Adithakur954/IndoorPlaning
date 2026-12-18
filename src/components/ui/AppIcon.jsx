import React from "react";
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Boxes, Cable, Check, ChevronDown, ChevronRight, ChevronUp, CornerDownRight, CornerRightDown,
  CircleHelp, Clock3, Copy, Download, FilePlus2, FolderOpen, Grid2X2, Hexagon, List,
  Maximize, Minus, MoreHorizontal, MousePointer2, Move, Pencil, Pentagon, Plus, Radio, RectangleHorizontal, RotateCcw, RotateCw, Route,
  Search, Settings, Settings2, Share2, Star, Trash2, Upload, Wifi, X, ZoomIn, ZoomOut,
} from "lucide-react";

const ICONS = {
  add: FilePlus2, arrowDown: ArrowDown, arrowLeft: ArrowLeft, arrowRight: ArrowRight, arrowUp: ArrowUp,
  cable: Cable, direct: Minus, manual: Pencil, orthogonal: CornerDownRight, route: Route, plus: Plus,
  orthogonalHorizontal: CornerRightDown,
  check: Check, chevronDown: ChevronDown, chevronRight: ChevronRight, chevronUp: ChevronUp, close: X, copy: Copy,
  flip: RotateCw, snap: Settings2, undo: RotateCcw, deleteBend: Minus, straighten: Minus, tidy: Route,
  delete: Trash2, download: Download, folderOpen: FolderOpen, help: CircleHelp, move: Move,
  minus: Minus, rotateLeft: RotateCcw, rotateRight: RotateCw, search: Search, settings: Settings,
  upload: Upload, zoomIn: ZoomIn, zoomOut: ZoomOut, fit: Maximize,
  wifi: Wifi, cellular: Radio, projects: Boxes, recent: Clock3, favorite: Star,
  import: Upload, share: Share2, rename: Pencil, duplicate: Copy,
  list: List, grid: Grid2X2, more: MoreHorizontal, settings2: Settings2,
  cursor: MousePointer2, rectangle: RectangleHorizontal, polygon: Pentagon, boundary: Hexagon,
};

export function AppIcon({ name, size = 18, strokeWidth = 1.7, ...props }) {
  const Icon = ICONS[name] || CircleHelp;
  return <Icon size={size} strokeWidth={strokeWidth} aria-hidden="true" focusable="false" {...props} />;
}

export function IconButton({ icon, label, title = label, size = 18, className = "", children, ...props }) {
  return <button type="button" className={`icon-button ${className}`.trim()} aria-label={label} title={title} {...props}>
    <AppIcon name={icon} size={size} />{children}
  </button>;
}
