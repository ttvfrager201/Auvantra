import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize from "rehype-sanitize";
import { safeExternalUrl } from "@/lib/tool-result";

/** Hide provider payloads, including unfinished streamed JSON, in integration chat. */
export function readableIntegrationText(text: string): string {
  const unfenced = text.replace(
    /```(?:json)?\s*([\[{][\s\S]*?)(?:```|$)/gi,
    "",
  );
  let output = "";
  for (let i = 0; i < unfenced.length; i++) {
    const rest = unfenced.slice(i);
    if (!/^(?:\{\s*"[^"\n]*"\s*:|\[\s*(?:\{|"))/.test(rest)) {
      output += unfenced[i];
      continue;
    }
    let depth = 0,
      quoted = false,
      escaped = false;
    for (; i < unfenced.length; i++) {
      const c = unfenced[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (quoted && c === "\\") {
        escaped = true;
        continue;
      }
      if (c === '"') quoted = !quoted;
      if (!quoted) {
        if (c === "{" || c === "[") depth++;
        if (c === "}" || c === "]") depth--;
        if (depth === 0) break;
      }
    }
  }
  return output.trim();
}

export function MarkdownMessage({
  text,
  integration = false,
}: {
  text: string;
  integration?: boolean;
}) {
  return (
    <div className="markdown-message">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        skipHtml
        urlTransform={(url) => safeExternalUrl(url) || ""}
        components={{
          a: ({ href, children }) => {
            const safe = safeExternalUrl(href);
            if (!safe) return <span>{children}</span>;
            const raw =
              typeof children === "string" && /^https?:\/\//.test(children);
            return (
              <a
                href={safe}
                target="_blank"
                rel="noopener noreferrer"
                title={safe}
              >
                {raw ? new URL(safe).hostname + " ↗" : children}
              </a>
            );
          },
          img: ({ alt }) => <span>{alt || "Image"}</span>,
          table: ({ children }) => (
            <div className="result-table-scroll" tabIndex={0}>
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {integration ? readableIntegrationText(text) : text}
      </ReactMarkdown>
    </div>
  );
}
