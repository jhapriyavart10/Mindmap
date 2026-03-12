require("dotenv").config();
const express = require("express");
const cors = require("cors");
const { GoogleGenerativeAI } = require("@google/generative-ai");

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors());
app.use(express.json());

// Initialize Gemini AI
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });

// ─── POST /generate-plan ────────────────────────────────────────────────────
// Accepts: { prompt: string }
// Returns: { plan: object }  — a structured tree ready for React Flow
//
// Output schema:
// {
//   "project": "Project Name",
//   "children": [
//     {
//       "name": "Category",
//       "children": [
//         { "name": "Sub-item", "children": [] }
//       ]
//     }
//   ]
// }
app.post("/generate-plan", async (req, res) => {
  const { prompt } = req.body;

  if (!prompt || typeof prompt !== "string" || !prompt.trim()) {
    return res.status(400).json({ error: "A non-empty 'prompt' string is required." });
  }

  try {
    // ── Strict prompt engineering for consistent JSON output ──────────────
    const systemInstruction = `You are an expert software architect.
Your ONLY job is to output a single raw JSON object — no prose, no markdown fences, no code blocks.

The JSON must follow this EXACT schema:
{
  "project": "<Short project name derived from the description>",
  "children": [
    {
      "name": "<Top-level category, e.g. Backend>",
      "children": [
        {
          "name": "<Component or feature>",
          "children": []
        }
      ]
    }
  ]
}

Rules:
- Root object has exactly two keys: "project" (string) and "children" (array).
- Every node in "children" has exactly two keys: "name" (string) and "children" (array).
- Leaf nodes have "children": [].
- Include 3–6 top-level categories relevant to the project (e.g. Backend, Frontend, Database, Auth, DevOps, Testing).
- Each category has 2–5 meaningful children.
- Do NOT add extra keys, comments, or trailing commas.
- Output ONLY the JSON — nothing before or after it.`;

    const result = await model.generateContent([
      systemInstruction,
      `Project description: ${prompt.trim()}`,
    ]);

    const rawText = result.response.text().trim();

    // Strip any accidental markdown fences (e.g. ```json … ```)
    const jsonText = rawText
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/```\s*$/, "")
      .trim();

    const plan = JSON.parse(jsonText);

    // ── Basic shape validation ────────────────────────────────────────────
    if (
      typeof plan.project !== "string" ||
      !Array.isArray(plan.children)
    ) {
      throw new Error("Gemini returned JSON that does not match the expected schema.");
    }

    res.json({ plan });
  } catch (err) {
    console.error("Error in /generate-plan:", err.message);

    if (err instanceof SyntaxError) {
      return res.status(502).json({
        error: "Gemini returned invalid JSON. Please try again.",
      });
    }

    res.status(500).json({ error: "Failed to generate project plan." });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// Helpers for /generate-code
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Walk the plan tree and return every leaf as a breadcrumb path array.
 * e.g. { project:"Blog", children:[{name:"Backend", children:[{name:"Auth"}]}] }
 *   → [ ["Blog", "Backend", "Auth"] ]
 */
function collectLeaves(node, ancestors = []) {
  const label = node.project ?? node.name ?? "Unknown";
  const currentPath = [...ancestors, label];
  if (!node.children || node.children.length === 0) return [currentPath];
  return node.children.flatMap((child) => collectLeaves(child, currentPath));
}

/**
 * Convert the plan tree into a rich natural-language description for Gemini.
 */
function buildCodePrompt(plan) {
  const categories = (plan.children ?? []).map((c) => c.name).join(", ");
  const leaves = collectLeaves(plan);

  const componentList = leaves
    .map((parts) => `  - ${parts.join(" > ")}`)
    .join("\n");

  return (
    `Project name  : ${plan.project}\n` +
    `Main sections : ${categories}\n` +
    `Components    :\n${componentList}`
  );
}

/**
 * Parse Gemini's response into structured file objects.
 *
 * Expected format:
 *   ===TREE===
 *   <ascii folder tree>
 *   ===END_TREE===
 *
 *   ===FILE: path/to/file.js===
 *   <file content>
 *   ===END===
 */
function parseCodeBlocks(raw) {
  // ── Folder tree ──────────────────────────────────────────────────────────
  const treeMatch = raw.match(/===TREE===([ \S\s]*?)===END_TREE===/);
  const folderTree = treeMatch ? treeMatch[1].trim() : null;

  // ── File blocks ──────────────────────────────────────────────────────────
  const files = [];
  const fileRegex = /===FILE:\s*(.+?)===([\s\S]*?)(?====(?:FILE:|END_TREE=|END===))/g;
  let match;

  // Build a clean version without the tree block for easier regex processing
  const codeSection = raw
    .replace(/===TREE===[\ \S\s]*?===END_TREE===/g, "")
    .replace(/===END===/g, "===END===");

  // Use a more reliable split approach
  const parts = codeSection.split(/(===FILE:\s*.+?===)/);
  for (let i = 1; i < parts.length; i += 2) {
    const header = parts[i]; // e.g. ===FILE: backend/server.js===
    const body   = parts[i + 1] ?? "";
    const pathMatch = header.match(/===FILE:\s*(.+?)===/);
    if (!pathMatch) continue;
    const filePath = pathMatch[1].trim();
    // Strip trailing ===END=== if present
    const content = body.replace(/\s*===END===\s*$/, "").trim();
    if (filePath) files.push({ path: filePath, content });
  }

  return { files, folderTree };
}

// ─── POST /generate-code ────────────────────────────────────────────────────
// Accepts: { plan: object }  — the hierarchical JSON tree from the mind map
//
// Expected plan shape:
// {
//   "project": "Todo App",
//   "children": [
//     { "name": "Backend",  "children": [{"name":"Node API"},{"name":"Database"}] },
//     { "name": "Frontend", "children": [{"name":"React UI"}] }
//   ]
// }
//
// Returns: { files: [{path, content}], folderTree: string|null }
app.post("/generate-code", async (req, res) => {
  const { plan } = req.body;

  // ── Input validation ────────────────────────────────────────────────────
  if (!plan || typeof plan !== "object") {
    return res.status(400).json({ error: "A 'plan' object is required." });
  }
  if (typeof plan.project !== "string" || !plan.project.trim()) {
    return res.status(400).json({ error: "plan.project must be a non-empty string." });
  }
  if (!Array.isArray(plan.children) || plan.children.length === 0) {
    return res.status(400).json({ error: "plan.children must be a non-empty array." });
  }

  try {
    const projectDescription = buildCodePrompt(plan);

    const systemInstruction = `You are a senior full-stack software engineer.
Generate complete, well-commented starter code for the project described below.

You MUST use the EXACT output format described here — no deviations:

1. START with a folder/file tree wrapped in these delimiters:
===TREE===
<ascii folder tree here>
===END_TREE===

2. Then output ONE block per file, using these delimiters:
===FILE: <relative file path>===
<complete file content with comments>
===END===

Rules:
- Cover every leaf component in the plan with at least one file.
- Include: entry points, route handlers, DB schema/models, React components, config files, and package.json files.
- Each file must be production-quality boilerplate with clear inline comments.
- Do NOT output anything outside the delimiters (no prose, no intro, no summary).
- File paths must be relative, e.g.  backend/server.js  or  frontend/src/App.jsx`;

    const result = await model.generateContent([
      systemInstruction,
      `Project details:\n${projectDescription}`,
    ]);

    const raw = result.response.text();
    const { files, folderTree } = parseCodeBlocks(raw);

    // Fallback: if parser found nothing, return raw text as a single block
    if (files.length === 0) {
      return res.json({
        files: [{ path: "output.txt", content: raw }],
        folderTree: null,
      });
    }

    res.json({ files, folderTree });
  } catch (err) {
    console.error("Error in /generate-code:", err.message);
    res.status(500).json({ error: "Failed to generate code." });
  }
});

// ─── Health check ────────────────────────────────────────────────────────────
app.get("/", (req, res) => res.send("AI Project Architect API is running."));

app.listen(PORT, () =>
  console.log(`Server listening on http://localhost:${PORT}`)
);
