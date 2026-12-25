import { useState } from "react";
import { createRoot } from "react-dom/client";
import { exportToMarkdown, importFromMarkdown } from "@loomind/core";
import { MindmapEditor } from "@loomind/editor";
import "@loomind/editor/styles.css";

const initialDoc = importFromMarkdown("# 项目计划\n- 需求\n- 验收");

function App() {
  const [doc, setDoc] = useState(initialDoc);
  return (
    <>
      <div style={{ height: "75vh" }}>
        <MindmapEditor
          initialDoc={initialDoc}
          onDocumentChange={setDoc}
          warnOnUncommittedEdits
          locale="zh"
          aiHandoff={
            <p style={{ padding: 16 }}>
              这个示例未连接 AI 服务。<a href="#markdown" style={{ textDecoration: "underline" }}>查看导图的 Markdown</a>
            </p>
          }
        />
      </div>
      <pre id="markdown" aria-label="Markdown" tabIndex={-1}>{exportToMarkdown(doc)}</pre>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
