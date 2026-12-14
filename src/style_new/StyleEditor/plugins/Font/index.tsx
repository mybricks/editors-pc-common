import React, { useState, useCallback, useMemo, useRef, useEffect, CSSProperties } from "react";
import { createPortal } from "react-dom";

import { useEffectiveStyleValue, useStyleChange, useStyleClear, useStyleEditorContext } from "../..";

import {
  Panel,
  Select,
  Toggle,
  ColorEditor,
  InputNumber,
  FontSizeOutlined,
  FontWeightOutlined,
  LineHeightOutlined,
  FontFamilyOutlined,
  LetterSpacingOutlined,
  TextAlignLeftOutlined,
  TextAlignRightOutlined,
  TextAlignCenterOutlined,
  TruncateTextOutlined,
  Dropdown,
  DownOutlined,
  VariableNumberInput,
  VariableList,
  SketchPopup,
  buildDetachMenuOptions,
  getApplyVariableOption,
  APPLY_VARIABLE_ACTION,
  DETACH_VARIABLE_ACTION,
} from "../../components";
import { splitValueAndUnit } from "../../utils";
import { PanelBaseProps, StyleChangeItem, StyleChangeResult } from "../../type";
import { useDragNumber, useLengthInputDrag, useCanvasColorVariables, useCanvasCssVariables, useLengthVarBinding, useStyleDisplayValue, isCssVarValue, useThemeVars } from "../../hooks";
import { Variable } from "../../icons/Variable";
import { FontSetting } from "../../icons/FontSetting";
import { FontSettingTruncation } from "../../icons/FontSettingTruncation";
import { isGradientValue } from "../../helper/gradient-border";
import { toStyleChangeItems } from "../../helper/paint-stack";
import {
  buildGradientTextFill,
  buildSolidTextFill,
  buildTextFillClear,
  isTextFillActive,
  getSolidTextFillColor,
  parseTextFillDisplayValue,
} from "../../helper/text-fill";
import { getColorEditorValue } from "../../helper/get-color-editor-value";
import { normalizeCssValue } from "../../helper/normalize-css-value";
import { createStyleResolution } from "../../../core/style-property";
import { collectCssVarOptions, formatCssVarTitle, parseCssVar, resolveCssVar } from "../../../core/css-var";
import type { EffectiveStyleValue } from "../../../core/zone-tab";
import css from "./index.less";
import lang from '../../../index.i18n'

/** 字号预置档位（对齐 Figma 的字号下拉） */
const FONT_SIZE_PRESETS = [10, 11, 12, 13, 14, 15, 16, 20, 24, 32, 36, 40, 48, 64, 96, 128];

/** 档位全展开，宽度不被长文案撑开（超出走省略号） */
const FONT_SIZE_MENU_STYLE: CSSProperties = { maxHeight: 'none', maxWidth: 132 };

// 按实际值判断能否用作字重：600、45、bold 可用，16px、red 不可用；不判断是否为 var(...)。
function isFontWeightValue(value: string): boolean {
  return /^(normal|bold|bolder|lighter)$/i.test(value) ||
    (/^(?:\d+\.?\d*|\.\d+)$/.test(value) && Number(value) >= 1 && Number(value) <= 1000);
}

// 收集当前画布元素可用的 CSS 变量，只保留值符合字重要求的项，供变量列表展示。
function getFontWeightVariables(scopeEl?: Element | null) {
  return collectCssVarOptions(scopeEl, isFontWeightValue);
}

function getFontWeightTip(value: string, targetDom: Element | null) {
  const variable = parseCssVar(value);
  if (!variable) return lang.fontWeightTip;

  const weight = resolveCssVar(value, targetDom, isFontWeightValue);
  return [
    `${lang.variablePrefix}${variable.varName}`,
    weight && `${lang.valuePrefix}${weight}`,
  ].filter(Boolean).join("<br/>");
}

interface FontProps extends PanelBaseProps {
  value: CSSProperties;
  onChange: (value: StyleChangeItem | StyleChangeItem[]) => StyleChangeResult | void;
}

/** CSS 通用族名及关键字，无需加引号 */
const CSS_FONT_KEYWORDS = new Set([
  'inherit', 'initial', 'unset', 'revert',
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy',
  'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded',
  'emoji', 'math', 'fangsong',
]);

/**
 * 对需要引号的字体名加双引号：
 * - 含非 ASCII 字符（如 微软雅黑）
 * - 含空格（如 Microsoft YaHei、PingFang SC）
 * - CSS 关键字、以 - 开头的系统字体（-apple-system）不加引号
 */
function quoteIfNeeded(fontName: string): string {
  const trimmed = fontName.trim();
  if (CSS_FONT_KEYWORDS.has(trimmed)) return trimmed;
  if (trimmed.startsWith('-')) return trimmed;
  if (/[^\x00-\x7F]/.test(trimmed) || trimmed.includes(' ')) {
    return `"${trimmed}"`;
  }
  return trimmed;
}

/** 字体选项 */
const FONT_FAMILY_OPTIONS = [
  { label: "PingFang SC", value: "PingFang SC" },
  { label: "Microsoft YaHei", value: "Microsoft YaHei" },
  { label: "微软雅黑", value: "微软雅黑" },
  { label: "Arial", value: "Arial" },
  { label: "sans-serif", value: "sans-serif" },
  { label: "Helvetica Neue", value: "Helvetica Neue" },
  { label: "Helvetica", value: "Helvetica" },
  { label: "Hiragino Sans GB", value: "Hiragino Sans GB" },
  { label: "-apple-system", value: "-apple-system" },
  { label: "BlinkMacSystemFont", value: "BlinkMacSystemFont" },
  { label: "Segoe UI", value: "Segoe UI" },
  { label: "Roboto", value: "Roboto" },
  { label: "Noto Sans", value: "Noto Sans" },
  { label: "Apple Color Emoji", value: "Apple Color Emoji" },
  { label: "Segoe UI Emoji", value: "Segoe UI Emoji" },
  { label: "Segoe UI Symbol", value: "Segoe UI Symbol" },
  { label: "Noto Color Emoji", value: "Noto Color Emoji" },
];

const WHITE_SPACE_OPTIONS = [
  { label: "normal", value: "normal" },
  { label: "nowrap", value: "nowrap" },
  { label: "pre-wrap", value: "pre-wrap" },
];

const FONT_SIZE_OPTIONS = [
  { label: "px", value: "px" },
  // { label: "默认", value: "inherit" },
];
const FONT_SIZE_DEFAULT_ACTION = 'fontSizeDefault';
const FONT_WEIGHT_DEFAULT_ACTION = 'fontWeightDefault';
const FONT_SIZE_DISABLED_LIST = ["inherit"];

const LINEHEIGHT_UNIT_DISABLED_LIST = ["default"];
const LETTERSPACING_UNIT_OPTIONS = [
  { label: "px", value: "px" },
  // { label: "继承", value: "inherit" },
  // { label: "默认", value: "normal" },
];
const LETTERSPACING_UNIT_DISABLED_LIST = ["normal", "inherit"];

const TEXT_DECORATION_LENGTH_UNITS = [
  { label: "px", value: "px" },
  { label: "%", value: "%" },
];

const TEXT_DECORATION_STYLE_VALUES = ["solid", "dotted", "dashed", "double", "wavy"] as const;

const DEFAULT_CONFIG = {
  disableTextAlign: false,
  disableFontFamily: false,
  disableColor: false,
  disableFontWeight: false,
  disableFontSize: false,
  disableLineHeight: false,
  disableLetterSpacing: false,
  disableWhiteSpace: false,
  disableTruncateText: false,

  fontfaces: [],
};

const CSS_LENGTH_UNSET_KEYWORDS = ['unset', 'normal', 'inherit', 'initial'];

function isEffectiveStyleConfigured(item?: EffectiveStyleValue): boolean {
  if (!item || item.type === 'computed') return false;
  return !(typeof item.value === 'string' && /^unset$/i.test(item.value.trim()));
}

/** 是否为用户显式配置的长度类样式（非空、非关键字） */
function isConfiguredCssLength(value: unknown): boolean {
  if (value == null || value === '') return false;
  return !CSS_LENGTH_UNSET_KEYWORDS.includes(String(value));
}

/** 只把已解析的 px 计算值当成数值；em、var() 等不能误当成 px。 */
function getComputedCssLengthPx(item?: EffectiveStyleValue, normalValue?: number, preview?: string): number {
  const value = preview ?? item?.computedValue ?? '';
  if (value === 'normal' && normalValue != null) return normalValue;
  const match = String(value).trim().match(/^(-?(?:\d+(?:\.\d+)?|\.\d+))px$/i);
  return match ? Number(match[1]) : NaN;
}

/** 行高单位互转：先归一到 px，再转到目标单位；无效时用 defaultPx */
function convertLineHeightValue(
  num: number,
  fromUnit: string,
  toUnit: string,
  fontSizePx: number,
  defaultPx: number
): string {
  const fs = fontSizePx;
  let px: number;
  if (fromUnit === 'px') px = num;
  else if (fromUnit === '%') px = (num / 100) * fs;
  else px = num * fs; // 倍数（unit === ''）

  if (!px || isNaN(px)) px = defaultPx;

  if (toUnit === 'px') return `${Math.round(px)}px`;
  if (toUnit === '%') return `${parseFloat(((px / fs) * 100).toFixed(2))}%`;
  return `${parseFloat((px / fs).toFixed(2))}`;
}

/** 行高单位 key：仅单位变化时重挂载，避免拖拽改数字导致输入框失焦 */
function getLineHeightUnitKey(val: string | number | null | undefined): string {
  if (val == null || val === '' || !isConfiguredCssLength(val)) return 'default';
  const [, unit] = splitValueAndUnit(String(val));
  return unit || 'ratio';
}

type FontFamilyOption = { label: string; value: string; style?: CSSProperties };
type ExternalFontface = {
  label?: string;
  value?: string;
  /** 字体文件 URL，供导出到 Figma 时加载字形数据使用 */
  url?: string;
};

/** 为字体选项附加 fontFamily，供下拉列表项样式回显 */
function withFontFamilyPreview(option: FontFamilyOption): FontFamilyOption {
  return {
    ...option,
    style: { fontFamily: quoteIfNeeded(option.value) },
  };
}

function normalizeFontfaceOptions(fontfaces: ExternalFontface[] = []): FontFamilyOption[] {
  return fontfaces
    .map((item) => {
      const value = item?.value;
      const label = item?.label;
      if (!value || !label) {
        return null;
      }
      return withFontFamilyPreview({ label, value });
    })
    .filter(Boolean) as FontFamilyOption[];
}

function mergeFontOptionsByValue(...optionGroups: FontFamilyOption[][]): FontFamilyOption[] {
  const map = new Map<string, FontFamilyOption>();
  optionGroups
    .flat()
    .forEach((item) => {
      if (!item?.value) return;
      if (!map.has(item.value)) {
        map.set(item.value, item);
      }
    });
  return Array.from(map.values());
}

function parseFontFamily(fontFamily: any): string[] {
  if (!fontFamily || fontFamily === 'inherit') return [];
  const arr = Array.isArray(fontFamily)
    ? fontFamily
    : (fontFamily as string)
        .split(',')
        .filter(Boolean)
        .map((item: string) => item.trim().replace(/^["']|["']$/g, ''));
  // font-family: A, B, Georgia, "Times New Roman", serif 要完整回显，第五项 serif 也保留。
  return arr;
}

/** 解析当前 textDecoration，返回 'underline' | 'line-through' | 'none' */
function parseTextDecoration(td: string | undefined): 'underline' | 'line-through' | 'none' {
  if (!td || td === 'none') return 'none';
  if (String(td).includes('line-through')) return 'line-through';
  if (String(td).includes('underline')) return 'underline';
  return 'none';
}

function parseTextDecorationStyle(style: string | undefined, shorthand?: string): string {
  if (style && TEXT_DECORATION_STYLE_VALUES.includes(style as any)) return style;
  if (shorthand) {
    const raw = String(shorthand);
    for (const token of ['wavy', 'double', 'dotted', 'dashed', 'solid'] as const) {
      if (raw.includes(token)) return token;
    }
  }
  return 'solid';
}

function parseDecorationLength(value: string | undefined): string | null {
  if (!value || ['auto', 'from-font', 'inherit', 'initial', 'unset', 'none'].includes(value)) {
    return null;
  }
  return value;
}

export function Font({ config, showTitle, onChange: fallbackOnChange }: FontProps) {
  const themeVars = useThemeVars();
  const FONT_WEIGHT_OPTIONS = useMemo(() => [
    { label: lang.fontWeight100, value: "100", suffix: "100" },
    { label: lang.fontWeight200, value: "200", suffix: "200" },
    { label: lang.fontWeight300, value: "300", suffix: "300" },
    { label: lang.fontWeight400, value: "400", suffix: "400" },
    { label: lang.fontWeight500, value: "500", suffix: "500" },
    { label: lang.fontWeight600, value: "600", suffix: "600" },
    { label: lang.fontWeight700, value: "700", suffix: "700" },
    { label: lang.fontWeight800, value: "800", suffix: "800" },
    { label: lang.fontWeight900, value: "900", suffix: "900" },
  ], []);
  const LINEHEIGHT_UNIT_OPTIONS = useMemo(() => [
    { label: lang.lineHeightMultiple, value: "" },
    { label: "px", value: "px" },
    { label: "%", value: "%" },
  ], []);
  const TEXT_DECORATION_STYLE_OPTIONS = useMemo(() => [
    { label: lang.decorationSolid, value: "solid" },
    { label: lang.decorationDotted, value: "dotted" },
    { label: lang.decorationDashed, value: "dashed" },
    { label: lang.decorationDouble, value: "double" },
    { label: lang.decorationWavy, value: "wavy" },
  ], []);
  const context = useStyleEditorContext();
  const effectiveStyle = context?.effectiveStyle;
  const value = useEffectiveStyleValue();
  const fontFamilyField = useStyleDisplayValue('fontFamily');
  const colorDisplayField = useStyleDisplayValue('color');
  const fontWeightField = useStyleDisplayValue('fontWeight');
  const fontSizeField = useStyleDisplayValue('fontSize');
  const lineHeightField = useStyleDisplayValue('lineHeight');
  const letterSpacingField = useStyleDisplayValue('letterSpacing');
  const onChange = useStyleChange(fallbackOnChange);
  const colorField = useStyleClear('color');
  const familyField = useStyleClear('fontFamily');
  const sizeField = useStyleClear('fontSize');
  const weightField = useStyleClear('fontWeight');
  const imageField = useStyleClear('backgroundImage');
  const backgroundColorField = useStyleClear('backgroundColor');
  const solidTextFillColor = getSolidTextFillColor(value as Record<string, any>);
  const colorConfigured = isEffectiveStyleConfigured(effectiveStyle?.color) || (
    isTextFillActive(value as Record<string, any>) &&
    isEffectiveStyleConfigured(solidTextFillColor
      ? effectiveStyle?.backgroundColor : effectiveStyle?.backgroundImage)
  );
  const colorResetToDefault = [
    effectiveStyle?.color,
    effectiveStyle?.WebkitTextFillColor,
    effectiveStyle?.webkitTextFillColor,
  ].some((item) => typeof item?.value === 'string' && /^unset$/i.test(item.value.trim()));
  const familyConfigured = isEffectiveStyleConfigured(effectiveStyle?.fontFamily);
  const editConfig = context?.editConfig;
  const isSoloEdit = !!(
    editConfig?.options && !Array.isArray(editConfig.options) &&
    'soloEdit' in editConfig.options && editConfig.options.soloEdit
  );
  const { targetDom, variableOptions: canvasColorVariables } = useCanvasColorVariables();
  // 变量列表按当前画布元素取值，例如 --weight-bold: 700 会进入列表。
  const { variableOptions: fontWeightVariables } = useCanvasCssVariables(getFontWeightVariables);
  // 保存控件正在显示的值，让选变量、换档位后立即回显，不必等待外部样式回传。
  const [fontWeight, setFontWeight] = useState<string | number | undefined>(value.fontWeight);
  // 变量弹层的开关和定位锚点；弹层从字重字段旁边打开。
  const [fontWeightPickerOpen, setFontWeightPickerOpen] = useState(false);
  const fontWeightAnchorRef = useRef<HTMLDivElement>(null);
  // 区分变量与普通值：var(--weight-bold) 能解析出变量名，700 等普通值返回 null。
  const fontWeightVar = parseCssVar(String(fontWeight));
  // 解绑时需要一个固定字重：优先解析变量值，例如 var(--weight-bold) → 700。
  // 解析不到时读取元素实际生效的字重；不是变量时无需计算解绑值。
  // 这里只读取，供“固定值 (700)”菜单展示和点击解绑时写入，不会主动改样式。
  const resolvedFontWeight = fontWeightVar
    ? resolveCssVar(String(fontWeight), targetDom, isFontWeightValue)
      ?? (targetDom ? window.getComputedStyle(targetDom).fontWeight : undefined)
    : undefined;

  // 切换元素或外部字重值变化后，让本地回显跟随当前元素的样式。
  useEffect(() => {
    setFontWeight(value.fontWeight);
  }, [targetDom, value.fontWeight]);

  // 选择变量、普通档位和解绑共用此入口：先更新回显，再沿用原有样式写入链路。
  const onFontWeightChange = (next: string) => {
    setFontWeight(next);
    onChange({ key: 'fontWeight', value: next });
  };
  // 关闭变量列表，不改变已选中的字重。
  const closeFontWeightPicker = useCallback(() => setFontWeightPickerOpen(false), []);
  // 清空仍由公共逻辑决定删除声明还是写 unset；成功后读取清空后的值更新回显。
  const handleFontWeightClear = () => {
    const result = weightField.clear?.();
    // 公共层未执行清空时保留原值，避免控件显示已清空而样式仍然生效。
    if (result && !result.clearApplied) return;
    setFontWeight(context?.getStylePreview?.('fontWeight', true) || undefined);
  };
  const options = editConfig?.options;
  const zoneTab = options && !Array.isArray(options) && 'zoneTab' in options ? options.zoneTab : null;
  const normalFontResolution = useMemo(() => {
    if (!zoneTab?.pseudo || ![':hover', ':focus', ':active', ':disabled'].includes(zoneTab.pseudo) || !targetDom?.isConnected || !options || Array.isArray(options)) return null;
    // 新增伪类的基础规则可能尚未刷新；只在字体内读取最新常规声明，保留变量和单位。
    const normalTab = options.mergedTabs?.find(tab => !tab.pseudo);
    return normalTab ? createStyleResolution(normalTab, targetDom) : null;
  }, [zoneTab, targetDom, options, effectiveStyle]);
  const getFontPreview = (key: string, computed?: string) => {
    if (effectiveStyle?.[key] && effectiveStyle[key].type !== 'computed') return undefined;
    const declared = normalFontResolution?.get(key).winner?.value;
    return declared && !/^(inherit|initial|unset|revert|revert-layer)$/i.test(declared.trim()) ? declared : computed;
  };
  const textFillStyleRef = useRef<Record<string, any>>(value as Record<string, any>);
  const [textFillAuthored, setTextFillAuthored] = useState(() =>
    colorConfigured
  );
  const [pendingTextFillDefault, setPendingTextFillDefault] = useState(false);
  const [textFillPreviewColor, setTextFillPreviewColor] = useState<string>();
  const [textFillEditorRevision, setTextFillEditorRevision] = useState(0);

  const [cfg] = useState({ ...DEFAULT_CONFIG, ...config });

  const tipWeight = String(fontWeight || fontWeightField.computedPreview || '');
  // 画布样式或主题更新后重读变量，单纯悬停时复用提示。
  const fontWeightTip = useMemo(
    () => cfg.disableFontWeight ? undefined : getFontWeightTip(tipWeight, targetDom),
    [cfg.disableFontWeight, tipWeight, targetDom, effectiveStyle, themeVars, lang.fontWeightTip]
  );

  useEffect(() => {
    const snapshot = Object.fromEntries(
      Object.entries(effectiveStyle || {}).map(([key, item]) => [key, { ...item }])
    );
    // console.log('[样式编辑][EffectiveStyleValue][字体]', snapshot);
  }, [effectiveStyle]);
  const handleTextFillChange = useCallback(
    (input: any) => {
      const next = getColorEditorValue(input);
      if (!next) return;
      setPendingTextFillDefault(false);
      // 清除后首次设置样式时，用新值做过渡回显防止面板闪空
      if (!textFillAuthored) setTextFillPreviewColor(next);
      setTextFillAuthored(true);
      const current = textFillStyleRef.current;
      const nextStyle = isGradientValue(next)
        ? buildGradientTextFill(next, current)
        : buildSolidTextFill(next, current);
      textFillStyleRef.current = { ...current, ...nextStyle };
      onChange(toStyleChangeItems(nextStyle, 'text'));
    },
    [onChange, textFillAuthored]
  );

  const handleTextFillClear = useCallback(() => {
    const cleared = buildTextFillClear(textFillStyleRef.current);
    const changes = toStyleChangeItems(cleared);
    const clearKeys = changes.filter(change => change.value == null).map(change => change.key);
    const clearPlans = context?.getStyleClearPlans?.(clearKeys) ?? clearKeys.flatMap(key => {
      const plan = context?.getStyleProperty?.(key)?.clearPlan;
      return plan ? [plan] : [];
    });
    const clearWritesUnset = clearPlans.some(plan => plan.action === 'write-unset');
    const result = onChange(changes);
    // 文字渐变可能没有独立 color 声明，但关联 paint 清理仍可成功；
    // 只有目标明确不可写时才保留原 UI 状态。
    if (result?.clearUnsupported && !result.clearApplied) return;
    const getStylePreview = context?.getStylePreview;
    const textFillColor = getStylePreview?.('WebkitTextFillColor', true).trim() || '';
    const color = getStylePreview?.('color').trim() || '';
    const previewColor = textFillColor && textFillColor.toLowerCase() !== 'currentcolor'
      ? textFillColor
      : color;
    setPendingTextFillDefault(!!result?.clearApplied && clearWritesUnset);
    setTextFillPreviewColor(previewColor || undefined);
    textFillStyleRef.current = { ...textFillStyleRef.current, ...cleared };
    setTextFillAuthored(false);
    setTextFillEditorRevision((revision) => revision + 1);
  }, [onChange, context?.getStyleProperty, context?.getStyleClearPlans, context?.getStylePreview]);

  const effectiveTextFillValue = parseTextFillDisplayValue(value as Record<string, any>);
  const normalTextFillPreview = !colorConfigured && !colorResetToDefault && !pendingTextFillDefault
    ? parseTextFillDisplayValue(Object.fromEntries(
        ['color', 'backgroundColor', 'backgroundImage', 'backgroundClip', 'WebkitBackgroundClip'].map(key =>
          [key, getFontPreview(key, key === 'color' ? colorDisplayField.computedPreview : undefined)])
      ))
    : undefined;
  // 例如父级 `.logoArea { color: var(--font-color); }`，当前 span 没有自己的 color：
  // computedValue 会保留 `var(--font-color)`，变量当前值 `red` 则由 ColorEditor 解析用于预览。
  const inheritedColor = effectiveStyle?.color?.computedValue;
  const inheritedVariable = isCssVarValue(inheritedColor) ? inheritedColor : undefined;
  // defaultValue 传 `var(--font-color)` 才能显示变量绑定；普通继承 `rgb(...)` 继续走原有回显。
  const textFillValue = textFillPreviewColor ?? (
    textFillAuthored
      ? effectiveTextFillValue
      : normalTextFillPreview || inheritedVariable || effectiveTextFillValue
  );
  // 变量场景不把 `var(--font-color)` 传给 resolvedColor，避免覆盖 ColorEditor 对 targetDom 的解析。
  const textFillComputedColor = textFillPreviewColor ?? (
    solidTextFillColor ? effectiveStyle?.backgroundColor?.computedValue :
    effectiveStyle?.WebkitTextFillColor?.computedValue ??
    effectiveStyle?.webkitTextFillColor?.computedValue ??
    (inheritedVariable ? undefined : inheritedColor) ??
    (colorDisplayField.displaySource === 'normal-computed' ? colorDisplayField.computedPreview : undefined)
  ) as string | undefined;
  // 选色由 ColorEditor 内部同步；key 只随清空或外部数据刷新变化，避免首次选色重挂并关闭弹层。
  let textFillEditorKey = `text-fill-${textFillEditorRevision}`;
  if (isSoloEdit) textFillEditorKey = `text-fill-solo-${textFillEditorRevision}`;

  const textFillSourceRef = useRef({ targetDom, normalTextFillPreview });
  useEffect(() => {
    const previousSource = textFillSourceRef.current;
    const currentFill = parseTextFillDisplayValue(textFillStyleRef.current) || previousSource.normalTextFillPreview || '';
    const incomingFill = effectiveTextFillValue || normalTextFillPreview || '';
    // 状态样式会在本地写入后重建 effectiveStyle；与已提交值一致时保留取色器实例。
    const isStateWriteback = !!zoneTab?.pseudo && previousSource.targetDom === targetDom &&
      normalizeCssValue('background', currentFill) === normalizeCssValue('background', incomingFill);
    textFillSourceRef.current = { targetDom, normalTextFillPreview };
    textFillStyleRef.current = value as Record<string, any>;
    setTextFillAuthored(
      colorConfigured
    );
    setPendingTextFillDefault(false);
    setTextFillPreviewColor(undefined);
    if (!isSoloEdit && !isStateWriteback) setTextFillEditorRevision((revision) => revision + 1);
  }, [targetDom, effectiveStyle, colorConfigured, value.color, value.backgroundImage, value.backgroundColor, isSoloEdit, zoneTab?.pseudo, effectiveTextFillValue, normalTextFillPreview]);

  const [fontFamilyAuthored, setFontFamilyAuthored] = useState(() =>
    familyConfigured
  );
  const [fontFamilyDefaultPreview, setFontFamilyDefaultPreview] = useState<string>();
  const [innerFontFamily, setInnerFontFamily] = useState<string[] | undefined>(() =>
    familyConfigured
      ? parseFontFamily(value.fontFamily)
      : []
  );

  useEffect(() => {
    const authored = familyConfigured;
    setFontFamilyDefaultPreview(undefined);
    setFontFamilyAuthored(authored);
    setInnerFontFamily(authored ? parseFontFamily(value.fontFamily) : []);
  }, [targetDom, familyConfigured, value.fontFamily]);

  const handleFontFamilyClear = useCallback(() => {
    const result = onChange({ key: 'fontFamily', value: null });
    if (result && !result.clearApplied) return;
    const preview = context?.getStylePreview?.('fontFamily', true)?.trim();
    setFontFamilyDefaultPreview(preview || undefined);
    setInnerFontFamily([]);
    setFontFamilyAuthored(false);
  }, [onChange, context?.getStylePreview]);

  const computedFontFamily = fontFamilyDefaultPreview ||
    (fontFamilyField.displaySource === 'normal-computed'
      ? fontFamilyField.computedPreview
      : effectiveStyle?.fontFamily?.computedValue);
  const normalFontFamily = fontFamilyDefaultPreview ? undefined : getFontPreview('fontFamily', fontFamilyField.computedPreview);
  const inheritedFontFamily = parseFontFamily(computedFontFamily)[0];
  const fontFamilyPreview = fontFamilyAuthored
    ? innerFontFamily?.[0] ? quoteIfNeeded(innerFontFamily[0]) : ''
    : normalFontFamily || computedFontFamily;

  // font-family: Georgia, serif 直接展示两项；只有 Arial 时仍可手动切到多字体再添加。
  const [manualMultiMode, setManualMultiMode] = useState(false);
  const isMultiMode = manualMultiMode || (innerFontFamily?.length ?? 0) > 1;
  useEffect(() => setManualMultiMode(false), [targetDom]);

  // font-family: Arial, "Brand Sans", serif 的三个提示名和下拉列表共用同一份候选，避免逐项重新合并。
  const fontFamilyOptions = useMemo(() => {
    const configFontfaces = normalizeFontfaceOptions(cfg.fontfaces as ExternalFontface[]);
    // 固定顺序：预设 → config注入 → context注入，不受当前选中值影响
    const baseOptions = mergeFontOptionsByValue(
      (FONT_FAMILY_OPTIONS as FontFamilyOption[]).map(withFontFamilyPreview),
      configFontfaces,
      normalizeFontfaceOptions(editConfig?.fontfaces || []),
    );
    // 兼容旧数据：当前选中字体不在任何列表中时，追加到末尾（inherit 不作为字体项追加）
    const extraOptions = (innerFontFamily || [])
      .filter((f) => f && f !== 'inherit' && !baseOptions.some((o) => o.value === f))
      .map((f) => withFontFamilyPreview({ label: f, value: f }));
    return extraOptions.length > 0
      ? mergeFontOptionsByValue(baseOptions, extraOptions)
      : baseOptions;
  }, [cfg.fontfaces, innerFontFamily, editConfig?.fontfaces]);

  const previewFamily = parseFontFamily(normalFontFamily)[0] || inheritedFontFamily;
  // 字体绑定的变量按 title / xxx-xx 风格展示
  const fontFamilyDisplayValue = fontFamilyAuthored ? undefined
    : isCssVarValue(previewFamily) ? formatCssVarTitle(parseCssVar(String(previewFamily))?.varName ?? '', themeVars)
      : fontFamilyOptions.find(option => option.value === previewFamily)?.label ?? previewFamily;
  const textAlignValue = value.textAlign ?? getFontPreview('textAlign', context?.getStyleDisplayPreview?.('textAlign'));

  const getTextAlignOptions = useCallback(() => {
    const useStart = ["start", "end"].includes(textAlignValue as any);
    return [
      {
        label: <TextAlignLeftOutlined />,
        value: useStart ? "start" : "left",
        tip: lang.alignLeft,
      },
      { label: <TextAlignCenterOutlined />, value: "center", tip: lang.alignCenter },
      {
        label: <TextAlignRightOutlined />,
        value: useStart ? "end" : "right",
        tip: lang.alignRight,
      },
    ];
  }, [textAlignValue]);

  const fontSizeConfigured = isEffectiveStyleConfigured(effectiveStyle?.fontSize);
  const lineHeightConfigured = isEffectiveStyleConfigured(effectiveStyle?.lineHeight);
  const letterSpacingConfigured = isEffectiveStyleConfigured(effectiveStyle?.letterSpacing);
  const [fontSize, setFontSize] = useState<string | number | null>(() =>
    fontSizeConfigured && isConfiguredCssLength(value.fontSize) ? (value.fontSize as string | number) : null
  );
  const [fontSizeDefaultPreviewPx, setFontSizeDefaultPreviewPx] = useState<number | null>(null);
  const [fontSizeDraftConfigured, setFontSizeDraftConfigured] = useState(false);
  const [fontSizeInputKey, setFontSizeInputKey] = useState(0);
  const [lineHeight, setLineHeight] = useState<string | number | null>(() =>
    lineHeightConfigured && isConfiguredCssLength(value.lineHeight) ? (value.lineHeight as string | number) : null
  );
  const [lineHeightDefaultPreview, setLineHeightDefaultPreview] = useState<string>();
  const lineHeightChangedByInputRef = useRef(false);
  const [letterSpacing, setLetterSpacing] = useState<string | number | null>(() =>
    letterSpacingConfigured && isConfiguredCssLength(value.letterSpacing) ? (value.letterSpacing as string | number) : null
  );
  const [letterSpacingDefaultPreview, setLetterSpacingDefaultPreview] = useState<string>();

  // Tab/元素变化以及外部样式刷新时，按逐属性生效值同步输入框。
  useEffect(() => {
    setFontSizeDefaultPreviewPx(null);
    setFontSizeDraftConfigured(false);
    setFontSize(fontSizeConfigured && isConfiguredCssLength(value.fontSize) ? (value.fontSize as string | number) : null);
  }, [targetDom, fontSizeConfigured, value.fontSize]);

  useEffect(() => {
    setLetterSpacingDefaultPreview(undefined);
    setLetterSpacing(
      letterSpacingConfigured && isConfiguredCssLength(value.letterSpacing) ? (value.letterSpacing as string | number) : null
    );
  }, [targetDom, letterSpacingConfigured, value.letterSpacing]);

  useEffect(() => {
    // 行高独立同步，避免字号/字间距刷新时重新采用清除前的行高快照。
    setLineHeightDefaultPreview(undefined);
    lineHeightChangedByInputRef.current = false;
    setLineHeight(lineHeightConfigured && isConfiguredCssLength(value.lineHeight) ? (value.lineHeight as string | number) : null);
  }, [targetDom, lineHeightConfigured, value.lineHeight]);

  const fontSizePreview = getFontPreview('fontSize', fontSizeField.computedPreview);
  const effectiveDefaultFontSizePx = getComputedCssLengthPx(effectiveStyle?.fontSize, undefined, fontSizeField.computedPreview);
  const defaultFontSizePx = fontSizeDefaultPreviewPx ?? effectiveDefaultFontSizePx;
  const fontSizeUnconfigured = !isConfiguredCssLength(fontSize);
  const showFontSizeDefaultAction = !!sizeField.clear || fontSizeDraftConfigured;
  // 未配置字号时直接回显最终计算值，但仍保持 fontSize 为 null。
  // 这样仅展示默认值不会把它误写成用户显式配置的 font-size。
  const fontSizeDisplayValue = fontSizePreview ? fontSize : fontSizeUnconfigured && Number.isFinite(defaultFontSizePx)
    ? `${defaultFontSizePx}px`
    : fontSize;

  const lineHeightPreview = lineHeightDefaultPreview ?? getFontPreview('lineHeight', lineHeightField.computedPreview);
  const defaultLineHeightPx = getComputedCssLengthPx(effectiveStyle?.lineHeight, undefined, lineHeightDefaultPreview ?? lineHeightField.computedPreview);
  const lineHeightUnconfigured = !isConfiguredCssLength(lineHeight);
  const lineHeightPreviewValue = lineHeightPreview ?? (lineHeightUnconfigured && Number.isFinite(defaultLineHeightPx)
    ? `${defaultLineHeightPx}px`
    : undefined);
  const lineHeightDisplayValue = lineHeightUnconfigured ? null : lineHeight;

  // 常规态和伪类态共用只读预览格式化；px/normal 沿用数值展示，其他单位和变量保留原样。
  const letterSpacingPreviewSource = letterSpacingDefaultPreview
    ?? getFontPreview('letterSpacing', letterSpacingField.computedPreview)
    ?? effectiveStyle?.letterSpacing?.computedValue;
  const letterSpacingPreviewPx = getComputedCssLengthPx(undefined, 0, letterSpacingPreviewSource);
  const letterSpacingPreview = Number.isFinite(letterSpacingPreviewPx)
    ? `${letterSpacingPreviewPx}px`
    : letterSpacingPreviewSource;
  const defaultLetterSpacingPx = getComputedCssLengthPx(effectiveStyle?.letterSpacing, 0, letterSpacingDefaultPreview ?? letterSpacingField.computedPreview);
  const letterSpacingUnconfigured = !isConfiguredCssLength(letterSpacing);

  const [truncateLines, setTruncateLines] = useState<number>(() => {
    const clamp = (value as any).webkitLineClamp;
    return clamp && clamp !== 'none' ? Math.max(1, Number(clamp)) : 1;
  });

  const [isTruncated, setIsTruncated] = useState(() => {
    const v = value as any;
    return v.textOverflow === 'ellipsis' || (v.webkitLineClamp && v.webkitLineClamp !== 'none');
  });

  const [textDecorationValue, setTextDecorationValue] = useState<'none' | 'underline' | 'line-through'>(
    () => parseTextDecoration(value.textDecoration as string)
  );
  const [textDecorationStyleValue, setTextDecorationStyleValue] = useState(
    () => parseTextDecorationStyle(
      (value as any).textDecorationStyle,
      value.textDecoration as string
    )
  );
  const [textUnderlineOffsetValue, setTextUnderlineOffsetValue] = useState<string | null>(
    () => parseDecorationLength((value as any).textUnderlineOffset)
  );
  const [textDecorationThicknessValue, setTextDecorationThicknessValue] = useState<string | null>(
    () => parseDecorationLength((value as any).textDecorationThickness)
  );

  const [isFontStyleItalic, setIsFontStyleItalic] = useState<boolean>(
    () => (value as any).fontStyle === 'italic'
  );

  const [textTransformValue, setTextTransformValue] = useState<string>(
    () => (value as any).textTransform || 'none'
  );

  const [whiteSpaceValue, setWhiteSpaceValue] = useState<string>(
    () => (value as any).whiteSpace || 'normal'
  );

  useEffect(() => {
    const current = value as Record<string, any>;
    const clamp = current.webkitLineClamp ?? current.WebkitLineClamp;
    const nextTruncated = current.textOverflow === 'ellipsis' || (clamp && clamp !== 'none');
    const parsedLines = Number(clamp);
    setTruncateLines(clamp && clamp !== 'none' && Number.isFinite(parsedLines)
      ? Math.max(1, parsedLines)
      : 1);
    setIsTruncated(!!nextTruncated);
    setTextDecorationValue(parseTextDecoration(current.textDecoration));
    setTextDecorationStyleValue(parseTextDecorationStyle(
      current.textDecorationStyle,
      current.textDecoration
    ));
    setTextUnderlineOffsetValue(parseDecorationLength(current.textUnderlineOffset));
    setTextDecorationThicknessValue(parseDecorationLength(current.textDecorationThickness));
    setIsFontStyleItalic(current.fontStyle === 'italic');
    setTextTransformValue(current.textTransform && !['unset', 'initial', 'inherit', 'revert'].includes(current.textTransform)
      ? current.textTransform
      : 'none');
    setWhiteSpaceValue(current.whiteSpace && !['unset', 'initial', 'inherit', 'revert'].includes(current.whiteSpace)
      ? current.whiteSpace
      : 'normal');
  }, [
    (value as any).webkitLineClamp,
    (value as any).WebkitLineClamp,
    (value as any).textOverflow,
    (value as any).textDecoration,
    (value as any).textDecorationStyle,
    (value as any).textUnderlineOffset,
    (value as any).textDecorationThickness,
    (value as any).fontStyle,
    (value as any).textTransform,
    (value as any).whiteSpace,
  ]);

  const [popoverOpen, setPopoverOpen] = useState(false);
  const popoverBtnRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const onFontSizeChange = useCallback(
    (nextFontSize: string | number | null) => {
      setFontSizeDraftConfigured(false);
      if (nextFontSize == null || nextFontSize === '') {
        const result = onChange({ key: "fontSize", value: null });
        if (result?.clearUnsupported && !result.clearApplied) return;
        // 清除声明后直接读取 DOM 的最新计算值。effectiveStyle 的刷新可能晚一拍，
        // 这里的本地预览可确保输入框在同一次交互中立即回填默认字号。
        const preview = context?.getStylePreview?.('fontSize', true);
        const previewPx = Math.round(parseFloat(String(preview ?? '')));
        setFontSizeDefaultPreviewPx(Number.isFinite(previewPx) ? previewPx : null);
        setFontSize(null);
        // 默认态直接输入 0 时，0 只存在于 InputNumber 的草稿中；外部值仍为 null，
        // 因此选择「默认」需要重挂载输入框，确保草稿也立即清空。
        setFontSizeInputKey((key) => key + 1);
        return;
      }

      setFontSizeDefaultPreviewPx(null);
      // 变量值原样落盘
      if (isCssVarValue(nextFontSize)) {
        setFontSize(nextFontSize as string);
        onChange({ key: "fontSize", value: nextFontSize });
        return;
      }

      setFontSize(nextFontSize);
      onChange({ key: "fontSize", value: nextFontSize });
    },
    [onChange, context?.getStylePreview]
  );

  const fontSizeVar = useLengthVarBinding({
    value: fontSize ?? fontSizePreview,
    onChange: onFontSizeChange,
    fallback: Number.isFinite(defaultFontSizePx) ? `${defaultFontSizePx}px` : undefined,
  });

  const onLineHeightChange = useCallback(
    (next: string | number | null, nextFontSize?: string | number) => {
      const changedByInput = lineHeightChangedByInputRef.current;
      lineHeightChangedByInputRef.current = false;
      let value = next;
      // 下拉选择「默认」：清除行高，回到未配置态
      if (value === 'default' || value === 'normal') {
        value = null;
      } else if (value != null && value !== '' && !isCssVarValue(value)) {
        // 变量值不参与单位换算，原样落盘
        const fsSource = String(nextFontSize ?? fontSize ?? '');
        // 字号绑定变量时用解析出的数值做基准，否则 var(--x) 会让换算退化到兜底值
        const fontSizePx = isCssVarValue(fsSource)
          ? (fontSizeVar.resolvedNumber ?? defaultFontSizePx)
          : Number(splitValueAndUnit(fsSource)[0]) || defaultFontSizePx;
        const defaultPx = defaultLineHeightPx;
        const [newNumStr, newUnitRaw] = splitValueAndUnit(String(value));
        const newUnit = newUnitRaw ?? '';
        const newNum = parseFloat(String(newNumStr));

        if (isConfiguredCssLength(lineHeight)) {
          const [oldNumStr, oldUnitRaw] = splitValueAndUnit(String(lineHeight));
          const oldUnit = oldUnitRaw ?? '';
          const oldNum = parseFloat(String(oldNumStr));
          // InputNumber 切单位时数字不变，在此做单位换算；原值为 0 时回退到计算默认值
          if (!isNaN(oldNum) && oldNum === newNum && oldUnit !== newUnit) {
            value = convertLineHeightValue(oldNum, oldUnit, newUnit, fontSizePx, defaultPx);
          }
        } else if (!changedByInput) {
          // 未配置且仅切换单位时，按计算默认值填充；首次手动输入需保留用户提交值。
          if (!Number.isFinite(defaultPx) || !Number.isFinite(fontSizePx) || fontSizePx === 0) return;
          value = convertLineHeightValue(defaultPx, 'px', newUnit, fontSizePx, defaultPx);
        }
      }

      const res = [];
      if (nextFontSize) {
        res.push({ key: "fontSize", value: nextFontSize });
        setFontSize(nextFontSize);
      }
      if (lineHeight !== value) {
        res.push({ key: "lineHeight", value });
        setLineHeight(value);
      }
      if (res.length > 0) {
        const result = onChange(res);
        if (value == null) {
          if (result?.clearUnsupported && !result.clearApplied) {
            setLineHeight(lineHeight);
            return;
          }
          // 外部 effectiveStyle 可能仍是清除前的快照，默认预览需读取清除后的计算值。
          const preview = context?.getStylePreview?.('lineHeight', true)?.trim();
          setLineHeightDefaultPreview(preview || undefined);
        } else {
          setLineHeightDefaultPreview(undefined);
        }
      }
    },
    [lineHeight, fontSize, fontSizeVar.resolvedNumber, defaultFontSizePx, defaultLineHeightPx, onChange, context?.getStylePreview]
  );

  const fontSizePresetItems = useMemo(
    () => FONT_SIZE_PRESETS.map((size) => ({ label: String(size), value: String(size) })),
    []
  );
  const fontSizeVariableMenuOptions = useMemo(() => [
    { label: '默认', value: 'default' },
    { label: '', value: '__fontSizeVariableDefaultDivider__', type: 'divider' as const },
    ...fontSizePresetItems,
  ], [fontSizePresetItems]);

  /** 字号预置列表 + 底部变量入口（图标居中、无文案，对齐 Figma） */
  const fontSizePresetOptions = useMemo(() => ([
    ...(showFontSizeDefaultAction ? [
      { label: lang.defaultLabel, value: FONT_SIZE_DEFAULT_ACTION, type: 'action' as const },
      { label: '', value: '__fontSizeDefaultDivider__', type: 'divider' as const },
    ] : []),
    ...fontSizePresetItems,
    { label: '', value: '__fontSizeVariableDivider__', type: 'divider' as const },
    {
      label: '',
      value: APPLY_VARIABLE_ACTION,
      type: 'action' as const,
      icon: <Variable />,
      disabled: !fontSizeVar.hasVariables,
      tip: fontSizeVar.hasVariables ? lang.applyVariableShort : lang.noSizeVariables,
    },
  ]), [fontSizePresetItems, showFontSizeDefaultAction, fontSizeVar.hasVariables]);

  /** 预置列表的勾选项：取当前字号的 px 数值，不在档位里则不勾 */
  const fontSizePresetValue = useMemo(() => {
    if (fontSizeVar.varRef) return '';
    const [num, unit] = splitValueAndUnit(String(fontSize ?? ''));
    if (unit && unit !== 'px') return '';
    const parsed = parseFloat(String(num));
    return isNaN(parsed) ? '' : String(parsed);
  }, [fontSize, fontSizeVar.varRef]);

  const onLetterSpacingChange = useCallback(
    (value: string | number | null) => {
      const result = onChange({ key: "letterSpacing", value });
      if (value == null) {
        if (result?.clearUnsupported && !result.clearApplied) return;
        // 与行高一致，清除后读最新计算值；normal 由预览格式化为 0px。
        const preview = context?.getStylePreview?.('letterSpacing', true)?.trim();
        setLetterSpacingDefaultPreview(preview || undefined);
      } else {
        setLetterSpacingDefaultPreview(undefined);
      }
      setLetterSpacing(value);
    },
    [onChange, context?.getStylePreview]
  );

  // 仅只读预览值需要直接提交；已有配置继续由 InputNumber 的 blur 路径处理。
  const onLineHeightDragChange = useCallback((next: string) => {
    lineHeightChangedByInputRef.current = true;
    onLineHeightChange(next);
  }, [onLineHeightChange]);
  const getConfiguredFontSizeDragProps = useDragNumber({ continuous: true });
  const getConfiguredLineHeightDragProps = useDragNumber({ continuous: true });
  const getConfiguredLetterSpacingDragProps = useDragNumber({ continuous: true });
  const getPreviewFontSizeDragProps = useLengthInputDrag(fontSizePreview, onFontSizeChange);
  const getPreviewLineHeightDragProps = useLengthInputDrag(lineHeightPreviewValue, onLineHeightDragChange);
  const getPreviewLetterSpacingDragProps = useLengthInputDrag(letterSpacingPreview, onLetterSpacingChange);
  const getDragPropsFontSize = fontSizeUnconfigured && !!fontSizePreview ? getPreviewFontSizeDragProps : getConfiguredFontSizeDragProps;
  const getDragPropsLineHeight = lineHeightUnconfigured && !!lineHeightPreviewValue ? getPreviewLineHeightDragProps : getConfiguredLineHeightDragProps;
  const getDragPropsLetterSpacing = letterSpacingUnconfigured && !!letterSpacingPreview ? getPreviewLetterSpacingDragProps : getConfiguredLetterSpacingDragProps;

  const lineHeightVar = useLengthVarBinding({
    value: lineHeight ?? lineHeightPreview,
    onChange: onLineHeightChange,
    fallback: Number.isFinite(defaultLineHeightPx) ? `${defaultLineHeightPx}px` : undefined,
  });

  const letterSpacingVar = useLengthVarBinding({
    value: letterSpacing ?? letterSpacingPreview,
    onChange: onLetterSpacingChange,
    fallback: Number.isFinite(defaultLetterSpacingPx) ? `${defaultLetterSpacingPx}px` : undefined,
  });
  const letterSpacingVariableMenuOptions = useMemo(() => [
    { label: '默认', value: 'default' },
    ...buildDetachMenuOptions(letterSpacingVar.fallbackValue),
  ], [letterSpacingVar.fallbackValue]);

  /** 行高、字间距的单位菜单末尾统一挂「应用变量...」 */
  const lineHeightUnitOptions = useMemo(() => [
    ...(!lineHeightUnconfigured ? [
      { label: lang.lineHeightDefault, value: 'default' },
      { label: '', value: '__lineHeightDefaultDivider__', type: 'divider' as const },
    ] : []),
    ...LINEHEIGHT_UNIT_OPTIONS,
    { label: '', value: '__variableDivider__', type: 'divider' as const },
    getApplyVariableOption(lineHeightVar.hasVariables),
  ], [lineHeightUnconfigured, lineHeightVar.hasVariables]);

  const letterSpacingUnitOptions = useMemo(() => [
    ...LETTERSPACING_UNIT_OPTIONS,
    { label: '', value: '__variableDivider__', type: 'divider' as const },
    getApplyVariableOption(letterSpacingVar.hasVariables),
  ], [letterSpacingVar.hasVariables]);


  useEffect(() => {
    if (!popoverOpen) return;

    const positionPopover = () => {
      if (!popoverBtnRef.current || !popoverRef.current) return;
      const btnRect = popoverBtnRef.current.getBoundingClientRect();
      const popRect = popoverRef.current.getBoundingClientRect();
      const windowH = window.innerHeight;

      const left = btnRect.right - popRect.width;
      let top = btnRect.bottom + 4;
      if (top + popRect.height > windowH) {
        top = btnRect.top - popRect.height - 4;
      }

      popoverRef.current.style.left = Math.max(8, left) + 'px';
      popoverRef.current.style.top = top + 'px';
      popoverRef.current.style.visibility = 'visible';
    };

    const timer = setTimeout(positionPopover, 0);

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      // Select/单位下拉 portal 挂在 body 上，不能当成点到弹层外
      if (target?.closest?.('[data-dropdown-portal="true"]')) {
        return;
      }
      if (
        popoverRef.current && !popoverRef.current.contains(e.target as Node) &&
        popoverBtnRef.current && !popoverBtnRef.current.contains(e.target as Node)
      ) {
        setPopoverOpen(false);
      }
    };

    document.addEventListener('click', handleClickOutside);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('click', handleClickOutside);
    };
  }, [popoverOpen, textDecorationValue, isTruncated]);

  const applyTruncate = useCallback((lines: number) => {
    if (isNaN(lines) || lines < 1) return;
    if (lines <= 1) {
      // 单行：white-space: nowrap + text-overflow: ellipsis 方案
      setWhiteSpaceValue('nowrap');
      onChange([
        { key: 'textOverflow', value: 'ellipsis' },
        { key: 'overflow', value: 'hidden' },
        { key: 'whiteSpace', value: 'nowrap' },
        { key: 'display', value: null },
        { key: 'WebkitLineClamp', value: null },
        { key: 'WebkitBoxOrient', value: null },
        { key: 'overflowClipMargin', value: null },
        { key: 'maxHeight', value: null },
      ]);
    } else {
      // 多行：display:-webkit-box + -webkit-line-clamp，兼容性最佳。
      // 使用 overflow:clip + overflow-clip-margin:content-box，
      // 裁剪边界从 border-box 收窄到 content-box，
      // 无论 padding 多大都不会有多余行"漏"到 padding 区域。
      setWhiteSpaceValue('normal');
            onChange([
        { key: 'overflow', value: 'clip' },
        { key: 'overflowClipMargin', value: 'content-box' },
        { key: 'whiteSpace', value: 'normal' },
        { key: 'display', value: '-webkit-box' },
        { key: 'WebkitLineClamp', value: String(lines) },
        { key: 'WebkitBoxOrient', value: 'vertical' },
        { key: 'textOverflow', value: null },
        { key: 'height', value: null },
        { key: 'maxHeight', value: null },
      ]);
    }
  }, [onChange, setWhiteSpaceValue]);

  const refresh = useCallback(() => {
    const items: Array<{ key: string; value: any }> = [
      { key: 'color', value: null },
      { key: 'fontSize', value: null },
      { key: 'fontWeight', value: null },
      { key: 'fontFamily', value: null },
      { key: 'lineHeight', value: null },
      { key: 'letterSpacing', value: null },
      { key: 'textAlign', value: null },
      { key: 'whiteSpace', value: null },
      { key: 'textOverflow', value: null },
      { key: 'overflow', value: null },
      { key: 'overflowClipMargin', value: null },
      { key: 'display', value: null },
      { key: 'WebkitLineClamp', value: null },
      { key: 'WebkitBoxOrient', value: null },
      { key: 'maxHeight', value: null },
      { key: 'textDecoration', value: null },
      { key: 'textDecorationStyle', value: null },
      { key: 'textDecorationThickness', value: null },
      { key: 'textUnderlineOffset', value: null },
      // 触发 preservePaintRoles 清除文字渐变栈（仅 null color 不会拆 background-clip:text）
      { key: 'WebkitTextFillColor', value: null },
    ];

    // 主动拆掉 text 层，保留 content / border，避免只靠拦截器猜意图
    if (isTextFillActive(textFillStyleRef.current)) {
      const cleared = buildSolidTextFill('', textFillStyleRef.current);
      items.push(
        ...toStyleChangeItems({
          ...cleared,
          color: null,
          WebkitTextFillColor: null,
        })
      );
    }

    onChange(items);
  }, [onChange]);


  // 截断按钮附着位置计算：依次寻找第一个有实际内容的可见行
  const needTruncateFallback = !cfg.disableTruncateText && cfg.disableTextAlign;
  const lineHeightRowVisible = !(cfg.disableLineHeight && cfg.disableLetterSpacing);
  const weightSizeRowHasContent = !cfg.disableFontWeight || !cfg.disableFontSize;
  const truncateBtnInWeightRow = needTruncateFallback && !lineHeightRowVisible && weightSizeRowHasContent;
  const truncateBtnInColorRow = needTruncateFallback && !lineHeightRowVisible && !weightSizeRowHasContent && !cfg.disableColor;
  const truncateBtnInFamilyRow = needTruncateFallback && !lineHeightRowVisible && !weightSizeRowHasContent && cfg.disableColor && !cfg.disableFontFamily;

  const truncateBtnNode = (
    <div
      ref={popoverBtnRef}
      className={`${css.truncateBtn}${popoverOpen ? ` ${css.active}` : ''}`}
      style={{ position: 'absolute', right: -22, top: '50%', transform: 'translateY(-50%)' }}
      onClick={() => setPopoverOpen(v => !v)}
      data-mybricks-tip={`{content:'${lang.fontSettingsTip}',position:'left'}`}
    >
      <FontSetting />
    </div>
  );

  return (
    <Panel title={lang.fontPanelTitle} showTitle={showTitle} showReset={true} showDelete={false} resetFunction={refresh} collapse={false} keepTopBorder>

      {cfg.disableFontFamily ? null : (
        <Panel.Content style={truncateBtnInFamilyRow ? { position: 'relative' } : undefined}>
          {truncateBtnInFamilyRow ? truncateBtnNode : null}
          {(() => {
            const modeFooter = (
              <div className={css.modeTabBar}>
                <span
                  className={`${css.modeTab} ${!isMultiMode ? css.modeTabActive : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!isMultiMode) return;
                    const first = innerFontFamily?.[0] && innerFontFamily[0] !== 'inherit' ? [innerFontFamily[0]] : [];
                    setInnerFontFamily(first);
                    if (first.length) {
                      setFontFamilyAuthored(true);
                      onChange({ key: 'fontFamily', value: quoteIfNeeded(first[0]) });
                    }
                    setManualMultiMode(false);
                  }}
                >
                  {lang.fontSingle}
                </span>
                <span
                  className={`${css.modeTab} ${isMultiMode ? css.modeTabActive : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isMultiMode) return;
                    setManualMultiMode(true);
                  }}
                >
                  {lang.fontMultiple}
                </span>
              </div>
            );

            // 例：字体框宽 220px 时菜单至少同宽，较长的字体名可撑宽菜单，超过视口时换行。
            // 例：悬停 Arial, serif 时，即使出现清空按钮也保留“字体：Arial，serif”提示，单选 Arial 同理。
            return isMultiMode ? (
              // 多字体模式：搜索 "rob" 只筛选候选 Roboto，已选字体及其优先级仍由原有多选链路维护。
              <Select
                tip={
                  lang.fontFamilyTip +
                  (innerFontFamily?.length && innerFontFamily[0] !== "inherit"
                    ? "：" +
                    innerFontFamily
                      ?.map?.(
                        (item) =>
                          fontFamilyOptions.find(
                            (option) => option.value === item
                          )?.label ?? item
                      )
                      .filter(Boolean)
                      .join("，")
                    : "")
                }
                prefix={<FontFamilyOutlined />}
                style={{ padding: "0 8px", overflow: "hidden" }}
                labelStyle={{
                  textAlign: "left",
                  ...(fontFamilyPreview ? { fontFamily: fontFamilyPreview } : {}),
                }}
                search={{
                  placeholder: lang.searchFonts,
                  emptyText: lang.noMatchingFonts,
                  selectedEmptyText: lang.matchingFontsSelected,
                }}
                options={fontFamilyOptions}
                matchTriggerWidth
                multiple={true}
                value={innerFontFamily}
                clearable={!!familyField.clear}
                keepTipOnHover
                onClear={handleFontFamilyClear}
                onChange={(newValue: string[]) => {
                  let nextValue = newValue.filter((item) => item !== "inherit");
                  // 给 A, B, C, D, serif 添加 Arial，写回 Arial, A, B, C, D, serif，保留所有回退字体。
                  const prev = innerFontFamily ?? [];
                  const added = nextValue.find(v => !prev.includes(v));
                  if (added) {
                    nextValue = [added, ...nextValue.filter(v => v !== added)];
                  }
                  if (!nextValue.length) {
                    handleFontFamilyClear();
                    return;
                  }
                  // 从 Arial, Roboto 删到 Arial 后继续多选，添加 Helvetica 得到 Helvetica, Arial。
                  setManualMultiMode(true);
                  setFontFamilyAuthored(true);
                  onChange({
                    key: 'fontFamily',
                    value: nextValue.map(quoteIfNeeded).join(', '),
                  });
                  setInnerFontFamily(nextValue);
                }}
                onReorder={(newOrder: string[]) => {
                  setInnerFontFamily(newOrder);
                  setFontFamilyAuthored(true);
                  onChange({
                    key: 'fontFamily',
                    value: newOrder.map(quoteIfNeeded).join(', '),
                  });
                }}
                footer={modeFooter}
                displayValue={fontFamilyDisplayValue}
                placeholder=""
              />
            ) : (
              // 单字体模式：搜索 "雅黑" 显示微软雅黑，选择后仍通过原 onChange 写入 fontFamily。
              <Select
                tip={
                  lang.fontFamilyTip +
                  (innerFontFamily?.[0] && innerFontFamily[0] !== "inherit"
                    ? "：" + (fontFamilyOptions.find(o => o.value === innerFontFamily[0])?.label ?? innerFontFamily[0])
                    : "")
                }
                prefix={<FontFamilyOutlined />}
                style={{ padding: "0 8px", overflow: "hidden" }}
                labelStyle={{
                  textAlign: "left",
                  ...(fontFamilyPreview ? { fontFamily: fontFamilyPreview } : {}),
                }}
                search={{
                  placeholder: lang.searchFonts,
                  emptyText: lang.noMatchingFonts,
                }}
                options={fontFamilyOptions}
                matchTriggerWidth
                value={innerFontFamily?.[0] && innerFontFamily[0] !== 'inherit' ? (innerFontFamily[0]?.startsWith('var') ? formatCssVarTitle(parseCssVar(innerFontFamily[0])?.varName ?? '', themeVars) : innerFontFamily[0]) : undefined}
                clearable={!!familyField.clear}
                keepTipOnHover
                onClear={handleFontFamilyClear}
                onChange={(newValue: string) => {
                  setInnerFontFamily([newValue]);
                  setFontFamilyAuthored(true);
                  onChange({ key: 'fontFamily', value: quoteIfNeeded(newValue) });
                }}
                footer={modeFooter}
                displayValue={fontFamilyDisplayValue}
                placeholder=""
              />
            );
          })()}
        </Panel.Content>
      )}
      {cfg.disableColor ? null : (
        <Panel.Content style={truncateBtnInColorRow ? { position: 'relative' } : undefined}>
          {truncateBtnInColorRow ? truncateBtnNode : null}
          <ColorEditor
            key={textFillEditorKey}
            style={{
              flex: 2,
              padding: "6px 0",
              overflow: "hidden",
            }}
            defaultValue={textFillValue}
            resolvedColor={textFillComputedColor}
            variableOptions={canvasColorVariables}
            scopeEl={targetDom}
            showSubTabs={true}
            disableBackgroundImage={true}
            clearable={!!colorField.clear || (isTextFillActive(value as Record<string, any>) &&
              !!(solidTextFillColor ? backgroundColorField.clear : imageField.clear))}
            onClear={handleTextFillClear}
            // `defaultValue` 是 var 时若仍传 inherited=true，ColorEditor 会先显示 #FF0000 输入框，变量胶囊不会渲染。
            inherited={!textFillAuthored && !normalTextFillPreview && !inheritedVariable}
            showInheritedColor
            onChange={handleTextFillChange}
          />
        </Panel.Content>
      )}

      {cfg.disableFontWeight && cfg.disableFontSize ? null : (
        <Panel.Content style={truncateBtnInWeightRow ? { position: 'relative' } : undefined}>

          {cfg.disableFontWeight ? null : (
            <>
              {/* 例：字重框缩到 100px 后，菜单按“标准 400”和“应用变量...”所需宽度展开，避免截字。 */}
              <Select
                tip={fontWeightTip}
                matchTriggerWidth
                prefix={<FontWeightOutlined />}
                style={{
                  flex: 1,
                  padding: "0 8px",
                  overflow: "hidden",
                }}
                labelStyle={{
                  textAlign:"left",
                  marginLeft: '4px',
                  fontWeight: fontWeightVar ? 500 : undefined,
                }}
                value={fontWeight}
                // 例：“标准 400”聚焦显示 400，未修改就失焦不写样式；输入 450 后提交 fontWeight: '450'。
                inputProps={{
                  defaultValue: resolvedFontWeight ?? fontWeight ?? fontWeightField.computedPreview,
                  inputMode: 'decimal',
                  onBlur: (event) => {
                    const next = event.currentTarget.value.trim();
                    if (next !== event.currentTarget.defaultValue && isFontWeightValue(next)) {
                      onFontWeightChange(next);
                    }
                  },
                }}
                displayValue={fontWeightField.displaySource === 'normal-computed'
                  ? isCssVarValue(fontWeightField.computedPreview)
                    ? formatCssVarTitle(parseCssVar(fontWeightField.computedPreview)?.varName ?? '', themeVars)
                    : FONT_WEIGHT_OPTIONS.find(option => option.value === fontWeightField.computedPreview)?.label
                    ?? fontWeightField.computedPreview
                  : undefined}
                options={[
                  // 例：.title { font-weight: 201 } 在首项显示“默认”，点击后沿用清除入口删除字重配置。
                  ...(weightField.clear ? [
                    { label: lang.defaultLabel, value: FONT_WEIGHT_DEFAULT_ACTION, type: 'action' as const },
                    { label: '', value: '__fontWeightDefaultDivider__', type: 'divider' as const },
                  ] : []),
                  ...(fontWeightVar ? [
                    { label: formatCssVarTitle(fontWeightVar.varName, themeVars), value: fontWeight },
                    { label: '', value: '__fontWeightVariableDivider__', type: 'divider' as const },
                  ] : []),
                  ...FONT_WEIGHT_OPTIONS,
                  { label: '', value: '__fontWeightActionsDivider__', type: 'divider' },
                  ...(fontWeightVar && resolvedFontWeight ? buildDetachMenuOptions(resolvedFontWeight) : []),
                  {
                    ...getApplyVariableOption(fontWeightVariables.length > 0),
                    label: fontWeightVar ? lang.replaceVariable : lang.applyVariableTip,
                    tip: fontWeightVariables.length ? undefined : lang.noVariables,
                  },
                ]}
                onChange={onFontWeightChange}
                onAction={(action) => {
                  if (action === FONT_WEIGHT_DEFAULT_ACTION) handleFontWeightClear();
                  else if (action === APPLY_VARIABLE_ACTION) setFontWeightPickerOpen(true);
                  else if (action === DETACH_VARIABLE_ACTION) onFontWeightChange(resolvedFontWeight!);
                }}
              />
              {/* 锚点放在控件后，避免字重控件因不再是首个子元素而多出左边距。 */}
              <div ref={fontWeightAnchorRef} style={{ position: 'absolute', pointerEvents: 'none' }} />
              <SketchPopup
                open={fontWeightPickerOpen}
                mounted={fontWeightPickerOpen}
                anchorRef={fontWeightAnchorRef}
                onClose={closeFontWeightPicker}
                className={css.variablePopup}
              >
                <VariableList
                  list={fontWeightVariables}
                  open={fontWeightPickerOpen}
                  selectedName={fontWeightVar ? String(fontWeight) : undefined}
                  onClose={closeFontWeightPicker}
                  onSelect={(item) => {
                    onFontWeightChange(`var(${item.name})`);
                    closeFontWeightPicker();
                  }}
                />
              </SketchPopup>
            </>
          )}

          {cfg.disableFontSize ? null : (
            <Panel.Item className={css.fontSizeItem} style={{ display: "flex", alignItems: "center", flex: 1, padding: "0 8px", minWidth: 0 }}>
              <div
                ref={fontSizeVar.anchorRef}
                {...(fontSizeVar.varRef
                  ? fontSizeVar.dragProps(lang.dragFontSizeUnbind)
                  : getDragPropsFontSize(
                      fontSizeUnconfigured
                        ? `${defaultFontSizePx}px`
                        : fontSize,
                      lang.dragFontSize
                    ))}
                style={{
                  height: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  minWidth: 15,
                  cursor: "ew-resize"
                }}
              >
                <FontSizeOutlined />
              </div>
              <VariableNumberInput
                binding={fontSizeVar}
                inputKey={`font-size-${fontSizeInputKey}`}
                // 绑定态也给出完整档位列表：顶部单列当前变量，点档位即解绑成固定值
                menuLayout="presetList"
                menuOptions={fontSizeVariableMenuOptions}
                menuStyle={FONT_SIZE_MENU_STYLE}
                onMenuSelect={(size) => onFontSizeChange(`${size}px`)}
                inputProps={{
                  tip: lang.fontSizeTip,
                  type: "number",
                  style: { flex: 1, minWidth: 0, marginLeft: 4 },
                  value: fontSizeDisplayValue,
                  previewValue: fontSizeUnconfigured ? fontSizePreview : undefined,
                  placeholder: '',
                  unitOptions: FONT_SIZE_OPTIONS,
                  onInputValueChange: (nextValue) => {
                    const parsed = parseFloat(nextValue);
                    setFontSizeDraftConfigured(nextValue.trim() !== '' && !isNaN(parsed));
                  },
                  // “默认”已合并到右侧字号档位菜单，避免公共 InputNumber 再生成第二个箭头。
                  clearable: false,
                  onChange: onFontSizeChange,
                  suffix: (
                    <Dropdown
                      className={css.fontSizeArrowWrap}
                      // 档位不多，全展开避免底部的变量入口被滚动区藏住
                      menuStyle={FONT_SIZE_MENU_STYLE}
                      value={fontSizePresetValue}
                      options={fontSizePresetOptions}
                      onClick={(size) => onFontSizeChange(`${size}px`)}
                      onAction={(action) => {
                        if (action === FONT_SIZE_DEFAULT_ACTION) onFontSizeChange(null);
                        else if (action === APPLY_VARIABLE_ACTION) fontSizeVar.openPicker();
                      }}
                    >
                      <span className={css.fontSizeArrow} data-mybricks-tip={lang.fontSizeGradeTip}>
                        <DownOutlined />
                      </span>
                    </Dropdown>
                  ),
                }}
              />
            </Panel.Item>
          )}
          {truncateBtnInWeightRow ? truncateBtnNode : null}
        </Panel.Content>
      )}
      {cfg.disableLineHeight && cfg.disableLetterSpacing ? null : (
        <Panel.Content style={cfg.disableTextAlign && !cfg.disableTruncateText ? { position: 'relative' } : undefined}>
          {cfg.disableLineHeight ? null : (
            <Panel.Item style={{ display: "flex", alignItems: "center", flex: 1, padding: "0 8px" }}>
              <div 
                ref={lineHeightVar.anchorRef}
                {...(lineHeightVar.varRef
                  ? lineHeightVar.dragProps(lang.dragLineHeightUnbind)
                  : getDragPropsLineHeight(
                      lineHeight == null || lineHeight === '' || ['unset', 'normal', 'inherit'].includes(lineHeight as string)
                        ? '1'
                        : lineHeight,
                      lang.dragLineHeight
                    ))}
                style={{ 
                  height: "100%", 
                  display: "flex", 
                  alignItems: "center", 
                  justifyContent: "center", 
                  minWidth: 15,
                  cursor: "ew-resize"
                }}
              >
                <LineHeightOutlined />
              </div>
              <VariableNumberInput
                binding={lineHeightVar}
                inputKey={`lineHeight-${getLineHeightUnitKey(lineHeight ?? lineHeightPreview)}`}
                inputProps={{
                  tip: lang.lineHeightTip,
                  type: "number",
                  style: { flex: 1, minWidth: 0, marginLeft: 4 },
                  value: lineHeightDisplayValue,
                  previewValue: lineHeightUnconfigured ? lineHeightPreviewValue : undefined,
                  placeholder: '',
                  defaultUnitValue: lineHeightPreviewValue ? splitValueAndUnit(lineHeightPreviewValue)[1] ?? 'default' : 'default',
                  unitOptions: lineHeightUnitOptions,
                  unitDisabledList: LINEHEIGHT_UNIT_DISABLED_LIST,
                  hideUnitWhenEmpty: true,
                  showIcon: true,
                  showIconOnHover: true,
                  clearable: !lineHeightUnconfigured,
                  onInputValueChange: () => {
                    lineHeightChangedByInputRef.current = true;
                  },
                  onChange: onLineHeightChange,
                  onAction: (action) => {
                    if (action === APPLY_VARIABLE_ACTION) lineHeightVar.openPicker();
                  },
                }}
              />
            </Panel.Item>
          )}
          {cfg.disableLetterSpacing ? null : (
            <Panel.Item style={{ display: "flex", alignItems: "center", flex: 1, padding: "0 8px" }}>
              <div 
                ref={letterSpacingVar.anchorRef}
                {...(letterSpacingVar.varRef
                  ? letterSpacingVar.dragProps(lang.dragLetterSpacingUnbind)
                  : getDragPropsLetterSpacing(
                      letterSpacingUnconfigured
                        ? letterSpacingPreview
                        : letterSpacing,
                      lang.dragLetterSpacing
                    ))}
                style={{ 
                  height: "100%", 
                  display: "flex", 
                  alignItems: "center", 
                  justifyContent: "center", 
                  minWidth: 15,
                  cursor: "ew-resize"
                }}
              >
                <LetterSpacingOutlined />
              </div>
              <VariableNumberInput
                binding={letterSpacingVar}
                menuOptions={letterSpacingVariableMenuOptions}
                inputProps={{
                  tip: lang.letterSpacingTip,
                  type: "number",
                  style: { flex: 1, minWidth: 0, marginLeft: 4 },
                  value: letterSpacing,
                  previewValue: letterSpacingUnconfigured ? letterSpacingPreview : undefined,
                  placeholder: '',
                  defaultUnitValue: "px",
                  unitOptions: letterSpacingUnitOptions,
                  showIcon: true,
                  showIconOnHover: true,
                  clearable: !letterSpacingUnconfigured,
                  onChange: onLetterSpacingChange,
                  onAction: (action) => {
                    if (action === APPLY_VARIABLE_ACTION) letterSpacingVar.openPicker();
                  },
                }}
              />
            </Panel.Item>
          )}
          {cfg.disableTextAlign && !cfg.disableTruncateText ? (
            <div
              ref={popoverBtnRef}
              className={`${css.truncateBtn}${popoverOpen ? ` ${css.active}` : ''}`}
              style={{ position: 'absolute', right: -22, top: '50%', transform: 'translateY(-50%)' }}
              onClick={() => setPopoverOpen(v => !v)}
              data-mybricks-tip={`{content:'${lang.fontSettingsTip}',position:'left'}`}
            >
              <FontSetting />
            </div>
          ) : null}
        </Panel.Content>
      )}
      {/* {cfg.disableWhiteSpace ? null : (
        <Panel.Content>
          <Select
            tip={lang.textWrapTip}
            prefix={<WhiteSpaceOutlined />}
            style={{ padding: 0, overflow: "hidden" }}
            defaultValue={value.whiteSpace}
            options={WHITE_SPACE_OPTIONS}
            onChange={(value) => onChange({ key: "whiteSpace", value })}
          />
        </Panel.Content>
      )} */}
      {cfg.disableTextAlign ? (
        // 无对齐行时，按钮已合并进行高/字间距行或字重/字号行，无需单独兜底
        null
      ) : (
        <Panel.Content className={css.alignmentRow} style={{ position: 'relative' }}>
          <Toggle
            key={`text-${textAlignValue || ''}`}
            defaultValue={textAlignValue}
            options={getTextAlignOptions()}
            onChange={(v) => {
              onChange({ key: 'textAlign', value: v });
            }}
          />
          {cfg.disableTruncateText ? null : (
            <div
              ref={popoverBtnRef}
              className={`${css.truncateBtn}${popoverOpen ? ` ${css.active}` : ''}`}
              style={{ position: 'absolute', right: -22, top: '50%', transform: 'translateY(-50%)' }}
              onClick={() => setPopoverOpen(v => !v)}
              data-mybricks-tip={`{content:'${lang.fontSettingsTip}',position:'left'}`}
            >
              <FontSetting />
            </div>
          )}
        </Panel.Content>
      )}
      {(!cfg.disableTruncateText && popoverOpen && createPortal(
      <div
        ref={popoverRef}
        className={css.truncatePopover}
        onClick={e => e.stopPropagation()}
      >
        <div className={css.popoverInlineRow}>
          <div className={css.popoverLabel} style={{ marginBottom: 0 }}>{lang.decorationLabel}</div>
          <Panel.Item style={{ padding: 2 }}>
            <div className={css.decoGroup}>
              {([
                { label: <span style={{ fontWeight: 500, fontSize: 13 }}>—</span>, value: 'none', tip: lang.decorationNone },
                { label: <span style={{ textDecoration: 'underline', fontWeight: 500, fontSize: 13 }}>U</span>, value: 'underline', tip: lang.decorationUnderline },
                { label: <span style={{ textDecoration: 'line-through', fontWeight: 500, fontSize: 13 }}>S</span>, value: 'line-through', tip: lang.decorationStrikethrough },
              ] as const).map(({ label, value: v, tip }) => (
                <div
                  key={v}
                  className={`${css.decoBtn}${textDecorationValue === v ? ` ${css.decoBtnActive}` : ''}`}
                  data-mybricks-tip={tip}
                  onClick={() => {
                    setTextDecorationValue(v);
                    if (v === 'none') {
                      setTextDecorationStyleValue('solid');
                      setTextUnderlineOffsetValue(null);
                      setTextDecorationThicknessValue(null);
                      onChange([
                        { key: 'textDecoration', value: null },
                        { key: 'textDecorationStyle', value: null },
                        { key: 'textDecorationThickness', value: null },
                        { key: 'textUnderlineOffset', value: null },
                      ]);
                      return;
                    }
                    onChange({ key: 'textDecoration', value: v });
                  }}
                >
                  {label}
                </div>
              ))}
            </div>
          </Panel.Item>
        </div>
        {textDecorationValue !== 'none' && (
          <>
            <div className={css.popoverInlineRow}>
              <div className={css.popoverLabel} style={{ marginBottom: 0 }}>{lang.decorationStyleLabel}</div>
              <Select
                key={`deco-style-${textDecorationStyleValue}`}
                tip={lang.decorationStyleTip}
                style={{ flex: 1, maxWidth: 120, padding: '0 8px' }}
                value={textDecorationStyleValue}
                options={TEXT_DECORATION_STYLE_OPTIONS}
                onChange={(next) => {
                  setTextDecorationStyleValue(next);
                  onChange({ key: 'textDecorationStyle', value: next === 'solid' ? null : next });
                }}
              />
            </div>
            {textDecorationValue === 'underline' && (
              <div className={css.popoverInlineRow}>
                <div className={css.popoverLabel} style={{ marginBottom: 0 }}>{lang.decorationOffsetLabel}</div>
                <InputNumber
                  tip={lang.underlineOffsetTip}
                  type="number"
                  style={{ flex: 1, maxWidth: 120, padding: '0 8px' }}
                  defaultUnitValue="px"
                  unitOptions={TEXT_DECORATION_LENGTH_UNITS}
                  value={textUnderlineOffsetValue}
                  placeholder=""
                  allowNegative
                  showIcon
                  showIconOnHover
                  onChange={(next) => {
                    setTextUnderlineOffsetValue(next);
                    onChange({ key: 'textUnderlineOffset', value: next });
                  }}
                />
              </div>
            )}
            <div className={css.popoverInlineRow}>
              <div className={css.popoverLabel} style={{ marginBottom: 0 }}>{lang.decorationWeightLabel}</div>
              <InputNumber
                tip={lang.decorationWeightTip}
                type="number"
                style={{ flex: 1, maxWidth: 120, padding: '0 8px' }}
                defaultUnitValue="px"
                unitOptions={TEXT_DECORATION_LENGTH_UNITS}
                value={textDecorationThicknessValue}
                placeholder=""
                showIcon
                showIconOnHover
                onChange={(next) => {
                  setTextDecorationThicknessValue(next);
                  onChange({ key: 'textDecorationThickness', value: next });
                }}
              />
            </div>
          </>
        )}
        <div className={css.popoverInlineRow}>
          <div className={css.popoverLabel} style={{ marginBottom: 0 }}>{lang.italicLabel}</div>
          <Panel.Item style={{ padding: 2 }}>
            <div className={css.decoGroup}>
              {([
                { label: <span style={{ fontWeight: 500, fontSize: 13 }}>—</span>, value: false, tip: lang.italicNone },
                { label: <span style={{ fontStyle: 'italic', fontWeight: 500, fontSize: 13 }}>I</span>, value: true, tip: lang.italicLabel },
              ] as const).map(({ label, value: v, tip }) => (
                <div
                  key={String(v)}
                  className={`${css.decoBtn}${isFontStyleItalic === v ? ` ${css.decoBtnActive}` : ''}`}
                  data-mybricks-tip={tip}
                  onClick={() => {
                    setIsFontStyleItalic(v);
                    onChange({ key: 'fontStyle', value: v ? 'italic' : null });
                  }}
                >
                  {label}
                </div>
              ))}
            </div>
          </Panel.Item>
        </div>
        <div className={css.popoverInlineRow}>
          <div className={css.popoverLabel} style={{ marginBottom: 0 }}>{lang.textCaseLabel}</div>
          <Toggle
            key={`textTransform-${textTransformValue}`}
            defaultValue={textTransformValue}
            options={[
              { label: <span style={{ fontWeight: 500, fontSize: 12 }}>Ag</span>, value: 'none', tip: lang.textCaseDefault },
              { label: <span style={{ fontWeight: 700, fontSize: 12 }}>AG</span>, value: 'uppercase', tip: lang.textCaseUpper },
              { label: <span style={{ fontWeight: 500, fontSize: 12 }}>ag</span>, value: 'lowercase', tip: lang.textCaseLower },
              { label: <span style={{ fontWeight: 500, fontSize: 12, textTransform: 'capitalize' }}>ag</span>, value: 'capitalize', tip: lang.textCaseCapitalize },
            ]}
            onChange={(v) => {
              const next = v as string;
              setTextTransformValue(next);
              onChange({ key: 'textTransform', value: next === 'none' ? null : next });
            }}
          />
        </div>
        <div className={css.popoverInlineRow}>
          <div className={css.popoverLabel} style={{ marginBottom: 0 }}>{lang.textWrapLabel}</div>
          <Toggle
            key={`whiteSpace-${whiteSpaceValue}`}
            defaultValue={whiteSpaceValue}
            options={[
              { label: <span style={{ fontWeight: 500, fontSize: 13 }}>—</span>, value: 'normal', tip: `{content:'${lang.textWrapNormal}',position:'bottom'}` },
              { label: <span style={{ fontWeight: 500, fontSize: 11, letterSpacing: -1 }}>→</span>, value: 'nowrap', tip: `{content:'${lang.textWrapNowrap}',position:'bottom'}` },
              { label: <span style={{ fontWeight: 500, fontSize: 11 }}>¶</span>, value: 'pre-wrap', tip: `{content:'${lang.textWrapPreWrap}',position:'bottom'}` },
            ]}
            onChange={(v) => {
              const next = v as string
              setWhiteSpaceValue(next)
              onChange({ key: 'whiteSpace', value: next === 'normal' ? 'normal' : next })
            }}
          />
        </div>
        <div className={css.popoverInlineRow}>
          <div className={css.popoverLabel} style={{ marginBottom: 0 }}>{lang.textTruncateLabel}</div>
          <Toggle
            key={`truncate-${(value as any).textOverflow || ''}-${(value as any).webkitLineClamp || ''}`}
            defaultValue={
              (value as any).textOverflow === 'ellipsis' ||
              ((value as any).webkitLineClamp && (value as any).webkitLineClamp !== 'none')
                ? 'ellipsis'
                : 'clip'
            }
            options={[
              { label: <span style={{ fontWeight: 500, fontSize: 13 }}>—</span>, value: 'clip', tip: lang.textTruncateNone },
              { label: <FontSettingTruncation />, value: 'ellipsis', tip: lang.textTruncateEllipsis },
            ]}
            onChange={(v) => {
              if (v === 'ellipsis') {
                setIsTruncated(true);
                applyTruncate(truncateLines);
              } else {
                setIsTruncated(false);
                setWhiteSpaceValue('normal');
                onChange([
                  { key: 'textOverflow', value: null },
                  { key: 'overflow', value: null },
                  { key: 'overflowClipMargin', value: null },
                  { key: 'whiteSpace', value: 'normal' },
                  { key: 'WebkitLineClamp', value: null },
                  { key: 'display', value: null },
                  { key: 'WebkitBoxOrient', value: null },
                  { key: 'height', value: null },
                  { key: 'maxHeight', value: null },
                ]);
              }
            }}
          />
        </div>
        {isTruncated && (
          <div className={css.popoverInlineRow}>
            <div className={css.popoverLabel} style={{ marginBottom: 0 }}>{lang.maxLinesLabel}</div>
            <InputNumber
              tip={lang.maxLinesLabel}
              type="number"
              style={{ flex: 1, maxWidth: 120, padding: '0 8px' }}
              defaultUnitValue=""
              value={String(truncateLines)}
              placeholder=""
              fallbackValue={1}
              onChange={(lines) => {
                const parsed = parseInt(String(lines), 10);
                if (isNaN(parsed)) return;
                const n = Math.max(1, parsed);
                setTruncateLines(n);
                applyTruncate(n);
              }}
            />
          </div>
        )}
      </div>,
      document.body
    )) as React.ReactNode}
    </Panel>
  );
}
