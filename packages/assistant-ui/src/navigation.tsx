import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { Link, type LinkProps } from "@via-ds/components";
import { isNavigableUrl, type Assistant } from "@mongodb-js/assistant-sdk";

const NAVIGATION_KINDS = [
  "markdown",
  "source",
  "promotion",
  "tool",
  "disclaimer",
] as const;

export type NavigationKind = (typeof NAVIGATION_KINDS)[number];

export interface NavigationRequest {
  /** Absolute, resolved against the page. Compare its origin before routing in-app. */
  url: string;
  kind: NavigationKind;
}

/** Return true when the host handled the navigation. */
export type NavigationHandler = (request: NavigationRequest) => boolean;

export const NEW_TAB_TARGET = "_blank";
/** Via's `Link` adds this only to a target it sets itself, not to one passed in. */
const NEW_TAB_REL = "noopener noreferrer";

const LINK_KIND_ATTRIBUTE = "data-assistant-link-kind";
const LINK_DESTINATION_ATTRIBUTE = "data-assistant-link-destination";
const LINK_MESSAGE_ATTRIBUTE = "data-assistant-message-id";
const SAFE_LINK_ATTRIBUTE = "data-assistant-safe-link";
const LINK_SELECTOR = "a[href]";
const LINK_SCOPE_STYLE: CSSProperties = { display: "contents" };
const LINK_CLICKED_EVENT = "Assistant Link Clicked";
const PRIMARY_BUTTON = 0;
const MIDDLE_BUTTON = 1;
/** Primary opens a link in place; middle opens it in a new tab. */
const LINK_OPENING_BUTTONS: readonly number[] = [PRIMARY_BUTTON, MIDDLE_BUTTON];

function isNavigationKind(value: string | null): value is NavigationKind {
  return NAVIGATION_KINDS.some((kind) => kind === value);
}

function hasModifierKey(event: MouseEvent): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

export interface SafeLinkProps extends Omit<LinkProps, "href"> {
  href: string;
}

/** A Via `Link` for http, https, and relative URLs; plain text for any other URL. */
export function SafeLink({ href, children, ...props }: SafeLinkProps) {
  if (!isNavigableUrl(href)) return <>{children}</>;
  const rel =
    props.target === NEW_TAB_TARGET
      ? [props.rel, NEW_TAB_REL].filter(Boolean).join(" ")
      : props.rel;
  return (
    <Link href={href} {...{ [SAFE_LINK_ATTRIBUTE]: "" }} {...props} rel={rel}>
      {children}
    </Link>
  );
}

/** For Via links that only open http(s) URLs, so their clicks reach the link handler. */
export function SafeLinkArea({ children }: { children: ReactNode }) {
  return <span {...{ [SAFE_LINK_ATTRIBUTE]: "" }}>{children}</span>;
}

export interface LinkScopeProps {
  kind: NavigationKind;
  /** The message the links belong to, for link events. */
  messageId?: string;
  /** The page a navigation tool picked. */
  destination?: string;
  /** Called when a link inside is opened, by a primary or middle click. */
  onOpen?: () => void;
  children?: ReactNode;
}

/** Each `LinkScope`'s `onOpen`, run by the link handler before the host navigates. */
const openHandlers = new WeakMap<Element, () => void>();

function isSafeLinkClick(event: MouseEvent): boolean {
  return (
    event.target instanceof Element &&
    event.target.closest(`[${SAFE_LINK_ATTRIBUTE}]`) !== null
  );
}

/** Marks the links inside as one kind, for `onNavigate` and link events. */
export function LinkScope({
  kind,
  messageId,
  destination,
  onOpen,
  children,
}: LinkScopeProps) {
  return (
    <div
      {...{
        [LINK_KIND_ATTRIBUTE]: kind,
        [LINK_MESSAGE_ATTRIBUTE]: messageId,
        [LINK_DESTINATION_ATTRIBUTE]: destination,
      }}
      ref={(element) => {
        if (element && onOpen) openHandlers.set(element, onOpen);
      }}
      style={LINK_SCOPE_STYLE}
    >
      {children}
    </div>
  );
}

interface ScopedLink {
  url: string;
  kind: NavigationKind;
  messageId?: string;
  destination?: string;
  onOpen?: () => void;
}

function findScopedLink(target: EventTarget): ScopedLink | undefined {
  if (!(target instanceof Element)) return undefined;
  const anchor = target.closest(LINK_SELECTOR);
  const scope = anchor?.closest(`[${LINK_KIND_ATTRIBUTE}]`);
  const kind = scope?.getAttribute(LINK_KIND_ATTRIBUTE) ?? null;
  const url = anchor instanceof HTMLAnchorElement ? anchor.href : undefined;
  if (!url || !isNavigationKind(kind)) return undefined;
  return {
    url,
    kind,
    messageId: scope?.getAttribute(LINK_MESSAGE_ATTRIBUTE) ?? undefined,
    destination: scope?.getAttribute(LINK_DESTINATION_ATTRIBUTE) ?? undefined,
    onOpen: scope ? openHandlers.get(scope) : undefined,
  };
}

function trackLinkClick<Metadata>({
  assistant,
  link: { url, kind, messageId, destination },
}: {
  assistant: Assistant<Metadata>;
  link: ScopedLink;
}) {
  switch (kind) {
    case "markdown":
      // Model-written URLs are not reported.
      return assistant.track({ name: LINK_CLICKED_EVENT, kind }, { messageId });
    case "source":
      return assistant.track(
        { name: LINK_CLICKED_EVENT, kind, url },
        { messageId }
      );
    case "tool":
      return assistant.track(
        { name: LINK_CLICKED_EVENT, kind: "navigation", destination, url },
        { messageId }
      );
    case "promotion":
      // PromotionView reports its own clicks.
      return;
    case "disclaimer":
      return;
  }
}

/**
  Click handlers for the element around every link the Assistant
  renders. Opened links are reported, but only plain primary clicks
  reach `onNavigate`; modified and middle clicks, such as opening in a
  new tab, stay with the browser. Unsafe URLs never open. Via stops its
  links' clicks from bubbling, keyboard ones included, so `SafeLink`
  clicks are handled while capturing and other links while bubbling,
  after their own handlers.
 */
export function useLinkClickHandlers<Metadata>({
  assistant,
  onNavigate,
}: {
  assistant: Assistant<Metadata>;
  onNavigate?: NavigationHandler;
}) {
  const handleClick = (event: MouseEvent<HTMLElement>) => {
    if (!LINK_OPENING_BUTTONS.includes(event.button)) return;
    const link = findScopedLink(event.target);
    if (!link) return;
    if (!isNavigableUrl(link.url)) {
      event.preventDefault();
      return;
    }
    // Reported first, so a host that resets the assistant while navigating doesn't lose them.
    link.onOpen?.();
    trackLinkClick({ assistant, link });
    if (
      event.defaultPrevented ||
      event.button !== PRIMARY_BUTTON ||
      hasModifierKey(event)
    ) {
      return;
    }
    if (onNavigate?.({ url: link.url, kind: link.kind })) {
      event.preventDefault();
    }
  };
  const handleSafeLinkClick = (event: MouseEvent<HTMLElement>) => {
    if (isSafeLinkClick(event)) handleClick(event);
  };
  const handleOtherLinkClick = (event: MouseEvent<HTMLElement>) => {
    if (!isSafeLinkClick(event)) handleClick(event);
  };
  return {
    onClickCapture: handleSafeLinkClick,
    onAuxClickCapture: handleSafeLinkClick,
    onClick: handleOtherLinkClick,
    onAuxClick: handleOtherLinkClick,
  };
}
