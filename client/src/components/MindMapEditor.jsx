/**
 * MindMapEditor.jsx
 *
 * Self-contained component that:
 *  1. Provides a prompt input and "Generate Plan" button
 *  2. POSTs to /generate-plan and receives a JSON plan tree
 *  3. Converts the tree to React Flow nodes + edges (via exported helpers)
 *  4. Renders an interactive mind map where users can:
 *       - drag  nodes freely
 *       - double-click a node label to edit it inline
 *       - click the "+" button on any node to add a child
 *       - connect nodes manually by dragging handles
 *  5. Exposes a "Sync Plan" action so the parent can read the updated tree
 */

import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import axios from "axios";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  MiniMap,
  addEdge,
  useNodesState,
  useEdgesState,
  useReactFlow,
  Handle,
  Position,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

// ─────────────────────────────────────────────────────────────────────────────
// ID factory
// ─────────────────────────────────────────────────────────────────────────────
let _counter = 0;
const uid = () => `mm_${Date.now()}_${++_counter}`;

// ─────────────────────────────────────────────────────────────────────────────
// File icon helper — picks an emoji based on file extension
// ─────────────────────────────────────────────────────────────────────────────
function fileIcon(path) {
  const ext = path.split(".").pop().toLowerCase();
  const icons = {
    js: "📜", jsx: "⚛️", ts: "📜", tsx: "⚛️",
    json: "📋", md: "📝", css: "🎨",
    html: "🇺🇳", env: "🔐", sql: "🗃️",
    txt: "📄", yml: "📐", yaml: "📐",
  };
  return icons[ext] ?? "📝";
}

// ─────────────────────────────────────────────────────────────────────────────
// Helper: treeToFlow
// Converts the backend JSON tree → { nodes, edges } for React Flow.
//
// Tree schema (from backend):
//   Root  → { project: string, children: Node[] }
//   Node  → { name: string,    children: Node[] }
//
// Layout: 2-pass algorithm
//   Pass 1 – annotate every node with the leaf-count of its subtree (_span)
//   Pass 2 – assign x = depth × X_GAP, y = centre of the subtree's row band
// This ensures every parent sits vertically centred over its children.
// ─────────────────────────────────────────────────────────────────────────────
const X_GAP = 260;   // horizontal space per depth level
const Y_GAP = 90;    // vertical space per leaf row

/** Pass 1: annotate each node with its subtree leaf-span */
function annotateSpan(node) {
  const children = (node.children ?? []).map(annotateSpan);
  const span = children.length === 0
    ? 1
    : children.reduce((s, c) => s + c._span, 0);
  return { ...node, children, _span: span };
}

/** Pass 2: assign pixel positions recursively */
function buildFlow(node, depth, yStart, nodesAcc, edgesAcc, parentId) {
  const id = uid();
  const label = node.project ?? node.name ?? "Untitled";
  // Centre this node over its subtree band
  const y = yStart + ((node._span - 1) * Y_GAP) / 2;

  nodesAcc.push({
    id,
    type: "editableNode",
    position: { x: depth * X_GAP, y },
    data: { label, isRoot: depth === 0 },
  });

  if (parentId) {
    edgesAcc.push({
      id: `e_${parentId}_${id}`,
      source: parentId,
      target: id,
      type: "smoothstep",
      style: { stroke: "#6366f1", strokeWidth: 2 },
    });
  }

  let childY = yStart;
  for (const child of node.children ?? []) {
    buildFlow(child, depth + 1, childY, nodesAcc, edgesAcc, id);
    childY += child._span * Y_GAP;
  }

  return id;
}

export function treeToFlow(node) {
  _counter = 0; // reset so IDs are deterministic each call
  const annotated = annotateSpan(node);
  const nodes = [];
  const edges = [];
  buildFlow(annotated, 0, 0, nodes, edges, null);
  return { nodes, edges };
}

// ─────────────────────────────────────────────────────────────────────────────
// Helper: flowToTree
// Converts current React Flow nodes + edges back to the backend schema tree.
// Exported so App.jsx can pass the synced plan to /generate-code.
// ─────────────────────────────────────────────────────────────────────────────
export function flowToTree(nodes, edges) {
  // adjacency map: parentId → [childId, ...]
  const childrenOf = {};
  const hasParent = new Set();
  for (const e of edges) {
    if (!childrenOf[e.source]) childrenOf[e.source] = [];
    childrenOf[e.source].push(e.target);
    hasParent.add(e.target);
  }

  const labelOf = {};
  for (const n of nodes) labelOf[n.id] = n.data.label;

  const roots = nodes.filter((n) => !hasParent.has(n.id));
  if (roots.length === 0) return { project: "Project", children: [] };

  function build(id, isRoot) {
    const children = (childrenOf[id] ?? []).map((cid) => build(cid, false));
    return isRoot
      ? { project: labelOf[id], children }
      : { name: labelOf[id], children };
  }

  return build(roots[0].id, true);
}

// ─────────────────────────────────────────────────────────────────────────────
// Custom node: EditableNode
// • Shows the label; double-click activates an inline <input>
// • Shows a [+] button on hover to add a child node
// • Exposes source (right) and target (left) handles
// ─────────────────────────────────────────────────────────────────────────────
function EditableNode({ id, data }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.label);
  const inputRef = useRef(null);

  // Keep draft in sync when label changes from outside
  useEffect(() => { setDraft(data.label); }, [data.label]);

  // Focus input when entering edit mode
  useEffect(() => {
    if (editing && inputRef.current) inputRef.current.focus();
  }, [editing]);

  const commitEdit = () => {
    setEditing(false);
    const trimmed = draft.trim();
    if (trimmed && trimmed !== data.label) {
      // Dispatch a custom event; MindMapFlow listens and updates node data
      window.dispatchEvent(
        new CustomEvent("mm:renameNode", { detail: { id, label: trimmed } })
      );
    } else {
      setDraft(data.label); // revert if empty
    }
  };

  const handleAddChild = (e) => {
    e.stopPropagation();
    window.dispatchEvent(new CustomEvent("mm:addChild", { detail: { parentId: id } }));
  };

  return (
    <div
      className={`mm-node${data.isRoot ? " mm-node--root" : ""}`}
      onDoubleClick={() => setEditing(true)}
      title="Double-click to rename"
    >
      {/* Target handle (left) */}
      {!data.isRoot && (
        <Handle type="target" position={Position.Left} className="mm-handle" />
      )}

      {/* Label / inline editor */}
      {editing ? (
        <input
          ref={inputRef}
          className="mm-node__input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitEdit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitEdit();
            if (e.key === "Escape") { setEditing(false); setDraft(data.label); }
          }}
        />
      ) : (
        <span className="mm-node__label">{data.label}</span>
      )}

      {/* Add-child button */}
      <button
        className="mm-node__add"
        onClick={handleAddChild}
        title="Add child node"
      >
        +
      </button>

      {/* Source handle (right) */}
      <Handle type="source" position={Position.Right} className="mm-handle" />
    </div>
  );
}

const NODE_TYPES = { editableNode: EditableNode };

// ─────────────────────────────────────────────────────────────────────────────
// MindMapFlow — inner component (must live inside ReactFlowProvider)
// ─────────────────────────────────────────────────────────────────────────────
function MindMapFlow({ initialNodes, initialEdges, onPlanSync, onGenerateCode, loadingCode }) {
  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);
  const { fitView } = useReactFlow();

  // Re-initialise when a new plan is loaded, then fit the whole tree in view
  useEffect(() => {
    setNodes(initialNodes);
    setEdges(initialEdges);
    // Small delay lets React Flow measure node sizes before fitting
    setTimeout(() => fitView({ padding: 0.15, duration: 400 }), 50);
  }, [initialNodes, initialEdges]); // eslint-disable-line

  // Manual connection between nodes
  const onConnect = useCallback(
    (params) =>
      setEdges((eds) =>
        addEdge({ ...params, style: { stroke: "#6366f1", strokeWidth: 2 } }, eds)
      ),
    [setEdges]
  );

  // Rename node via custom event from EditableNode
  useEffect(() => {
    const handler = (e) => {
      const { id, label } = e.detail;
      setNodes((nds) =>
        nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, label } } : n))
      );
    };
    window.addEventListener("mm:renameNode", handler);
    return () => window.removeEventListener("mm:renameNode", handler);
  }, [setNodes]);

  // Add child node via custom event from EditableNode
  useEffect(() => {
    const handler = (e) => {
      const { parentId } = e.detail;
      const parent = nodes.find((n) => n.id === parentId);
      if (!parent) return;

      const newId = uid();
      const newNode = {
        id: newId,
        type: "editableNode",
        position: {
          x: parent.position.x + X_GAP,
          y: parent.position.y + 60,
        },
        data: { label: "New Node", isRoot: false },
      };
      const newEdge = {
        id: `e_${parentId}_${newId}`,
        source: parentId,
        target: newId,
        style: { stroke: "#6366f1", strokeWidth: 2 },
      };

      setNodes((nds) => [...nds, newNode]);
      setEdges((eds) => [...eds, newEdge]);
    };
    window.addEventListener("mm:addChild", handler);
    return () => window.removeEventListener("mm:addChild", handler);
  }, [nodes, setNodes, setEdges]);

  // Sync — convert current flow state back to tree and pass it up
  const handleSync = () => {
    const updatedPlan = flowToTree(nodes, edges);
    onPlanSync(updatedPlan);
  };

  return (
    <div className="mme-canvas-wrapper">
      <div className="mme-canvas">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          fitView
          fitViewOptions={{ padding: 0.15 }}
          minZoom={0.1}
          maxZoom={1.5}
          deleteKeyCode="Delete"
        >
          <Background color="#334155" gap={20} />
          <Controls />
          <MiniMap
            nodeColor={(n) => (n.data?.isRoot ? "#a855f7" : "#6366f1")}
            maskColor="#0f111788"
          />
        </ReactFlow>
      </div>

      <div className="mme-toolbar">
        <span className="mme-hint">
          Drag to move &nbsp;·&nbsp; Double-click to rename &nbsp;·&nbsp;
          [+] to add child &nbsp;·&nbsp; Delete key removes selected
        </span>
        <div className="mme-toolbar__actions">
          <button className="mme-btn mme-btn--sync" onClick={handleSync}
            title="Save edits to plan state before generating code">
            Sync Plan
          </button>
          <button
            className="mme-btn mme-btn--fitview"
            onClick={() => fitView({ padding: 0.15, duration: 400 })}
            title="Fit entire tree in view"
          >
            Fit View
          </button>
          <button
            className="mme-btn mme-btn--code"
            onClick={() => {
              // Always sync latest flow state before generating code
              const latestPlan = flowToTree(nodes, edges);
              onPlanSync(latestPlan);   // keep parent in sync too
              onGenerateCode(latestPlan);
            }}
            disabled={loadingCode}
          >
            {loadingCode ? "Generating Code…" : "Generate Code"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// MindMapEditor — public component
// ─────────────────────────────────────────────────────────────────────────────
function MindMapEditor({ onPlanReady }) {
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);       // plan generation
  const [error, setError] = useState("");

  const [loadingCode, setLoadingCode] = useState(false); // code generation
  const [codeError, setCodeError] = useState("");
  // codeResult: { files: [{path, content}], folderTree: string|null } | null
  const [codeResult, setCodeResult] = useState(null);
  const [activeFile, setActiveFile] = useState(0); // index of selected file tab

  // Null = no plan yet; non-null = { nodes, edges }
  const [flow, setFlow] = useState(null);

  // ── Step 1: Generate Plan ─────────────────────────────────────────────────
  const handleGenerate = async () => {
    if (!prompt.trim()) return;
    setError("");
    setFlow(null);
    setCodeResult(null);
    setCodeError("");
    setLoading(true);
    try {
      const { data } = await axios.post("/generate-plan", { prompt: prompt.trim() });
      const { nodes, edges } = treeToFlow(data.plan);  // _counter reset inside treeToFlow now
      setFlow({ nodes, edges });
      if (onPlanReady) onPlanReady(data.plan);
    } catch (err) {
      const msg =
        err.response?.data?.error ?? "Failed to generate plan. Check the server.";
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  // ── Step 2: Generate Code (called with the latest plan tree) ──────────────
  const handleGenerateCode = async (plan) => {
    setCodeError("");
    setCodeResult(null);
    setActiveFile(0);
    setLoadingCode(true);
    try {
      const { data } = await axios.post("/generate-code", { plan });
      // data = { files: [{path, content}], folderTree: string|null }
      setCodeResult(data);
    } catch (err) {
      const msg =
        err.response?.data?.error ?? "Failed to generate code. Check the server.";
      setCodeError(msg);
    } finally {
      setLoadingCode(false);
    }
  };

  const handlePlanSync = (updatedPlan) => {
    if (onPlanReady) onPlanReady(updatedPlan);
  };

  return (
    <div className="mme-root">
      {/* ── Prompt section ── */}
      <div className="mme-prompt-row">
        <textarea
          className="mme-textarea"
          rows={3}
          placeholder='Describe your project… e.g. "Build a blogging platform with user auth and comments"'
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          disabled={loading}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) handleGenerate();
          }}
        />
        <button
          className="mme-btn mme-btn--generate"
          onClick={handleGenerate}
          disabled={loading || !prompt.trim()}
        >
          {loading ? "Generating…" : "Generate Plan"}
        </button>
      </div>

      {error && <p className="mme-error">{error}</p>}

      {/* ── Mind map canvas ── */}
      {flow && (
        <ReactFlowProvider>
          <MindMapFlow
            initialNodes={flow.nodes}
            initialEdges={flow.edges}
            onPlanSync={handlePlanSync}
            onGenerateCode={handleGenerateCode}
            loadingCode={loadingCode}
          />
        </ReactFlowProvider>
      )}

      {!flow && !loading && (
        <div className="mme-empty">
          <p>Your mind map will appear here after generating a plan.</p>
        </div>
      )}

      {/* ── Code generation error ── */}
      {codeError && <p className="mme-error">{codeError}</p>}

      {/* ── Generated code: file explorer ── */}
      {codeResult && (
        <div className="mme-code-section">
          <div className="mme-code-header">
            <h2>Generated Starter Code</h2>
            <span className="mme-file-count">
              {codeResult.files.length} file{codeResult.files.length !== 1 ? "s" : ""}
            </span>
          </div>

          {/* Folder tree */}
          {codeResult.folderTree && (
            <div className="mme-folder-tree">
              <p className="mme-folder-tree__title">📁 Folder Structure</p>
              <pre className="mme-folder-tree__body">{codeResult.folderTree}</pre>
            </div>
          )}

          {/* File tabs */}
          <div className="mme-file-explorer">
            {/* Sidebar: file list */}
            <div className="mme-file-list">
              {codeResult.files.map((f, i) => (
                <button
                  key={i}
                  className={`mme-file-tab${i === activeFile ? " mme-file-tab--active" : ""}`}
                  onClick={() => setActiveFile(i)}
                  title={f.path}
                >
                  <span className="mme-file-tab__icon">{fileIcon(f.path)}</span>
                  <span className="mme-file-tab__name">{f.path.split("/").pop()}</span>
                </button>
              ))}
            </div>

            {/* Content pane */}
            <div className="mme-file-content">
              <div className="mme-file-content__bar">
                <span>{codeResult.files[activeFile]?.path}</span>
                <button
                  className="mme-btn mme-btn--copy"
                  onClick={() =>
                    navigator.clipboard.writeText(
                      codeResult.files[activeFile]?.content ?? ""
                    )
                  }
                >
                  Copy
                </button>
              </div>
              <pre className="mme-code-block">
                {codeResult.files[activeFile]?.content}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default MindMapEditor;
