import { createContext, memo, useContext } from "react";
import {
  CodeBlock,
  CodeSnippet,
  CopyButton,
  Markdown,
  SkillToken,
  type MarkdownCodeBlockProps,
  type MarkdownComponents,
  type MarkdownDirectiveProps,
  type MarkdownDirectives,
  type MarkdownImageProps,
  type MarkdownLinkProps,
} from "@via-ds/components";
import { Copy } from "@via-ds/icons";
import { NEW_TAB_TARGET, SafeLink, SafeLinkArea } from "./navigation.js";

const COPY_CODE_LABEL = "Copy code";

/** Links can't nest, so an image inside a markdown link renders as its label. */
const IsInsideLinkContext = createContext(false);

/** Called when a code block inside is copied. */
export const CodeCopyContext = createContext<(() => void) | undefined>(
  undefined
);

function MarkdownLink({ href, children }: MarkdownLinkProps) {
  return (
    <IsInsideLinkContext.Provider value>
      {href ? (
        <SafeLink href={href} target={NEW_TAB_TARGET}>
          {children}
        </SafeLink>
      ) : (
        children
      )}
    </IsInsideLinkContext.Provider>
  );
}

/** A link to the image instead of the image, so text never makes the page fetch a URL. */
function MarkdownImage({ src, alt }: MarkdownImageProps) {
  const isInsideLink = useContext(IsInsideLinkContext);
  const label = alt || src;
  if (!src || isInsideLink) return <>{label}</>;
  return (
    <SafeLink href={src} target={NEW_TAB_TARGET}>
      {label}
    </SafeLink>
  );
}

/** The copy action appears when the block is hovered or focused. */
function MarkdownCodeBlock({ language, children }: MarkdownCodeBlockProps) {
  const onCopy = useContext(CodeCopyContext);
  return (
    <CodeBlock language={language}>
      <CodeSnippet>{children}</CodeSnippet>
      <CopyButton
        copyText={children}
        icon={<Copy />}
        aria-label={COPY_CODE_LABEL}
        hoverLabel={COPY_CODE_LABEL}
        onCopy={onCopy}
      />
    </CodeBlock>
  );
}

/** Each catalog skill's URL, keyed by name. */
export const SkillUrlsContext = createContext<ReadonlyMap<string, string>>(
  new Map()
);

/** Links only a catalog skill's own URL, so text can't dress a link up as a skill. */
function MarkdownSkill({
  label,
  attributes: { id = label, source },
}: MarkdownDirectiveProps) {
  const skillUrls = useContext(SkillUrlsContext);
  if (!source || skillUrls.get(id) !== source) {
    return <SkillToken label={label} />;
  }
  return (
    <SafeLinkArea>
      <SkillToken label={label} source={source} />
    </SafeLinkArea>
  );
}

const MARKDOWN_COMPONENTS: Partial<MarkdownComponents> = {
  a: MarkdownLink,
  img: MarkdownImage,
  pre: MarkdownCodeBlock,
};

const MARKDOWN_DIRECTIVES: MarkdownDirectives = { skill: MarkdownSkill };

/** Parsing markdown is the expensive part, so finished text skips it on re-render. */
export const MarkdownText = memo(function MarkdownText({
  text,
}: {
  text: string;
}) {
  return (
    <Markdown components={MARKDOWN_COMPONENTS} directives={MARKDOWN_DIRECTIVES}>
      {text}
    </Markdown>
  );
});
