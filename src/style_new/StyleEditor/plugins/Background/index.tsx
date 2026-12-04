import { highlightZeroOnFocus, highlightZeroOnMouseDown } from '../../utils'
import React, {
  CSSProperties,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import ColorUtil from "color";
import { HoverPopup } from "../../components/HoverPopup";
import { useApplyStyleMutations, useEffectiveStyleValue, useStyleClear, useStyleEditorContext } from "../..";
import { PanelBaseProps, StyleChangeResult, StyleMutation } from "./../../type";
import { Panel, Colorpicker, UnBindLinkIcon } from "../../components";
import { MinusOutlined, TransparentColorOutlined } from "../../components/Icon";
import { ParseGradient } from "../../components/GradientEditor/GradientParser";
import { splitBackgroundLayers } from "../../helper/gradient-border";
import { useDragNumber, useCanvasColorVariables, useThemeVars } from "../../hooks";
import css from "./index.less";
import lang from "../../../index.i18n";
import {
  BgLayer,
  generateLayerId,
  getColorOpacity,
  setColorOpacity,
  parseLayers,
  detectLayerType,
  serializeLayers,
  getLayerRemovalChanges,
  mergeResolvedLayersWithReadonly,
  interpretPickerChange,
} from "./layers";
import { clipHasText, getBackgroundClip, getContentBackgroundMeta } from "../../helper/paint-stack";
import {
  parseCssVar,
  resolveCssVarColor,
  resolveCssPaintPreview,
  resolveCssVarsInCssValue,
} from "../../../core/resolve-css-var-color";
import type { CssVarColorOption } from "../../../core/resolve-css-var-color";
import { findCssVarReferences, formatCssVarTitle, hasCssVarReference } from "../../../core/css-var";
import { normalizeCssValue } from "../../helper/normalize-css-value";
import { stylePropertyKey } from "../../../core/style-shorthand-groups";
import { getBackgroundColorMigration } from "../../../core/background-color-migration";

function GripIcon() {
  return (
    <svg viewBox="0 0 8 12" fill="currentColor" width="8" height="12">
      <circle cx="2" cy="2" r="1" />
      <circle cx="6" cy="2" r="1" />
      <circle cx="2" cy="6" r="1" />
      <circle cx="6" cy="6" r="1" />
      <circle cx="2" cy="10" r="1" />
      <circle cx="6" cy="10" r="1" />
    </svg>
  );
}

interface BackgroundProps extends PanelBaseProps {
  value: CSSProperties & Record<string, any>;
  onChange: (
    value: { key: string; value: any } | { key: string; value: any }[]
  ) => void;
}

const DEFAULT_CONFIG = {
  disableBackgroundColor: false,
  disableBackgroundImage: false,
  disableGradient: false,
  useImportant: false,
};

const IMAGE_CLEAR_KEYS = ['backgroundImage', 'backgroundSize', 'backgroundRepeat', 'backgroundPosition'] as const;
const BACKGROUND_CLEAR_KEYS = ['backgroundColor', ...IMAGE_CLEAR_KEYS] as const;

function toStyleMutations(changes: Array<{ key: string; value: any }>): StyleMutation[] {
  return changes.map(({ key, value }) => value == null
    ? { type: 'clear', key }
    : { type: 'set', key, value });
}

function getSwatchStyle(
  layer: BgLayer,
  scopeEl?: Element | null,
  resolvedColor?: string,
  imageFit: "cover" | "contain" = "cover",
): CSSProperties {
  if (layer.type === "image") {
    return {
      backgroundImage: layer.value,
      backgroundSize: imageFit,
      backgroundPosition: "center",
      backgroundRepeat: "no-repeat",
    };
  }
  if (layer.type === "gradient") {
    // 编辑器面板不在画布作用域，需把变量解析成具体 paint 才能预览：
    // background-image: var(--g-color); --g-color: linear-gradient(#d22525, #1890ff);
    // paint 解析器认颜色/渐变/url，整段 var() 也能取到渐变；文末 computed 兜底保留。
    const resolved = resolveCssPaintPreview(layer.value, scopeEl);
    if (!resolved.includes("var(")) {
      return { backgroundImage: resolved };
    }
    // 兜底：直接读画布节点已计算的 backgroundImage（变量已被浏览器解析）
    try {
      const computed = scopeEl
        ? (scopeEl.ownerDocument?.defaultView || window)
            .getComputedStyle(scopeEl)
            .backgroundImage
        : "";
      if (computed && computed !== "none") {
        return { backgroundImage: computed };
      }
    } catch {
      // ignore
    }
    return { backgroundImage: resolved };
  }
  // Solid color: when partially transparent, split the swatch left=solid /
  // right=actual opacity (Figma style), so the checkered base shows through.
  const resolvedSolid = resolvedColor || resolveCssVarsInCssValue(layer.value, scopeEl);
  const alpha = getColorOpacity(resolvedSolid);
  if (alpha < 100) {
    try {
      const solidHex = new ColorUtil(resolvedSolid).alpha(1).hex();
      return {
        backgroundImage: `linear-gradient(to right, ${solidHex} 50%, ${resolvedSolid} 50%)`,
      };
    } catch {
      // fall through to plain backgroundColor
    }
  }
  return { backgroundColor: resolvedColor || layer.value || "transparent" };
}

function getLayerLabel(layer: BgLayer): string {
  if (layer.type === "image") return lang.imageLayerLabel;
  if (layer.type === "gradient") return lang.gradientLayerLabel;
  // 原来的 parseCssVar 只能识别整个值是 var(...)；像 rgb(var(...)) 这种写法会识别不到变量名。
  // 这里改为从整段纯色表达式里找 var(...)，让面板也能显示嵌在颜色函数里的变量名。
  const [reference] = findCssVarReferences(layer.value);
  const varName = reference?.varName;
  if (varName) return varName;
  try {
    // 不透明度由右侧百分比单独展示，颜色标签始终显示六位 RGB。
    return new ColorUtil(layer.value).hex().toUpperCase();
  } catch {
    return layer.value || lang.solidLayerLabel;
  }
}

// ── Single Layer Item ───────────────────────────────────────────────────────

interface LayerItemProps {
  layer: BgLayer;
  onLayerChange: (partial: Partial<BgLayer>) => void;
  onLabelPaste: React.ClipboardEventHandler<HTMLInputElement>;
  upload?: (files: File[], args: any) => Promise<string[]>;
  disableBackgroundColor?: boolean;
  disableBackgroundImage?: boolean;
  disableGradient?: boolean;
  variableOptions: CssVarColorOption[];
  resolvedColor?: string;
  scopeEl?: Element | null;
}

function LayerItem({
  layer,
  onLayerChange,
  onLabelPaste,
  upload,
  disableBackgroundColor,
  disableBackgroundImage,
  disableGradient,
  variableOptions,
  resolvedColor,
  scopeEl = null,
}: LayerItemProps) {
  const [colorPickerCtx] = useState<{ open?: () => void }>({});
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState("");
  const labelInputRef = useRef<HTMLInputElement>(null);
  const labelPasteHandledRef = useRef(false);

  const handlePickerChange = useCallback(
    (change: any) => {
      const partial = interpretPickerChange(change, layer);
      if (partial) onLayerChange(partial);
    },
    [layer, onLayerChange]
  );

  const handleOpacityChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const opacity = Math.max(0, Math.min(100, Number(e.target.value)));
      onLayerChange({ value: setColorOpacity(layer.value, opacity) });
    },
    [layer.value, onLayerChange]
  );

  const themeVars = useThemeVars();
  // 复合变量表达式只对纯色层走颜色变量分支；图片、渐变的纯 var(...) 由上面的 parseCssVar 处理。
  const isVariableReference = !!parseCssVar(layer.value) ||
    (layer.type === 'solid' && hasCssVarReference(layer.value));
  // resolvedColor 只认颜色，变量值为渐变/url 时解析不出，改用 paint 解析器取实际值：
  // background-image: var(--g-color) → Value: linear-gradient(#d22525, #1890ff)
  const variableValue = isVariableReference
    ? resolvedColor || resolveCssPaintPreview(layer.value, scopeEl)
    : undefined;
  const variableTip = isVariableReference
    ? [
        `${lang.variablePrefix}${getLayerLabel(layer)}`,
        variableValue && `${lang.valuePrefix}${variableValue}`,
      ].filter(Boolean).join("<br/>")
    : undefined;
  const pickerValue = isVariableReference ? resolvedColor || layer.value : layer.value;
  const opacity = layer.type === "solid" && !isVariableReference
    ? getColorOpacity(layer.value)
    : 100;

  // 解绑：把变量解析出的值内联成字面量图层
  // background-image: var(--g-color) → background-image: linear-gradient(#d22525, #1890ff)
  // 纯色变量仍固化成 hex；解析后仍是 var(...) 说明取不到值，不动作。
  const handleUnbind = useCallback(() => {
    const raw = resolvedColor || resolveCssPaintPreview(layer.value, scopeEl);
    if (hasCssVarReference(raw)) return;
    try {
      const color = new ColorUtil(raw);
      const hex = (color.alpha() === 1 ? color.hex() : color.hexa()).toUpperCase();
      onLayerChange({ type: "solid", value: hex });
    } catch {
      // 渐变 / 图片：固化成同类型字面量
      onLayerChange({ type: detectLayerType(raw), value: raw });
    }
  }, [layer.value, resolvedColor, scopeEl, onLayerChange]);

  // ── Opacity drag scrubbing (reuses useDragNumber hook) ──────────────────
  const getDragProps = useDragNumber({
    min: 0,
    max: 100,
    onDragStart: () => getColorOpacity(layer.value),
    onDragChange: (value) => {
      onLayerChange({ value: setColorOpacity(layer.value, Math.round(value)) });
    },
    onDragEnd: (finalValue) => {
      onLayerChange({ value: setColorOpacity(layer.value, Math.round(finalValue)) });
    },
  });

  const imageValue = useMemo(
    () => ({
      backgroundImage: layer.value,
      backgroundSize: layer.size,
      backgroundRepeat: layer.repeat,
      backgroundPosition: layer.position,
    }),
    [layer.value, layer.size, layer.repeat, layer.position]
  );

  // ── Inline label editing (solid colors only) ─────────────────────────────

  const startEditing = useCallback(() => {
    if (layer.type !== "solid" || isVariableReference) {
      colorPickerCtx.open?.();
      return;
    }
    setEditText(getLayerLabel(layer));
    setEditing(true);
    // Focus the input after render
    setTimeout(() => {
      labelInputRef.current?.select();
    }, 0);
  }, [layer, colorPickerCtx, isVariableReference]);

  const commitEdit = useCallback(() => {
    setEditing(false);
    const raw = editText.trim();
    if (!raw) return;
    // 纯十六进制数字（3/6/8 位、无 #）时自动补上 #，与 ColorEditor 一致
    const normalized = /^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/.test(raw)
      ? `#${raw}`
      : raw;
    try {
      // Preserve original opacity if the user typed a hex without alpha
      const parsed = new ColorUtil(normalized);
      const currentOpacity = getColorOpacity(layer.value);
      // If user input has no alpha component (6-digit hex), keep existing opacity
      const hasAlpha = /^#[0-9a-fA-F]{8}$/.test(normalized) || normalized.toLowerCase().startsWith("rgba");
      const finalColor = hasAlpha
        ? parsed.hexa().toUpperCase()
        : setColorOpacity(parsed.hex().toUpperCase(), currentOpacity);
      // 值未变化时不触发 onChange
      if (finalColor === layer.value) return;
      onLayerChange({ value: finalColor });
    } catch {
      // Invalid color — revert silently
    }
  }, [editText, layer.value, onLayerChange]);

  const handleLabelKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitEdit();
      } else if (e.key === "Escape") {
        setEditing(false);
      }
    },
    [commitEdit]
  );

  return (
    // style={{ marginLeft: 0 }} overrides Panel.Item's :not(:first-child) { margin-left: 4px }
    // which is designed for horizontal flex and would shift rows in a vertical stack
    <Panel.Item className={css.layerRow} style={{ marginLeft: 0 }} activeWhenBlur={false}>
      {/* Drag handle — always visible */}
      <div className={css.dragHandle} data-drag-handle>
        <GripIcon />
      </div>

      {/* Swatch + Color Picker trigger */}
      <Colorpicker
        context={colorPickerCtx}
        value={pickerValue}
        onChange={handlePickerChange}
        onBindingChange={({ value }) => onLayerChange({ type: "solid", value })}
        defaultTab={isVariableReference ? "variable" : undefined}
        canvasVariableOptions={variableOptions}
        selectedVariableName={isVariableReference ? layer.value : undefined}
        showSubTabs={true}
        upload={upload}
        imageValue={imageValue}
        className={css.colorPickerContainer}
        disableBackgroundColor={disableBackgroundColor}
        disableBackgroundImage={disableBackgroundImage}
        disableGradient={disableGradient}
        scopeEl={scopeEl}
      >
        {layer.type === "image" && !!layer.value ? (
          <HoverPopup
            className={css.imagePreviewPopup}
            content={
              <div
                className={css.previewImage}
                style={getSwatchStyle(layer, scopeEl, resolvedColor, "contain")}
              />
            }
          >
            <div className={css.block} style={getSwatchStyle(layer, scopeEl, resolvedColor)} />
          </HoverPopup>
        ) : <div className={css.block} style={getSwatchStyle(layer, scopeEl, resolvedColor)} />}

        <div className={css.icon}>
          <TransparentColorOutlined />
        </div>
      </Colorpicker>

      {/* Label — click to edit inline (solid) or open picker (gradient/image) */}
      {editing ? (
        <input
          ref={labelInputRef}
          className={css.layerLabelInput}
          value={editText}
          onChange={(e) => setEditText(e.target.value)}
          onPaste={(event) => {
            onLabelPaste(event);
            if (event.defaultPrevented) {
              // 粘贴已替换当前图层，旧输入框失焦时不能再提交原来的颜色。
              labelPasteHandledRef.current = true;
              setEditing(false);
            }
          }}
          onBlur={() => {
            if (!labelPasteHandledRef.current) commitEdit();
          }}
          onKeyDown={handleLabelKeyDown}
          spellCheck={false}
        />
      ) : (
        <div className={css.layerLabelArea}>
          <div
            className={css.layerLabel}
            data-mybricks-tip={variableTip}
            onClick={startEditing}
          >
            {/* 变量层显示 title / xxx-xx 风格名，原始变量名收在 hover 提示里 */}
            {isVariableReference ? formatCssVarTitle(getLayerLabel(layer), themeVars) : getLayerLabel(layer)}
          </div>
          {isVariableReference && (
            <div
              className={css.layerUnbind}
              data-mybricks-tip={lang.unbind}
              onClick={handleUnbind}
            >
              <UnBindLinkIcon />
            </div>
          )}
        </div>
      )}

      {/* Opacity */}
      {!isVariableReference && (
        <div className={css.opacity}>
          {layer.type === "solid" ? (
            <input
              className={css.opacityValue}
              type="number"
              min={0}
              max={100}
              value={Math.round(opacity)}
              onFocus={highlightZeroOnFocus}
              onMouseDown={highlightZeroOnMouseDown}
              onChange={handleOpacityChange}
            />
          ) : (
            <span className={css.opacityValue}>100</span>
          )}
          {layer.type === "solid" ? (
            <div
                           {...getDragProps(Math.round(opacity), `{content:'${lang.dragOpacityShort}',position:'left'}`)}
              className={css.opacityUnit}
            >
              %
            </div>
          ) : (
            <div>%</div>
          )}
        </div>
      )}
    </Panel.Item>
  );
}

// ── Main Background Plugin ──────────────────────────────────────────────────

export function Background({
  config,
  showTitle,
  collapse,
  onChange: fallbackOnChange,
}: BackgroundProps) {
  const context = useStyleEditorContext();
  const value = useEffectiveStyleValue() as CSSProperties & Record<string, any>;
  const applyStyleMutations = useApplyStyleMutations(fallbackOnChange);
  const clearColor = useStyleClear('backgroundColor', { mode: 'remove-declaration', fallbackOnChange });
  const clearImages = useStyleClear(IMAGE_CLEAR_KEYS, { mode: 'remove-declaration', fallbackOnChange });
  const clearBackground = useStyleClear(BACKGROUND_CLEAR_KEYS, { mode: 'remove-declaration', fallbackOnChange });
  const { targetDom, variableOptions: canvasVariableOptions } = useCanvasColorVariables();
  const [{ disableBackgroundColor, disableBackgroundImage, disableGradient }] =
    useState({ ...DEFAULT_CONFIG, ...config });

  // ── Layer state ──────────────────────────────────────────────────────────

  // 字体与填充共用 image 时，删最后一层填充仍是改图层列表，不能直接删除整条 background-image。
  // 来源索引随写入立即更新，常规态 value 可能仍停留在添加文字渐变之前。
  const sharesTextBackground = clipHasText(
    context?.getStyleProperty?.('backgroundClip').winner?.value ??
    context?.getStyleProperty?.('WebkitBackgroundClip').winner?.value ??
    getBackgroundClip(value)
  );
  const ownership = {
    backgroundImage: (!!clearImages.clear || sharesTextBackground) && (!context?.getStyleProperty || !!context.getStyleProperty('backgroundImage').winner?.currentState),
    backgroundColor: !!clearColor.clear,
  };
  const colorSource = context?.effectiveStyle?.backgroundColor;
  const declaredColor = context?.getStyleProperty
    ? context.getStyleProperty('backgroundColor').winner?.value
    : colorSource?.value;
  const showTransparentColor = declaredColor != null &&
    (!!context?.getStyleProperty || colorSource?.type !== 'computed') &&
    !/^unset$/i.test(String(declaredColor).trim());
  const ownershipFingerprint = `${ownership.backgroundImage}:${ownership.backgroundColor}`;
  const lastOwnershipRef = useRef(ownershipFingerprint);

  const buildContentFingerprint = (style: Record<string, any>) => {
    const meta = getContentBackgroundMeta(style);
    const bgColor = meta.backgroundColor ?? "";
    return [
      normalizeCssValue('background-image', meta.backgroundImage),
      normalizeCssValue('background-color', bgColor),
      normalizeCssValue('background-size', meta.backgroundSize),
      normalizeCssValue('background-repeat', meta.backgroundRepeat),
      normalizeCssValue('background-position', meta.backgroundPosition),
    ].join("|");
  };

  // 纯 var() 引用的图层要按变量解析出的值定性，否则会当作纯色：
  // background-image: var(--g-color); --g-color: linear-gradient(#d22525, #1890ff);
  // 1) 色块走 background-color 分支渲染渐变 → 无效，显示空白棋盘格；
  // 2) serializeLayers 把纯色层包成 background-image: linear-gradient(var(--g-color), var(--g-color))
  //    → 渐变嵌进渐变，整条声明失效、背景消失。
  // 字面量（linear-gradient(...)、url(...)、颜色）不经过解析，保持不变。
  const resolvePaintType = (layers: BgLayer[]) => layers.map(layer =>
    layer.type !== 'solid' || !parseCssVar(layer.value) ? layer
      : { ...layer, type: detectLayerType(resolveCssPaintPreview(layer.value, targetDom)) });

  const [layers, setLayers] = useState<BgLayer[]>(() => {
    const meta = getContentBackgroundMeta(value as Record<string, any>);
    return resolvePaintType(parseLayers(
      meta.backgroundImage,
      meta.backgroundColor,
      meta.backgroundSize,
      meta.backgroundRepeat,
      meta.backgroundPosition,
      ownership,
      showTransparentColor,
    ));
  });

  // Always-fresh ref — avoids stale closures in handlers (Colorpicker's inner
  // Sketch picker may retain an old onChange callback across re-renders)
  const layersRef = useRef<BgLayer[]>(layers);
  layersRef.current = layers;

  // Guard: skip re-parsing when the value change came from our own emit.
  // Fingerprint 含 content image + 并行属性 + color，避免角色层干扰且能同步外部 color 变更。
  const lastEmittedRef = useRef(
    buildContentFingerprint(value as Record<string, any>)
  );
  const localEmitPendingRef = useRef<string | null>(null);

  useEffect(() => {
    const style = value as Record<string, any>;
    const fingerprint = buildContentFingerprint(style);

    // 之前先拦截旧样式回显，连已变化的删除权限也一起跳过，导致刚换图没有「−」。
    // 现在先同步 canRemove，再按原逻辑拦截旧值；这里只更新权限，保留图片值和图层 ID。
    // 仅调整同步时机，哪些背景允许删除仍由原有 ownership 判断。
    if (ownershipFingerprint !== lastOwnershipRef.current) {
      lastOwnershipRef.current = ownershipFingerprint;
      setLayers(current => current.map(layer => ({
        ...layer,
        canRemove: ownership[layer.sourceProperty || 'backgroundImage'],
      })));
    }
    // 只拦截提交前的旧回显；删除后其他来源的新值不能被当成“旧值”吞掉。
    if (localEmitPendingRef.current !== null) {
      if (fingerprint === localEmitPendingRef.current && fingerprint !== lastEmittedRef.current) return;
      localEmitPendingRef.current = null;
    }
    const meta = getContentBackgroundMeta(style);
    // 默认透明与显式透明可能色值相同，按现有颜色层是否存在决定是否重新解析。
    const transparentDisplayMatches = getColorOpacity(meta.backgroundColor || '') !== 0 ||
      layersRef.current.some(layer => layer.sourceProperty === 'backgroundColor') === showTransparentColor;
    if (fingerprint === lastEmittedRef.current && transparentDisplayMatches) {
      return;
    }
    lastEmittedRef.current = fingerprint;
    lastOwnershipRef.current = ownershipFingerprint;
    setLayers(
      resolvePaintType(parseLayers(
        meta.backgroundImage,
        meta.backgroundColor ?? "",
        meta.backgroundSize,
        meta.backgroundRepeat,
        meta.backgroundPosition,
        ownership,
        showTransparentColor,
      ))
    );
  }, [
    value?.backgroundImage,
    value?.backgroundColor,
    value?.backgroundSize,
    value?.backgroundRepeat,
    value?.backgroundPosition,
    value?.backgroundClip,
    value?.WebkitBackgroundClip,
    value?.backgroundOrigin,
    ownershipFingerprint,
    showTransparentColor,
  ]);

  // ── Emit helper ──────────────────────────────────────────────────────────

  const emitLayers = useCallback(
    (newLayers: BgLayer[], changes = serializeLayers(newLayers), remove?: () => StyleChangeResult | void) => {
      const result = remove ? remove() : applyStyleMutations(toStyleMutations(changes));
      if (result?.clearUnsupported || (remove && result && !result.applied)) return;
      localEmitPendingRef.current = buildContentFingerprint(value as Record<string, any>);
      if (remove && context?.getStyleProperty) {
        // 执行器已同步来源索引，立即展示剩余来源，避免先清空 UI 再吞掉级联回显。
        const remaining = Object.fromEntries(BACKGROUND_CLEAR_KEYS.map(key => [key, context.getStyleProperty!(key).winner?.value ?? '']));
        // 与上面同源解析：删除后剩余值若仍是 var(--g-color)，类型需按渐变参与合并，
        // 否则和界面里 gradient 类型的只读层对不上、被重复插入。
        const resolvedLayers = resolvePaintType(parseLayers(remaining.backgroundImage, remaining.backgroundColor,
          remaining.backgroundSize, remaining.backgroundRepeat, remaining.backgroundPosition, {
            backgroundImage: !!context.getStyleProperty('backgroundImage').winner?.currentState && !!context.getStyleRemovalState?.(IMAGE_CLEAR_KEYS).canClear,
            backgroundColor: !!context.getStyleRemovalState?.(['backgroundColor']).canClear,
          }, !!remaining.backgroundColor && !/^unset$/i.test(String(remaining.backgroundColor).trim())));
        // computed / 外部回显层没有 StyleProperty winner，不能因删除当前状态的新层而丢失。
        const nextLayers = mergeResolvedLayersWithReadonly(resolvedLayers, newLayers);
        const nextSnapshot = Object.fromEntries(
          serializeLayers(nextLayers).map(({ key, value }) => [key, value ?? ''])
        );
        const colorLayer = nextLayers.find(layer =>
          layer.visible && layer.sourceProperty === 'backgroundColor'
        );
        if (colorLayer) nextSnapshot.backgroundColor = colorLayer.value;
        lastEmittedRef.current = buildContentFingerprint(nextSnapshot);
        layersRef.current = nextLayers;
        setLayers(nextLayers);
        return;
      }
      const get = (key: string) =>
        changes.some((c) => c.key === key)
          ? changes.find((c) => c.key === key)?.value ?? ""
          : value?.[key] ?? "";
      lastEmittedRef.current = [
        normalizeCssValue('background-image', get("backgroundImage") || "none"),
        normalizeCssValue('background-color', get("backgroundColor") || ""),
        normalizeCssValue('background-size', get("backgroundSize") || ""),
        normalizeCssValue('background-repeat', get("backgroundRepeat") || ""),
        normalizeCssValue('background-position', get("backgroundPosition") || ""),
      ].join("|");
      // 新增图层写入 image，已有 background-color 图层保留来源，保证后续删除目标正确。
      const nextLayers = changes.some(c => c.key === 'backgroundImage' && c.value != null)
        ? newLayers.map(layer => layer.sourceProperty === 'backgroundColor'
          ? layer
          : { ...layer, sourceProperty: 'backgroundImage' as const })
        : newLayers;
      layersRef.current = nextLayers;
      setLayers(nextLayers);
    },
    [applyStyleMutations, context?.getStyleProperty, context?.getStyleRemovalState, value]
  );

  // ── Layer handlers ───────────────────────────────────────────────────────
  // All handlers read from layersRef.current (not closed-over state) to avoid
  // stale-closure bugs when the Colorpicker's inner Sketch picker retains an
  // old onChange reference across re-renders.

  const panelDeleteRef = useRef<(() => void) | null>(null);

  const handleLayerChange = useCallback(
    (index: number, partial: Partial<BgLayer>) => {
      const currentLayer = layersRef.current[index];
      // 颜色格式归一化比较：currentLayer.value 可能是 rgb() 格式，
      // partial.value 可能是 #rrggbbaa 格式（来自颜色拾取器），需统一转成 hexa 再比较，

      if (partial && Object.keys(partial).length === 1 && 'value' in partial && partial.value != null && currentLayer) {
        try {
          const normalizedCurrent = new ColorUtil(currentLayer.value).hexa().toLowerCase();
          const normalizedNext = new ColorUtil(partial.value).hexa().toLowerCase();
          if (normalizedCurrent === normalizedNext) return;
        } catch {
          // 颜色解析失败（如渐变/图片/CSS 变量），跳过比较，正常提交
        }
      }
      const nextLayers = layersRef.current.map((l, i) => (i === index ? { ...l, ...partial } : l));
      const updatedLayer = nextLayers[index];
      // 之前白色换图后仍标记为 backgroundColor，序列化和下方补写会把 url(...) 当颜色。
      // 现在先改为 backgroundImage：.test { background-color: #fff; }
      // → .test { background-image: url("a.png"); }（旧颜色由 core 的替换计划删除）。
      // 仅影响颜色切图片/渐变，普通改色和已有图片编辑保持原流程。
      if (updatedLayer.sourceProperty === 'backgroundColor' &&
        (updatedLayer.type === 'image' || updatedLayer.type === 'gradient')) {
        updatedLayer.sourceProperty = 'backgroundImage';
      }
      // 补写也按修改后的来源判断，避免换图后再次追加 backgroundColor: url(...)。
      // 仍为颜色且原来源不可删除时，保留原有改色补写，例如 background-color: blue。
      const changes = serializeLayers(nextLayers);
      if (
        updatedLayer.sourceProperty === 'backgroundColor' &&
        currentLayer.canRemove === false &&
        partial.value !== undefined
      ) {
        changes.push({ key: 'backgroundColor', value: updatedLayer.value });
      }
      emitLayers(nextLayers, changes);
    },
    [emitLayers]
  );

  // 粘贴使用独立入口，专用校验不会进入原有的图层编辑路径。
  const handleLabelPaste = (index: number, event: React.ClipboardEvent<HTMLInputElement>) => {
    // 读取剪贴板纯文本并去掉首尾空白，保留渐变中的原始角度和色标。
    const text = event.clipboardData.getData('text/plain').trim();
    // 兼容 Figma "Copy as CSS" 格式：去掉 background: / background-image: 前缀及末尾分号，
    // 若无前缀则原样保留，不影响直接粘贴裸渐变值的既有行为。
    const gradientText = text.replace(/^background(?:-image)?\s*:\s*/i, '').replace(/;$/, '').trim();
    // 仅接管已启用的线性渐变粘贴，其他文本沿用输入框原有行为。
    if (disableGradient || !gradientText.startsWith('linear-gradient(')) return;
    // 由浏览器检查 CSS 合法性，自定义渐变解析器不能完全替代这项校验。
    if (!CSS.supports('background-image', gradientText)) return;

    // 解析器可能抛错，只在粘贴入口捕获，不改变旧编辑路径的异常处理。
    try {
      // 复用括号感知的分层方法逐层检查，避免误拆 rgba(...) 内部的逗号。
      if (!splitBackgroundLayers(gradientText).every(value => {
        // 复用渐变编辑器的解析器，确认该层能读出渐变类型和色标。
        const { type, stops } = ParseGradient(value);
        // 每一层都必须是线性渐变，且至少包含两个色标。
        return type === 'linear-gradient' && stops.length >= 2;
      })) return; // 任一层不符合要求时退出，保留输入框原有的粘贴行为。
    } catch {
      return; // 解析失败时不接管粘贴，也不写入任何填充样式。
    }

    // 复用已有图层解析接口，同色渐变等情况沿用原来的图层分类规则。
    const pastedLayers = parseLayers(gradientText);
    // 从最新图层列表复制一份，避免直接修改当前状态。
    const nextLayers = layersRef.current.slice();
    // 在当前行的位置用粘贴的多层替换这一层，保留其余图层的顺序。
    nextLayers.splice(index, 1, ...pastedLayers);
    // 已成功接管渐变粘贴，阻止浏览器再把原始文本插入输入框。
    event.preventDefault();
    // 复用已有写入入口，统一完成图层序列化、样式提交和本地状态更新。
    emitLayers(nextLayers);
  };

  const handleLayerRemove = useCallback(
    (index: number) => {
      const currentLayers = layersRef.current;
      const changes = getLayerRemovalChanges(currentLayers, index);
      if (!changes.length) return;
      const nextLayers = currentLayers.filter((_, i) => i !== index);
      const updatesSharedImages = sharesTextBackground && currentLayers[index].sourceProperty === 'backgroundImage';
      if (!updatesSharedImages && changes.every(change => change.value == null)) {
        const remove = currentLayers[index].sourceProperty === 'backgroundColor' ? clearColor.clear : clearImages.clear;
        if (remove) emitLayers(nextLayers, changes, remove);
      } else {
        // 共用背景时由 paint-stack 保留文字层；普通多图层删除仍是更新列表。
        emitLayers(nextLayers, changes);
      }
    },
    [emitLayers, clearColor.clear, clearImages.clear, sharesTextBackground]
  );

  const handleAddLayer = useCallback(() => {
    const newLayer: BgLayer = {
      id: generateLayerId(),
      type: "solid",
      value: "#FFFFFF",
      visible: true,
      size: "",
      repeat: "",
      position: "",
      sourceProperty: 'backgroundImage',
      canRemove: true,
    };
    const editOptions = context?.editConfig.options;
    const migration = layersRef.current.some(layer => layer.sourceProperty === 'backgroundColor') && context?.getStyleProperty
      ? getBackgroundColorMigration({ get: context.getStyleProperty }, context.targetDom ?? targetDom,
        !Array.isArray(editOptions) ? editOptions?.comId || '' : '')
      : null;
    if (migration) {
      // 点击前：.demo { background-color: red; }
      // 点击 +：原来的 [红色底色] 变成 [白色图片层, 红色图片层]。
      // 点击后（仅列颜色）：.demo { background-image: linear-gradient(#FFFFFF, #FFFFFF), linear-gradient(red, red); }
      // 若原色是 var(--bg-color)，上面的 red 就保留为 var(--bg-color)；已有图片插在白色层和旧底色层之间。
      const nextLayers = [newLayer, ...layersRef.current.map(layer => layer.sourceProperty === 'backgroundColor'
        ? { ...layer, value: migration.value, sourceProperty: 'backgroundImage' as const, canRemove: true }
        : layer)];
      // .demo { background-color: red; } → 请求中带 background: null，执行器实际删除 background-color。
      // .demo { background: red; }       → 同样的请求，执行器实际删除 background；null 本身不写入 CSS。
      emitLayers(nextLayers, [...serializeLayers(nextLayers), { key: 'background', value: null }]);
    } else {
      emitLayers([newLayer, ...layersRef.current]);
    }
  }, [emitLayers, context?.getStyleProperty, context?.targetDom, context?.editConfig.options, targetDom]);

  const handleReset = useCallback(() => {
    if (clearBackground.clear) emitLayers([], serializeLayers([]), clearBackground.clear);
  }, [emitLayers, clearBackground.clear]);

  // ── Drag-to-reorder ──────────────────────────────────────────────────────

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overState, setOverState] = useState<{ index: number; half: "top" | "bottom" } | null>(null);

  // mousedown 时 e.target 才是真实的鼠标按下元素（input/textarea 等）；
  // 而 dragstart 的 e.target 始终是带 draggable 的 wrapper div，无法直接判断来源。
  // 用 ref 在 mousedown 阶段记录是否应阻止拖拽，避免不必要的 re-render。
  const dragBlockedRef = useRef(false);

  const handleDragStart = useCallback((e: React.DragEvent<HTMLDivElement>, index: number) => {
    if (dragBlockedRef.current) {
      e.preventDefault();
      dragBlockedRef.current = false;
      return;
    }
    setDragIndex(index);
    e.dataTransfer.effectAllowed = "move";
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent<HTMLDivElement>, index: number) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = e.currentTarget.getBoundingClientRect();
    const half = e.clientY < rect.top + rect.height / 2 ? "top" : "bottom";
    setOverState({ index, half });
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>, targetIndex: number) => {
      e.preventDefault();
      if (dragIndex === null) return;

      const rect = e.currentTarget.getBoundingClientRect();
      const half = e.clientY < rect.top + rect.height / 2 ? "top" : "bottom";

      let insertAt = half === "top" ? targetIndex : targetIndex + 1;
      if (dragIndex < insertAt) insertAt -= 1;

      setDragIndex(null);
      setOverState(null);

      if (dragIndex === insertAt) return;

      const newLayers = [...layersRef.current];
      const [removed] = newLayers.splice(dragIndex, 1);
      newLayers.splice(insertAt, 0, removed);
      emitLayers(newLayers);
    },
    [dragIndex, emitLayers]
  );

  const handleDragEnd = useCallback(() => {
    setDragIndex(null);
    setOverState(null);
  }, []);

  // ── Render ───────────────────────────────────────────────────────────────

  // 图层从有到无时必须改变 collapse，才能同步收起 Panel 的手动添加状态。
  const isInherited = collapse === 'inherited';
  const effectiveCollapse = layers.length === 0 ? true : isInherited ? 'inherited' : false;

  const getResolvedLayerColor = (layer: BgLayer) => {
    const resolved = resolveCssVarColor(layer.value, targetDom);
    if (resolved) return resolved;
    const computedColor = colorSource?.computedValue;
    // sourceProperty 为 backgroundColor 表示面板里的“纯色背景图层”，
    // 这个图层可能来自源码的 background-color，也可能来自 background 简写。
    // 只有它包含变量、且 CSSOM 的 computedValue 已解析成具体颜色时，才用计算值兜底。
    // 这样能处理 rgb(var(...))，也不会把仍含 var(...) 的值交给颜色解析器。
    if (
      layer.sourceProperty === 'backgroundColor' &&
      hasCssVarReference(layer.value) &&
      computedColor &&
      !hasCssVarReference(computedColor)
    ) {
      return computedColor;
    }
    return undefined;
  };

  return (
    <Panel
      title={lang.fillPanelTitle}
      showTitle={showTitle}
      collapse={effectiveCollapse}
      onAdd={handleAddLayer}
      showDelete={false}
      deleteRef={panelDeleteRef}
      resetFunction={handleReset}
      rightColumn={
        // 每层独立判断来源；外部层保留等高占位，避免下面的减号错位。
        layers.length > 0 ? (
          <div className={css.deleteColumn}>
            {layers.map((layer, index) => layer.canRemove !== false ? (
              <div
                key={layer.id}
                className={css.deleteBtn}
                onClick={() => handleLayerRemove(index)}
              >
                <MinusOutlined />
              </div>
            ) : <div key={layer.id} title={layer.sourceProperty === 'backgroundColor' ? clearColor.disabledReason : clearImages.disabledReason} style={{ width: 22, height: 26 }} />)}
          </div>
        ) : undefined
      }
    >
      {layers.length > 0 && (
        <div
          className={css.layerList}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              setOverState(null);
            }
          }}
        >
          {layers.map((layer, index) => (
            <div
              key={layer.id}
              className={`${css.layerItemWrapper}${dragIndex === index ? ` ${css.layerDragging}` : ""}`}
              draggable
              onMouseDown={(e) => {
                // 只有从拖拽 handle 按下才允许拖拽，其他区域（label、input、swatch 等）一律阻止
                dragBlockedRef.current = !(e.target as HTMLElement).closest("[data-drag-handle]");
              }}
              onDragStart={(e) => handleDragStart(e, index)}
              onDragOver={(e) => handleDragOver(e, index)}
              onDrop={(e) => handleDrop(e, index)}
              onDragEnd={handleDragEnd}
            >
              {overState?.index === index && overState.half === "top" && dragIndex !== index && (
                <div className={css.dropIndicator} />
              )}
              <LayerItem
                layer={layer}
                onLayerChange={(partial) => handleLayerChange(index, partial)}
                onLabelPaste={(event) => handleLabelPaste(index, event)}
                upload={context?.editConfig?.upload as any}
                disableBackgroundColor={disableBackgroundColor}
                disableBackgroundImage={disableBackgroundImage}
                disableGradient={disableGradient}
                variableOptions={canvasVariableOptions}
                resolvedColor={getResolvedLayerColor(layer)}
                scopeEl={targetDom}
              />
              {overState?.index === index && overState.half === "bottom" && dragIndex !== index && (
                <div className={css.dropIndicator} />
              )}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
