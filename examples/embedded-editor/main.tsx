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
        <MindmapEditor initialDoc={initialDoc} onDocumentChange={setDoc} warnOnUncommittedEdits locale="zh" />
      </div>
      <pre aria-label="Markdown">{exportToMarkdown(doc)}</pre>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
