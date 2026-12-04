import React, {
  useState,
  useRef,
  ReactNode,
  useCallback,
  CSSProperties,
  useEffect,
} from "react";

import { useUpdateEffect } from "../../hooks";
import { Panel, Dropdown, DownOutlined } from "../";
import { ClearButton } from "../ClearButton";
import type { DropdownSearch } from "../DropDown";

import css from "./index.less";

interface SelectProps {
  value?: any;
  prefix?: ReactNode;
  defaultValue?: any;
  style?: CSSProperties;
  labelStyle?: CSSProperties;
  onChange: (value: any) => void;
  onAction?: (value: any) => void;
  onReorder?: (newOrder: any[]) => void;
  options: Array<{ value: any; label: string | number; suffix?: string | number; type?: 'action' | 'divider'; checked?: boolean; icon?: ReactNode; iconSize?: 'sm' | 'md'; disabled?: boolean; style?: CSSProperties; tip?: string }>;
  multiple?: boolean;
  /** 是否展示下拉的icon */
  showIcon?: boolean;
  /** hover 时隐藏单位文案、仅显示下拉箭头（需配合 showIcon） */
  showIconOnHover?: boolean;
  /** 隐藏当前选中 label，只保留下拉箭头 */
  hideLabel?: boolean;
  labelClassName?: string;
  iconClassName?: string;
  tip?: string;
  /** 清除按钮出现时，字段本身仍保留悬停提示。 */
  keepTipOnHover?: boolean;
  disabled?: boolean;
  clearable?: boolean;
  onClear?: () => void;
  placeholder?: string;
  /** 仅覆盖当前回显文案，不改变真实选中值或下拉勾选状态。 */
  displayValue?: ReactNode;
  /** 例：字重“标准 400”点击后输入 400，失焦后恢复选项文案；只有箭头打开菜单。 */
  inputProps?: React.InputHTMLAttributes<HTMLInputElement>;
  /** 固定在下拉底部的自定义内容，不随列表滚动 */
  footer?: ReactNode;
  /** 例如 search={{ placeholder: '搜索单位', emptyText: '未找到单位' }}；不传时保留原列表。 */
  search?: DropdownSearch;
}

export function Select({
  value: propsValue,
  prefix,
  defaultValue,
  style = {padding: "0 8px"},
  labelStyle,
  onChange,
  onAction,
  onReorder,
  options,
  showIcon = true,
  showIconOnHover = false,
  hideLabel = false,
  labelClassName,
  iconClassName,
  multiple = false,
  tip,
  keepTipOnHover = false,
  disabled = false,
  clearable = false,
  onClear,
  placeholder,
  displayValue,
  inputProps,
  footer,
  search,
}: SelectProps) {
  const [value, setValue] = useState(propsValue !== undefined ? propsValue : defaultValue);
  const [hovered, setHovered] = useState(false);
  const [editing, setEditing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [label, setLabel] = useState(
    Array.isArray(value)
      ? value
          .map((v) => options.find(({ value }) => value === v)?.label)
          .join(",")
      : options.find(({ value: optionValue }) => optionValue === value)?.label || value
  );

  // 用 ref 保持最新值，避免 useCallback([]依赖) 闭包读到旧值（模式切换时 multiple/options/onChange 会变）
  const multipleRef = useRef(multiple);
  multipleRef.current = multiple;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const handleDropDownClick = useCallback((clickValue: any) => {
    const clickedOption = optionsRef.current.find(o => o.value === clickValue);
    if (clickedOption?.disabled) return;
    if (clickedOption?.type === 'action') {
      onActionRef.current?.(clickValue);
      return;
    }
    setValue((value: any) => {
      if (multipleRef.current) {
        const nextValue = Array.isArray(value) ? value.slice() : [value];
        const index = nextValue.indexOf(clickValue);
        if (index > -1) {
          nextValue.splice(index, 1);
        } else {
          nextValue.push(clickValue);
        }
        setLabel(
          nextValue
            .map((v) => optionsRef.current.find(({ value }) => value === v)?.label ?? v)
            .filter(Boolean)
            .join(",")
        );
        onChangeRef.current(nextValue);
        return nextValue;
      }

      if (value !== clickValue) {
        setLabel(optionsRef.current.find(({ value }) => value === clickValue)?.label ?? clickValue);
        onChangeRef.current(clickValue);
      }

      return clickValue;
    });
  }, []);

  useUpdateEffect(() => {
    setValue(propsValue);
  }, [propsValue]);

  useEffect(() => {
    setLabel(
      Array.isArray(propsValue)
        ? propsValue
            .map((v) => options.find(({ value }) => value === v)?.label)
            .join(",")
        : options.find(({ value: optionValue }) => optionValue === value)?.label || value
    );
  }, [value]);

  const hasDisplayValue = displayValue !== undefined && displayValue !== null && displayValue !== '';
  // 例：手输 401 失焦后直接展示 401；输入 700 则展示“粗体 700”，不等缓存同步而闪回“标准 400”。
  const displayValueSource = inputProps ? propsValue : value;
  const displayLabel = inputProps
    ? options.find(option => option.value === displayValueSource)?.label ?? displayValueSource
    : label;

  return (
    <Panel.Item
      style={style}
    >
      <Dropdown
        multiple={multiple}
        options={options}
        value={displayValueSource}
        onClick={handleDropDownClick}
        onAction={onAction}
        onReorder={onReorder ? (newOrder) => {
          setValue(newOrder);
          setLabel(newOrder.map((v) => options.find(({ value }) => value === v)?.label ?? v).join(","));
          onReorder(newOrder);
        } : undefined}
        disabled={disabled}
        footer={footer}
        search={search}
      >
        <div
          data-mybricks-tip={clearable && hovered && !keepTipOnHover ? undefined : tip}
          className={`${css.select}${disabled ? ` ${css.disabled}` : ''}${showIconOnHover && !hideLabel ? ` ${css.iconOnHover}` : ''}${showIconOnHover && hideLabel ? ` ${css.iconHoverOnly}` : ''}`}
          style={showIcon ? {} : { padding: 0 }}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          onClick={inputProps ? (event) => {
            if ((event.target as Element).closest('[data-select-icon]')) return;
            event.stopPropagation();
            if (!disabled) setEditing(true);
          } : undefined}
        >
          {prefix && <div className={css.prefix}>{prefix}</div>}
          {!hideLabel && (
            <div
              style={labelStyle}
              className={`${css.value}${labelClassName ? ` ${labelClassName}` : ''}${!displayLabel && !hasDisplayValue && placeholder ? ` ${css.placeholder}` : ''}`}
            >
              {editing && inputProps ? (
                <input
                  {...inputProps}
                  ref={inputRef}
                  autoFocus
                  className={css.valueInput}
                  onBlur={(event) => {
                    setEditing(false);
                    inputProps.onBlur?.(event);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                />
              ) : (
                <span className={css.valueText}>
                  {displayLabel || (hasDisplayValue ? displayValue : placeholder)}
                  {!Array.isArray(displayValueSource) && options.find(o => o.value === displayValueSource)?.suffix
                    ? <span className={css.valueSuffix}>{options.find(o => o.value === displayValueSource)?.suffix}</span>
                    : null
                  }
                </span>
              )}
            </div>
          )}
          {/* 例：手输 450 后仍保留箭头；清除草稿 650 时先还原并失焦，再清除样式，避免写回草稿或残留高亮。 */}
          {inputProps && clearable && hovered && (
            <ClearButton visible className={css.icon} onClick={() => {
              if (inputRef.current) {
                inputRef.current.value = inputRef.current.defaultValue;
                inputRef.current.blur();
              }
              onClear?.();
            }} />
          )}
          {showIcon && (
            !inputProps && clearable && hovered
              ? (
                <ClearButton visible className={css.icon} onClick={() => onClear?.()} />
              )
              : (
                <span
                  className={`${css.icon}${iconClassName ? ` ${iconClassName}` : ''}`}
                  data-select-icon={1}
                  {...(showIconOnHover && hideLabel ? { 'data-unit-arrow': '' } : {})}
                >
                  <DownOutlined />
                </span>
              )
          )}
        </div>
      </Dropdown>
    </Panel.Item>
  );
}
