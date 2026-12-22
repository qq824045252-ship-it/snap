import type { Preset, Tool } from "../types";
import type { IconName } from "./icons";

/** One common style a tool offers, as the toolbars show it. */
export interface PresetOption {
  id: Preset;
  label: string;
  icon: IconName;
}

/**
 * The common styles each tool draws with, shown on the row under the tools.
 * A tool without an entry (序号) has no presets.
 */
export const TOOL_PRESETS: Partial<Record<Tool, PresetOption[]>> = {
  arrow: [
    { id: "line", label: "直线", icon: "line" },
    { id: "arrow", label: "箭头", icon: "arrow" },
    { id: "double", label: "双向箭头", icon: "double" },
    { id: "dashed", label: "虚线", icon: "dashed" },
    { id: "dashedArrow", label: "虚线箭头", icon: "dashedArrow" },
  ],
  rect: [
    { id: "outline", label: "空心矩形", icon: "rect" },
    { id: "filled", label: "实心矩形", icon: "rectFilled" },
    { id: "dashedRect", label: "虚线矩形", icon: "rectDashed" },
  ],
  ellipse: [
    { id: "outline", label: "空心椭圆", icon: "ellipse" },
    { id: "filled", label: "实心椭圆", icon: "ellipseFilled" },
  ],
  pen: [
    { id: "solid", label: "实色", icon: "pen" },
    { id: "soft", label: "半透明", icon: "penSoft" },
  ],
  highlight: [
    { id: "brush", label: "笔刷", icon: "highlight" },
    { id: "block", label: "色块", icon: "highlightBlock" },
  ],
  mosaic: [
    { id: "pixel", label: "马赛克", icon: "mosaicPixel" },
    { id: "blur", label: "高斯模糊", icon: "mosaicBlur" },
  ],
  dot: [
    { id: "small", label: "小点", icon: "dotSmall" },
    { id: "medium", label: "中点", icon: "dotMedium" },
    { id: "large", label: "大点", icon: "dotLarge" },
  ],
  text: [
    { id: "small", label: "小字", icon: "textSmall" },
    { id: "medium", label: "中字", icon: "textMedium" },
    { id: "large", label: "大字", icon: "textLarge" },
  ],
};
