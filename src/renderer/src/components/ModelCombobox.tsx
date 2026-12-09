import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icons'
import { useMenuFocus } from './useMenuFocus'

interface ModelComboboxProps {
  id: string
  value: string
  models: string[]
  disabled?: boolean
  dialogOpen?: boolean
  inputRef?: RefObject<HTMLInputElement>
  onChange: (value: string) => void
}

export function ModelCombobox({
  id,
  value,
  models,
  disabled = false,
  dialogOpen = true,
  inputRef,
  onChange
}: ModelComboboxProps): React.JSX.Element {
  const localRef = useRef<HTMLInputElement>(null)
  const inputEl = inputRef ?? localRef
  const wrapperRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const skipFocusOpen = useRef(false)
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState(false)
  const [active, setActive] = useState(-1)
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({ left: 0, top: 0, width: 260 })

  const filtered = useMemo(() => {
    const query = typed ? value.trim().toLowerCase() : ''
    const list = query
      ? models.filter((model) => model.toLowerCase().includes(query))
      : models
    return list.slice(0, 300)
  }, [models, typed, value])

  const close = (focusInput = false): void => {
    setOpen(false)
    setTyped(false)
    setActive(-1)
    if (focusInput) {
      skipFocusOpen.current = true
      inputEl.current?.focus()
      skipFocusOpen.current = false
    }
  }

  const openPicker = (): void => {
    if (disabled) return
    setOpen(true)
    setTyped(false)
    setActive(-1)
  }

  const pick = (model: string): void => {
    onChange(model)
    close(true)
  }

  const closeFromMenu = (): void => {
    skipFocusOpen.current = true
    close()
    window.setTimeout(() => {
      skipFocusOpen.current = false
    }, 0)
  }

  useMenuFocus(open, menuRef, closeFromMenu, 'menu', () => inputEl.current)

  useEffect(() => {
    if (dialogOpen === false) close()
  }, [dialogOpen])

  useEffect(() => {
    if (disabled) close()
  }, [disabled])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (wrapperRef.current?.contains(target) || menuRef.current?.contains(target)) return
      close()
    }
    const onViewportChange = (event: Event): void => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return
      close()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [open])

  useEffect(() => {
    setActive((current) => {
      if (filtered.length === 0) return -1
      return current >= filtered.length ? filtered.length - 1 : current
    })
  }, [filtered.length])

  useEffect(() => {
    if (!open || active < 0) return
    menuRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  useEffect(() => {
    if (!open || active >= 0) return
    menuRef.current?.querySelector<HTMLElement>('.model-picker-option.on')?.scrollIntoView({ block: 'nearest' })
  }, [open, active, models])

  useLayoutEffect(() => {
    if (!open) return
    const input = inputEl.current
    const menu = menuRef.current
    if (!input || !menu) return
    const rect = input.getBoundingClientRect()
    const width = Math.max(rect.width, 260)
    const below = window.innerHeight - rect.bottom - 12
    const above = rect.top - 12
    const openUp = below < 140 && above > below
    const maxHeight = Math.min(260, Math.max(120, openUp ? above - 6 : below - 6))
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
    setMenuStyle({
      left,
      width,
      maxHeight,
      top: openUp ? undefined : rect.bottom + 6,
      bottom: openUp ? window.innerHeight - rect.top + 6 : undefined
    })
  }, [open, filtered.length, inputEl])

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open) {
        openPicker()
        setActive(filtered.length === 0 ? -1 : 0)
      } else {
        setActive((current) => filtered.length === 0 ? -1 : (current + 1) % filtered.length)
      }
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) {
        openPicker()
        setActive(filtered.length === 0 ? -1 : filtered.length - 1)
      } else {
        setActive((current) => filtered.length === 0 ? -1 : (current - 1 + filtered.length) % filtered.length)
      }
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (open && active >= 0 && filtered[active]) pick(filtered[active])
      else close()
      return
    }
    if (event.key === 'Tab') close()
  }

  const listId = `${id}-listbox`
  const activeId = open && active >= 0 && filtered[active] ? `${id}-option-${active}` : undefined

  return (
    <div className="pref-model-combobox" ref={wrapperRef}>
      <input
        ref={inputEl}
        id={id}
        value={value}
        placeholder="选择或输入模型 ID"
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        role="combobox"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={activeId}
        onChange={(event) => {
          onChange(event.target.value)
          setTyped(true)
          setOpen(true)
          setActive(-1)
        }}
        onFocus={() => {
          if (!skipFocusOpen.current) openPicker()
        }}
        onClick={() => {
          if (!open) openPicker()
        }}
        onKeyDown={onInputKeyDown}
      />
      <button
        type="button"
        className="pref-model-caret"
        aria-label={open ? '收起模型列表' : '展开模型列表'}
        aria-expanded={open}
        disabled={disabled}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => {
          if (open) close()
          else {
            inputEl.current?.focus()
            openPicker()
          }
        }}
      >
        <Icon name="chev-d" />
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          id={listId}
          className="model-picker-menu"
          role="listbox"
          aria-label="模型列表"
          style={menuStyle}
        >
          {filtered.length > 0 ? (
            filtered.map((model, index) => (
              <button
                key={model}
                id={`${id}-option-${index}`}
                type="button"
                data-index={index}
                role="option"
                aria-selected={model === value}
                className={`model-picker-option${model === value ? ' on' : ''}${index === active ? ' active' : ''}`}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => pick(model)}
              >
                <span className="model-picker-label">{model}</span>
                {model === value ? <Icon name="check" /> : null}
              </button>
            ))
          ) : (
            <div className="model-picker-empty">
              {models.length > 0 && typed && value.trim() ? '没有匹配的模型' : '尚未拉取模型'}
            </div>
          )}
        </div>,
        document.body
      )}
    </div>
  )
}
