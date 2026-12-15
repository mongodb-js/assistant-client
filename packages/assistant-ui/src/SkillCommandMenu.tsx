import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { createPortal, flushSync } from "react-dom";
import {
  ComposerCommandItem,
  ComposerCommandMenu,
  Tooltip,
  TooltipRoot,
  TooltipTrigger,
  type SkillItem,
} from "@via-ds/components";

const SKILL_TRIGGER = "/";
const SKILLS_MENU_LABEL = "Skills";
/** Long enough to move the pointer from a row onto its tooltip. */
const HINT_CLOSE_DELAY_MS = 300;
const ACTIVE_DESCENDANT = "aria-activedescendant";
const ACTIVE_DESCENDANT_SELECTOR = `[${ACTIVE_DESCENDANT}]`;
const MENU_ITEM_SELECTOR = '[role="menuitem"]';
const SKILLS_MENU_SELECTOR = `[role="menu"][aria-label="${SKILLS_MENU_LABEL}"]`;
const ESCAPE_KEY = "Escape";

interface Hint {
  text: string;
  item: HTMLElement;
}

export interface UseSkillCommandMenuParams {
  /** Contains the composer, whose editor points at the active row. */
  containerRef: RefObject<HTMLElement | null>;
  commands: readonly SkillItem[];
  isLoading: boolean;
}

/** Follows a row every frame, since it moves while the menu animates in. */
function useRowRect(item: HTMLElement | undefined) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  useEffect(() => {
    if (!item) return;
    let frame = requestAnimationFrame(function track() {
      const next = item.getBoundingClientRect();
      setRect((previous) =>
        previous &&
        previous.left === next.left &&
        previous.top === next.top &&
        previous.width === next.width &&
        previous.height === next.height
          ? previous
          : next
      );
      frame = requestAnimationFrame(track);
    });
    return () => cancelAnimationFrame(frame);
  }, [item]);
  return item ? rect : null;
}

/**
  The `/` skill menu, with each skill's description in a tooltip beside the
  active or hovered row. Render `menu` inside `InputComposer` and `tooltip`
  outside it, since the composer can render its children more than once.
 */
export function useSkillCommandMenu({
  containerRef,
  commands,
  isLoading,
}: UseSkillCommandMenuParams) {
  const [hint, setHint] = useState<Hint | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rowRect = useRowRect(hint?.item);

  const cancelClose = useCallback(() => {
    if (closeTimer.current === null) return;
    clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);

  const closeHint = useCallback(() => {
    cancelClose();
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      setHint(null);
    }, HINT_CLOSE_DELAY_MS);
  }, [cancelClose]);

  const showHint = useCallback(
    (item: HTMLElement, text: string) => {
      cancelClose();
      setHint((previous) =>
        previous?.item === item && previous.text === text
          ? previous
          : { item, text }
      );
    },
    [cancelClose]
  );

  useEffect(() => cancelClose, [cancelClose]);

  // An open tooltip stops Escape at the document, which would keep the menu
  // open. Removing the tooltip first lets Escape reach the menu.
  const hasHint = hint !== null;
  useEffect(() => {
    if (!hasHint) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== ESCAPE_KEY) return;
      cancelClose();
      flushSync(() => setHint(null));
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [hasHint, cancelClose]);

  // Keyboard focus stays in the editor, which points at the active row.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const updateHint = () => {
      const id = container
        .querySelector(ACTIVE_DESCENDANT_SELECTOR)
        ?.getAttribute(ACTIVE_DESCENDANT);
      const item = id ? document.getElementById(id) : null;
      const command = commands.find(
        ({ id }) => id === item?.getAttribute("data-key")
      );
      if (item?.closest(SKILLS_MENU_SELECTOR) && command?.description) {
        showHint(item, command.description);
      } else {
        cancelClose();
        setHint(null);
      }
    };
    const observer = new MutationObserver(updateHint);
    observer.observe(container, {
      subtree: true,
      attributes: true,
      attributeFilter: [ACTIVE_DESCENDANT],
    });
    updateHint();
    return () => observer.disconnect();
  }, [containerRef, commands, cancelClose, showHint]);

  const menu = (
    <ComposerCommandMenu
      trigger={SKILL_TRIGGER}
      aria-label={SKILLS_MENU_LABEL}
      commands={commands}
      isLoading={isLoading}
    >
      {(command) => (
        <ComposerCommandItem
          id={command.id}
          textValue={command.label}
          aria-label={
            command.description
              ? `${SKILL_TRIGGER}${command.label}, ${command.description}`
              : `${SKILL_TRIGGER}${command.label}`
          }
          onHoverStart={({ target }) => {
            const item = target.closest<HTMLElement>(MENU_ITEM_SELECTOR);
            if (item && command.description) {
              showHint(item, command.description);
            }
          }}
          onHoverEnd={closeHint}
        >
          {`${SKILL_TRIGGER}${command.label}`}
        </ComposerCommandItem>
      )}
    </ComposerCommandMenu>
  );

  const anchorStyle: CSSProperties | undefined = rowRect
    ? {
        position: "fixed",
        left: rowRect.left,
        top: rowRect.top,
        width: rowRect.width,
        height: rowRect.height,
        pointerEvents: "none",
      }
    : undefined;

  // Portaled so a transformed ancestor can't offset the fixed anchor.
  const tooltip =
    hint && anchorStyle
      ? createPortal(
          <TooltipRoot isOpen side="right" delay={0}>
            <TooltipTrigger>
              <span style={anchorStyle} />
            </TooltipTrigger>
            <Tooltip onPointerEnter={cancelClose} onPointerLeave={closeHint}>
              {hint.text}
            </Tooltip>
          </TooltipRoot>,
          document.body
        )
      : null;

  return { menu, tooltip };
}
