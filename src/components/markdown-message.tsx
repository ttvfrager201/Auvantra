import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize from "rehype-sanitize";
import { safeExternalUrl } from "@/lib/tool-result";

export function MarkdownMessage({ text }: { text: string }) {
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
        {text}
      </ReactMarkdown>
    </div>
  );
}
